/**
 * Property-Based Tests for GTFS Updater Module
 * 
 * Tests correctness properties related to the update orchestration and logging
 */

const fc = require('fast-check');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const AdmZip = require('adm-zip');
jest.mock('../../storageManager', () => ({
    ...jest.requireActual('../../storageManager'),
    INDEX_CACHE_ROOT: require('../helpers/indexCache').createIndexRoot(),
    prepareStorage: jest.fn().mockResolvedValue(),
    checkSpace: jest.fn().mockResolvedValue()
}));
const { performUpdate } = require('../../gtfsUpdater');
const gtfsData = require('../../gtfsData');
const { INDEX_CACHE_ROOT } = require('../../storageManager');
const { cleanupIndexRoot } = require('../helpers/indexCache');

afterAll(() => cleanupIndexRoot(gtfsData, INDEX_CACHE_ROOT));

describe('GTFS Updater Module - Property Tests', () => {
    
    // Feature: gtfs-auto-update, Property 1: Scheduled downloads trigger correctly
    // **Validates: Requirements 1.1**
    test('Property 1: Scheduled downloads trigger correctly', async () => {
        await fc.assert(
            fc.asyncProperty(
                // Generate schedule interval in hours (1-24)
                fc.integer({ min: 1, max: 24 }),
                async (scheduleInterval) => {
                    // Create unique test directories for this iteration
                    const testId = Date.now() + '-' + Math.random().toString(36).substring(7);
                    const testTempDir = path.join(__dirname, '..', '..', 'temp', 'test-schedule-' + testId);
                    const gtfsDir = path.join(testTempDir, 'gtfs');
                    const tempDir = path.join(testTempDir, 'temp');
                    const backupDir = path.join(testTempDir, 'backup');
                    const downloadDir = path.join(tempDir, 'downloads');
                    
                    // Track download attempts
                    let downloadAttempts = 0;
                    const downloadTimestamps = [];
                    
                    // Capture console.log output to detect download triggers
                    const logMessages = [];
                    const originalLog = console.log;
                    console.log = (...args) => {
                        const message = args.join(' ');
                        logMessages.push(message);
                        
                        // Track when downloads are triggered
                        if (message.includes('Scheduled GTFS update triggered') || 
                            message.includes('Step 1/7: Downloading GTFS data')) {
                            downloadAttempts++;
                            downloadTimestamps.push(Date.now());
                        }
                        
                        originalLog(...args);
                    };
                    
                    try {
                        // Create directories
                        fs.mkdirSync(gtfsDir, { recursive: true });
                        fs.mkdirSync(downloadDir, { recursive: true });
                        fs.mkdirSync(backupDir, { recursive: true });
                        
                        // Create initial valid GTFS files
                        const initialData = {
                            routes: [{ route_id: 'R1', agency_id: 'A1', route_short_name: '1', route_long_name: 'Route 1', route_type: '3' }],
                            stops: [{ stop_id: 'S1', stop_name: 'Stop 1', stop_lat: '53.3', stop_lon: '-6.2' }],
                            stop_times: [{ trip_id: 'T1', arrival_time: '08:00:00', departure_time: '08:00:00', stop_id: 'S1', stop_sequence: '1' }],
                            trips: [{ route_id: 'R1', service_id: 'SV1', trip_id: 'T1', trip_headsign: 'City Center' }]
                        };
                        
                        writeCSV(path.join(gtfsDir, 'routes.txt'), initialData.routes, 
                            ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type']);
                        writeCSV(path.join(gtfsDir, 'stops.txt'), initialData.stops,
                            ['stop_id', 'stop_name', 'stop_lat', 'stop_lon']);
                        writeCSV(path.join(gtfsDir, 'stop_times.txt'), initialData.stop_times,
                            ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence']);
                        writeCSV(path.join(gtfsDir, 'trips.txt'), initialData.trips,
                            ['route_id', 'service_id', 'trip_id', 'trip_headsign']);
                        
                        // Create a zip file with GTFS data
                        const zip = new AdmZip();
                        
                        const routesBuffer = Buffer.from('route_id,agency_id,route_short_name,route_long_name,route_type\nR2,A2,2,Route 2,3\n');
                        zip.addFile('routes.txt', routesBuffer);
                        
                        const stopsBuffer = Buffer.from('stop_id,stop_name,stop_lat,stop_lon\nS2,Stop 2,53.4,-6.3\n');
                        zip.addFile('stops.txt', stopsBuffer);
                        
                        const stopTimesBuffer = Buffer.from('trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT2,09:00:00,09:00:00,S2,1\n');
                        zip.addFile('stop_times.txt', stopTimesBuffer);
                        
                        const tripsBuffer = Buffer.from('route_id,service_id,trip_id,trip_headsign\nR2,SV2,T2,Airport\n');
                        zip.addFile('trips.txt', tripsBuffer);
                        
                        const zipPath = path.join(downloadDir, 'GTFS_Realtime.zip');
                        zip.writeZip(zipPath);
                        
                        // Create configuration with the generated schedule interval
                        const config = {
                            enabled: true,
                            url: pathToFileURL(zipPath).href,
                            schedule_interval_hours: scheduleInterval,
                            retry_attempts: 3,
                            retry_delay_seconds: 1,
                            gtfs_directory: gtfsDir,
                            temp_directory: tempDir,
                            backup_directory: backupDir
                        };
                        
                        // Load initial GTFS data
                        gtfsData.loadGTFSData(gtfsDir);
                        
                        // Import the scheduler functions
                        const { startUpdateScheduler, stopUpdateScheduler, triggerUpdate } = require('../../gtfsUpdater');
                        
                        // Start the scheduler
                        startUpdateScheduler(config);
                        
                        // Property: When the scheduled time occurs, the system should initiate a download
                        // Since we can't wait for actual cron schedules in a test, we verify:
                        // 1. The scheduler was started successfully
                        // 2. Manual trigger (which simulates a scheduled event) initiates a download
                        
                        const hasSchedulerStarted = logMessages.some(msg => 
                            msg.includes('GTFS update scheduler started successfully')
                        );
                        
                        if (!hasSchedulerStarted) {
                            stopUpdateScheduler();
                            return false;
                        }
                        
                        // Verify the schedule configuration was logged correctly
                        const hasCorrectInterval = logMessages.some(msg => 
                            msg.includes(`Schedule: every ${scheduleInterval} hours`)
                        );
                        
                        if (!hasCorrectInterval) {
                            stopUpdateScheduler();
                            return false;
                        }
                        
                        // Trigger a manual update to simulate a scheduled event
                        // This verifies that when the schedule fires, it initiates a download
                        const initialDownloadCount = downloadAttempts;
                        
                        await triggerUpdate();
                        
                        // Verify that a download was initiated
                        const downloadWasTriggered = downloadAttempts > initialDownloadCount;
                        
                        if (!downloadWasTriggered) {
                            stopUpdateScheduler();
                            return false;
                        }
                        
                        // Verify that the download request was made to the configured URL
                        const hasDownloadLog = logMessages.some(msg => 
                            msg.includes('Step 1/7: Downloading GTFS data')
                        );
                        
                        if (!hasDownloadLog) {
                            stopUpdateScheduler();
                            return false;
                        }
                        
                        // Stop the scheduler
                        stopUpdateScheduler();
                        
                        return true;
                        
                    } finally {
                        // Restore console.log
                        console.log = originalLog;
                        
                        // Cleanup: remove test directory
                        if (fs.existsSync(testTempDir)) {
                            fs.rmSync(testTempDir, { recursive: true, force: true });
                        }
                    }
                }
            ),
            { numRuns: 100 } // Run 100 iterations as specified in design
        );
    }, 60000); // 60 second timeout
    
    // Feature: gtfs-auto-update, Property 15: Log completeness
    // **Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5**
    test('Property 15: Log completeness', async () => {
        await fc.assert(
            fc.asyncProperty(
                // Generate arbitrary GTFS data for testing
                fc.record({
                    routes: fc.array(fc.record({
                        route_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        agency_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        route_short_name: fc.hexaString({ minLength: 1, maxLength: 10 }),
                        route_long_name: fc.hexaString({ minLength: 1, maxLength: 50 }),
                        route_type: fc.integer({ min: 0, max: 7 }).map(String)
                    }), { minLength: 1, maxLength: 5 }),
                    
                    stops: fc.array(fc.record({
                        stop_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        stop_name: fc.hexaString({ minLength: 1, maxLength: 50 }),
                        stop_lat: fc.double({ min: -90, max: 90 }).map(String),
                        stop_lon: fc.double({ min: -180, max: 180 }).map(String)
                    }), { minLength: 1, maxLength: 5 }),
                    
                    stop_times: fc.array(fc.record({
                        trip_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        arrival_time: fc.hexaString({ minLength: 8, maxLength: 8 }),
                        departure_time: fc.hexaString({ minLength: 8, maxLength: 8 }),
                        stop_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        stop_sequence: fc.integer({ min: 1, max: 100 }).map(String)
                    }), { minLength: 1, maxLength: 5 }),
                    
                    trips: fc.array(fc.record({
                        route_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        service_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        trip_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        trip_headsign: fc.hexaString({ minLength: 1, maxLength: 50 })
                    }), { minLength: 1, maxLength: 5 })
                }),
                // Generate schedule interval
                fc.integer({ min: 1, max: 24 }),
                async (gtfsData, scheduleInterval) => {
                    // Create unique test directories for this iteration
                    const testId = Date.now() + '-' + Math.random().toString(36).substring(7);
                    const testTempDir = path.join(__dirname, '..', '..', 'temp', 'test-log-' + testId);
                    const gtfsDir = path.join(testTempDir, 'gtfs');
                    const tempDir = path.join(testTempDir, 'temp');
                    const backupDir = path.join(testTempDir, 'backup');
                    const downloadDir = path.join(tempDir, 'downloads');
                    
                    // Capture console.log output
                    const logMessages = [];
                    const originalLog = console.log;
                    console.log = (...args) => {
                        logMessages.push(args.join(' '));
                        originalLog(...args);
                    };
                    
                    try {
                        // Create directories
                        fs.mkdirSync(gtfsDir, { recursive: true });
                        fs.mkdirSync(downloadDir, { recursive: true });
                        fs.mkdirSync(backupDir, { recursive: true });
                        
                        // Create initial valid GTFS files
                        writeCSV(path.join(gtfsDir, 'routes.txt'), gtfsData.routes, 
                            ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type']);
                        writeCSV(path.join(gtfsDir, 'stops.txt'), gtfsData.stops,
                            ['stop_id', 'stop_name', 'stop_lat', 'stop_lon']);
                        writeCSV(path.join(gtfsDir, 'stop_times.txt'), gtfsData.stop_times,
                            ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence']);
                        writeCSV(path.join(gtfsDir, 'trips.txt'), gtfsData.trips,
                            ['route_id', 'service_id', 'trip_id', 'trip_headsign']);
                        
                        // Create a zip file with new GTFS data
                        const zip = new AdmZip();
                        
                        // Add files to zip
                        const zipBuffer = Buffer.from('route_id,agency_id,route_short_name,route_long_name,route_type\n');
                        zip.addFile('routes.txt', zipBuffer);
                        
                        const stopsBuffer = Buffer.from('stop_id,stop_name,stop_lat,stop_lon\n');
                        zip.addFile('stops.txt', stopsBuffer);
                        
                        const stopTimesBuffer = Buffer.from('trip_id,arrival_time,departure_time,stop_id,stop_sequence\n');
                        zip.addFile('stop_times.txt', stopTimesBuffer);
                        
                        const tripsBuffer = Buffer.from('route_id,service_id,trip_id\n');
                        zip.addFile('trips.txt', tripsBuffer);
                        
                        // Add data rows to each file
                        for (const route of gtfsData.routes) {
                            const routeData = `${route.route_id},${route.agency_id},${route.route_short_name},${route.route_long_name},${route.route_type}\n`;
                            zip.updateFile('routes.txt', Buffer.concat([
                                zip.getEntry('routes.txt').getData(),
                                Buffer.from(routeData)
                            ]));
                        }
                        
                        for (const stop of gtfsData.stops) {
                            const stopData = `${stop.stop_id},${stop.stop_name},${stop.stop_lat},${stop.stop_lon}\n`;
                            zip.updateFile('stops.txt', Buffer.concat([
                                zip.getEntry('stops.txt').getData(),
                                Buffer.from(stopData)
                            ]));
                        }
                        
                        for (const stopTime of gtfsData.stop_times) {
                            const stopTimeData = `${stopTime.trip_id},${stopTime.arrival_time},${stopTime.departure_time},${stopTime.stop_id},${stopTime.stop_sequence}\n`;
                            zip.updateFile('stop_times.txt', Buffer.concat([
                                zip.getEntry('stop_times.txt').getData(),
                                Buffer.from(stopTimeData)
                            ]));
                        }
                        
                        for (const trip of gtfsData.trips) {
                            const tripData = `${trip.route_id},${trip.service_id},${trip.trip_id}\n`;
                            zip.updateFile('trips.txt', Buffer.concat([
                                zip.getEntry('trips.txt').getData(),
                                Buffer.from(tripData)
                            ]));
                        }
                        
                        const zipPath = path.join(downloadDir, 'GTFS_Realtime.zip');
                        zip.writeZip(zipPath);
                        
                        // Create configuration
                        const config = {
                            enabled: true,
                            url: pathToFileURL(zipPath).href,
                            schedule_interval_hours: scheduleInterval,
                            retry_attempts: 3,
                            retry_delay_seconds: 1,
                            gtfs_directory: gtfsDir,
                            temp_directory: tempDir,
                            backup_directory: backupDir
                        };
                        
                        // Perform update
                        const result = await performUpdate(config);
                        
                        // Join all log messages into a single string for easier searching
                        const logOutput = logMessages.join('\n');
                        
                        // Property 1: Log should contain start time (Requirement 5.1)
                        const hasStartTime = logMessages.some(msg => 
                            msg.includes('Starting GTFS update process') || 
                            msg.includes('Start time:')
                        );
                        if (!hasStartTime) {
                            return false;
                        }
                        
                        // Property 2: Log should contain schedule frequency (Requirement 5.1)
                        const hasScheduleFrequency = logMessages.some(msg => 
                            msg.includes('Schedule frequency:') && 
                            msg.includes(`${scheduleInterval} hours`)
                        );
                        if (!hasScheduleFrequency) {
                            return false;
                        }
                        
                        // Property 3: Log should contain major step names with status (Requirement 5.2)
                        const requiredSteps = [
                            'Step 1/7: Downloading GTFS data',
                            'Step 2/7: Extracting zip archive',
                            'Step 3/7: Validating GTFS files',
                            'Step 4/7: Backing up current GTFS files',
                            'Step 5/7: Replacing GTFS files',
                            'Step 6/7: Reloading GTFS data and stop-time index',
                            'Step 7/7: Cleaning up temporary files'
                        ];
                        
                        for (const step of requiredSteps) {
                            const hasStep = logMessages.some(msg => msg.includes(step));
                            if (!hasStep) {
                                return false;
                            }
                        }
                        
                        // Property 4: Each major step should have a completion status (Requirement 5.2)
                        const completionStatuses = [
                            'Download completed successfully',
                            'Extraction completed successfully',
                            'Validation completed successfully',
                            'Backup completed successfully',
                            'File replacement completed successfully',
                            'Data reload completed successfully',
                            'Cleanup completed successfully'
                        ];
                        
                        for (const status of completionStatuses) {
                            const hasStatus = logMessages.some(msg => msg.includes(status));
                            if (!hasStatus) {
                                return false;
                            }
                        }
                        
                        // Property 5: Log should contain completion summary (Requirement 5.4)
                        if (result.status === 'success') {
                            const hasSummary = logMessages.some(msg => 
                                msg.includes('GTFS update completed successfully')
                            );
                            if (!hasSummary) {
                                return false;
                            }
                            
                            // Property 6: Summary should include file statistics (Requirement 5.4)
                            const hasFileStats = logMessages.some(msg => 
                                msg.includes('Files updated:')
                            );
                            if (!hasFileStats) {
                                return false;
                            }
                            
                            // Property 7: Summary should include record counts (Requirement 5.4)
                            const hasRecordCounts = logMessages.some(msg => 
                                msg.includes('Record counts:')
                            );
                            if (!hasRecordCounts) {
                                return false;
                            }
                            
                            const hasRouteCount = logMessages.some(msg => 
                                msg.includes('Routes:')
                            );
                            const hasStopCount = logMessages.some(msg => 
                                msg.includes('Stops:')
                            );
                            const hasStopTimeCount = logMessages.some(msg => 
                                msg.includes('Stop Times:')
                            );
                            const hasTripCount = logMessages.some(msg => 
                                msg.includes('Trips:')
                            );
                            
                            if (!hasRouteCount || !hasStopCount || !hasStopTimeCount || !hasTripCount) {
                                return false;
                            }
                        }
                        
                        // Property 8: All log entries should have timestamps (implicit in format)
                        // The format is: ${Date(d)}: -I- message
                        // Check that most log messages follow this pattern
                        const timestampPattern = /: -[IEW]- /;
                        const messagesWithTimestamps = logMessages.filter(msg => 
                            timestampPattern.test(msg)
                        ).length;
                        
                        // At least 80% of messages should have timestamps
                        if (messagesWithTimestamps < logMessages.length * 0.8) {
                            return false;
                        }
                        
                        return true;
                        
                    } finally {
                        // Restore console.log
                        console.log = originalLog;
                        
                        // Cleanup: remove test directory
                        if (fs.existsSync(testTempDir)) {
                            fs.rmSync(testTempDir, { recursive: true, force: true });
                        }
                    }
                }
            ),
            { numRuns: 100 } // Run 100 iterations as specified in design
        );
    }, 120000); // 120 second timeout for async property test (longer due to update complexity)
    
    // Feature: gtfs-auto-update, Property 4: Schedule interval consistency
    // **Validates: Requirements 1.5**
    test('Property 4: Schedule interval consistency', async () => {
        await fc.assert(
            fc.asyncProperty(
                // Generate schedule interval in hours (1-24)
                fc.integer({ min: 1, max: 24 }),
                async (scheduleInterval) => {
                    // Create unique test directories for this iteration
                    const testId = Date.now() + '-' + Math.random().toString(36).substring(7);
                    const testTempDir = path.join(__dirname, '..', '..', 'temp', 'test-interval-' + testId);
                    const gtfsDir = path.join(testTempDir, 'gtfs');
                    const tempDir = path.join(testTempDir, 'temp');
                    const backupDir = path.join(testTempDir, 'backup');
                    
                    // Capture console.log output to verify schedule configuration
                    const logMessages = [];
                    const originalLog = console.log;
                    console.log = (...args) => {
                        const message = args.join(' ');
                        logMessages.push(message);
                        originalLog(...args);
                    };
                    
                    try {
                        // Create directories
                        fs.mkdirSync(gtfsDir, { recursive: true });
                        fs.mkdirSync(tempDir, { recursive: true });
                        fs.mkdirSync(backupDir, { recursive: true });
                        
                        // Create initial valid GTFS files
                        const initialData = {
                            routes: [{ route_id: 'R1', agency_id: 'A1', route_short_name: '1', route_long_name: 'Route 1', route_type: '3' }],
                            stops: [{ stop_id: 'S1', stop_name: 'Stop 1', stop_lat: '53.3', stop_lon: '-6.2' }],
                            stop_times: [{ trip_id: 'T1', arrival_time: '08:00:00', departure_time: '08:00:00', stop_id: 'S1', stop_sequence: '1' }],
                            trips: [{ route_id: 'R1', service_id: 'SV1', trip_id: 'T1', trip_headsign: 'City Center' }]
                        };
                        
                        writeCSV(path.join(gtfsDir, 'routes.txt'), initialData.routes, 
                            ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type']);
                        writeCSV(path.join(gtfsDir, 'stops.txt'), initialData.stops,
                            ['stop_id', 'stop_name', 'stop_lat', 'stop_lon']);
                        writeCSV(path.join(gtfsDir, 'stop_times.txt'), initialData.stop_times,
                            ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence']);
                        writeCSV(path.join(gtfsDir, 'trips.txt'), initialData.trips,
                            ['route_id', 'service_id', 'trip_id', 'trip_headsign']);
                        
                        // Create configuration with the generated schedule interval
                        const config = {
                            enabled: true,
                            url: 'https://www.transportforireland.ie/transitData/Data/GTFS_Realtime.zip',
                            schedule_interval_hours: scheduleInterval,
                            retry_attempts: 3,
                            retry_delay_seconds: 1,
                            gtfs_directory: gtfsDir,
                            temp_directory: tempDir,
                            backup_directory: backupDir
                        };
                        
                        // Load initial GTFS data
                        gtfsData.loadGTFSData(gtfsDir);
                        
                        // Import the scheduler functions
                        const { startUpdateScheduler, stopUpdateScheduler } = require('../../gtfsUpdater');
                        
                        // Start the scheduler
                        startUpdateScheduler(config);
                        
                        // Property: The configured interval should be reflected in the scheduler setup
                        // Verify that the scheduler logs the correct interval
                        const hasCorrectInterval = logMessages.some(msg => 
                            msg.includes(`Schedule: every ${scheduleInterval} hours`)
                        );
                        
                        if (!hasCorrectInterval) {
                            stopUpdateScheduler();
                            return false;
                        }
                        
                        // Verify the cron expression is appropriate for the interval
                        // Different intervals should produce different cron expressions
                        let expectedCronPattern;
                        if (scheduleInterval === 24) {
                            expectedCronPattern = '0 0 * * *'; // Daily at midnight
                        } else if (scheduleInterval === 12) {
                            expectedCronPattern = '0 0,12 * * *'; // Twice daily
                        } else if (scheduleInterval === 6) {
                            expectedCronPattern = '0 0,6,12,18 * * *'; // Every 6 hours
                        } else if (scheduleInterval === 1) {
                            expectedCronPattern = '0 * * * *'; // Every hour
                        } else {
                            // For other intervals, calculate expected hours
                            const hours = [];
                            for (let h = 0; h < 24; h += scheduleInterval) {
                                hours.push(h);
                            }
                            expectedCronPattern = `0 ${hours.join(',')} * * *`;
                        }
                        
                        const hasCronExpression = logMessages.some(msg => 
                            msg.includes(`cron: ${expectedCronPattern}`)
                        );
                        
                        if (!hasCronExpression) {
                            stopUpdateScheduler();
                            return false;
                        }
                        
                        // Verify the URL is logged correctly
                        const hasURL = logMessages.some(msg => 
                            msg.includes(`URL: ${config.url}`)
                        );
                        
                        if (!hasURL) {
                            stopUpdateScheduler();
                            return false;
                        }
                        
                        // Verify scheduler started successfully
                        const hasStartLog = logMessages.some(msg => 
                            msg.includes('GTFS update scheduler started successfully')
                        );
                        
                        if (!hasStartLog) {
                            stopUpdateScheduler();
                            return false;
                        }
                        
                        // Stop the scheduler
                        stopUpdateScheduler();
                        
                        // Verify scheduler was stopped
                        const hasStopLog = logMessages.some(msg => 
                            msg.includes('GTFS update scheduler stopped')
                        );
                        
                        return hasStopLog;
                        
                    } finally {
                        // Restore console.log
                        console.log = originalLog;
                        
                        // Cleanup: remove test directory
                        if (fs.existsSync(testTempDir)) {
                            fs.rmSync(testTempDir, { recursive: true, force: true });
                        }
                    }
                }
            ),
            { numRuns: 100 } // Run 100 iterations as specified in design
        );
    }, 60000); // 60 second timeout
    
    // Feature: gtfs-auto-update, Property 14: API availability during updates
    // **Validates: Requirements 4.5**
    test('Property 14: API availability during updates', async () => {
        await fc.assert(
            fc.asyncProperty(
                // Generate arbitrary GTFS data for testing
                fc.record({
                    routes: fc.array(fc.record({
                        route_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        agency_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        route_short_name: fc.hexaString({ minLength: 1, maxLength: 10 }),
                        route_long_name: fc.hexaString({ minLength: 1, maxLength: 50 }),
                        route_type: fc.integer({ min: 0, max: 7 }).map(String)
                    }), { minLength: 1, maxLength: 5 }),
                    
                    stops: fc.array(fc.record({
                        stop_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        stop_name: fc.hexaString({ minLength: 1, maxLength: 50 }),
                        stop_lat: fc.double({ min: -90, max: 90 }).map(String),
                        stop_lon: fc.double({ min: -180, max: 180 }).map(String),
                        stop_code: fc.hexaString({ minLength: 1, maxLength: 10 })
                    }), { minLength: 1, maxLength: 5 }),
                    
                    stop_times: fc.array(fc.record({
                        trip_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        arrival_time: fc.hexaString({ minLength: 8, maxLength: 8 }),
                        departure_time: fc.hexaString({ minLength: 8, maxLength: 8 }),
                        stop_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        stop_sequence: fc.integer({ min: 1, max: 100 }).map(String)
                    }), { minLength: 1, maxLength: 5 }),
                    
                    trips: fc.array(fc.record({
                        route_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        service_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        trip_id: fc.hexaString({ minLength: 1, maxLength: 20 }),
                        trip_headsign: fc.hexaString({ minLength: 1, maxLength: 50 })
                    }), { minLength: 1, maxLength: 5 })
                }),
                async (initialData) => {
                    // Create unique test directories for this iteration
                    const testId = Date.now() + '-' + Math.random().toString(36).substring(7);
                    const testTempDir = path.join(__dirname, '..', '..', 'temp', 'test-api-' + testId);
                    const gtfsDir = path.join(testTempDir, 'gtfs');
                    const tempDir = path.join(testTempDir, 'temp');
                    const backupDir = path.join(testTempDir, 'backup');
                    const downloadDir = path.join(tempDir, 'downloads');
                    
                    // Capture console.log output
                    const logMessages = [];
                    const originalLog = console.log;
                    console.log = (...args) => {
                        logMessages.push(args.join(' '));
                        originalLog(...args);
                    };
                    
                    try {
                        // Create directories
                        fs.mkdirSync(gtfsDir, { recursive: true });
                        fs.mkdirSync(downloadDir, { recursive: true });
                        fs.mkdirSync(backupDir, { recursive: true });
                        
                        // Create initial valid GTFS files with the generated data
                        writeCSV(path.join(gtfsDir, 'routes.txt'), initialData.routes, 
                            ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type']);
                        writeCSV(path.join(gtfsDir, 'stops.txt'), initialData.stops,
                            ['stop_id', 'stop_name', 'stop_lat', 'stop_lon', 'stop_code']);
                        writeCSV(path.join(gtfsDir, 'stop_times.txt'), initialData.stop_times,
                            ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence']);
                        writeCSV(path.join(gtfsDir, 'trips.txt'), initialData.trips,
                            ['route_id', 'service_id', 'trip_id', 'trip_headsign']);
                        
                        // Load initial GTFS data
                        gtfsData.loadGTFSData(gtfsDir);
                        
                        // Verify data is accessible before update
                        const routesBeforeUpdate = gtfsData.getRoutes();
                        const stopsBeforeUpdate = gtfsData.getStops();
                        const stopTimesBeforeUpdate = gtfsData.getStopTimes();
                        const tripsBeforeUpdate = gtfsData.getTrips();
                        
                        if (routesBeforeUpdate.length === 0 || stopsBeforeUpdate.length === 0 || 
                            stopTimesBeforeUpdate.length === 0 || tripsBeforeUpdate.length === 0) {
                            return false;
                        }
                        
                        // Create a zip file with new GTFS data (slightly different from initial)
                        const zip = new AdmZip();
                        
                        // Create new data with one additional record in each file
                        const newRoutes = [...initialData.routes, {
                            route_id: 'NEW_ROUTE',
                            agency_id: 'NEW_AGENCY',
                            route_short_name: 'NEW',
                            route_long_name: 'New Route',
                            route_type: '3'
                        }];
                        
                        const newStops = [...initialData.stops, {
                            stop_id: 'NEW_STOP',
                            stop_name: 'New Stop',
                            stop_lat: '53.5',
                            stop_lon: '-6.5',
                            stop_code: 'NEWSTOP'
                        }];
                        
                        const newStopTimes = [...initialData.stop_times, {
                            trip_id: 'NEW_TRIP',
                            arrival_time: '10:00:00',
                            departure_time: '10:00:00',
                            stop_id: 'NEW_STOP',
                            stop_sequence: '1'
                        }];
                        
                        const newTrips = [...initialData.trips, {
                            route_id: 'NEW_ROUTE',
                            service_id: 'NEW_SERVICE',
                            trip_id: 'NEW_TRIP',
                            trip_headsign: 'New Destination'
                        }];
                        
                        // Add files to zip
                        const routesHeaders = ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type'];
                        const routesLines = [routesHeaders.join(',')];
                        for (const route of newRoutes) {
                            routesLines.push(routesHeaders.map(h => route[h] || '').join(','));
                        }
                        zip.addFile('routes.txt', Buffer.from(routesLines.join('\n')));
                        
                        const stopsHeaders = ['stop_id', 'stop_name', 'stop_lat', 'stop_lon', 'stop_code'];
                        const stopsLines = [stopsHeaders.join(',')];
                        for (const stop of newStops) {
                            stopsLines.push(stopsHeaders.map(h => stop[h] || '').join(','));
                        }
                        zip.addFile('stops.txt', Buffer.from(stopsLines.join('\n')));
                        
                        const stopTimesHeaders = ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence'];
                        const stopTimesLines = [stopTimesHeaders.join(',')];
                        for (const stopTime of newStopTimes) {
                            stopTimesLines.push(stopTimesHeaders.map(h => stopTime[h] || '').join(','));
                        }
                        zip.addFile('stop_times.txt', Buffer.from(stopTimesLines.join('\n')));
                        
                        const tripsHeaders = ['route_id', 'service_id', 'trip_id', 'trip_headsign'];
                        const tripsLines = [tripsHeaders.join(',')];
                        for (const trip of newTrips) {
                            tripsLines.push(tripsHeaders.map(h => trip[h] || '').join(','));
                        }
                        zip.addFile('trips.txt', Buffer.from(tripsLines.join('\n')));
                        
                        const zipPath = path.join(downloadDir, 'GTFS_Realtime.zip');
                        zip.writeZip(zipPath);
                        
                        // Create configuration
                        const config = {
                            enabled: true,
                            url: pathToFileURL(zipPath).href,
                            schedule_interval_hours: 24,
                            retry_attempts: 3,
                            retry_delay_seconds: 1,
                            gtfs_directory: gtfsDir,
                            temp_directory: tempDir,
                            backup_directory: backupDir
                        };
                        
                        // Track API access attempts during update
                        let apiAccessErrors = [];
                        let apiAccessSuccesses = 0;
                        
                        // Start the update process (non-blocking)
                        const updatePromise = performUpdate(config);
                        
                        // While update is in progress, attempt to access the API data
                        // We'll make multiple attempts to ensure we catch the update in progress
                        const accessAttempts = 10;
                        const delayBetweenAttempts = 50; // ms
                        
                        for (let i = 0; i < accessAttempts; i++) {
                            try {
                                // Attempt to access all data accessor functions
                                const routes = gtfsData.getRoutes();
                                const stops = gtfsData.getStops();
                                const stopTimes = gtfsData.getStopTimes();
                                const trips = gtfsData.getTrips();
                                
                                // Verify data is accessible (not null/undefined)
                                if (!routes || !stops || !stopTimes || !trips) {
                                    apiAccessErrors.push(`Attempt ${i + 1}: Data accessor returned null/undefined`);
                                } else if (!Array.isArray(routes) || !Array.isArray(stops) || 
                                           !Array.isArray(stopTimes) || !Array.isArray(trips)) {
                                    apiAccessErrors.push(`Attempt ${i + 1}: Data accessor did not return array`);
                                } else {
                                    // Verify we can iterate over the data without errors
                                    routes.forEach(r => r.route_id);
                                    stops.forEach(s => s.stop_id);
                                    stopTimes.forEach(st => st.trip_id);
                                    trips.forEach(t => t.trip_id);
                                    
                                    apiAccessSuccesses++;
                                }
                            } catch (error) {
                                apiAccessErrors.push(`Attempt ${i + 1}: ${error.message}`);
                            }
                            
                            // Small delay between attempts
                            await new Promise(resolve => setTimeout(resolve, delayBetweenAttempts));
                        }
                        
                        // Wait for update to complete
                        const updateResult = await updatePromise;
                        
                        // Property: API endpoints should continue serving requests during update without errors
                        // All access attempts should have succeeded
                        if (apiAccessErrors.length > 0) {
                            console.log(`API access errors during update: ${apiAccessErrors.join('; ')}`);
                            return false;
                        }
                        
                        // Verify we had successful API accesses
                        if (apiAccessSuccesses === 0) {
                            console.log('No successful API accesses during update');
                            return false;
                        }
                        
                        // Verify the update completed successfully
                        if (updateResult.status !== 'success') {
                            console.log(`Update failed: ${updateResult.error?.message}`);
                            return false;
                        }
                        
                        // Verify data is still accessible after update
                        try {
                            const routesAfterUpdate = gtfsData.getRoutes();
                            const stopsAfterUpdate = gtfsData.getStops();
                            const stopTimesAfterUpdate = gtfsData.getStopTimes();
                            const tripsAfterUpdate = gtfsData.getTrips();
                            
                            if (!routesAfterUpdate || !stopsAfterUpdate || 
                                !stopTimesAfterUpdate || !tripsAfterUpdate) {
                                return false;
                            }
                            
                            // Verify data was actually updated (should have the new records)
                            if (routesAfterUpdate.length <= routesBeforeUpdate.length) {
                                console.log('Data was not updated after update process');
                                return false;
                            }
                        } catch (error) {
                            console.log(`API access failed after update: ${error.message}`);
                            return false;
                        }
                        
                        return true;
                        
                    } finally {
                        // Restore console.log
                        console.log = originalLog;
                        
                        // Cleanup: remove test directory
                        if (fs.existsSync(testTempDir)) {
                            fs.rmSync(testTempDir, { recursive: true, force: true });
                        }
                    }
                }
            ),
            { numRuns: 100 } // Run 100 iterations as specified in design
        );
    }, 120000); // 120 second timeout for async property test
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
