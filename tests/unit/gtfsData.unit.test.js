/**
 * Unit Tests for GTFS Data Module
 * 
 * Tests specific examples and error conditions for GTFS data loading
 * Requirements: 4.1, 4.2, 4.3
 */

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { clearTimeout } = require('timers');
const Database = require('better-sqlite3');
const { parseCsvFile } = require('../../csvParser');
jest.mock('../../storageManager', () => ({
    ...jest.requireActual('../../storageManager'),
    INDEX_CACHE_ROOT: require('../helpers/indexCache').createIndexRoot()
}));
const gtfsData = require('../../gtfsData');
const { INDEX_CACHE_ROOT } = require('../../storageManager');
const { cleanupIndexRoot } = require('../helpers/indexCache');

afterAll(() => cleanupIndexRoot(gtfsData, INDEX_CACHE_ROOT));

describe('GTFS Data Module - Unit Tests', () => {
    const testDataDir = path.join(__dirname, '..', '..', 'temp', 'unit-test-gtfs');
    
    beforeEach(() => {
        // Create test directory
        if (!fs.existsSync(testDataDir)) {
            fs.mkdirSync(testDataDir, { recursive: true });
        }
    });
    
    afterEach(() => {
        // Clean up test directory
        if (fs.existsSync(testDataDir)) {
            fs.rmSync(testDataDir, { recursive: true, force: true });
        }
    });
    
    describe('loadGTFSData with valid files', () => {
        test('should successfully load valid GTFS files', () => {
            // Create valid test files
            createValidGTFSFiles(testDataDir);
            
            // Should not throw
            expect(() => gtfsData.loadGTFSData(testDataDir)).not.toThrow();
            
            // Verify data was loaded
            expect(gtfsData.getRoutes().length).toBeGreaterThan(0);
            expect(gtfsData.getStops().length).toBeGreaterThan(0);
            expect(gtfsData.getStopTimes().length).toBeGreaterThan(0);
            expect(gtfsData.getTrips().length).toBeGreaterThan(0);
        });

        test('preserves all stop-time fields, duplicate headers and quoted values', () => {
            createValidGTFSFiles(testDataDir);
            const filePath = path.join(testDataDir, 'stop_times.txt');
            fs.writeFileSync(filePath,
                'custom,stop_id,arrival_time,trip_id,departure_time,stop_sequence,custom,extra\n' +
                'old,S1,08:00:00,T1,08:01:00,1,new,"value, with comma"\n' +
                'a,S1,08:02:00,T1,08:03:00,2,b,\n');
            const expected = parseCsvFile(filePath);

            gtfsData.loadGTFSData(testDataDir);

            expect(gtfsData.getStopTimes()).toEqual(expected);
            expect(gtfsData.findStopTimesByStopId('S1')).toEqual(expected);
            expect(gtfsData.findStopTimesByTripId('T1')).toEqual(expected);
            expect(JSON.stringify(gtfsData.getStopTimes())).toBe(JSON.stringify(expected));
        });

        test('reuses the persistent index in a new process', () => {
            createValidGTFSFiles(testDataDir);
            gtfsData.loadGTFSData(testDataDir);
            const expected = gtfsData.findStopTimesByTripId('T1');
            gtfsData.closeStopTimesIndex();
            const script = [
                "const path = require('path');",
                "const storage = require(path.join(process.argv[1], 'storageManager'));",
                'storage.INDEX_CACHE_ROOT = process.argv[3];',
                "const data = require(path.join(process.argv[1], 'gtfsData'));",
                'data.loadGTFSData(process.argv[2]);',
                "console.log('RESULT=' + JSON.stringify(data.findStopTimesByTripId('T1')));"
            ].join('\n');
            const child = spawnSync(process.execPath,
                ['-e', script, path.resolve(__dirname, '..', '..'), testDataDir, INDEX_CACHE_ROOT],
                { encoding: 'utf8' });

            expect(child.status).toBe(0);
            expect(child.stdout).toContain('Reused cached GTFS stop-time index');
            expect(child.stdout).toContain(`RESULT=${JSON.stringify(expected)}`);
        });

        test('keeps another process index usable when a new feed is loaded', async () => {
            createValidGTFSFiles(testDataDir);
            gtfsData.loadGTFSData(testDataDir);
            const expected = gtfsData.findStopTimesByTripId('T1');
            const script = [
                "const path = require('path');",
                "const storage = require(path.join(process.argv[1], 'storageManager'));",
                'storage.INDEX_CACHE_ROOT = process.argv[3];',
                "const data = require(path.join(process.argv[1], 'gtfsData'));",
                'data.loadGTFSData(process.argv[2]);',
                "console.log('READY');",
                "process.stdin.once('data', () => {",
                "  console.log('RESULT=' + JSON.stringify(data.findStopTimesByTripId('T1')));",
                '  process.exit(0);',
                '});',
                "process.stdin.once('end', () => process.exit(1));"
            ].join('\n');
            const child = spawn(process.execPath,
                ['-e', script, path.resolve(__dirname, '..', '..'), testDataDir, INDEX_CACHE_ROOT]);
            let output = '';
            let errors = '';
            child.stderr.on('data', chunk => { errors += chunk.toString(); });
            const exited = new Promise((resolve, reject) => {
                child.once('error', reject);
                child.once('close', resolve);
            });
            const ready = new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('Child did not load its index')), 15000);
                child.stdout.on('data', chunk => {
                    output += chunk.toString();
                    if (output.includes('READY')) {
                        clearTimeout(timer);
                        resolve();
                    }
                });
                child.once('error', error => {
                    clearTimeout(timer);
                    reject(error);
                });
                child.once('close', code => {
                    clearTimeout(timer);
                    if (!output.includes('READY')) reject(new Error(`Child exited ${code}: ${errors}`));
                });
            });

            try {
                await ready;
                const filePath = path.join(testDataDir, 'stop_times.txt');
                const original = fs.readFileSync(filePath, 'utf8');
                fs.writeFileSync(filePath, original.replace(/08:00:00/g, '08:01:00'));
                gtfsData.loadGTFSData(testDataDir);
                child.stdin.write('check\n');
                expect(await exited).toBe(0);
                expect(output).toContain(`RESULT=${JSON.stringify(expected)}`);
                expect(gtfsData.findStopTimesByTripId('T1')[0].departure_time).toBe('08:01:00');
            } finally {
                child.stdin.end();
                await exited;
            }
        }, 20000);

        test('rebuilds the index when stop times change without changing file size or mtime', () => {
            createValidGTFSFiles(testDataDir);
            gtfsData.loadGTFSData(testDataDir);
            const filePath = path.join(testDataDir, 'stop_times.txt');
            const original = fs.readFileSync(filePath, 'utf8');
            const stats = fs.statSync(filePath);
            fs.writeFileSync(filePath, original.replace(/08:00:00/g, '08:01:00'));
            fs.utimesSync(filePath, stats.atime, stats.mtime);

            gtfsData.loadGTFSData(testDataDir);

            expect(gtfsData.findStopTimesByTripId('T1')[0].departure_time).toBe('08:01:00');
            expect(fs.readdirSync(path.join(INDEX_CACHE_ROOT, 'persistent'))).toHaveLength(1);
        });

        test('does not remove an index created by a newer cache version', () => {
            createValidGTFSFiles(testDataDir);
            gtfsData.loadGTFSData(testDataDir);
            const cacheDirectory = path.join(INDEX_CACHE_ROOT, 'persistent');
            const name = fs.readdirSync(cacheDirectory)[0];
            const futureCache = path.join(cacheDirectory, name.replace('stop-times-v2-', 'stop-times-v3-'));
            fs.linkSync(path.join(cacheDirectory, name), futureCache);

            try {
                gtfsData.loadGTFSData(testDataDir);
                expect(fs.existsSync(futureCache)).toBe(true);
            } finally {
                fs.unlinkSync(futureCache);
            }
        });

        test.each(['ENOSPC', 'SQLITE_FULL'])('uses a matching legacy cache when index creation fails with %s', code => {
            createValidGTFSFiles(testDataDir);
            gtfsData.loadGTFSData(testDataDir);
            const expected = gtfsData.getStopTimes();
            gtfsData.closeStopTimesIndex();
            const cacheDirectory = path.join(INDEX_CACHE_ROOT, 'persistent');
            const current = path.join(cacheDirectory, fs.readdirSync(cacheDirectory)[0]);
            const legacy = current.replace('stop-times-v2-', 'stop-times-v1-');
            const digest = path.basename(current).match(/([a-f0-9]{64})\.sqlite$/)[1];
            const db = new Database(legacy);
            db.exec('CREATE TABLE stop_times (trip_id TEXT NOT NULL, stop_id TEXT NOT NULL, record TEXT NOT NULL);' +
                'CREATE TABLE index_metadata (version INTEGER NOT NULL, digest TEXT NOT NULL, row_count INTEGER NOT NULL);' +
                'CREATE INDEX stop_times_by_stop ON stop_times (stop_id); CREATE INDEX stop_times_by_trip ON stop_times (trip_id)');
            const insert = db.prepare('INSERT INTO stop_times VALUES (?, ?, ?)');
            for (const row of expected) insert.run(row.trip_id, row.stop_id, JSON.stringify(row));
            db.prepare('INSERT INTO index_metadata VALUES (1, ?, ?)').run(digest, expected.length);
            db.close();
            fs.unlinkSync(current);
            const open = fs.openSync;
            const filePath = path.join(testDataDir, 'stop_times.txt');
            let reads = 0;
            const spy = jest.spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => {
                if (file === filePath && flags === 'r' && ++reads === 2) {
                    const error = new Error('disk full');
                    error.code = code;
                    throw error;
                }
                return open(file, flags, mode);
            });
            const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
            try {
                gtfsData.loadGTFSData(testDataDir);
                expect(gtfsData.getStopTimes()).toEqual(expected);
                expect(gtfsData.findStopTimesByStopId('S1')).toEqual(expected.filter(row => row.stop_id === 'S1'));
                expect(gtfsData.findStopTimesByTripId('T1')).toEqual(expected.filter(row => row.trip_id === 'T1'));
                expect(fs.existsSync(legacy)).toBe(true);
                expect(warning).toHaveBeenCalledWith(expect.stringContaining('using legacy index'));
            } finally {
                spy.mockRestore();
                warning.mockRestore();
            }
        });

        test('rebuilds an invalid persistent index instead of reusing it', () => {
            createValidGTFSFiles(testDataDir);
            gtfsData.loadGTFSData(testDataDir);
            const expected = gtfsData.findStopTimesByTripId('T1');
            gtfsData.closeStopTimesIndex();
            const cacheDirectory = path.join(INDEX_CACHE_ROOT, 'persistent');
            const cachePath = path.join(cacheDirectory, fs.readdirSync(cacheDirectory)[0]);
            const database = new Database(cachePath);
            database.exec('DROP INDEX stop_times_by_stop');
            database.close();
            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

            try {
                gtfsData.loadGTFSData(testDataDir);
                expect(gtfsData.findStopTimesByTripId('T1')).toEqual(expected);
                expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('failed validation'));
            } finally {
                warnSpy.mockRestore();
            }
        });

        test('rebuilds a corrupted SQLite cache', () => {
            createValidGTFSFiles(testDataDir);
            gtfsData.loadGTFSData(testDataDir);
            const expected = gtfsData.findStopTimesByTripId('T1');
            gtfsData.closeStopTimesIndex();
            const cacheDirectory = path.join(INDEX_CACHE_ROOT, 'persistent');
            const cachePath = path.join(cacheDirectory, fs.readdirSync(cacheDirectory)[0]);
            fs.writeFileSync(cachePath, 'not a SQLite database');
            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

            try {
                gtfsData.loadGTFSData(testDataDir);
                expect(gtfsData.findStopTimesByTripId('T1')).toEqual(expected);
                expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Failed to reuse GTFS stop-time index'));
            } finally {
                warnSpy.mockRestore();
            }
        });

        test('retains the previous index if the source changes while indexing', () => {
            createValidGTFSFiles(testDataDir);
            gtfsData.loadGTFSData(testDataDir);
            const expected = gtfsData.findStopTimesByTripId('T1');
            const filePath = path.join(testDataDir, 'stop_times.txt');
            const original = fs.readFileSync(filePath, 'utf8');
            fs.writeFileSync(filePath, original.replace(/08:00:00/g, '08:02:00'));
            const open = fs.openSync;
            let sourceReads = 0;
            const openSpy = jest.spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => {
                if (file === filePath && flags === 'r' && ++sourceReads === 2) {
                    fs.writeFileSync(filePath, original.replace(/08:00:00/g, '08:03:00'));
                }
                return open(file, flags, mode);
            });

            try {
                expect(() => gtfsData.loadGTFSData(testDataDir)).toThrow('changed while building its index');
                expect(gtfsData.findStopTimesByTripId('T1')).toEqual(expected);
                expect(fs.readdirSync(path.join(INDEX_CACHE_ROOT, 'persistent'))).toHaveLength(1);
            } finally {
                openSpy.mockRestore();
            }
        });

        test('does not use a cached index if its source changes during validation', () => {
            createValidGTFSFiles(testDataDir);
            gtfsData.loadGTFSData(testDataDir);
            const expected = gtfsData.findStopTimesByTripId('T1');
            const filePath = path.join(testDataDir, 'stop_times.txt');
            const original = fs.readFileSync(filePath, 'utf8');
            const link = fs.linkSync;
            const cacheDirectory = path.join(INDEX_CACHE_ROOT, 'persistent');
            const linkSpy = jest.spyOn(fs, 'linkSync').mockImplementation((source, target) => {
                const result = link(source, target);
                if (path.dirname(source) === cacheDirectory) {
                    fs.writeFileSync(filePath, original.replace(/08:00:00/g, '08:02:00'));
                }
                return result;
            });

            try {
                expect(() => gtfsData.loadGTFSData(testDataDir)).toThrow('changed while loading its cached index');
                expect(gtfsData.findStopTimesByTripId('T1')).toEqual(expected);
            } finally {
                linkSpy.mockRestore();
            }
        });

        test('keeps the existing cache and loads normally when hard links are unavailable', () => {
            createValidGTFSFiles(testDataDir);
            gtfsData.loadGTFSData(testDataDir);
            const expected = gtfsData.findStopTimesByTripId('T1');
            const cacheDirectory = path.join(INDEX_CACHE_ROOT, 'persistent');
            const cachePath = path.join(cacheDirectory, fs.readdirSync(cacheDirectory)[0]);
            const linkSpy = jest.spyOn(fs, 'linkSync').mockImplementation(() => {
                const error = new Error('hard links unavailable');
                error.code = 'ENOTSUP';
                throw error;
            });
            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

            try {
                gtfsData.loadGTFSData(testDataDir);
                expect(gtfsData.findStopTimesByTripId('T1')).toEqual(expected);
                expect(fs.existsSync(cachePath)).toBe(true);
                expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('hard links unavailable'));
            } finally {
                linkSpy.mockRestore();
                warnSpy.mockRestore();
            }
        });

        test('should preserve existing data and indexes when a replacement feed is invalid', () => {
            createValidGTFSFiles(testDataDir);
            gtfsData.loadGTFSData(testDataDir);
            const previousRoutes = gtfsData.getRoutes();
            const previousRoute = gtfsData.findRouteById('R1');
            const previousStopTimes = gtfsData.findStopTimesByTripId('T1');

            fs.writeFileSync(path.join(testDataDir, 'routes.txt'),
                'route_id,route_short_name,route_long_name,route_type');

            expect(() => gtfsData.loadGTFSData(testDataDir)).toThrow(/routes\.txt/);
            expect(gtfsData.getRoutes()).toBe(previousRoutes);
            expect(gtfsData.findRouteById('R1')).toBe(previousRoute);
            expect(gtfsData.findStopTimesByTripId('T1')).toEqual(previousStopTimes);
        });

        test('preserves the previous stop-time index when indexing replacement data fails', () => {
            createValidGTFSFiles(testDataDir);
            gtfsData.loadGTFSData(testDataDir);
            const previousStopTimes = gtfsData.findStopTimesByTripId('T1');
            const previousCounts = gtfsData.getRecordCounts();
            fs.writeFileSync(path.join(testDataDir, 'stop_times.txt'),
                'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT2,09:00:00,09:00:00,,1\n');

            expect(() => gtfsData.loadGTFSData(testDataDir)).toThrow(/stop_times\.txt/);
            expect(gtfsData.findStopTimesByTripId('T1')).toEqual(previousStopTimes);
            expect(gtfsData.findStopTimesByTripId('T2')).toEqual([]);
            expect(gtfsData.getRecordCounts()).toEqual(previousCounts);
        });

        test('removes SQLite sidecars after an indexing failure', () => {
            createValidGTFSFiles(testDataDir);
            fs.writeFileSync(path.join(testDataDir, 'stop_times.txt'),
                'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT2,09:00:00,09:00:00,,1\n');
            const unlink = fs.unlinkSync;
            let cacheDirectory;
            const unlinkSpy = jest.spyOn(fs, 'unlinkSync').mockImplementation(filePath => {
                if (path.basename(filePath) === 'stop-times.sqlite') {
                    cacheDirectory = path.dirname(filePath);
                    fs.writeFileSync(`${filePath}-journal`, 'leftover journal');
                }
                return unlink(filePath);
            });

            try {
                expect(() => gtfsData.loadGTFSData(testDataDir)).toThrow(/missing required field stop_id/);
                expect(cacheDirectory).toBeDefined();
                expect(fs.existsSync(cacheDirectory)).toBe(false);
            } finally {
                unlinkSpy.mockRestore();
            }
        });

        test('reports the original indexing error when cache cleanup also fails', () => {
            createValidGTFSFiles(testDataDir);
            fs.writeFileSync(path.join(testDataDir, 'stop_times.txt'),
                'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT2,09:00:00,09:00:00,,1\n');
            const rmdir = fs.rmdirSync;
            let cacheDirectory;
            const rmdirSpy = jest.spyOn(fs, 'rmdirSync').mockImplementation(directory => {
                if (path.basename(directory).startsWith(`gtfs-index-${process.pid}-`)) {
                    cacheDirectory = directory;
                    throw new Error('injected cleanup failure');
                }
                return rmdir(directory);
            });
            const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

            try {
                expect(() => gtfsData.loadGTFSData(testDataDir)).toThrow(/missing required field stop_id/);
                expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('injected cleanup failure'));
            } finally {
                rmdirSpy.mockRestore();
                errorSpy.mockRestore();
                if (cacheDirectory) rmdir(cacheDirectory);
            }
        });

        test('should index every stop that shares a stop code', () => {
            createValidGTFSFiles(testDataDir);
            writeCSV(path.join(testDataDir, 'stops.txt'), [
                { stop_id: 'S1', stop_name: 'Stop 1', stop_lat: '53.0', stop_lon: '-6.0', stop_code: '3922' },
                { stop_id: 'S2', stop_name: 'Stop 2', stop_lat: '53.1', stop_lon: '-6.1', stop_code: '3922' }
            ], ['stop_id', 'stop_name', 'stop_lat', 'stop_lon', 'stop_code']);
            gtfsData.loadGTFSData(testDataDir);

            expect(gtfsData.findStopsByCode('3922').map(stop => stop.stop_id))
                .toEqual(['S1', 'S2']);
            expect(gtfsData.findStopByCode('3922').stop_id).toBe('S1');
        });

        test('should apply weekly calendars and date exceptions when finding active services', () => {
            createValidGTFSFiles(testDataDir);
            writeCSV(path.join(testDataDir, 'calendar.txt'), [{
                service_id: 'WEEKDAY',
                monday: '1',
                tuesday: '1',
                wednesday: '1',
                thursday: '1',
                friday: '1',
                saturday: '0',
                sunday: '0',
                start_date: '20260101',
                end_date: '20261231'
            }], [
                'service_id', 'monday', 'tuesday', 'wednesday', 'thursday',
                'friday', 'saturday', 'sunday', 'start_date', 'end_date'
            ]);
            writeCSV(path.join(testDataDir, 'calendar_dates.txt'), [
                { service_id: 'WEEKDAY', date: '20260701', exception_type: '2' },
                { service_id: 'SPECIAL', date: '20260701', exception_type: '1' }
            ], ['service_id', 'date', 'exception_type']);
            gtfsData.loadGTFSData(testDataDir);

            const activeServices = gtfsData.getActiveServiceIds(new Date('2026-07-01T12:00:00.000Z'));
            expect(activeServices.has('WEEKDAY')).toBe(false);
            expect(activeServices.has('SPECIAL')).toBe(true);
            expect(gtfsData.getActiveServiceIds(new Date('2026-07-02T12:00:00.000Z'))
                .has('WEEKDAY')).toBe(true);
        });

        test('should report service calendars unavailable when optional files are absent', () => {
            createValidGTFSFiles(testDataDir);
            gtfsData.loadGTFSData(testDataDir);

            expect(gtfsData.getActiveServiceIds(new Date('2026-07-01T12:00:00.000Z')))
                .toBeNull();
        });

        test('should load large stop_times without reading the whole file into one string', () => {
            createValidGTFSFiles(testDataDir);
            const stopTimeRow = 'T1,08:00:00,08:00:00,S1,1';
            fs.writeFileSync(
                path.join(testDataDir, 'stop_times.txt'),
                `trip_id,arrival_time,departure_time,stop_id,stop_sequence\n${
                    new Array(40000).fill(stopTimeRow).join('\n')
                }\n`
            );
            const readFileSpy = jest.spyOn(fs, 'readFileSync').mockImplementation(() => {
                throw new Error('GTFS loading should stream file contents');
            });

            try {
                gtfsData.loadGTFSData(testDataDir);
                expect(gtfsData.getRecordCounts().stop_times).toBe(40000);
                expect(gtfsData.findStopTimesByStopId('S1')).toHaveLength(40000);
            } finally {
                readFileSpy.mockRestore();
            }
        });
        
        test('should load correct number of records from each file', () => {
            // Create test files with known counts
            const testData = {
                routes: [
                    { route_id: 'R1', agency_id: 'A1', route_short_name: '1', route_long_name: 'Route 1', route_type: '3' },
                    { route_id: 'R2', agency_id: 'A1', route_short_name: '2', route_long_name: 'Route 2', route_type: '3' }
                ],
                stops: [
                    { stop_id: 'S1', stop_name: 'Stop 1', stop_lat: '53.3498', stop_lon: '-6.2603' },
                    { stop_id: 'S2', stop_name: 'Stop 2', stop_lat: '53.3500', stop_lon: '-6.2600' },
                    { stop_id: 'S3', stop_name: 'Stop 3', stop_lat: '53.3502', stop_lon: '-6.2598' }
                ],
                stop_times: [
                    { trip_id: 'T1', arrival_time: '08:00:00', departure_time: '08:00:00', stop_id: 'S1', stop_sequence: '1' },
                    { trip_id: 'T1', arrival_time: '08:05:00', departure_time: '08:05:00', stop_id: 'S2', stop_sequence: '2' }
                ],
                trips: [
                    { route_id: 'R1', service_id: 'SV1', trip_id: 'T1', trip_headsign: 'City Center' }
                ]
            };
            
            writeGTFSFiles(testDataDir, testData);
            gtfsData.loadGTFSData(testDataDir);
            
            expect(gtfsData.getRoutes().length).toBe(2);
            expect(gtfsData.getStops().length).toBe(3);
            expect(gtfsData.getStopTimes().length).toBe(2);
            expect(gtfsData.getTrips().length).toBe(1);
        });
        
        test('should parse CSV data correctly into objects', () => {
            const testData = {
                routes: [
                    { route_id: 'TEST_R1', agency_id: 'TEST_A1', route_short_name: '99', route_long_name: 'Test, "Route"', route_type: '3' }
                ],
                stops: [
                    { stop_id: 'TEST_S1', stop_name: 'Test Stop', stop_lat: '53.3498', stop_lon: '-6.2603' }
                ],
                stop_times: [
                    { trip_id: 'TEST_T1', arrival_time: '12:30:00', departure_time: '12:30:00', stop_id: 'TEST_S1', stop_sequence: '1' }
                ],
                trips: [
                    { route_id: 'TEST_R1', service_id: 'TEST_SV1', trip_id: 'TEST_T1', trip_headsign: 'Test Destination' }
                ]
            };
            
            writeGTFSFiles(testDataDir, testData);
            gtfsData.loadGTFSData(testDataDir);
            
            const routes = gtfsData.getRoutes();
            expect(routes[0].route_id).toBe('TEST_R1');
            expect(routes[0].route_short_name).toBe('99');
            expect(routes[0].route_long_name).toBe('Test, "Route"');
            
            const stops = gtfsData.getStops();
            expect(stops[0].stop_id).toBe('TEST_S1');
            expect(stops[0].stop_name).toBe('Test Stop');
            
            const stopTimes = gtfsData.getStopTimes();
            expect(stopTimes[0].trip_id).toBe('TEST_T1');
            expect(stopTimes[0].arrival_time).toBe('12:30:00');
            
            const trips = gtfsData.getTrips();
            expect(trips[0].trip_id).toBe('TEST_T1');
            expect(trips[0].trip_headsign).toBe('Test Destination');
        });
    });
    
    describe('Error handling for missing files', () => {
        test('should throw error when routes.txt is missing', () => {
            // Create only some files
            writeCSV(path.join(testDataDir, 'stops.txt'), 
                [{ stop_id: 'S1', stop_name: 'Stop 1', stop_lat: '53.3498', stop_lon: '-6.2603' }],
                ['stop_id', 'stop_name', 'stop_lat', 'stop_lon']);
            writeCSV(path.join(testDataDir, 'stop_times.txt'),
                [{ trip_id: 'T1', arrival_time: '08:00:00', departure_time: '08:00:00', stop_id: 'S1', stop_sequence: '1' }],
                ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence']);
            writeCSV(path.join(testDataDir, 'trips.txt'),
                [{ route_id: 'R1', service_id: 'SV1', trip_id: 'T1', trip_headsign: 'City' }],
                ['route_id', 'service_id', 'trip_id', 'trip_headsign']);
            
            expect(() => gtfsData.loadGTFSData(testDataDir)).toThrow(/routes\.txt/);
        });
        
        test('should throw error when stops.txt is missing', () => {
            writeCSV(path.join(testDataDir, 'routes.txt'),
                [{ route_id: 'R1', agency_id: 'A1', route_short_name: '1', route_long_name: 'Route 1', route_type: '3' }],
                ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type']);
            writeCSV(path.join(testDataDir, 'stop_times.txt'),
                [{ trip_id: 'T1', arrival_time: '08:00:00', departure_time: '08:00:00', stop_id: 'S1', stop_sequence: '1' }],
                ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence']);
            writeCSV(path.join(testDataDir, 'trips.txt'),
                [{ route_id: 'R1', service_id: 'SV1', trip_id: 'T1', trip_headsign: 'City' }],
                ['route_id', 'service_id', 'trip_id', 'trip_headsign']);
            
            expect(() => gtfsData.loadGTFSData(testDataDir)).toThrow(/stops\.txt/);
        });
        
        test('should throw error when stop_times.txt is missing', () => {
            writeCSV(path.join(testDataDir, 'routes.txt'),
                [{ route_id: 'R1', agency_id: 'A1', route_short_name: '1', route_long_name: 'Route 1', route_type: '3' }],
                ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type']);
            writeCSV(path.join(testDataDir, 'stops.txt'),
                [{ stop_id: 'S1', stop_name: 'Stop 1', stop_lat: '53.3498', stop_lon: '-6.2603' }],
                ['stop_id', 'stop_name', 'stop_lat', 'stop_lon']);
            writeCSV(path.join(testDataDir, 'trips.txt'),
                [{ route_id: 'R1', service_id: 'SV1', trip_id: 'T1', trip_headsign: 'City' }],
                ['route_id', 'service_id', 'trip_id', 'trip_headsign']);
            
            expect(() => gtfsData.loadGTFSData(testDataDir)).toThrow(/stop_times\.txt/);
        });
        
        test('should throw error when trips.txt is missing', () => {
            writeCSV(path.join(testDataDir, 'routes.txt'),
                [{ route_id: 'R1', agency_id: 'A1', route_short_name: '1', route_long_name: 'Route 1', route_type: '3' }],
                ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type']);
            writeCSV(path.join(testDataDir, 'stops.txt'),
                [{ stop_id: 'S1', stop_name: 'Stop 1', stop_lat: '53.3498', stop_lon: '-6.2603' }],
                ['stop_id', 'stop_name', 'stop_lat', 'stop_lon']);
            writeCSV(path.join(testDataDir, 'stop_times.txt'),
                [{ trip_id: 'T1', arrival_time: '08:00:00', departure_time: '08:00:00', stop_id: 'S1', stop_sequence: '1' }],
                ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence']);
            
            expect(() => gtfsData.loadGTFSData(testDataDir)).toThrow(/trips\.txt/);
        });
        
        test('should throw error when directory does not exist', () => {
            const nonExistentDir = path.join(__dirname, 'non-existent-directory');
            
            expect(() => gtfsData.loadGTFSData(nonExistentDir)).toThrow();
        });
    });
    
    describe('Error handling for invalid files', () => {
        test('should handle malformed CSV gracefully', () => {
            // Create valid files except routes.txt
            writeCSV(path.join(testDataDir, 'stops.txt'),
                [{ stop_id: 'S1', stop_name: 'Stop 1', stop_lat: '53.3498', stop_lon: '-6.2603' }],
                ['stop_id', 'stop_name', 'stop_lat', 'stop_lon']);
            writeCSV(path.join(testDataDir, 'stop_times.txt'),
                [{ trip_id: 'T1', arrival_time: '08:00:00', departure_time: '08:00:00', stop_id: 'S1', stop_sequence: '1' }],
                ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence']);
            writeCSV(path.join(testDataDir, 'trips.txt'),
                [{ route_id: 'R1', service_id: 'SV1', trip_id: 'T1', trip_headsign: 'City' }],
                ['route_id', 'service_id', 'trip_id', 'trip_headsign']);
            
            // Write malformed CSV to routes.txt (CSV parser is lenient and will parse this)
            fs.writeFileSync(path.join(testDataDir, 'routes.txt'), 'This is not valid CSV content\nwith random text');
            
            expect(() => gtfsData.loadGTFSData(testDataDir)).toThrow();
        });
        
        test('should handle CSV with only headers', () => {
            writeCSV(path.join(testDataDir, 'routes.txt'),
                [{ route_id: 'R1', agency_id: 'A1', route_short_name: '1', route_long_name: 'Route 1', route_type: '3' }],
                ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type']);
            writeCSV(path.join(testDataDir, 'stop_times.txt'),
                [{ trip_id: 'T1', arrival_time: '08:00:00', departure_time: '08:00:00', stop_id: 'S1', stop_sequence: '1' }],
                ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence']);
            writeCSV(path.join(testDataDir, 'trips.txt'),
                [{ route_id: 'R1', service_id: 'SV1', trip_id: 'T1', trip_headsign: 'City' }],
                ['route_id', 'service_id', 'trip_id', 'trip_headsign']);
            
            // Write only headers (no data rows)
            fs.writeFileSync(path.join(testDataDir, 'stops.txt'), 'stop_id,stop_name,stop_lat,stop_lon');
            
            expect(() => gtfsData.loadGTFSData(testDataDir)).toThrow();
        });
        
        test('should throw error when file is empty', () => {
            writeCSV(path.join(testDataDir, 'routes.txt'),
                [{ route_id: 'R1', agency_id: 'A1', route_short_name: '1', route_long_name: 'Route 1', route_type: '3' }],
                ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type']);
            writeCSV(path.join(testDataDir, 'stops.txt'),
                [{ stop_id: 'S1', stop_name: 'Stop 1', stop_lat: '53.3498', stop_lon: '-6.2603' }],
                ['stop_id', 'stop_name', 'stop_lat', 'stop_lon']);
            writeCSV(path.join(testDataDir, 'trips.txt'),
                [{ route_id: 'R1', service_id: 'SV1', trip_id: 'T1', trip_headsign: 'City' }],
                ['route_id', 'service_id', 'trip_id', 'trip_headsign']);
            
            // Create empty file
            fs.writeFileSync(path.join(testDataDir, 'stop_times.txt'), '');
            
            expect(() => gtfsData.loadGTFSData(testDataDir)).toThrow(/stop_times\.txt/);
        });
    });
    
    describe('Accessor functions return correct data', () => {
        beforeEach(() => {
            // Load test data before each accessor test
            const testData = {
                routes: [
                    { route_id: 'R1', agency_id: 'A1', route_short_name: '1', route_long_name: 'Route 1', route_type: '3' },
                    { route_id: 'R2', agency_id: 'A1', route_short_name: '2', route_long_name: 'Route 2', route_type: '3' }
                ],
                stops: [
                    { stop_id: 'S1', stop_name: 'Stop 1', stop_lat: '53.3498', stop_lon: '-6.2603' },
                    { stop_id: 'S2', stop_name: 'Stop 2', stop_lat: '53.3500', stop_lon: '-6.2600' }
                ],
                stop_times: [
                    { trip_id: 'T1', arrival_time: '08:00:00', departure_time: '08:00:00', stop_id: 'S1', stop_sequence: '1' },
                    { trip_id: 'T1', arrival_time: '08:05:00', departure_time: '08:05:00', stop_id: 'S2', stop_sequence: '2' },
                    { trip_id: 'T2', arrival_time: '09:00:00', departure_time: '09:00:00', stop_id: 'S1', stop_sequence: '1' }
                ],
                trips: [
                    { route_id: 'R1', service_id: 'SV1', trip_id: 'T1', trip_headsign: 'City Center' },
                    { route_id: 'R2', service_id: 'SV1', trip_id: 'T2', trip_headsign: 'Airport' }
                ]
            };
            
            writeGTFSFiles(testDataDir, testData);
            gtfsData.loadGTFSData(testDataDir);
        });
        
        test('getRoutes() should return array of route objects', () => {
            const routes = gtfsData.getRoutes();
            
            expect(Array.isArray(routes)).toBe(true);
            expect(routes.length).toBe(2);
            expect(routes[0]).toHaveProperty('route_id');
            expect(routes[0]).toHaveProperty('route_short_name');
            expect(routes[0].route_id).toBe('R1');
        });
        
        test('getStops() should return array of stop objects', () => {
            const stops = gtfsData.getStops();
            
            expect(Array.isArray(stops)).toBe(true);
            expect(stops.length).toBe(2);
            expect(stops[0]).toHaveProperty('stop_id');
            expect(stops[0]).toHaveProperty('stop_name');
            expect(stops[0].stop_id).toBe('S1');
        });
        
        test('getStopTimes() should return array of stop time objects', () => {
            const stopTimes = gtfsData.getStopTimes();
            
            expect(Array.isArray(stopTimes)).toBe(true);
            expect(stopTimes.length).toBe(3);
            expect(stopTimes[0]).toHaveProperty('trip_id');
            expect(stopTimes[0]).toHaveProperty('arrival_time');
            expect(stopTimes[0].trip_id).toBe('T1');
        });
        
        test('getTrips() should return array of trip objects', () => {
            const trips = gtfsData.getTrips();
            
            expect(Array.isArray(trips)).toBe(true);
            expect(trips.length).toBe(2);
            expect(trips[0]).toHaveProperty('trip_id');
            expect(trips[0]).toHaveProperty('trip_headsign');
            expect(trips[0].trip_id).toBe('T1');
        });
        
        test('accessor functions should return same data after multiple calls', () => {
            const routes1 = gtfsData.getRoutes();
            const routes2 = gtfsData.getRoutes();
            
            expect(routes1).toBe(routes2); // Should return same reference
            expect(routes1.length).toBe(routes2.length);
        });
        
        test('data should persist across multiple accessor calls', () => {
            const routes = gtfsData.getRoutes();
            const stops = gtfsData.getStops();
            const stopTimes = gtfsData.getStopTimes();
            const trips = gtfsData.getTrips();
            
            // All should have data
            expect(routes.length).toBeGreaterThan(0);
            expect(stops.length).toBeGreaterThan(0);
            expect(stopTimes.length).toBeGreaterThan(0);
            expect(trips.length).toBeGreaterThan(0);
            
            // Call again and verify same data
            expect(gtfsData.getRoutes().length).toBe(routes.length);
            expect(gtfsData.getStops().length).toBe(stops.length);
            expect(gtfsData.getStopTimes().length).toBe(stopTimes.length);
            expect(gtfsData.getTrips().length).toBe(trips.length);
        });
    });
});

// Helper functions

function createValidGTFSFiles(directory) {
    const testData = {
        routes: [
            { route_id: 'R1', agency_id: 'A1', route_short_name: '1', route_long_name: 'Route 1', route_type: '3' }
        ],
        stops: [
            { stop_id: 'S1', stop_name: 'Stop 1', stop_lat: '53.3498', stop_lon: '-6.2603' }
        ],
        stop_times: [
            { trip_id: 'T1', arrival_time: '08:00:00', departure_time: '08:00:00', stop_id: 'S1', stop_sequence: '1' }
        ],
        trips: [
            { route_id: 'R1', service_id: 'SV1', trip_id: 'T1', trip_headsign: 'City Center' }
        ]
    };
    
    writeGTFSFiles(directory, testData);
}

function writeGTFSFiles(directory, data) {
    writeCSV(path.join(directory, 'routes.txt'), data.routes,
        ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type']);
    writeCSV(path.join(directory, 'stops.txt'), data.stops,
        ['stop_id', 'stop_name', 'stop_lat', 'stop_lon']);
    writeCSV(path.join(directory, 'stop_times.txt'), data.stop_times,
        ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence']);
    writeCSV(path.join(directory, 'trips.txt'), data.trips,
        ['route_id', 'service_id', 'trip_id', 'trip_headsign']);
}

function writeCSV(filePath, data, headers) {
    const lines = [headers.join(',')];
    
    for (const row of data) {
        const values = headers.map(header => {
            const value = row[header] || '';
            // Escape commas and quotes in CSV
            if (value.includes(',') || value.includes('"')) {
                return `"${value.replace(/"/g, '""')}"`;
            }
            return value;
        });
        lines.push(values.join(','));
    }
    
    fs.writeFileSync(filePath, lines.join('\n'));
}
