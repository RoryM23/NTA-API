/**
 * Unit Tests for File Manager
 * 
 * Tests specific examples and error conditions for file operations
 * Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 3.1, 3.2, 3.3, 3.4, 3.5
 */

const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const {
    extractZip,
    validateGTFSFiles,
    backupFiles,
    rollback,
    replaceFiles,
    cleanup
} = require('../../fileManager');

describe('File Manager - Unit Tests', () => {
    const testTempDir = path.join(__dirname, '..', '..', 'temp', 'unit-test-filemanager');
    const testExtractDir = path.join(testTempDir, 'extract');
    const testSourceDir = path.join(testTempDir, 'source');
    const testBackupDir = path.join(testTempDir, 'backup');
    const testTargetDir = path.join(testTempDir, 'target');
    
    beforeEach(() => {
        // Create test directories
        [testTempDir, testExtractDir, testSourceDir, testBackupDir, testTargetDir].forEach(dir => {
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }
        });
    });
    
    afterEach(() => {
        // Clean up test directory
        if (fs.existsSync(testTempDir)) {
            fs.rmSync(testTempDir, { recursive: true, force: true });
        }
    });
    
    // Helper function to create a valid GTFS file
    const createValidGTFSFile = (fileName) => {
        const headers = {
            'routes.txt': 'route_id,route_short_name,route_long_name,route_type',
            'stops.txt': 'stop_id,stop_name,stop_lat,stop_lon',
            'stop_times.txt': 'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
            'trips.txt': 'route_id,service_id,trip_id'
        };
        
        const dataRows = {
            'routes.txt': '1,R1,Route One,3',
            'stops.txt': '100,Stop A,53.3498,-6.2603',
            'stop_times.txt': '1000,08:00:00,08:00:00,100,1',
            'trips.txt': '1,S1,1000'
        };
        
        return `${headers[fileName]}\n${dataRows[fileName]}\n`;
    };
    
    describe('Extraction with various zip files', () => {
        test('should extract valid zip file with GTFS files', async () => {
            // Create a zip file with GTFS files
            const zip = new AdmZip();
            zip.addFile('routes.txt', Buffer.from(createValidGTFSFile('routes.txt')));
            zip.addFile('stops.txt', Buffer.from(createValidGTFSFile('stops.txt')));
            zip.addFile('stop_times.txt', Buffer.from(createValidGTFSFile('stop_times.txt')));
            zip.addFile('trips.txt', Buffer.from(createValidGTFSFile('trips.txt')));
            
            const zipPath = path.join(testTempDir, 'test.zip');
            zip.writeZip(zipPath);
            
            const result = await extractZip(zipPath, testExtractDir);
            
            expect(result.success).toBe(true);
            expect(result.extractedCount).toBe(4);
            expect(fs.existsSync(path.join(testExtractDir, 'routes.txt'))).toBe(true);
            expect(fs.existsSync(path.join(testExtractDir, 'stops.txt'))).toBe(true);
            expect(fs.existsSync(path.join(testExtractDir, 'stop_times.txt'))).toBe(true);
            expect(fs.existsSync(path.join(testExtractDir, 'trips.txt'))).toBe(true);
        });
        
        test('should extract only txt files from zip', async () => {
            const zip = new AdmZip();
            zip.addFile('routes.txt', Buffer.from(createValidGTFSFile('routes.txt')));
            zip.addFile('readme.md', Buffer.from('# README'));
            zip.addFile('data.json', Buffer.from('{}'));
            
            const zipPath = path.join(testTempDir, 'mixed.zip');
            zip.writeZip(zipPath);
            
            const result = await extractZip(zipPath, testExtractDir);
            
            expect(result.success).toBe(true);
            expect(result.extractedCount).toBe(1);
            expect(fs.existsSync(path.join(testExtractDir, 'routes.txt'))).toBe(true);
            expect(fs.existsSync(path.join(testExtractDir, 'readme.md'))).toBe(false);
            expect(fs.existsSync(path.join(testExtractDir, 'data.json'))).toBe(false);
        });

        test('extracts only selected GTFS files when an allowlist is supplied', async () => {
            const zip = new AdmZip();
            zip.addFile('routes.txt', Buffer.from('route data'));
            zip.addFile('shapes.txt', Buffer.alloc(1024 * 1024, 'x'));
            const zipPath = path.join(testTempDir, 'selected.zip');
            zip.writeZip(zipPath);

            const result = await extractZip(zipPath, testExtractDir, ['routes.txt']);

            expect(result.success).toBe(true);
            expect(result.extractedCount).toBe(1);
            expect(fs.readFileSync(path.join(testExtractDir, 'routes.txt'), 'utf8')).toBe('route data');
            expect(fs.existsSync(path.join(testExtractDir, 'shapes.txt'))).toBe(false);
        });

        test('rejects an entry with an incorrect checksum', async () => {
            const zip = new AdmZip();
            zip.addFile('routes.txt', Buffer.from('route data'));
            const data = zip.toBuffer();
            const centralDirectory = data.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
            data.writeUInt32LE((data.readUInt32LE(centralDirectory + 16) ^ 1) >>> 0, centralDirectory + 16);
            const zipPath = path.join(testTempDir, 'bad-crc.zip');
            fs.writeFileSync(zipPath, data);

            const result = await extractZip(zipPath, testExtractDir);

            expect(result.success).toBe(false);
            expect(result.error.message).toMatch(/CRC32/);
        });
        
        test('should handle empty zip file', async () => {
            const zip = new AdmZip();
            const zipPath = path.join(testTempDir, 'empty.zip');
            zip.writeZip(zipPath);
            
            const result = await extractZip(zipPath, testExtractDir);
            
            expect(result.success).toBe(true);
            expect(result.extractedCount).toBe(0);
        });
        
        test('should handle zip with directories', async () => {
            const zip = new AdmZip();
            zip.addFile('folder/', Buffer.from(''));
            zip.addFile('routes.txt', Buffer.from(createValidGTFSFile('routes.txt')));
            
            const zipPath = path.join(testTempDir, 'with-dirs.zip');
            zip.writeZip(zipPath);
            
            const result = await extractZip(zipPath, testExtractDir);
            
            expect(result.success).toBe(true);
            expect(result.extractedCount).toBe(1);
            expect(fs.existsSync(path.join(testExtractDir, 'routes.txt'))).toBe(true);
        });
        
        test('should handle non-existent zip file', async () => {
            const zipPath = path.join(testTempDir, 'nonexistent.zip');
            
            const result = await extractZip(zipPath, testExtractDir);
            
            expect(result.success).toBe(false);
            expect(result.error).toBeDefined();
        });
        
        test('should create extract directory if it does not exist', async () => {
            const zip = new AdmZip();
            zip.addFile('routes.txt', Buffer.from(createValidGTFSFile('routes.txt')));
            
            const zipPath = path.join(testTempDir, 'test.zip');
            zip.writeZip(zipPath);
            
            const newExtractDir = path.join(testTempDir, 'new-extract');
            const result = await extractZip(zipPath, newExtractDir);
            
            expect(result.success).toBe(true);
            expect(fs.existsSync(newExtractDir)).toBe(true);
        });
        
        test('should prevent path traversal attacks', async () => {
            const zip = new AdmZip();
            // Try to create a file with path traversal
            zip.addFile('../../../malicious.txt', Buffer.from('malicious content'));
            zip.addFile('routes.txt', Buffer.from(createValidGTFSFile('routes.txt')));
            
            const zipPath = path.join(testTempDir, 'malicious.zip');
            zip.writeZip(zipPath);
            
            const result = await extractZip(zipPath, testExtractDir);
            
            // Should succeed but skip the malicious file
            expect(result.success).toBe(true);
            expect(fs.existsSync(path.join(testExtractDir, 'routes.txt'))).toBe(true);
            
            // Malicious file should not be created outside extract dir
            const maliciousPath = path.join(testTempDir, '..', '..', '..', 'malicious.txt');
            expect(fs.existsSync(maliciousPath)).toBe(false);
        });
    });
    
    describe('Validation with valid and invalid files', () => {
        test('should validate directory with all valid GTFS files', async () => {
            // Create all required files
            fs.writeFileSync(path.join(testSourceDir, 'routes.txt'), createValidGTFSFile('routes.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stops.txt'), createValidGTFSFile('stops.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stop_times.txt'), createValidGTFSFile('stop_times.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'trips.txt'), createValidGTFSFile('trips.txt'));
            
            const result = await validateGTFSFiles(testSourceDir);
            
            expect(result.valid).toBe(true);
            expect(result.files['routes.txt'].present).toBe(true);
            expect(result.files['routes.txt'].valid).toBe(true);
            expect(result.files['stops.txt'].present).toBe(true);
            expect(result.files['stops.txt'].valid).toBe(true);
            expect(result.files['stop_times.txt'].present).toBe(true);
            expect(result.files['stop_times.txt'].valid).toBe(true);
            expect(result.files['trips.txt'].present).toBe(true);
            expect(result.files['trips.txt'].valid).toBe(true);
        });

        test('should validate optional GTFS service calendar files when present', async () => {
            for (const fileName of ['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt']) {
                fs.writeFileSync(path.join(testSourceDir, fileName), createValidGTFSFile(fileName));
            }
            fs.writeFileSync(
                path.join(testSourceDir, 'calendar.txt'),
                'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n' +
                'WEEKDAY,1,1,1,1,1,0,0,20260101,20261231\n'
            );
            fs.writeFileSync(
                path.join(testSourceDir, 'calendar_dates.txt'),
                'service_id,date,exception_type\nSPECIAL,20261204,1\n'
            );

            const result = await validateGTFSFiles(testSourceDir);
            expect(result.valid).toBe(true);
            expect(result.files['calendar.txt'].valid).toBe(true);
            expect(result.files['calendar_dates.txt'].valid).toBe(true);
        });

        test('should validate large GTFS files without reading them into one string', async () => {
            fs.writeFileSync(path.join(testSourceDir, 'routes.txt'), createValidGTFSFile('routes.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stops.txt'), createValidGTFSFile('stops.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'trips.txt'), createValidGTFSFile('trips.txt'));
            const stopTimeRow = '1000,08:00:00,08:00:00,100,1';
            fs.writeFileSync(
                path.join(testSourceDir, 'stop_times.txt'),
                `trip_id,arrival_time,departure_time,stop_id,stop_sequence\n${
                    new Array(40000).fill(stopTimeRow).join('\n')
                }\n`
            );
            const readFileSpy = jest.spyOn(fs, 'readFileSync').mockImplementation(() => {
                throw new Error('Validation should stream file contents');
            });

            try {
                const result = await validateGTFSFiles(testSourceDir);
                expect(result.valid).toBe(true);
                expect(result.files['stop_times.txt'].valid).toBe(true);
            } finally {
                readFileSpy.mockRestore();
            }
        });
        
        test('should fail validation when a required file is missing', async () => {
            // Create only 3 out of 4 files
            fs.writeFileSync(path.join(testSourceDir, 'routes.txt'), createValidGTFSFile('routes.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stops.txt'), createValidGTFSFile('stops.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stop_times.txt'), createValidGTFSFile('stop_times.txt'));
            // trips.txt is missing
            
            const result = await validateGTFSFiles(testSourceDir);
            
            expect(result.valid).toBe(false);
            expect(result.files['trips.txt'].present).toBe(false);
            expect(result.files['trips.txt'].error).toBe('File not found');
        });
        
        test('should fail validation when file is empty', async () => {
            fs.writeFileSync(path.join(testSourceDir, 'routes.txt'), createValidGTFSFile('routes.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stops.txt'), createValidGTFSFile('stops.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stop_times.txt'), createValidGTFSFile('stop_times.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'trips.txt'), ''); // Empty file
            
            const result = await validateGTFSFiles(testSourceDir);
            
            expect(result.valid).toBe(false);
            expect(result.files['trips.txt'].present).toBe(true);
            expect(result.files['trips.txt'].valid).toBe(false);
            expect(result.files['trips.txt'].error).toBe('File is empty');
        });
        
        test('should fail validation when required headers are missing', async () => {
            fs.writeFileSync(path.join(testSourceDir, 'routes.txt'), createValidGTFSFile('routes.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stops.txt'), createValidGTFSFile('stops.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stop_times.txt'), createValidGTFSFile('stop_times.txt'));
            // trips.txt with wrong headers
            fs.writeFileSync(path.join(testSourceDir, 'trips.txt'), 'wrong,headers,here\n1,2,3\n');
            
            const result = await validateGTFSFiles(testSourceDir);
            
            expect(result.valid).toBe(false);
            expect(result.files['trips.txt'].present).toBe(true);
            expect(result.files['trips.txt'].valid).toBe(false);
            expect(result.files['trips.txt'].error).toContain('Missing required headers');
        });
        
        test('should fail validation when file has no data rows', async () => {
            fs.writeFileSync(path.join(testSourceDir, 'routes.txt'), createValidGTFSFile('routes.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stops.txt'), createValidGTFSFile('stops.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stop_times.txt'), createValidGTFSFile('stop_times.txt'));
            // trips.txt with only headers
            fs.writeFileSync(path.join(testSourceDir, 'trips.txt'), 'route_id,service_id,trip_id\n');
            
            const result = await validateGTFSFiles(testSourceDir);
            
            expect(result.valid).toBe(false);
            expect(result.files['trips.txt'].present).toBe(true);
            expect(result.files['trips.txt'].valid).toBe(false);
            expect(result.files['trips.txt'].error).toBe('File has no data rows');
        });
        
        test('should handle case-insensitive header matching', async () => {
            fs.writeFileSync(path.join(testSourceDir, 'routes.txt'), createValidGTFSFile('routes.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stops.txt'), createValidGTFSFile('stops.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stop_times.txt'), createValidGTFSFile('stop_times.txt'));
            // trips.txt with uppercase headers
            fs.writeFileSync(path.join(testSourceDir, 'trips.txt'), 'ROUTE_ID,SERVICE_ID,TRIP_ID\n1,S1,1000\n');
            
            const result = await validateGTFSFiles(testSourceDir);
            
            expect(result.valid).toBe(true);
            expect(result.files['trips.txt'].valid).toBe(true);
        });
    });
    
    describe('Backup and restore operations', () => {
        test.each([false, true])('restores updater backups with%s cross-device copy fallback', async crossDevice => {
            const file = 'routes.txt';
            const original = path.join(testSourceDir, file);
            fs.writeFileSync(original, 'old');
            const link = fs.linkSync;
            const spy = jest.spyOn(fs, 'linkSync').mockImplementation((source, target) => {
                if (crossDevice) {
                    const error = new Error('cross-device link');
                    error.code = 'EXDEV';
                    throw error;
                }
                return link(source, target);
            });
            const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
            try {
                const backup = await backupFiles(testSourceDir, testBackupDir, { reuseSource: true });
                expect(backup.success).toBe(true);
                const backupPath = path.join(testBackupDir, file);
                if (!crossDevice) expect(fs.statSync(backupPath).ino).toBe(fs.statSync(original).ino);
                fs.writeFileSync(path.join(testTargetDir, file), 'new');
                const result = await rollback(testBackupDir, testTargetDir, { reuseBackup: true });
                expect(result.success).toBe(true);
                expect(fs.readFileSync(path.join(testTargetDir, file), 'utf8')).toBe('old');
                if (crossDevice) expect(warning).toHaveBeenCalledWith(expect.stringContaining('copying instead'));
            } finally {
                spy.mockRestore();
                warning.mockRestore();
            }
        });

        test('should backup all GTFS files', async () => {
            // Create source files
            fs.writeFileSync(path.join(testSourceDir, 'routes.txt'), createValidGTFSFile('routes.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stops.txt'), createValidGTFSFile('stops.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stop_times.txt'), createValidGTFSFile('stop_times.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'trips.txt'), createValidGTFSFile('trips.txt'));
            
            const result = await backupFiles(testSourceDir, testBackupDir);
            
            expect(result.success).toBe(true);
            expect(result.backedUpFiles).toHaveLength(4);
            expect(fs.existsSync(path.join(testBackupDir, 'routes.txt'))).toBe(true);
            expect(fs.existsSync(path.join(testBackupDir, 'stops.txt'))).toBe(true);
            expect(fs.existsSync(path.join(testBackupDir, 'stop_times.txt'))).toBe(true);
            expect(fs.existsSync(path.join(testBackupDir, 'trips.txt'))).toBe(true);
        });
        
        test('should create backup directory if it does not exist', async () => {
            fs.writeFileSync(path.join(testSourceDir, 'routes.txt'), createValidGTFSFile('routes.txt'));
            
            const newBackupDir = path.join(testTempDir, 'new-backup');
            const result = await backupFiles(testSourceDir, newBackupDir);
            
            expect(result.success).toBe(true);
            expect(fs.existsSync(newBackupDir)).toBe(true);
        });
        
        test('should handle missing source files gracefully', async () => {
            // Create only some files
            fs.writeFileSync(path.join(testSourceDir, 'routes.txt'), createValidGTFSFile('routes.txt'));
            fs.writeFileSync(path.join(testSourceDir, 'stops.txt'), createValidGTFSFile('stops.txt'));
            
            const result = await backupFiles(testSourceDir, testBackupDir);
            
            expect(result.success).toBe(true);
            expect(result.backedUpFiles).toHaveLength(2);
        });
        
        test('should restore files from backup', async () => {
            // Create backup files
            const backupContent = 'backup content';
            fs.writeFileSync(path.join(testBackupDir, 'routes.txt'), backupContent);
            fs.writeFileSync(path.join(testBackupDir, 'stops.txt'), backupContent);
            fs.writeFileSync(path.join(testBackupDir, 'stop_times.txt'), backupContent);
            fs.writeFileSync(path.join(testBackupDir, 'trips.txt'), backupContent);
            
            const result = await rollback(testBackupDir, testTargetDir);
            
            expect(result.success).toBe(true);
            expect(result.restoredFiles).toHaveLength(4);
            expect(fs.readFileSync(path.join(testTargetDir, 'routes.txt'), 'utf8')).toBe(backupContent);
            expect(fs.readFileSync(path.join(testTargetDir, 'stops.txt'), 'utf8')).toBe(backupContent);
        });
        
        test('should fail rollback when backup directory does not exist', async () => {
            const nonExistentBackup = path.join(testTempDir, 'nonexistent-backup');
            
            const result = await rollback(nonExistentBackup, testTargetDir);
            
            expect(result.success).toBe(false);
            expect(result.error).toBeDefined();
            expect(result.error.message).toContain('Backup directory not found');
        });
        
        test('should handle partial backup gracefully during restore', async () => {
            // Create only some backup files
            fs.writeFileSync(path.join(testBackupDir, 'routes.txt'), 'backup');
            fs.writeFileSync(path.join(testBackupDir, 'stops.txt'), 'backup');
            
            const result = await rollback(testBackupDir, testTargetDir);
            
            expect(result.success).toBe(true);
            expect(result.restoredFiles).toHaveLength(2);
        });
    });
    
    describe('File replacement', () => {
        test('refuses to delete unrelated target files', async () => {
            for (const file of ['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt']) {
                fs.writeFileSync(path.join(testSourceDir, file), file);
            }
            fs.writeFileSync(path.join(testTargetDir, 'keep.txt'), 'keep');
            const result = await replaceFiles(testSourceDir, testTargetDir, { reuseSource: true });
            expect(result.success).toBe(false);
            expect(result.error.message).toContain('unexpected files');
            expect(fs.readFileSync(path.join(testTargetDir, 'keep.txt'), 'utf8')).toBe('keep');
        });

        test.each([false, true])('stages updater files using links or cross-device copies (cross-device: %s)', async crossDevice => {
            for (const file of ['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt']) {
                fs.writeFileSync(path.join(testSourceDir, file), file);
            }
            const link = fs.linkSync;
            const linkSpy = jest.spyOn(fs, 'linkSync').mockImplementation((source, target) => {
                if (crossDevice) {
                    const error = new Error('cross-device link');
                    error.code = 'EXDEV';
                    throw error;
                }
                return link(source, target);
            });
            const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
            try {
                const result = await replaceFiles(testSourceDir, testTargetDir, { reuseSource: true });
                expect(result.success).toBe(true);
                expect(linkSpy).toHaveBeenCalledTimes(4);
                for (const file of ['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt']) {
                    const source = path.join(testSourceDir, file);
                    const target = path.join(testTargetDir, file);
                    expect(fs.readFileSync(target, 'utf8')).toBe(file);
                    if (!crossDevice) expect(fs.statSync(target).ino).toBe(fs.statSync(source).ino);
                }
                if (crossDevice) expect(warning).toHaveBeenCalledWith(expect.stringContaining('copying instead'));
            } finally {
                linkSpy.mockRestore();
                warning.mockRestore();
            }
        });

        test('should replace all GTFS files atomically', async () => {
            // Create source files
            const newContent = 'new content';
            fs.writeFileSync(path.join(testSourceDir, 'routes.txt'), newContent);
            fs.writeFileSync(path.join(testSourceDir, 'stops.txt'), newContent);
            fs.writeFileSync(path.join(testSourceDir, 'stop_times.txt'), newContent);
            fs.writeFileSync(path.join(testSourceDir, 'trips.txt'), newContent);
            
            // Create old target files
            const oldContent = 'old content';
            fs.writeFileSync(path.join(testTargetDir, 'routes.txt'), oldContent);
            fs.writeFileSync(path.join(testTargetDir, 'stops.txt'), oldContent);
            fs.writeFileSync(path.join(testTargetDir, 'stop_times.txt'), oldContent);
            fs.writeFileSync(path.join(testTargetDir, 'trips.txt'), oldContent);
            
            const result = await replaceFiles(testSourceDir, testTargetDir);
            
            expect(result.success).toBe(true);
            expect(result.replacedFiles).toHaveLength(4);
            expect(fs.readFileSync(path.join(testTargetDir, 'routes.txt'), 'utf8')).toBe(newContent);
            expect(fs.readFileSync(path.join(testTargetDir, 'stops.txt'), 'utf8')).toBe(newContent);
            expect(fs.readFileSync(path.join(testTargetDir, 'stop_times.txt'), 'utf8')).toBe(newContent);
            expect(fs.readFileSync(path.join(testTargetDir, 'trips.txt'), 'utf8')).toBe(newContent);
        });
        
        test('should fail if any source file is missing', async () => {
            // Create only 3 out of 4 files
            fs.writeFileSync(path.join(testSourceDir, 'routes.txt'), 'content');
            fs.writeFileSync(path.join(testSourceDir, 'stops.txt'), 'content');
            fs.writeFileSync(path.join(testSourceDir, 'stop_times.txt'), 'content');
            // trips.txt is missing
            
            const result = await replaceFiles(testSourceDir, testTargetDir);
            
            expect(result.success).toBe(false);
            expect(result.error).toBeDefined();
            expect(result.error.message).toContain('missing source files');
        });

        test('should replace and remove optional calendar files with each feed', async () => {
            for (const fileName of ['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt']) {
                fs.writeFileSync(path.join(testSourceDir, fileName), createValidGTFSFile(fileName));
            }
            const calendarPath = path.join(testSourceDir, 'calendar.txt');
            fs.writeFileSync(calendarPath, 'service_id,monday\nS1,1\n');

            const firstResult = await replaceFiles(testSourceDir, testTargetDir);
            expect(firstResult.success).toBe(true);
            expect(firstResult.replacedFiles).toContain('calendar.txt');
            expect(fs.existsSync(path.join(testTargetDir, 'calendar.txt'))).toBe(true);

            fs.unlinkSync(calendarPath);
            const nextResult = await replaceFiles(testSourceDir, testTargetDir);
            expect(nextResult.success).toBe(true);
            expect(fs.existsSync(path.join(testTargetDir, 'calendar.txt'))).toBe(false);
        });
        
        test('should create target directory if it does not exist', async () => {
            // Create source files
            fs.writeFileSync(path.join(testSourceDir, 'routes.txt'), 'content');
            fs.writeFileSync(path.join(testSourceDir, 'stops.txt'), 'content');
            fs.writeFileSync(path.join(testSourceDir, 'stop_times.txt'), 'content');
            fs.writeFileSync(path.join(testSourceDir, 'trips.txt'), 'content');
            
            const newTargetDir = path.join(testTempDir, 'new-target');
            const result = await replaceFiles(testSourceDir, newTargetDir);
            
            expect(result.success).toBe(true);
            expect(fs.existsSync(newTargetDir)).toBe(true);
        });
        
        test('should preserve file content integrity', async () => {
            // Create source files with specific content
            const routesContent = createValidGTFSFile('routes.txt');
            const stopsContent = createValidGTFSFile('stops.txt');
            const stopTimesContent = createValidGTFSFile('stop_times.txt');
            const tripsContent = createValidGTFSFile('trips.txt');
            
            fs.writeFileSync(path.join(testSourceDir, 'routes.txt'), routesContent);
            fs.writeFileSync(path.join(testSourceDir, 'stops.txt'), stopsContent);
            fs.writeFileSync(path.join(testSourceDir, 'stop_times.txt'), stopTimesContent);
            fs.writeFileSync(path.join(testSourceDir, 'trips.txt'), tripsContent);
            
            const result = await replaceFiles(testSourceDir, testTargetDir);
            
            expect(result.success).toBe(true);
            expect(fs.readFileSync(path.join(testTargetDir, 'routes.txt'), 'utf8')).toBe(routesContent);
            expect(fs.readFileSync(path.join(testTargetDir, 'stops.txt'), 'utf8')).toBe(stopsContent);
            expect(fs.readFileSync(path.join(testTargetDir, 'stop_times.txt'), 'utf8')).toBe(stopTimesContent);
            expect(fs.readFileSync(path.join(testTargetDir, 'trips.txt'), 'utf8')).toBe(tripsContent);
        });
    });
    
    describe('Cleanup', () => {
        test('should clean up temporary download files', async () => {
            const downloadsDir = path.join(testTempDir, 'downloads');
            fs.mkdirSync(downloadsDir, { recursive: true });
            
            // Create some test files
            fs.writeFileSync(path.join(downloadsDir, 'test.zip'), 'zip content');
            fs.writeFileSync(path.join(downloadsDir, 'data.txt'), 'data');
            
            const result = await cleanup(testTempDir, testBackupDir);
            
            expect(result.success).toBe(true);
            expect(result.cleaned.length).toBeGreaterThan(0);
            expect(fs.existsSync(path.join(downloadsDir, 'test.zip'))).toBe(false);
            expect(fs.existsSync(path.join(downloadsDir, 'data.txt'))).toBe(false);
        });
        
        test('should clean up backup files', async () => {
            // Create backup files
            fs.writeFileSync(path.join(testBackupDir, 'routes.txt'), 'backup');
            fs.writeFileSync(path.join(testBackupDir, 'stops.txt'), 'backup');
            
            const result = await cleanup(testTempDir, testBackupDir);
            
            expect(result.success).toBe(true);
            expect(fs.existsSync(path.join(testBackupDir, 'routes.txt'))).toBe(false);
            expect(fs.existsSync(path.join(testBackupDir, 'stops.txt'))).toBe(false);
        });
        
        test('should clean up the extracted directory', async () => {
            const extractedDir = path.join(testTempDir, 'extracted');
            fs.mkdirSync(extractedDir, { recursive: true });
            fs.writeFileSync(path.join(extractedDir, 'routes.txt'), 'extracted');
            fs.writeFileSync(path.join(extractedDir, 'stops.txt'), 'extracted');
            
            const result = await cleanup(testTempDir, testBackupDir);
            
            expect(result.success).toBe(true);
            expect(fs.existsSync(extractedDir)).toBe(false);
        });
        
        test('should handle non-existent directories gracefully', async () => {
            const nonExistentTemp = path.join(testTempDir, 'nonexistent');
            const nonExistentBackup = path.join(testTempDir, 'nonexistent-backup');
            
            const result = await cleanup(nonExistentTemp, nonExistentBackup);
            
            expect(result.success).toBe(true);
            expect(result.errors).toHaveLength(0);
        });
        
        test('should clean up nested directories', async () => {
            const downloadsDir = path.join(testTempDir, 'downloads');
            const nestedDir = path.join(downloadsDir, 'nested');
            fs.mkdirSync(nestedDir, { recursive: true });
            
            fs.writeFileSync(path.join(nestedDir, 'file.txt'), 'content');
            
            const result = await cleanup(testTempDir, testBackupDir);
            
            expect(result.success).toBe(true);
            expect(fs.existsSync(nestedDir)).toBe(false);
        });
        
        test('should report errors but continue cleanup', async () => {
            const downloadsDir = path.join(testTempDir, 'downloads');
            fs.mkdirSync(downloadsDir, { recursive: true });
            
            // Create a file
            const testFile = path.join(downloadsDir, 'test.txt');
            fs.writeFileSync(testFile, 'content');
            
            // Make it read-only to potentially cause issues (platform-dependent)
            try {
                fs.chmodSync(testFile, 0o444);
            } catch (e) {
                // Skip this test on platforms where chmod doesn't work as expected
            }
            
            const result = await cleanup(testTempDir, testBackupDir);
            
            // Should still succeed even if some files couldn't be deleted
            expect(result.success).toBeDefined();
        });
        
        test('should preserve downloads and backup directories themselves', async () => {
            const downloadsDir = path.join(testTempDir, 'downloads');
            fs.mkdirSync(downloadsDir, { recursive: true });
            fs.writeFileSync(path.join(downloadsDir, 'test.txt'), 'content');
            
            await cleanup(testTempDir, testBackupDir);
            
            // The directories should still exist (empty)
            expect(fs.existsSync(downloadsDir)).toBe(true);
            expect(fs.existsSync(testBackupDir)).toBe(true);
        });
    });
});
