/**
 * Property-Based Tests for Download Manager
 * 
 * Tests correctness properties related to downloading and persisting files
 */

const fc = require('fast-check');
const fs = require('fs');
const path = require('path');
const { downloadZip } = require('../../downloadManager');
const nock = require('nock');

describe('Download Manager - Property Tests', () => {
    
    // Clean up any test files after each test
    afterEach(() => {
        nock.cleanAll();
    });
    
    // Feature: gtfs-auto-update, Property 2: Successful downloads persist to disk
    // **Validates: Requirements 1.2**
    test('Property 2: Successful downloads persist to disk', async () => {
        await fc.assert(
            fc.asyncProperty(
                // Generate arbitrary valid zip file content (as buffer)
                fc.uint8Array({ minLength: 100, maxLength: 5000 }),
                async (zipContent) => {
                    // Create a unique test directory for this iteration
                    const testTempDir = path.join(__dirname, '..', '..', 'temp', 'test-download-' + Date.now() + '-' + Math.random().toString(36).substring(7));
                    
                    try {
                        // Setup mock HTTP server with a fixed path
                        const urlPath = '/test/GTFS_Realtime.zip';
                        const testUrl = `https://example.com${urlPath}`;
                        nock('https://example.com')
                            .get(urlPath)
                            .reply(200, Buffer.from(zipContent));
                        
                        // Configure download
                        const config = {
                            retry_attempts: 0, // No retries for successful downloads
                            retry_delay_seconds: 1,
                            temp_directory: testTempDir
                        };
                        
                        // Perform download
                        const result = await downloadZip(testUrl, config);
                        
                        // Property: Successful download should return success=true
                        if (!result.success) {
                            return false;
                        }
                        
                        // Property: Result should include a filePath
                        if (!result.filePath) {
                            return false;
                        }
                        
                        // Property: The file should exist on disk
                        if (!fs.existsSync(result.filePath)) {
                            return false;
                        }
                        
                        // Property: The file should be readable
                        let fileContent;
                        try {
                            fileContent = fs.readFileSync(result.filePath);
                        } catch (error) {
                            return false;
                        }
                        
                        // Property: The file content should match what was downloaded
                        const downloadedBuffer = Buffer.from(zipContent);
                        if (!fileContent.equals(downloadedBuffer)) {
                            return false;
                        }
                        
                        // Property: The file should be in the expected location
                        const expectedPath = path.join(testTempDir, 'downloads', 'GTFS_Realtime.zip');
                        if (result.filePath !== expectedPath) {
                            return false;
                        }
                        
                        return true;
                        
                    } finally {
                        // Cleanup: remove test directory
                        if (fs.existsSync(testTempDir)) {
                            fs.rmSync(testTempDir, { recursive: true, force: true });
                        }
                    }
                }
            ),
            { numRuns: 100 } // Run 100 iterations as specified in design
        );
    }, 60000); // 60 second timeout for async property test
    
    // Feature: gtfs-auto-update, Property 3: Network failures trigger retry with delay
    // **Validates: Requirements 1.3**
    test('Property 3: Network failures trigger retry with delay', async () => {
        await fc.assert(
            fc.asyncProperty(
                // Generate arbitrary retry configuration with smaller values for faster tests
                fc.record({
                    retry_attempts: fc.integer({ min: 1, max: 2 }),
                    retry_delay_seconds: fc.constantFrom(1) // Use 1 second for faster tests
                }),
                async (retryConfig) => {
                    const testTempDir = path.join(__dirname, '..', '..', 'temp', 'test-retry-' + Date.now() + '-' + Math.random().toString(36).substring(7));
                    
                    try {
                        // Setup mock HTTP server that always fails with HTTP 500 error (fails fast)
                        const urlPath = '/test/GTFS_Realtime.zip';
                        const testUrl = `https://example.com${urlPath}`;
                        
                        // Mock all attempts to fail with HTTP 500 error (immediate failure, no timeout)
                        for (let i = 0; i <= retryConfig.retry_attempts; i++) {
                            nock('https://example.com')
                                .get(urlPath)
                                .reply(500, 'Internal Server Error');
                        }
                        
                        const config = {
                            retry_attempts: retryConfig.retry_attempts,
                            retry_delay_seconds: retryConfig.retry_delay_seconds,
                            temp_directory: testTempDir
                        };
                        
                        const startTime = Date.now();
                        
                        // Perform download (should fail and retry)
                        const result = await downloadZip(testUrl, config);
                        
                        const endTime = Date.now();
                        const totalTime = endTime - startTime;
                        
                        // Property 1: Download should fail after all retries
                        if (result.success !== false) {
                            return false;
                        }
                        
                        // Property 2: Should have an error object
                        if (!result.error) {
                            return false;
                        }
                        
                        // Property 3: Total time should be at least the sum of all delays
                        // Calculate expected minimum time (sum of exponential backoff delays)
                        let expectedTotalDelay = 0;
                        for (let i = 0; i < retryConfig.retry_attempts; i++) {
                            expectedTotalDelay += retryConfig.retry_delay_seconds * 1000 * Math.pow(2, i);
                        }
                        
                        // Allow 30% tolerance for timing variations in test environment
                        const minExpectedTime = expectedTotalDelay * 0.7;
                        
                        if (totalTime < minExpectedTime) {
                            return false;
                        }
                        
                        // Property 4: Error should indicate HTTP failure
                        if (!result.error.message || !result.error.message.includes('HTTP error')) {
                            return false;
                        }
                        
                        return true;
                        
                    } finally {
                        // Cleanup
                        if (fs.existsSync(testTempDir)) {
                            fs.rmSync(testTempDir, { recursive: true, force: true });
                        }
                    }
                }
            ),
            { numRuns: 10 } // Reduced runs for faster execution with delays
        );
    }, 30000); // 30 second timeout
});
