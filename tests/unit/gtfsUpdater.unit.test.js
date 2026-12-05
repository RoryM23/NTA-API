/**
 * Unit Tests for GTFS Updater Scheduler
 * 
 * Tests scheduler initialization, execution, manual trigger, and shutdown
 * Requirements: 1.1, 1.5
 */

const fs = require('fs');
const path = require('path');
jest.mock('../../storageManager', () => ({
    ...jest.requireActual('../../storageManager'),
    INDEX_CACHE_ROOT: require('../helpers/indexCache').createIndexRoot(),
    prepareStorage: jest.fn().mockResolvedValue(),
    checkSpace: jest.fn().mockResolvedValue()
}));
const {
    startUpdateScheduler,
    stopUpdateScheduler,
    triggerUpdate,
    performUpdate
} = require('../../gtfsUpdater');
const gtfsData = require('../../gtfsData');
const { INDEX_CACHE_ROOT } = require('../../storageManager');
const { cleanupIndexRoot } = require('../helpers/indexCache');
const nock = require('nock');
const AdmZip = require('adm-zip');

afterAll(() => cleanupIndexRoot(gtfsData, INDEX_CACHE_ROOT));

describe('GTFS Updater Scheduler - Unit Tests', () => {
    const testTempDir = path.join(__dirname, '..', '..', 'temp', 'unit-test-scheduler');
    const testGtfsDir = path.join(testTempDir, 'gtfs');
    const testBackupDir = path.join(testTempDir, 'backup');
    
    // Helper function to create a valid GTFS file
    const createValidGTFSFile = (fileName) => {
        const headers = {
            'routes.txt': 'route_id,route_short_name,route_long_name,route_type',
            'stops.txt': 'stop_id,stop_name,stop_lat,stop_lon',
            'stop_times.txt': 'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
            'trips.txt': 'route_id,service_id,trip_id'
        };
        
        const dataRows = {
            'routes.txt': '1,R1,Route One,3\n2,R2,Route Two,3',
            'stops.txt': '100,Stop A,53.3498,-6.2603\n101,Stop B,53.3500,-6.2600',
            'stop_times.txt': '1000,08:00:00,08:00:00,100,1\n1000,08:05:00,08:05:00,101,2',
            'trips.txt': '1,S1,1000\n2,S1,1001'
        };
        
        return `${headers[fileName]}\n${dataRows[fileName]}\n`;
    };
    
    // Helper function to create a valid GTFS zip file
    const createValidGTFSZip = () => {
        const zip = new AdmZip();
        zip.addFile('routes.txt', Buffer.from(createValidGTFSFile('routes.txt')));
        zip.addFile('stops.txt', Buffer.from(createValidGTFSFile('stops.txt')));
        zip.addFile('stop_times.txt', Buffer.from(createValidGTFSFile('stop_times.txt')));
        zip.addFile('trips.txt', Buffer.from(createValidGTFSFile('trips.txt')));
        return zip.toBuffer();
    };
    
    beforeEach(() => {
        // Create test directories
        [testTempDir, testGtfsDir, testBackupDir].forEach(dir => {
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }
        });
        
        // Create initial GTFS files
        fs.writeFileSync(path.join(testGtfsDir, 'routes.txt'), createValidGTFSFile('routes.txt'));
        fs.writeFileSync(path.join(testGtfsDir, 'stops.txt'), createValidGTFSFile('stops.txt'));
        fs.writeFileSync(path.join(testGtfsDir, 'stop_times.txt'), createValidGTFSFile('stop_times.txt'));
        fs.writeFileSync(path.join(testGtfsDir, 'trips.txt'), createValidGTFSFile('trips.txt'));
        
        // Load initial data
        gtfsData.loadGTFSData(testGtfsDir);
        
        // Stop any existing scheduler
        stopUpdateScheduler();
    });
    
    afterEach(() => {
        // Stop scheduler
        stopUpdateScheduler();
        
        // Clean up test directory
        if (fs.existsSync(testTempDir)) {
            fs.rmSync(testTempDir, { recursive: true, force: true });
        }
        
        // Clean up nock mocks
        nock.cleanAll();
    });
    
    describe('Scheduler initialization', () => {
        test('should start scheduler with valid configuration', () => {
            const config = {
                enabled: true,
                url: 'https://example.com/gtfs.zip',
                schedule_interval_hours: 24,
                retry_attempts: 3,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            // Should not throw
            expect(() => {
                startUpdateScheduler(config);
            }).not.toThrow();
            
            // Clean up
            stopUpdateScheduler();
        });
        
        test('should not start scheduler when disabled in configuration', () => {
            const config = {
                enabled: false,
                url: 'https://example.com/gtfs.zip',
                schedule_interval_hours: 24,
                retry_attempts: 3,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            // Should not throw
            expect(() => {
                startUpdateScheduler(config);
            }).not.toThrow();
        });
        
        test('should handle 24-hour interval', () => {
            const config = {
                enabled: true,
                url: 'https://example.com/gtfs.zip',
                schedule_interval_hours: 24,
                retry_attempts: 3,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            expect(() => {
                startUpdateScheduler(config);
            }).not.toThrow();
            
            stopUpdateScheduler();
        });
        
        test('should handle 12-hour interval', () => {
            const config = {
                enabled: true,
                url: 'https://example.com/gtfs.zip',
                schedule_interval_hours: 12,
                retry_attempts: 3,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            expect(() => {
                startUpdateScheduler(config);
            }).not.toThrow();
            
            stopUpdateScheduler();
        });
        
        test('should handle 6-hour interval', () => {
            const config = {
                enabled: true,
                url: 'https://example.com/gtfs.zip',
                schedule_interval_hours: 6,
                retry_attempts: 3,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            expect(() => {
                startUpdateScheduler(config);
            }).not.toThrow();
            
            stopUpdateScheduler();
        });
        
        test('should handle 1-hour interval', () => {
            const config = {
                enabled: true,
                url: 'https://example.com/gtfs.zip',
                schedule_interval_hours: 1,
                retry_attempts: 3,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            expect(() => {
                startUpdateScheduler(config);
            }).not.toThrow();
            
            stopUpdateScheduler();
        });
        
        test('should handle custom interval', () => {
            const config = {
                enabled: true,
                url: 'https://example.com/gtfs.zip',
                schedule_interval_hours: 8,
                retry_attempts: 3,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            expect(() => {
                startUpdateScheduler(config);
            }).not.toThrow();
            
            stopUpdateScheduler();
        });
        
        test('should stop existing scheduler when starting new one', () => {
            const config = {
                enabled: true,
                url: 'https://example.com/gtfs.zip',
                schedule_interval_hours: 24,
                retry_attempts: 3,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            // Start first scheduler
            startUpdateScheduler(config);
            
            // Start second scheduler - should stop first one
            expect(() => {
                startUpdateScheduler(config);
            }).not.toThrow();
            
            stopUpdateScheduler();
        });
    });
    
    describe('Manual trigger', () => {
        test('should successfully trigger manual update', async () => {
            const testUrl = 'https://example.com/gtfs.zip';
            
            // Mock HTTP response
            nock('https://example.com')
                .get('/gtfs.zip')
                .reply(200, createValidGTFSZip());
            
            const config = {
                enabled: true,
                url: testUrl,
                schedule_interval_hours: 24,
                retry_attempts: 0,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            // Initialize scheduler
            startUpdateScheduler(config);
            
            // Trigger manual update
            const result = await triggerUpdate();
            
            expect(result).toBeDefined();
            expect(result.status).toBe('success');
            expect(result.filesUpdated).toHaveLength(4);
            expect(result.recordCounts).toBeDefined();
            
            stopUpdateScheduler();
        }, 15000);
        
        test('should fail manual trigger when scheduler not initialized', async () => {
            // Ensure scheduler is stopped to clear config
            stopUpdateScheduler();
            
            // Need to clear the module-level updateConfig variable
            // Since we can't directly access it, we'll reload the module
            jest.resetModules();
            const { triggerUpdate: freshTriggerUpdate } = require('../../gtfsUpdater');
            
            await expect(freshTriggerUpdate()).rejects.toThrow('Update scheduler not initialized');
        });
        
        test('should handle manual trigger failure gracefully', async () => {
            const testUrl = 'https://example.com/gtfs.zip';
            
            // Mock HTTP error
            nock('https://example.com')
                .get('/gtfs.zip')
                .reply(500, 'Server Error');
            
            const config = {
                enabled: true,
                url: testUrl,
                schedule_interval_hours: 24,
                retry_attempts: 0,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            // Initialize scheduler
            startUpdateScheduler(config);
            
            // Trigger manual update - should return failed status
            const result = await triggerUpdate();
            
            expect(result).toBeDefined();
            expect(result.status).toBe('failed');
            expect(result.error).toBeDefined();
            
            stopUpdateScheduler();
        }, 10000);
        
        test('should preserve existing data on manual trigger failure', async () => {
            const testUrl = 'https://example.com/gtfs.zip';
            
            // Get initial data counts
            const initialRoutes = gtfsData.getRoutes().length;
            const initialStops = gtfsData.getStops().length;
            
            // Mock HTTP error
            nock('https://example.com')
                .get('/gtfs.zip')
                .reply(404, 'Not Found');
            
            const config = {
                enabled: true,
                url: testUrl,
                schedule_interval_hours: 24,
                retry_attempts: 0,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            // Initialize scheduler
            startUpdateScheduler(config);
            
            // Trigger manual update
            const result = await triggerUpdate();
            
            expect(result.status).toBe('failed');
            
            // Data should be unchanged
            expect(gtfsData.getRoutes().length).toBe(initialRoutes);
            expect(gtfsData.getStops().length).toBe(initialStops);
            
            stopUpdateScheduler();
        }, 10000);
    });
    
    describe('Graceful shutdown', () => {
        test('should stop scheduler gracefully', () => {
            const config = {
                enabled: true,
                url: 'https://example.com/gtfs.zip',
                schedule_interval_hours: 24,
                retry_attempts: 3,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            // Start scheduler
            startUpdateScheduler(config);
            
            // Stop scheduler - should not throw
            expect(() => {
                stopUpdateScheduler();
            }).not.toThrow();
        });
        
        test('should handle stop when no scheduler is running', () => {
            // Stop without starting - should not throw
            expect(() => {
                stopUpdateScheduler();
            }).not.toThrow();
        });
        
        test('should allow restart after stop', () => {
            const config = {
                enabled: true,
                url: 'https://example.com/gtfs.zip',
                schedule_interval_hours: 24,
                retry_attempts: 3,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            // Start, stop, and restart
            startUpdateScheduler(config);
            stopUpdateScheduler();
            
            expect(() => {
                startUpdateScheduler(config);
            }).not.toThrow();
            
            stopUpdateScheduler();
        });
        
        test('should handle multiple stop calls', () => {
            const config = {
                enabled: true,
                url: 'https://example.com/gtfs.zip',
                schedule_interval_hours: 24,
                retry_attempts: 3,
                retry_delay_seconds: 1,
                gtfs_directory: testGtfsDir,
                temp_directory: testTempDir,
                backup_directory: testBackupDir
            };
            
            // Start scheduler
            startUpdateScheduler(config);
            
            // Stop multiple times - should not throw
            expect(() => {
                stopUpdateScheduler();
                stopUpdateScheduler();
                stopUpdateScheduler();
            }).not.toThrow();
        });
    });
});
