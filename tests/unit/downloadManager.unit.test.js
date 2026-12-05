/**
 * Unit Tests for Download Manager
 * 
 * Tests specific examples and error conditions for downloading GTFS zip files
 * Requirements: 1.1, 1.2, 1.3, 1.4
 */

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { downloadZip } = require('../../downloadManager');
const nock = require('nock');

describe('Download Manager - Unit Tests', () => {
    const testTempDir = path.join(__dirname, '..', '..', 'temp', 'unit-test-download');
    
    beforeEach(() => {
        // Create test directory
        if (!fs.existsSync(testTempDir)) {
            fs.mkdirSync(testTempDir, { recursive: true });
        }
    });
    
    afterEach(() => {
        // Clean up test directory
        if (fs.existsSync(testTempDir)) {
            fs.rmSync(testTempDir, { recursive: true, force: true });
        }
        // Clean up nock mocks
        nock.cleanAll();
    });
    
    describe('Successful download with mocked HTTP', () => {
        test('copies a local file from a standards-compliant file URL', async () => {
            const sourcePath = path.join(testTempDir, 'source.zip');
            const sourceContent = Buffer.from('local zip content');
            fs.writeFileSync(sourcePath, sourceContent);

            const result = await downloadZip(pathToFileURL(sourcePath).href, {
                retry_attempts: 0,
                retry_delay_seconds: 1,
                temp_directory: testTempDir
            });

            expect(result.success).toBe(true);
            expect(fs.readFileSync(result.filePath)).toEqual(sourceContent);
        });

        test('should successfully download a zip file', async () => {
            // Mock HTTP response
            const testUrl = 'https://example.com/test.zip';
            const testContent = Buffer.from('test zip content');
            
            nock('https://example.com')
                .get('/test.zip')
                .reply(200, testContent);
            
            const config = {
                retry_attempts: 0,
                retry_delay_seconds: 1,
                temp_directory: testTempDir
            };
            
            const result = await downloadZip(testUrl, config);
            
            expect(result.success).toBe(true);
            expect(result.filePath).toBeDefined();
            expect(fs.existsSync(result.filePath)).toBe(true);
            
            // Verify content
            const savedContent = fs.readFileSync(result.filePath);
            expect(savedContent.equals(testContent)).toBe(true);
        });

        test('preserves the previous download and removes partial data on a write failure', async () => {
            const downloadDir = path.join(testTempDir, 'downloads');
            fs.mkdirSync(downloadDir);
            const existingPath = path.join(downloadDir, 'GTFS_Realtime.zip');
            fs.writeFileSync(existingPath, 'previous archive');
            nock('https://example.com').get('/broken.zip').reply(200, 'new archive');
            const createWriteStream = fs.createWriteStream;
            const writeSpy = jest.spyOn(fs, 'createWriteStream').mockImplementation((...args) => {
                const stream = createWriteStream(...args);
                stream._write = (_chunk, _encoding, callback) => callback(new Error('disk write failed'));
                return stream;
            });

            try {
                const result = await downloadZip('https://example.com/broken.zip', {
                    retry_attempts: 0,
                    retry_delay_seconds: 1,
                    temp_directory: testTempDir
                });
                expect(result.success).toBe(false);
                expect(fs.readFileSync(existingPath, 'utf8')).toBe('previous archive');
                expect(fs.readdirSync(downloadDir)).toEqual(['GTFS_Realtime.zip']);
            } finally {
                writeSpy.mockRestore();
            }
        });
        
        test('should save file to correct location', async () => {
            const testUrl = 'https://example.com/data.zip';
            const testContent = Buffer.from('zip data');
            
            nock('https://example.com')
                .get('/data.zip')
                .reply(200, testContent);
            
            const config = {
                retry_attempts: 0,
                retry_delay_seconds: 1,
                temp_directory: testTempDir
            };
            
            const result = await downloadZip(testUrl, config);
            
            const expectedPath = path.join(testTempDir, 'downloads', 'GTFS_Realtime.zip');
            expect(result.filePath).toBe(expectedPath);
            expect(fs.existsSync(expectedPath)).toBe(true);
        });
        
        test('should create download directory if it does not exist', async () => {
            const testUrl = 'https://example.com/file.zip';
            const testContent = Buffer.from('content');
            
            nock('https://example.com')
                .get('/file.zip')
                .reply(200, testContent);
            
            // Use a non-existent directory
            const newTempDir = path.join(testTempDir, 'new-dir');
            
            const config = {
                retry_attempts: 0,
                retry_delay_seconds: 1,
                temp_directory: newTempDir
            };
            
            const result = await downloadZip(testUrl, config);
            
            expect(result.success).toBe(true);
            expect(fs.existsSync(path.join(newTempDir, 'downloads'))).toBe(true);
            
            // Cleanup
            if (fs.existsSync(newTempDir)) {
                fs.rmSync(newTempDir, { recursive: true, force: true });
            }
        });
        
        test('should handle large file downloads', async () => {
            const testUrl = 'https://example.com/large.zip';
            // Create a larger buffer (1MB)
            const largeContent = Buffer.alloc(1024 * 1024, 'a');
            
            nock('https://example.com')
                .get('/large.zip')
                .reply(200, largeContent);
            
            const config = {
                retry_attempts: 0,
                retry_delay_seconds: 1,
                temp_directory: testTempDir
            };
            
            const result = await downloadZip(testUrl, config);
            
            expect(result.success).toBe(true);
            
            const savedContent = fs.readFileSync(result.filePath);
            expect(savedContent.length).toBe(largeContent.length);
        });
    });
    
    describe('Network error handling', () => {
        test('should handle HTTP 404 error', async () => {
            const testUrl = 'https://example.com/notfound.zip';
            
            nock('https://example.com')
                .get('/notfound.zip')
                .reply(404, 'Not Found');
            
            const config = {
                retry_attempts: 0,
                retry_delay_seconds: 1,
                temp_directory: testTempDir
            };
            
            const result = await downloadZip(testUrl, config);
            
            expect(result.success).toBe(false);
            expect(result.error).toBeDefined();
            expect(result.error.message).toContain('HTTP error');
            expect(result.error.message).toContain('404');
        });
        
        test('should handle HTTP 500 error', async () => {
            const testUrl = 'https://example.com/error.zip';
            
            nock('https://example.com')
                .get('/error.zip')
                .reply(500, 'Internal Server Error');
            
            const config = {
                retry_attempts: 0,
                retry_delay_seconds: 1,
                temp_directory: testTempDir
            };
            
            const result = await downloadZip(testUrl, config);
            
            expect(result.success).toBe(false);
            expect(result.error).toBeDefined();
            expect(result.error.message).toContain('HTTP error');
            expect(result.error.message).toContain('500');
        });
        
        test('should handle network connection errors', async () => {
            const testUrl = 'https://nonexistent-domain-12345.com/test.zip';
            
            // Don't mock - let it fail naturally with ENOTFOUND
            const config = {
                retry_attempts: 0,
                retry_delay_seconds: 1,
                temp_directory: testTempDir
            };
            
            const result = await downloadZip(testUrl, config);
            
            expect(result.success).toBe(false);
            expect(result.error).toBeDefined();
            // Network errors will have error codes
            expect(result.error.code || result.error.type).toBeDefined();
        });
        
        test('should handle connection refused errors', async () => {
            // Use localhost on a port that's unlikely to be open
            const testUrl = 'http://localhost:59999/test.zip';
            
            const config = {
                retry_attempts: 0,
                retry_delay_seconds: 1,
                temp_directory: testTempDir
            };
            
            const result = await downloadZip(testUrl, config);
            
            expect(result.success).toBe(false);
            expect(result.error).toBeDefined();
            // Connection refused will have an error code
            expect(result.error.code || result.error.errno).toBeDefined();
        });
    });
    
    describe('Retry logic and backoff', () => {
        test('should retry on failure with configured attempts', async () => {
            const testUrl = 'https://example.com/test.zip';
            
            // Mock 2 failures then success
            nock('https://example.com')
                .get('/test.zip')
                .reply(500, 'Error');
            
            nock('https://example.com')
                .get('/test.zip')
                .reply(500, 'Error');
            
            nock('https://example.com')
                .get('/test.zip')
                .reply(200, Buffer.from('success'));
            
            const config = {
                retry_attempts: 2,
                retry_delay_seconds: 1,
                temp_directory: testTempDir
            };
            
            const startTime = Date.now();
            const result = await downloadZip(testUrl, config);
            const endTime = Date.now();
            
            expect(result.success).toBe(true);
            
            // Should have taken at least the retry delays (1s + 2s = 3s)
            // Allow 70% tolerance for test environment timing
            const expectedMinTime = (1000 + 2000) * 0.7;
            expect(endTime - startTime).toBeGreaterThanOrEqual(expectedMinTime);
        });
        
        test('should use exponential backoff for retries', async () => {
            const testUrl = 'https://example.com/test.zip';
            
            // Mock 3 failures
            for (let i = 0; i < 3; i++) {
                nock('https://example.com')
                    .get('/test.zip')
                    .reply(500, 'Error');
            }
            
            const config = {
                retry_attempts: 2,
                retry_delay_seconds: 1,
                temp_directory: testTempDir
            };
            
            const startTime = Date.now();
            const result = await downloadZip(testUrl, config);
            const endTime = Date.now();
            
            expect(result.success).toBe(false);
            
            // Exponential backoff: 1s * 2^0 + 1s * 2^1 = 1s + 2s = 3s
            // Allow 70% tolerance
            const expectedMinTime = (1000 + 2000) * 0.7;
            expect(endTime - startTime).toBeGreaterThanOrEqual(expectedMinTime);
        });
        
        test('should succeed on first retry', async () => {
            const testUrl = 'https://example.com/test.zip';
            
            // Mock 1 failure then success
            nock('https://example.com')
                .get('/test.zip')
                .reply(500, 'Error');
            
            nock('https://example.com')
                .get('/test.zip')
                .reply(200, Buffer.from('success'));
            
            const config = {
                retry_attempts: 2,
                retry_delay_seconds: 1,
                temp_directory: testTempDir
            };
            
            const result = await downloadZip(testUrl, config);
            
            expect(result.success).toBe(true);
            expect(fs.existsSync(result.filePath)).toBe(true);
        });
        
        test('should not wait after last failed attempt', async () => {
            const testUrl = 'https://example.com/test.zip';
            
            // Mock all failures
            for (let i = 0; i < 2; i++) {
                nock('https://example.com')
                    .get('/test.zip')
                    .reply(500, 'Error');
            }
            
            const config = {
                retry_attempts: 1,
                retry_delay_seconds: 2,
                temp_directory: testTempDir
            };
            
            const startTime = Date.now();
            const result = await downloadZip(testUrl, config);
            const endTime = Date.now();
            
            expect(result.success).toBe(false);
            
            // Should only wait once (2s), not after the last attempt
            // Total time should be around 2s, not 4s or 6s
            const maxExpectedTime = 2000 * 1.5; // 50% tolerance
            expect(endTime - startTime).toBeLessThan(maxExpectedTime);
        });
    });
    
    describe('Max retry failure handling', () => {
        test('should fail after max retry attempts', async () => {
            const testUrl = 'https://example.com/test.zip';
            
            // Mock all failures
            for (let i = 0; i <= 3; i++) {
                nock('https://example.com')
                    .get('/test.zip')
                    .reply(500, 'Error');
            }
            
            const config = {
                retry_attempts: 3,
                retry_delay_seconds: 1,
                temp_directory: testTempDir
            };
            
            const result = await downloadZip(testUrl, config);
            
            expect(result.success).toBe(false);
            expect(result.error).toBeDefined();
            expect(result.error.message).toContain('HTTP error');
        }, 10000); // Increase timeout to 10 seconds for retry delays
        
        test('should return error object on final failure', async () => {
            const testUrl = 'https://example.com/test.zip';
            
            nock('https://example.com')
                .get('/test.zip')
                .reply(404, 'Not Found');
            
            const config = {
                retry_attempts: 0,
                retry_delay_seconds: 1,
                temp_directory: testTempDir
            };
            
            const result = await downloadZip(testUrl, config);
            
            expect(result.success).toBe(false);
            expect(result.error).toBeDefined();
            expect(result.error).toBeInstanceOf(Error);
            expect(result.error.message).toBeTruthy();
        });
        
        test('should not create file on failure', async () => {
            const testUrl = 'https://example.com/test.zip';
            
            nock('https://example.com')
                .get('/test.zip')
                .reply(500, 'Error');
            
            const config = {
                retry_attempts: 0,
                retry_delay_seconds: 1,
                temp_directory: testTempDir
            };
            
            const result = await downloadZip(testUrl, config);
            
            expect(result.success).toBe(false);
            expect(result.filePath).toBeUndefined();
            
            const expectedPath = path.join(testTempDir, 'downloads', 'GTFS_Realtime.zip');
            expect(fs.existsSync(expectedPath)).toBe(false);
        });
        
        test('should preserve last error after all retries', async () => {
            const testUrl = 'https://example.com/test.zip';
            
            // Different errors for each attempt
            nock('https://example.com')
                .get('/test.zip')
                .reply(500, 'First error');
            
            nock('https://example.com')
                .get('/test.zip')
                .reply(503, 'Second error');
            
            const config = {
                retry_attempts: 1,
                retry_delay_seconds: 1,
                temp_directory: testTempDir
            };
            
            const result = await downloadZip(testUrl, config);
            
            expect(result.success).toBe(false);
            expect(result.error).toBeDefined();
            // Should have the last error (503)
            expect(result.error.message).toContain('503');
        });
    });
});
