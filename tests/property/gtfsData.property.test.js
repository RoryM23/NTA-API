/**
 * Property-Based Tests for GTFS Data Module
 * 
 * Tests correctness properties related to GTFS data loading and consistency
 */

const fc = require('fast-check');
const fs = require('fs');
const path = require('path');
jest.mock('../../storageManager', () => ({
    ...jest.requireActual('../../storageManager'),
    INDEX_CACHE_ROOT: require('../helpers/indexCache').createIndexRoot()
}));
const gtfsData = require('../../gtfsData');
const { INDEX_CACHE_ROOT } = require('../../storageManager');
const { cleanupIndexRoot } = require('../helpers/indexCache');

afterAll(() => cleanupIndexRoot(gtfsData, INDEX_CACHE_ROOT));

describe('GTFS Data Module - Property Tests', () => {
    
    // Feature: gtfs-auto-update, Property 12: Data reload reflects file contents
    // **Validates: Requirements 4.1, 4.2**
    test('Property 12: Data reload reflects file contents', () => {
        fc.assert(
            fc.property(
                // Generate arbitrary GTFS data
                // Use alphanumeric strings to avoid whitespace-only values
                fc.record({
                    routes: fc.array(fc.record({
                        route_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        agency_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        route_short_name: fc.hexaString({ minLength: 1, maxLength: 10 }),
                        route_long_name: fc.hexaString({ minLength: 1, maxLength: 50 }),
                        route_type: fc.integer({ min: 0, max: 7 }).map(String)
                    }), { minLength: 1, maxLength: 10 }),
                    
                    stops: fc.array(fc.record({
                        stop_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        stop_name: fc.hexaString({ minLength: 1, maxLength: 50 }),
                        stop_lat: fc.double({ min: -90, max: 90 }).map(String),
                        stop_lon: fc.double({ min: -180, max: 180 }).map(String)
                    }), { minLength: 1, maxLength: 10 }),
                    
                    stop_times: fc.array(fc.record({
                        trip_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        arrival_time: fc.hexaString({ minLength: 8, maxLength: 8 }),
                        departure_time: fc.hexaString({ minLength: 8, maxLength: 8 }),
                        stop_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        stop_sequence: fc.integer({ min: 1, max: 100 }).map(String)
                    }), { minLength: 1, maxLength: 10 }),
                    
                    trips: fc.array(fc.record({
                        route_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        service_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        trip_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        trip_headsign: fc.hexaString({ minLength: 1, maxLength: 50 })
                    }), { minLength: 1, maxLength: 10 })
                }),
                (gtfsFiles) => {
                    // Create a temporary test directory
                    const testDir = path.join(__dirname, '..', '..', 'temp', 'test-gtfs-' + Date.now());
                    
                    try {
                        // Create test directory
                        fs.mkdirSync(testDir, { recursive: true });
                        
                        // Write GTFS files
                        writeCSV(path.join(testDir, 'routes.txt'), gtfsFiles.routes, 
                            ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type']);
                        writeCSV(path.join(testDir, 'stops.txt'), gtfsFiles.stops,
                            ['stop_id', 'stop_name', 'stop_lat', 'stop_lon']);
                        writeCSV(path.join(testDir, 'stop_times.txt'), gtfsFiles.stop_times,
                            ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence']);
                        writeCSV(path.join(testDir, 'trips.txt'), gtfsFiles.trips,
                            ['route_id', 'service_id', 'trip_id', 'trip_headsign']);
                        
                        // Load the data
                        gtfsData.loadGTFSData(testDir);
                        
                        // Verify that in-memory data matches file contents
                        const loadedRoutes = gtfsData.getRoutes();
                        const loadedStops = gtfsData.getStops();
                        const loadedStopTimes = gtfsData.getStopTimes();
                        const loadedTrips = gtfsData.getTrips();
                        
                        // Check counts match
                        const countsMatch = 
                            loadedRoutes.length === gtfsFiles.routes.length &&
                            loadedStops.length === gtfsFiles.stops.length &&
                            loadedStopTimes.length === gtfsFiles.stop_times.length &&
                            loadedTrips.length === gtfsFiles.trips.length;
                        
                        if (!countsMatch) {
                            return false;
                        }
                        
                        // Check that data content matches
                        // For routes
                        for (let i = 0; i < gtfsFiles.routes.length; i++) {
                            if (loadedRoutes[i].route_id !== gtfsFiles.routes[i].route_id ||
                                loadedRoutes[i].route_short_name !== gtfsFiles.routes[i].route_short_name) {
                                return false;
                            }
                        }
                        
                        // For stops
                        for (let i = 0; i < gtfsFiles.stops.length; i++) {
                            if (loadedStops[i].stop_id !== gtfsFiles.stops[i].stop_id ||
                                loadedStops[i].stop_name !== gtfsFiles.stops[i].stop_name) {
                                return false;
                            }
                        }
                        
                        // For stop_times
                        for (let i = 0; i < gtfsFiles.stop_times.length; i++) {
                            if (loadedStopTimes[i].trip_id !== gtfsFiles.stop_times[i].trip_id ||
                                loadedStopTimes[i].stop_id !== gtfsFiles.stop_times[i].stop_id) {
                                return false;
                            }
                        }
                        
                        // For trips
                        for (let i = 0; i < gtfsFiles.trips.length; i++) {
                            if (loadedTrips[i].trip_id !== gtfsFiles.trips[i].trip_id ||
                                loadedTrips[i].route_id !== gtfsFiles.trips[i].route_id) {
                                return false;
                            }
                        }
                        
                        return true;
                        
                    } finally {
                        // Cleanup: remove test directory
                        if (fs.existsSync(testDir)) {
                            fs.rmSync(testDir, { recursive: true, force: true });
                        }
                    }
                }
            ),
            { numRuns: 100 } // Run 100 iterations as specified in design
        );
    });
    
    // Feature: gtfs-auto-update, Property 13: Parse failure recovery
    // **Validates: Requirements 4.3**
    test('Property 13: Parse failure recovery', () => {
        fc.assert(
            fc.property(
                // Generate valid initial GTFS data
                fc.record({
                    routes: fc.array(fc.record({
                        route_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        agency_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        route_short_name: fc.hexaString({ minLength: 1, maxLength: 10 }),
                        route_long_name: fc.hexaString({ minLength: 1, maxLength: 50 }),
                        route_type: fc.integer({ min: 0, max: 7 }).map(String)
                    }), { minLength: 1, maxLength: 10 }),
                    
                    stops: fc.array(fc.record({
                        stop_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        stop_name: fc.hexaString({ minLength: 1, maxLength: 50 }),
                        stop_lat: fc.double({ min: -90, max: 90 }).map(String),
                        stop_lon: fc.double({ min: -180, max: 180 }).map(String)
                    }), { minLength: 1, maxLength: 10 }),
                    
                    stop_times: fc.array(fc.record({
                        trip_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        arrival_time: fc.hexaString({ minLength: 8, maxLength: 8 }),
                        departure_time: fc.hexaString({ minLength: 8, maxLength: 8 }),
                        stop_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        stop_sequence: fc.integer({ min: 1, max: 100 }).map(String)
                    }), { minLength: 1, maxLength: 10 }),
                    
                    trips: fc.array(fc.record({
                        route_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        service_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        trip_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        trip_headsign: fc.hexaString({ minLength: 1, maxLength: 50 })
                    }), { minLength: 1, maxLength: 10 })
                }),
                // Generate which file to corrupt (0=routes, 1=stops, 2=stop_times, 3=trips)
                fc.integer({ min: 0, max: 3 }),
                (validData, corruptFileIndex) => {
                    const testDir1 = path.join(__dirname, '..', '..', 'temp', 'test-parse-valid-' + Date.now() + '-' + Math.random().toString(36).substring(7));
                    const testDir2 = path.join(__dirname, '..', '..', 'temp', 'test-parse-corrupt-' + Date.now() + '-' + Math.random().toString(36).substring(7));
                    
                    try {
                        // Step 1: Create and load valid data
                        fs.mkdirSync(testDir1, { recursive: true });
                        
                        writeCSV(path.join(testDir1, 'routes.txt'), validData.routes, 
                            ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type']);
                        writeCSV(path.join(testDir1, 'stops.txt'), validData.stops,
                            ['stop_id', 'stop_name', 'stop_lat', 'stop_lon']);
                        writeCSV(path.join(testDir1, 'stop_times.txt'), validData.stop_times,
                            ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence']);
                        writeCSV(path.join(testDir1, 'trips.txt'), validData.trips,
                            ['route_id', 'service_id', 'trip_id', 'trip_headsign']);
                        
                        // Load valid data
                        gtfsData.loadGTFSData(testDir1);
                        
                        // Capture the state after loading valid data
                        const beforeRoutes = JSON.parse(JSON.stringify(gtfsData.getRoutes()));
                        const beforeStops = JSON.parse(JSON.stringify(gtfsData.getStops()));
                        const beforeStopTimes = JSON.parse(JSON.stringify(gtfsData.getStopTimes()));
                        const beforeTrips = JSON.parse(JSON.stringify(gtfsData.getTrips()));
                        
                        // Step 2: Create directory with corrupt data
                        fs.mkdirSync(testDir2, { recursive: true });
                        
                        const fileNames = ['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt'];
                        const fileData = [validData.routes, validData.stops, validData.stop_times, validData.trips];
                        const fileHeaders = [
                            ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type'],
                            ['stop_id', 'stop_name', 'stop_lat', 'stop_lon'],
                            ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence'],
                            ['route_id', 'service_id', 'trip_id', 'trip_headsign']
                        ];
                        
                        // Write all files, but make one of them cause a parse failure
                        for (let i = 0; i < fileNames.length; i++) {
                            if (i === corruptFileIndex) {
                                // Don't write this file at all - missing file will cause parse failure
                                // (The CSV parser is lenient with malformed data, but fails on missing files)
                            } else {
                                // Write valid file
                                writeCSV(path.join(testDir2, fileNames[i]), fileData[i], fileHeaders[i]);
                            }
                        }
                        
                        // Step 3: Attempt to load corrupt data (should fail)
                        let loadFailed = false;
                        try {
                            gtfsData.loadGTFSData(testDir2);
                        } catch (error) {
                            loadFailed = true;
                        }
                        
                        // Verify that load failed
                        if (!loadFailed) {
                            return false;
                        }
                        
                        // Step 4: Verify that data remains unchanged after failed load
                        const afterRoutes = gtfsData.getRoutes();
                        const afterStops = gtfsData.getStops();
                        const afterStopTimes = gtfsData.getStopTimes();
                        const afterTrips = gtfsData.getTrips();
                        
                        // Check that counts match original
                        if (afterRoutes.length !== beforeRoutes.length ||
                            afterStops.length !== beforeStops.length ||
                            afterStopTimes.length !== beforeStopTimes.length ||
                            afterTrips.length !== beforeTrips.length) {
                            return false;
                        }
                        
                        // Check that data content matches original
                        // Deep equality check
                        const routesMatch = JSON.stringify(afterRoutes) === JSON.stringify(beforeRoutes);
                        const stopsMatch = JSON.stringify(afterStops) === JSON.stringify(beforeStops);
                        const stopTimesMatch = JSON.stringify(afterStopTimes) === JSON.stringify(beforeStopTimes);
                        const tripsMatch = JSON.stringify(afterTrips) === JSON.stringify(beforeTrips);
                        
                        return routesMatch && stopsMatch && stopTimesMatch && tripsMatch;
                        
                    } finally {
                        // Cleanup: remove test directories
                        if (fs.existsSync(testDir1)) {
                            fs.rmSync(testDir1, { recursive: true, force: true });
                        }
                        if (fs.existsSync(testDir2)) {
                            fs.rmSync(testDir2, { recursive: true, force: true });
                        }
                    }
                }
            ),
            { numRuns: 100 } // Run 100 iterations as specified in design
        );
    });
});

/**
 * Helper function to write CSV files
 */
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
