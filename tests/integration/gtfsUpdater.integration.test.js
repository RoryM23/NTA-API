/**
 * Integration Tests for GTFS Updater
 * 
 * Tests complete end-to-end update workflow, concurrent access, and error recovery
 * Requirements: All
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const AdmZip = require('adm-zip');
jest.mock('../../storageManager', () => ({
    ...jest.requireActual('../../storageManager'),
    INDEX_CACHE_ROOT: require('../helpers/indexCache').createIndexRoot(),
    prepareStorage: jest.fn().mockResolvedValue(),
    checkSpace: jest.fn().mockResolvedValue()
}));
const { performUpdate } = require('../../gtfsUpdater');
const gtfsData = require('../../gtfsData');
const storageManager = require('../../storageManager');
const { cleanupIndexRoot } = require('../helpers/indexCache');

afterAll(() => cleanupIndexRoot(gtfsData, storageManager.INDEX_CACHE_ROOT));

describe('GTFS Updater - Integration Tests', () => {
    const testTempDir = path.join(__dirname, '..', '..', 'temp', 'integration-test');
    const testGtfsDir = path.join(testTempDir, 'gtfs');
    const testBackupDir = path.join(testTempDir, 'backup');
    const testDownloadDir = path.join(testTempDir, 'downloads');
    
    let mockServer;
    let mockServerPort;
    
    // Helper function to create valid GTFS file content
    const createValidGTFSFile = (fileName, version = 'v1') => {
        const headers = {
            'routes.txt': 'route_id,route_short_name,route_long_name,route_type',
            'stops.txt': 'stop_id,stop_name,stop_lat,stop_lon,stop_code',
            'stop_times.txt': 'trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type',
            'trips.txt': 'route_id,service_id,trip_id,trip_headsign'
        };
        
        const dataRows = {
            'v1': {
                'routes.txt': '1,R1,Route One,3\n2,R2,Route Two,3',
                'stops.txt': '100,Stop A,53.3498,-6.2603,SA\n101,Stop B,53.3500,-6.2600,SB',
                'stop_times.txt': '1000,08:00:00,08:00:00,100,1,0\n1000,08:05:00,08:05:00,101,2,0',
                'trips.txt': '1,S1,1000,Destination A\n2,S1,1001,Destination B'
            },
            'v2': {
                'routes.txt': '1,R1,Route One Updated,3\n2,R2,Route Two Updated,3\n3,R3,Route Three,3',
                'stops.txt': '100,Stop A Updated,53.3498,-6.2603,SA\n101,Stop B Updated,53.3500,-6.2600,SB\n102,Stop C,53.3502,-6.2598,SC',
                'stop_times.txt': '1000,08:00:00,08:00:00,100,1,0\n1000,08:05:00,08:05:00,101,2,0\n1001,09:00:00,09:00:00,102,1,0',
                'trips.txt': '1,S1,1000,Destination A\n2,S1,1001,Destination B\n3,S1,1002,Destination C'
            }
        };
        
        return `${headers[fileName]}\n${dataRows[version][fileName]}\n`;
    };
    
    // Helper function to create a valid GTFS zip file
    const createValidGTFSZip = (version = 'v1') => {
        const zip = new AdmZip();
        zip.addFile('routes.txt', Buffer.from(createValidGTFSFile('routes.txt', version)));
        zip.addFile('stops.txt', Buffer.from(createValidGTFSFile('stops.txt', version)));
        zip.addFile('stop_times.txt', Buffer.from(createValidGTFSFile('stop_times.txt', version)));
        zip.addFile('trips.txt', Buffer.from(createValidGTFSFile('trips.txt', version)));
        return zip.toBuffer();
    };
    
    // Helper function to start mock HTTP server
    const startMockServer = (responseHandler) => {
        return new Promise((resolve) => {
            const app = express();
            
            app.get('/gtfs.zip', responseHandler);
            
            const server = http.createServer(app);
            server.listen(0, () => {
                const port = server.address().port;
                resolve({ server, port });
            });
        });
    };
    
    beforeEach(async () => {
        // Create test directories
        [testTempDir, testGtfsDir, testBackupDir, testDownloadDir].forEach(dir => {
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }
        });
        
        // Create initial GTFS files (v1)
        fs.writeFileSync(path.join(testGtfsDir, 'routes.txt'), createValidGTFSFile('routes.txt', 'v1'));
        fs.writeFileSync(path.join(testGtfsDir, 'stops.txt'), createValidGTFSFile('stops.txt', 'v1'));
        fs.writeFileSync(path.join(testGtfsDir, 'stop_times.txt'), createValidGTFSFile('stop_times.txt', 'v1'));
        fs.writeFileSync(path.join(testGtfsDir, 'trips.txt'), createValidGTFSFile('trips.txt', 'v1'));
        
        // Load initial data
        gtfsData.loadGTFSData(testGtfsDir);
    });
    
    afterEach(async () => {
        // Stop mock server if running
        if (mockServer) {
            await new Promise((resolve) => {
                mockServer.close(resolve);
            });
            mockServer = null;
        }
        
        // Clean up test directory
        if (fs.existsSync(testTempDir)) {
            fs.rmSync(testTempDir, { recursive: true, force: true });
        }
    });
    
    describe('End-to-end update test', () => {
        test.each([false, true])('preserves pre-existing files and retains backup if rollback fails: %s', async failRollback => {
            const existingBackup = path.join(testBackupDir, 'keep.txt');
            const existingDownload = path.join(testDownloadDir, 'keep.txt');
            fs.writeFileSync(existingBackup, 'backup');
            fs.writeFileSync(existingDownload, 'download');
            const { server, port } = await startMockServer((req, res) => res.send(createValidGTFSZip('v2')));
            mockServer = server;
            const load = gtfsData.loadGTFSData;
            const loadSpy = jest.spyOn(gtfsData, 'loadGTFSData')
                .mockImplementationOnce(() => { throw new Error('simulated reload failure'); })
                .mockImplementation(load);
            const rename = fs.renameSync;
            const renameSpy = jest.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
                if (failRollback && path.basename(source).startsWith('.restore-')) {
                    const error = new Error('simulated rollback failure');
                    error.code = 'EACCES';
                    throw error;
                }
                return rename(source, target);
            });
            try {
                const result = await performUpdate({
                    enabled: true, url: `http://localhost:${port}/gtfs.zip`,
                    schedule_interval_hours: 24, retry_attempts: 0, retry_delay_seconds: 1,
                    gtfs_directory: testGtfsDir, temp_directory: testTempDir, backup_directory: testBackupDir
                });
                expect(result.status).toBe('failed');
                expect(result.error.phase).toBe('reload');
                expect(fs.readFileSync(existingBackup, 'utf8')).toBe('backup');
                expect(fs.readFileSync(existingDownload, 'utf8')).toBe('download');
                const backups = fs.readdirSync(testBackupDir).filter(name => name.startsWith('update-'));
                if (failRollback) {
                    expect(backups).toHaveLength(1);
                    expect(fs.readFileSync(path.join(testBackupDir, backups[0], 'routes.txt'), 'utf8'))
                        .toBe(createValidGTFSFile('routes.txt', 'v1'));
                } else {
                    expect(backups).toHaveLength(0);
                    expect(fs.readFileSync(path.join(testGtfsDir, 'routes.txt'), 'utf8'))
                        .toBe(createValidGTFSFile('routes.txt', 'v1'));
                }
            } finally {
                renameSpy.mockRestore();
                loadSpy.mockRestore();
            }
        }, 15000);

        test('retains the downloaded feed when indexing fails with no backup', async () => {
            for (const fileName of ['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt']) {
                fs.unlinkSync(path.join(testGtfsDir, fileName));
            }
            const zip = new AdmZip(createValidGTFSZip('v2'));
            zip.addFile('calendar.txt', Buffer.from(
                'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n' +
                'S1,1,1,1,1,1,1,1,20260101,20261231\n'
            ));
            zip.addFile('calendar_dates.txt', Buffer.from(
                'service_id,date,exception_type\nS1,20261225,2\n'
            ));
            const { server, port } = await startMockServer((req, res) => res.send(zip.toBuffer()));
            mockServer = server;
            const loadSpy = jest.spyOn(gtfsData, 'loadGTFSData').mockImplementation(() => {
                throw new Error('simulated index failure');
            });

            try {
                const result = await performUpdate({
                    enabled: true,
                    url: `http://localhost:${port}/gtfs.zip`,
                    schedule_interval_hours: 24,
                    retry_attempts: 0,
                    retry_delay_seconds: 1,
                    gtfs_directory: testGtfsDir,
                    temp_directory: testTempDir,
                    backup_directory: testBackupDir
                });
                expect(result.status).toBe('failed');
                expect(result.error).toEqual(expect.objectContaining({
                    phase: 'reload',
                    retainedDownloadedFiles: true,
                    message: expect.stringContaining('simulated index failure')
                }));
                expect(loadSpy).toHaveBeenCalledTimes(1);
                for (const fileName of [
                    'routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt',
                    'calendar.txt', 'calendar_dates.txt'
                ]) {
                    expect(fs.existsSync(path.join(testGtfsDir, fileName))).toBe(true);
                }
            } finally {
                loadSpy.mockRestore();
            }
        }, 15000);

        test('should complete full update cycle successfully', async () => {
            // Start mock server with valid GTFS zip (v2)
            const { server, port } = await startMockServer((req, res) => {
                res.setHeader('Content-Type', 'application/zip');
                res.send(createValidGTFSZip('v2'));
            });
            mockServer = server;
            mockServerPort = port;
            
            // Get initial data counts
            const initialRoutes = gtfsData.getRoutes();
            const initialStops = gtfsData.getStops();
            
            expect(initialRoutes).toHaveLength(2);
            expect(initialStops).toHaveLength(2);
            
            // Perform update
            const config = {
                enabled: true,
                url: `http://localhost:${mockServerPort}/gtfs.zip`,
                schedule_interval_hours: 24,
                retry_attempts: 0,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            const result = await performUpdate(config);
            
            // Verify update status
            expect(storageManager.prepareStorage).toHaveBeenCalledWith(config, 'update');
            expect(storageManager.checkSpace).toHaveBeenCalledWith(config, 'startup');
            expect(result.status).toBe('success');
            expect(result.filesUpdated).toEqual(['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt']);
            expect(result.recordCounts).toBeDefined();
            expect(result.recordCounts.routes).toBe(3);
            expect(result.recordCounts.stops).toBe(3);
            expect(result.recordCounts.trips).toBe(3);
            
            // Verify data was reloaded
            const updatedRoutes = gtfsData.getRoutes();
            const updatedStops = gtfsData.getStops();
            const updatedTrips = gtfsData.getTrips();
            
            expect(updatedRoutes).toHaveLength(3);
            expect(updatedStops).toHaveLength(3);
            expect(updatedTrips).toHaveLength(3);

            gtfsData.closeStopTimesIndex();
            const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
            try {
                gtfsData.loadGTFSData(testGtfsDir);
                expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Reused cached GTFS stop-time index'));
                expect(gtfsData.getRecordCounts().stop_times).toBe(3);
            } finally {
                logSpy.mockRestore();
            }

            // Verify file contents were updated
            const routesContent = fs.readFileSync(path.join(testGtfsDir, 'routes.txt'), 'utf8');
            expect(routesContent).toContain('Route One Updated');
            expect(routesContent).toContain('Route Three');
            
            const stopsContent = fs.readFileSync(path.join(testGtfsDir, 'stops.txt'), 'utf8');
            expect(stopsContent).toContain('Stop A Updated');
            expect(stopsContent).toContain('Stop C');
            
            // Verify temporary files were cleaned up
            const extractedDir = path.join(testTempDir, 'extracted');
            expect(fs.existsSync(extractedDir)).toBe(false);
            
            // Verify backup was cleaned up
            const backupFiles = fs.existsSync(testBackupDir) ? fs.readdirSync(testBackupDir) : [];
            expect(backupFiles).toHaveLength(0);
        }, 15000);
        
        test('should handle download failure gracefully', async () => {
            // Start mock server that returns error
            const { server, port } = await startMockServer((req, res) => {
                res.status(500).send('Server Error');
            });
            mockServer = server;
            mockServerPort = port;
            
            // Get initial data
            const initialRoutes = gtfsData.getRoutes();
            const initialStops = gtfsData.getStops();
            
            // Perform update
            const config = {
                enabled: true,
                url: `http://localhost:${mockServerPort}/gtfs.zip`,
                schedule_interval_hours: 24,
                retry_attempts: 0,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            const result = await performUpdate(config);
            
            // Verify update failed
            expect(result.status).toBe('failed');
            expect(result.error).toBeDefined();
            expect(result.error.phase).toBe('download');
            
            // Verify existing data was preserved
            const currentRoutes = gtfsData.getRoutes();
            const currentStops = gtfsData.getStops();
            
            expect(currentRoutes).toEqual(initialRoutes);
            expect(currentStops).toEqual(initialStops);
            
            // Verify files were not modified
            const routesContent = fs.readFileSync(path.join(testGtfsDir, 'routes.txt'), 'utf8');
            expect(routesContent).toContain('Route One');
            expect(routesContent).not.toContain('Route One Updated');
        }, 10000);
        
        test('should handle invalid zip file gracefully', async () => {
            // Start mock server that returns invalid zip
            const { server, port } = await startMockServer((req, res) => {
                res.setHeader('Content-Type', 'application/zip');
                res.send(Buffer.from('This is not a valid zip file'));
            });
            mockServer = server;
            mockServerPort = port;
            
            // Get initial data
            const initialRoutes = gtfsData.getRoutes();
            
            // Perform update
            const config = {
                enabled: true,
                url: `http://localhost:${mockServerPort}/gtfs.zip`,
                schedule_interval_hours: 24,
                retry_attempts: 0,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            const result = await performUpdate(config);
            
            // Verify update failed
            expect(result.status).toBe('failed');
            expect(result.error).toBeDefined();
            
            // Verify existing data was preserved
            const currentRoutes = gtfsData.getRoutes();
            expect(currentRoutes).toEqual(initialRoutes);
        }, 10000);
        
        test('should handle missing required files in zip', async () => {
            // Create zip with missing files
            const incompleteZip = new AdmZip();
            incompleteZip.addFile('routes.txt', Buffer.from(createValidGTFSFile('routes.txt', 'v2')));
            incompleteZip.addFile('stops.txt', Buffer.from(createValidGTFSFile('stops.txt', 'v2')));
            // Missing stop_times.txt and trips.txt
            
            // Start mock server
            const { server, port } = await startMockServer((req, res) => {
                res.setHeader('Content-Type', 'application/zip');
                res.send(incompleteZip.toBuffer());
            });
            mockServer = server;
            mockServerPort = port;
            
            // Get initial data
            const initialRoutes = gtfsData.getRoutes();
            
            // Perform update
            const config = {
                enabled: true,
                url: `http://localhost:${mockServerPort}/gtfs.zip`,
                schedule_interval_hours: 24,
                retry_attempts: 0,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            const result = await performUpdate(config);
            
            // Verify update failed during validation
            expect(result.status).toBe('failed');
            expect(result.error).toBeDefined();
            expect(result.error.phase).toBe('validate');
            
            // Verify existing data was preserved
            const currentRoutes = gtfsData.getRoutes();
            expect(currentRoutes).toEqual(initialRoutes);
            expect(currentRoutes).toHaveLength(2);
        }, 10000);
    });
    
    describe('Concurrent access test', () => {
        test('should handle API requests during update without errors', async () => {
            // Start mock server with delayed response to simulate slow download
            const { server, port } = await startMockServer((req, res) => {
                // Delay response to allow concurrent access
                setTimeout(() => {
                    res.setHeader('Content-Type', 'application/zip');
                    res.send(createValidGTFSZip('v2'));
                }, 500);
            });
            mockServer = server;
            mockServerPort = port;
            
            // Perform update in background
            const config = {
                enabled: true,
                url: `http://localhost:${mockServerPort}/gtfs.zip`,
                schedule_interval_hours: 24,
                retry_attempts: 0,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            const updatePromise = performUpdate(config);
            
            // Make concurrent API requests while update is in progress
            const apiRequests = [];
            for (let i = 0; i < 10; i++) {
                apiRequests.push(
                    new Promise((resolve) => {
                        setTimeout(() => {
                            try {
                                const routes = gtfsData.getRoutes();
                                const stops = gtfsData.getStops();
                                const trips = gtfsData.getTrips();
                                const stopTimes = gtfsData.getStopTimes();
                                
                                // Verify data is accessible and valid
                                expect(routes).toBeDefined();
                                expect(stops).toBeDefined();
                                expect(trips).toBeDefined();
                                expect(stopTimes).toBeDefined();
                                expect(Array.isArray(routes)).toBe(true);
                                expect(Array.isArray(stops)).toBe(true);
                                expect(Array.isArray(trips)).toBe(true);
                                expect(Array.isArray(stopTimes)).toBe(true);
                                
                                resolve({ success: true });
                            } catch (error) {
                                resolve({ success: false, error });
                            }
                        }, i * 50);
                    })
                );
            }
            
            // Wait for all requests to complete
            const results = await Promise.all(apiRequests);
            
            // Wait for update to complete
            const updateResult = await updatePromise;
            
            // Verify all API requests succeeded
            results.forEach((result, index) => {
                expect(result.success).toBe(true);
                if (!result.success) {
                    console.error(`Request ${index} failed:`, result.error);
                }
            });
            
            // Verify update completed successfully
            expect(updateResult.status).toBe('success');
        }, 15000);
        
        test('should maintain data consistency during concurrent reads', async () => {
            // Start mock server
            const { server, port } = await startMockServer((req, res) => {
                setTimeout(() => {
                    res.setHeader('Content-Type', 'application/zip');
                    res.send(createValidGTFSZip('v2'));
                }, 300);
            });
            mockServer = server;
            mockServerPort = port;
            
            // Get initial data snapshot
            const initialRoutesCount = gtfsData.getRoutes().length;
            const initialStopsCount = gtfsData.getStops().length;
            
            // Perform update
            const config = {
                enabled: true,
                url: `http://localhost:${mockServerPort}/gtfs.zip`,
                schedule_interval_hours: 24,
                retry_attempts: 0,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            const updatePromise = performUpdate(config);
            
            // Continuously read data during update
            const consistencyChecks = [];
            for (let i = 0; i < 20; i++) {
                consistencyChecks.push(
                    new Promise((resolve) => {
                        setTimeout(() => {
                            const routes = gtfsData.getRoutes();
                            const stops = gtfsData.getStops();
                            
                            // Data should be either old or new, but never partial/corrupted
                            const isOldData = routes.length === initialRoutesCount && 
                                            stops.length === initialStopsCount;
                            const isNewData = routes.length === 3 && stops.length === 3;
                            
                            resolve({
                                valid: isOldData || isNewData,
                                routesCount: routes.length,
                                stopsCount: stops.length
                            });
                        }, i * 30);
                    })
                );
            }
            
            // Wait for all checks
            const checkResults = await Promise.all(consistencyChecks);
            await updatePromise;
            
            // Verify all reads returned consistent data
            checkResults.forEach((check, index) => {
                expect(check.valid).toBe(true);
                if (!check.valid) {
                    console.error(`Consistency check ${index} failed:`, check);
                }
            });
        }, 15000);
        
        test('should not corrupt data when multiple reads occur during reload', async () => {
            // Start mock server
            const { server, port } = await startMockServer((req, res) => {
                res.setHeader('Content-Type', 'application/zip');
                res.send(createValidGTFSZip('v2'));
            });
            mockServer = server;
            mockServerPort = port;
            
            // Perform update
            const config = {
                enabled: true,
                url: `http://localhost:${mockServerPort}/gtfs.zip`,
                schedule_interval_hours: 24,
                retry_attempts: 0,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            const updatePromise = performUpdate(config);
            
            // Perform intensive reads during update
            const readOperations = [];
            for (let i = 0; i < 50; i++) {
                readOperations.push(
                    new Promise((resolve) => {
                        setTimeout(() => {
                            try {
                                const routes = gtfsData.getRoutes();
                                const stops = gtfsData.getStops();
                                const trips = gtfsData.getTrips();
                                const stopTimes = gtfsData.getStopTimes();
                                
                                // Verify data structures are valid
                                expect(routes.length).toBeGreaterThan(0);
                                expect(stops.length).toBeGreaterThan(0);
                                expect(trips.length).toBeGreaterThan(0);
                                expect(stopTimes.length).toBeGreaterThan(0);
                                
                                // Verify each item has expected properties
                                if (routes.length > 0) {
                                    expect(routes[0]).toHaveProperty('route_id');
                                }
                                if (stops.length > 0) {
                                    expect(stops[0]).toHaveProperty('stop_id');
                                }
                                
                                resolve({ success: true });
                            } catch (error) {
                                resolve({ success: false, error: error.message });
                            }
                        }, i * 10);
                    })
                );
            }
            
            // Wait for all operations
            const results = await Promise.all(readOperations);
            const updateResult = await updatePromise;
            
            // Verify all reads succeeded
            const failures = results.filter(r => !r.success);
            expect(failures).toHaveLength(0);
            
            // Verify update succeeded
            expect(updateResult.status).toBe('success');
        }, 15000);
    });

    
    describe('Error recovery test', () => {
        test('should rollback files on parsing failure', async () => {
            // Create zip with invalid CSV data
            const invalidZip = new AdmZip();
            invalidZip.addFile('routes.txt', Buffer.from('route_id,route_short_name,route_long_name,route_type\nINVALID CSV DATA WITHOUT PROPER COLUMNS'));
            invalidZip.addFile('stops.txt', Buffer.from(createValidGTFSFile('stops.txt', 'v2')));
            invalidZip.addFile('stop_times.txt', Buffer.from(createValidGTFSFile('stop_times.txt', 'v2')));
            invalidZip.addFile('trips.txt', Buffer.from(createValidGTFSFile('trips.txt', 'v2')));
            
            // Start mock server
            const { server, port } = await startMockServer((req, res) => {
                res.setHeader('Content-Type', 'application/zip');
                res.send(invalidZip.toBuffer());
            });
            mockServer = server;
            mockServerPort = port;
            
            // Get initial data and file content
            const initialRoutes = gtfsData.getRoutes();
            const initialStops = gtfsData.getStops();
            const initialFileContent = fs.readFileSync(path.join(testGtfsDir, 'routes.txt'), 'utf8');
            
            // Perform update
            const config = {
                enabled: true,
                url: `http://localhost:${mockServerPort}/gtfs.zip`,
                schedule_interval_hours: 24,
                retry_attempts: 0,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            const result = await performUpdate(config);
            
            // Verify update failed during reload
            expect(result.status).toBe('failed');
            expect(result.error).toBeDefined();
            expect(result.error.phase).toBe('reload');
            
            // Verify data was preserved (rollback occurred)
            const currentRoutes = gtfsData.getRoutes();
            const currentStops = gtfsData.getStops();
            
            expect(currentRoutes).toEqual(initialRoutes);
            expect(currentStops).toEqual(initialStops);
            
            // Verify files were rolled back
            const currentFileContent = fs.readFileSync(path.join(testGtfsDir, 'routes.txt'), 'utf8');
            expect(currentFileContent).toBe(initialFileContent);
            expect(currentFileContent).toContain('Route One');
        }, 15000);
        
        test('should preserve existing data on validation failure', async () => {
            // Create zip with missing required headers
            const invalidZip = new AdmZip();
            invalidZip.addFile('routes.txt', Buffer.from('wrong_header\ndata'));
            invalidZip.addFile('stops.txt', Buffer.from(createValidGTFSFile('stops.txt', 'v2')));
            invalidZip.addFile('stop_times.txt', Buffer.from(createValidGTFSFile('stop_times.txt', 'v2')));
            invalidZip.addFile('trips.txt', Buffer.from(createValidGTFSFile('trips.txt', 'v2')));
            
            // Start mock server
            const { server, port } = await startMockServer((req, res) => {
                res.setHeader('Content-Type', 'application/zip');
                res.send(invalidZip.toBuffer());
            });
            mockServer = server;
            mockServerPort = port;
            
            // Get initial state
            const initialRoutes = gtfsData.getRoutes();
            const initialStops = gtfsData.getStops();
            const initialTrips = gtfsData.getTrips();
            const initialFileContent = fs.readFileSync(path.join(testGtfsDir, 'routes.txt'), 'utf8');
            
            // Perform update
            const config = {
                enabled: true,
                url: `http://localhost:${mockServerPort}/gtfs.zip`,
                schedule_interval_hours: 24,
                retry_attempts: 0,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            const result = await performUpdate(config);
            
            // Verify update failed during validation
            expect(result.status).toBe('failed');
            expect(result.error.phase).toBe('validate');
            
            // Verify all data was preserved
            expect(gtfsData.getRoutes()).toEqual(initialRoutes);
            expect(gtfsData.getStops()).toEqual(initialStops);
            expect(gtfsData.getTrips()).toEqual(initialTrips);
            
            // Verify files were not modified
            const currentFileContent = fs.readFileSync(path.join(testGtfsDir, 'routes.txt'), 'utf8');
            expect(currentFileContent).toBe(initialFileContent);
        }, 10000);
        
        test('should handle extraction failure and preserve data', async () => {
            // Start mock server with corrupted zip
            const { server, port } = await startMockServer((req, res) => {
                res.setHeader('Content-Type', 'application/zip');
                // Send corrupted zip data
                const buffer = Buffer.from('PK\x03\x04CORRUPTED_ZIP_DATA');
                res.send(buffer);
            });
            mockServer = server;
            mockServerPort = port;
            
            // Get initial state
            const initialRoutes = gtfsData.getRoutes();
            const initialStops = gtfsData.getStops();
            
            // Perform update
            const config = {
                enabled: true,
                url: `http://localhost:${mockServerPort}/gtfs.zip`,
                schedule_interval_hours: 24,
                retry_attempts: 0,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            const result = await performUpdate(config);
            
            // Verify update failed
            expect(result.status).toBe('failed');
            expect(result.error).toBeDefined();
            
            // Verify data was preserved
            expect(gtfsData.getRoutes()).toEqual(initialRoutes);
            expect(gtfsData.getStops()).toEqual(initialStops);
        }, 10000);
        
        test('should recover from multiple failure scenarios in sequence', async () => {
            // Test 1: Network failure
            let { server, port } = await startMockServer((req, res) => {
                res.status(500).send('Server Error');
            });
            mockServer = server;
            mockServerPort = port;
            
            const config = {
                enabled: true,
                url: `http://localhost:${mockServerPort}/gtfs.zip`,
                schedule_interval_hours: 24,
                retry_attempts: 0,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            let result = await performUpdate(config);
            expect(result.status).toBe('failed');
            
            const dataAfterFirstFailure = {
                routes: gtfsData.getRoutes(),
                stops: gtfsData.getStops()
            };
            
            // Close first server
            await new Promise((resolve) => mockServer.close(resolve));
            
            // Test 2: Invalid zip
            ({ server, port } = await startMockServer((req, res) => {
                res.setHeader('Content-Type', 'application/zip');
                res.send(Buffer.from('INVALID_ZIP'));
            }));
            mockServer = server;
            config.url = `http://localhost:${port}/gtfs.zip`;
            
            result = await performUpdate(config);
            expect(result.status).toBe('failed');
            
            // Verify data still preserved
            expect(gtfsData.getRoutes()).toEqual(dataAfterFirstFailure.routes);
            expect(gtfsData.getStops()).toEqual(dataAfterFirstFailure.stops);
            
            // Close second server
            await new Promise((resolve) => mockServer.close(resolve));
            
            // Test 3: Successful update
            ({ server, port } = await startMockServer((req, res) => {
                res.setHeader('Content-Type', 'application/zip');
                res.send(createValidGTFSZip('v2'));
            }));
            mockServer = server;
            config.url = `http://localhost:${port}/gtfs.zip`;
            
            result = await performUpdate(config);
            expect(result.status).toBe('success');
            
            // Verify data was finally updated
            expect(gtfsData.getRoutes()).toHaveLength(3);
            expect(gtfsData.getStops()).toHaveLength(3);
        }, 20000);
        
        test('should handle file system errors during backup', async () => {
            // Create a scenario where backup directory is not writable
            // by making it a file instead of a directory
            if (fs.existsSync(testBackupDir)) {
                fs.rmSync(testBackupDir, { recursive: true, force: true });
            }
            fs.writeFileSync(testBackupDir, 'This is a file, not a directory');
            
            // Start mock server
            const { server, port } = await startMockServer((req, res) => {
                res.setHeader('Content-Type', 'application/zip');
                res.send(createValidGTFSZip('v2'));
            });
            mockServer = server;
            mockServerPort = port;
            
            // Get initial data
            const initialRoutes = gtfsData.getRoutes();
            
            // Perform update
            const config = {
                enabled: true,
                url: `http://localhost:${mockServerPort}/gtfs.zip`,
                schedule_interval_hours: 24,
                retry_attempts: 0,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            const result = await performUpdate(config);
            
            // Verify update failed
            expect(result.status).toBe('failed');
            
            // Verify data was preserved
            expect(gtfsData.getRoutes()).toEqual(initialRoutes);
        }, 10000);
    });
});
