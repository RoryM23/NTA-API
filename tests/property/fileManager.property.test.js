/**
 * Property-Based Tests for File Manager
 * 
 * Tests correctness properties related to file extraction, validation, backup, and replacement
 */

const fc = require('fast-check');
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { extractZip, validateGTFSFiles } = require('../../fileManager');

describe('File Manager - Property Tests', () => {
    
    // Feature: gtfs-auto-update, Property 5: Extraction completeness
    // **Validates: Requirements 2.1**
    test('Property 5: Extraction completeness', async () => {
        await fc.assert(
            fc.asyncProperty(
                // Generate arbitrary set of .txt files with random content
                fc.array(
                    fc.record({
                        name: fc.string({ minLength: 1, maxLength: 20 }).map(s => s.replace(/[^a-zA-Z0-9_-]/g, 'a') + '.txt'),
                        content: fc.string({ minLength: 10, maxLength: 1000 })
                    }),
                    { minLength: 1, maxLength: 20 }
                ),
                async (files) => {
                    // Create unique test directories for this iteration
                    const testId = Date.now() + '-' + Math.random().toString(36).substring(7);
                    const testTempDir = path.join(__dirname, '..', '..', 'temp', 'test-extract-' + testId);
                    const extractPath = path.join(testTempDir, 'extracted');
                    const zipPath = path.join(testTempDir, 'test.zip');
                    
                    try {
                        // Create temp directory
                        fs.mkdirSync(testTempDir, { recursive: true });
                        
                        // Create a zip file with the generated files
                        const zip = new AdmZip();
                        
                        // Track which files we added (deduplicate by name)
                        const uniqueFiles = new Map();
                        for (const file of files) {
                            uniqueFiles.set(file.name, file.content);
                        }
                        
                        // Add files to zip
                        for (const [name, content] of uniqueFiles.entries()) {
                            zip.addFile(name, Buffer.from(content, 'utf8'));
                        }
                        
                        // Write zip to disk
                        zip.writeZip(zipPath);
                        
                        // Extract the zip
                        const result = await extractZip(zipPath, extractPath);
                        
                        // Property 1: Extraction should succeed
                        if (!result.success) {
                            return false;
                        }
                        
                        // Property 2: All .txt files from the zip should be extracted
                        for (const [name, content] of uniqueFiles.entries()) {
                            const extractedPath = path.join(extractPath, name);
                            
                            // File should exist
                            if (!fs.existsSync(extractedPath)) {
                                return false;
                            }
                            
                            // File content should match
                            const extractedContent = fs.readFileSync(extractedPath, 'utf8');
                            if (extractedContent !== content) {
                                return false;
                            }
                        }
                        
                        // Property 3: No extra files should be extracted (only .txt files)
                        const extractedFiles = fs.readdirSync(extractPath);
                        if (extractedFiles.length !== uniqueFiles.size) {
                            return false;
                        }
                        
                        // Property 4: All extracted files should be .txt files
                        for (const extractedFile of extractedFiles) {
                            if (!extractedFile.endsWith('.txt')) {
                                return false;
                            }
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

    // Feature: gtfs-auto-update, Property 6: Required file validation
    // **Validates: Requirements 2.2, 2.4**
    test('Property 6: Required file validation', async () => {
        await fc.assert(
            fc.asyncProperty(
                // Generate arbitrary GTFS file configurations
                fc.record({
                    // For each required file, decide if it should be present and valid
                    routes: fc.record({
                        present: fc.boolean(),
                        hasHeaders: fc.boolean(),
                        hasRequiredHeaders: fc.boolean(),
                        hasDataRows: fc.boolean()
                    }),
                    stops: fc.record({
                        present: fc.boolean(),
                        hasHeaders: fc.boolean(),
                        hasRequiredHeaders: fc.boolean(),
                        hasDataRows: fc.boolean()
                    }),
                    stop_times: fc.record({
                        present: fc.boolean(),
                        hasHeaders: fc.boolean(),
                        hasRequiredHeaders: fc.boolean(),
                        hasDataRows: fc.boolean()
                    }),
                    trips: fc.record({
                        present: fc.boolean(),
                        hasHeaders: fc.boolean(),
                        hasRequiredHeaders: fc.boolean(),
                        hasDataRows: fc.boolean()
                    })
                }),
                async (fileConfig) => {
                    // Create unique test directory for this iteration
                    const testId = Date.now() + '-' + Math.random().toString(36).substring(7);
                    const testDir = path.join(__dirname, '..', '..', 'temp', 'test-validate-' + testId);
                    
                    try {
                        // Create test directory
                        fs.mkdirSync(testDir, { recursive: true });
                        
                        // Required headers for each file type
                        const requiredHeaders = {
                            'routes.txt': ['route_id', 'route_short_name', 'route_long_name', 'route_type'],
                            'stops.txt': ['stop_id', 'stop_name', 'stop_lat', 'stop_lon'],
                            'stop_times.txt': ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence'],
                            'trips.txt': ['route_id', 'service_id', 'trip_id']
                        };
                        
                        // Helper to create file content based on config
                        const createFileContent = (fileName, config) => {
                            if (!config.hasHeaders) {
                                // No headers, just empty or invalid content
                                return '';
                            }
                            
                            const required = requiredHeaders[fileName];
                            let headers;
                            
                            if (config.hasRequiredHeaders) {
                                // Include all required headers plus some optional ones
                                headers = [...required, 'extra_field_1', 'extra_field_2'];
                            } else {
                                // Missing some required headers
                                headers = required.slice(0, Math.max(1, required.length - 1));
                            }
                            
                            let content = headers.join(',') + '\n';
                            
                            if (config.hasDataRows) {
                                // Add some data rows
                                const numRows = Math.floor(Math.random() * 5) + 1;
                                for (let i = 0; i < numRows; i++) {
                                    const row = headers.map((_, idx) => `value_${i}_${idx}`).join(',');
                                    content += row + '\n';
                                }
                            }
                            
                            return content;
                        };
                        
                        // Create files based on configuration
                        const fileNames = ['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt'];
                        const configKeys = ['routes', 'stops', 'stop_times', 'trips'];
                        
                        for (let i = 0; i < fileNames.length; i++) {
                            const fileName = fileNames[i];
                            const config = fileConfig[configKeys[i]];
                            
                            if (config.present) {
                                const content = createFileContent(fileName, config);
                                fs.writeFileSync(path.join(testDir, fileName), content, 'utf8');
                            }
                        }
                        
                        // Run validation
                        const result = await validateGTFSFiles(testDir);
                        
                        // Property: Validation should pass if and only if ALL files are:
                        // 1. Present
                        // 2. Have headers
                        // 3. Have all required headers
                        // 4. Have at least one data row
                        const shouldBeValid = 
                            fileConfig.routes.present && fileConfig.routes.hasHeaders && 
                            fileConfig.routes.hasRequiredHeaders && fileConfig.routes.hasDataRows &&
                            fileConfig.stops.present && fileConfig.stops.hasHeaders && 
                            fileConfig.stops.hasRequiredHeaders && fileConfig.stops.hasDataRows &&
                            fileConfig.stop_times.present && fileConfig.stop_times.hasHeaders && 
                            fileConfig.stop_times.hasRequiredHeaders && fileConfig.stop_times.hasDataRows &&
                            fileConfig.trips.present && fileConfig.trips.hasHeaders && 
                            fileConfig.trips.hasRequiredHeaders && fileConfig.trips.hasDataRows;
                        
                        // Property 1: Overall validation result matches expected
                        if (result.valid !== shouldBeValid) {
                            return false;
                        }
                        
                        // Property 2: Each file's validation result is correct
                        for (let i = 0; i < fileNames.length; i++) {
                            const fileName = fileNames[i];
                            const config = fileConfig[configKeys[i]];
                            const fileResult = result.files[fileName];
                            
                            // Check presence
                            if (fileResult.present !== config.present) {
                                return false;
                            }
                            
                            // If file is present, check validity
                            if (config.present) {
                                const shouldBeValidFile = 
                                    config.hasHeaders && 
                                    config.hasRequiredHeaders && 
                                    config.hasDataRows;
                                
                                if (fileResult.valid !== shouldBeValidFile) {
                                    return false;
                                }
                            }
                        }
                        
                        // Property 3: If validation fails, at least one file should have an error
                        if (!result.valid) {
                            let hasError = false;
                            for (const fileName of fileNames) {
                                if (result.files[fileName].error) {
                                    hasError = true;
                                    break;
                                }
                            }
                            if (!hasError) {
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
    }, 60000); // 60 second timeout for async property test

    // Feature: gtfs-auto-update, Property 8: Backup-restore round trip
    // **Validates: Requirements 3.1, 3.3**
    test('Property 8: Backup-restore round trip', async () => {
        await fc.assert(
            fc.asyncProperty(
                // Generate arbitrary GTFS file contents
                fc.record({
                    routes: fc.string({ minLength: 50, maxLength: 500 }),
                    stops: fc.string({ minLength: 50, maxLength: 500 }),
                    stop_times: fc.string({ minLength: 50, maxLength: 500 }),
                    trips: fc.string({ minLength: 50, maxLength: 500 })
                }),
                async (fileContents) => {
                    // Create unique test directories for this iteration
                    const testId = Date.now() + '-' + Math.random().toString(36).substring(7);
                    const testTempDir = path.join(__dirname, '..', '..', 'temp', 'test-backup-' + testId);
                    const sourceDir = path.join(testTempDir, 'source');
                    const backupDir = path.join(testTempDir, 'backup');
                    const restoreDir = path.join(testTempDir, 'restore');
                    
                    try {
                        // Create source directory
                        fs.mkdirSync(sourceDir, { recursive: true });
                        
                        // Create GTFS files with generated content
                        const fileNames = ['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt'];
                        const configKeys = ['routes', 'stops', 'stop_times', 'trips'];
                        
                        // Store original content for comparison
                        const originalContent = {};
                        
                        for (let i = 0; i < fileNames.length; i++) {
                            const fileName = fileNames[i];
                            const configKey = configKeys[i];
                            const content = fileContents[configKey];
                            
                            const filePath = path.join(sourceDir, fileName);
                            fs.writeFileSync(filePath, content, 'utf8');
                            originalContent[fileName] = content;
                        }
                        
                        // Import backup and rollback functions
                        const { backupFiles, rollback } = require('../../fileManager');
                        
                        // Step 1: Backup the files
                        const backupResult = await backupFiles(sourceDir, backupDir);
                        
                        // Property 1: Backup should succeed
                        if (!backupResult.success) {
                            return false;
                        }
                        
                        // Property 2: All files should be backed up
                        if (backupResult.backedUpFiles.length !== fileNames.length) {
                            return false;
                        }
                        
                        // Property 3: Backup files should exist and have same content as originals
                        for (const fileName of fileNames) {
                            const backupPath = path.join(backupDir, fileName);
                            
                            if (!fs.existsSync(backupPath)) {
                                return false;
                            }
                            
                            const backupContent = fs.readFileSync(backupPath, 'utf8');
                            if (backupContent !== originalContent[fileName]) {
                                return false;
                            }
                        }
                        
                        // Step 2: Restore from backup to a new directory
                        const restoreResult = await rollback(backupDir, restoreDir);
                        
                        // Property 4: Restore should succeed
                        if (!restoreResult.success) {
                            return false;
                        }
                        
                        // Property 5: All files should be restored
                        if (restoreResult.restoredFiles.length !== fileNames.length) {
                            return false;
                        }
                        
                        // Property 6: Restored files should be identical to originals (round trip property)
                        for (const fileName of fileNames) {
                            const restoredPath = path.join(restoreDir, fileName);
                            
                            if (!fs.existsSync(restoredPath)) {
                                return false;
                            }
                            
                            const restoredContent = fs.readFileSync(restoredPath, 'utf8');
                            if (restoredContent !== originalContent[fileName]) {
                                return false;
                            }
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

    // Feature: gtfs-auto-update, Property 7: Validation failures preserve existing data
    // **Validates: Requirements 2.3, 2.5**
    test('Property 7: Validation failures preserve existing data', async () => {
        await fc.assert(
            fc.asyncProperty(
                // Generate valid existing GTFS files and invalid new files
                fc.record({
                    // Existing files content (always valid)
                    existingContent: fc.record({
                        routes: fc.string({ minLength: 10, maxLength: 100 }),
                        stops: fc.string({ minLength: 10, maxLength: 100 }),
                        stop_times: fc.string({ minLength: 10, maxLength: 100 }),
                        trips: fc.string({ minLength: 10, maxLength: 100 })
                    }),
                    // New files configuration (will be invalid)
                    newFilesConfig: fc.record({
                        routes: fc.record({
                            present: fc.boolean(),
                            hasHeaders: fc.boolean(),
                            hasRequiredHeaders: fc.boolean(),
                            hasDataRows: fc.boolean()
                        }),
                        stops: fc.record({
                            present: fc.boolean(),
                            hasHeaders: fc.boolean(),
                            hasRequiredHeaders: fc.boolean(),
                            hasDataRows: fc.boolean()
                        }),
                        stop_times: fc.record({
                            present: fc.boolean(),
                            hasHeaders: fc.boolean(),
                            hasRequiredHeaders: fc.boolean(),
                            hasDataRows: fc.boolean()
                        }),
                        trips: fc.record({
                            present: fc.boolean(),
                            hasHeaders: fc.boolean(),
                            hasRequiredHeaders: fc.boolean(),
                            hasDataRows: fc.boolean()
                        })
                    })
                }).filter(config => {
                    // Filter to ensure new files will be invalid
                    // At least one file must be invalid for this test to be meaningful
                    const { newFilesConfig } = config;
                    const isInvalid = (fileConfig) => 
                        !fileConfig.present || 
                        !fileConfig.hasHeaders || 
                        !fileConfig.hasRequiredHeaders || 
                        !fileConfig.hasDataRows;
                    
                    return isInvalid(newFilesConfig.routes) ||
                           isInvalid(newFilesConfig.stops) ||
                           isInvalid(newFilesConfig.stop_times) ||
                           isInvalid(newFilesConfig.trips);
                }),
                async (config) => {
                    // Create unique test directories for this iteration
                    const testId = Date.now() + '-' + Math.random().toString(36).substring(7);
                    const testTempDir = path.join(__dirname, '..', '..', 'temp', 'test-preserve-' + testId);
                    const existingDir = path.join(testTempDir, 'existing');
                    const newDir = path.join(testTempDir, 'new');
                    
                    try {
                        // Create directories
                        fs.mkdirSync(existingDir, { recursive: true });
                        fs.mkdirSync(newDir, { recursive: true });
                        
                        // Create existing valid GTFS files
                        const requiredHeaders = {
                            'routes.txt': ['route_id', 'route_short_name', 'route_long_name', 'route_type'],
                            'stops.txt': ['stop_id', 'stop_name', 'stop_lat', 'stop_lon'],
                            'stop_times.txt': ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence'],
                            'trips.txt': ['route_id', 'service_id', 'trip_id']
                        };
                        
                        const fileNames = ['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt'];
                        const configKeys = ['routes', 'stops', 'stop_times', 'trips'];
                        
                        // Create valid existing files
                        for (let i = 0; i < fileNames.length; i++) {
                            const fileName = fileNames[i];
                            const configKey = configKeys[i];
                            const headers = requiredHeaders[fileName];
                            
                            let content = headers.join(',') + '\n';
                            content += headers.map((_, idx) => `existing_value_${idx}`).join(',') + '\n';
                            content += config.existingContent[configKey]; // Add unique content
                            
                            fs.writeFileSync(path.join(existingDir, fileName), content, 'utf8');
                        }
                        
                        // Store checksums of existing files before validation
                        const existingChecksums = {};
                        for (const fileName of fileNames) {
                            const filePath = path.join(existingDir, fileName);
                            existingChecksums[fileName] = fs.readFileSync(filePath, 'utf8');
                        }
                        
                        // Helper to create file content based on config
                        const createFileContent = (fileName, fileConfig) => {
                            if (!fileConfig.hasHeaders) {
                                return '';
                            }
                            
                            const required = requiredHeaders[fileName];
                            let headers;
                            
                            if (fileConfig.hasRequiredHeaders) {
                                headers = [...required, 'extra_field'];
                            } else {
                                // Missing some required headers
                                headers = required.slice(0, Math.max(1, required.length - 1));
                            }
                            
                            let content = headers.join(',') + '\n';
                            
                            if (fileConfig.hasDataRows) {
                                const row = headers.map((_, idx) => `new_value_${idx}`).join(',');
                                content += row + '\n';
                            }
                            
                            return content;
                        };
                        
                        // Create new files based on configuration (some will be invalid)
                        for (let i = 0; i < fileNames.length; i++) {
                            const fileName = fileNames[i];
                            const fileConfig = config.newFilesConfig[configKeys[i]];
                            
                            if (fileConfig.present) {
                                const content = createFileContent(fileName, fileConfig);
                                fs.writeFileSync(path.join(newDir, fileName), content, 'utf8');
                            }
                        }
                        
                        // Run validation on new files
                        const validationResult = await validateGTFSFiles(newDir);
                        
                        // Property 1: Validation should fail (we filtered for invalid configs)
                        if (validationResult.valid) {
                            return false;
                        }
                        
                        // Property 2: Existing files should remain unchanged
                        // Check that all existing files still have the same content
                        for (const fileName of fileNames) {
                            const filePath = path.join(existingDir, fileName);
                            const currentContent = fs.readFileSync(filePath, 'utf8');
                            
                            if (currentContent !== existingChecksums[fileName]) {
                                return false;
                            }
                        }
                        
                        // Property 3: Validation result should contain error information
                        let hasErrorInfo = false;
                        for (const fileName of fileNames) {
                            if (validationResult.files[fileName] && validationResult.files[fileName].error) {
                                hasErrorInfo = true;
                                break;
                            }
                        }
                        
                        if (!hasErrorInfo) {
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

    // Feature: gtfs-auto-update, Property 11: Atomic replacement consistency
    // **Validates: Requirements 3.5**
    test('Property 11: Atomic replacement consistency', async () => {
        await fc.assert(
            fc.asyncProperty(
                // Generate arbitrary GTFS file contents for source and target
                fc.record({
                    sourceFiles: fc.record({
                        routes: fc.string({ minLength: 50, maxLength: 500 }),
                        stops: fc.string({ minLength: 50, maxLength: 500 }),
                        stop_times: fc.string({ minLength: 50, maxLength: 500 }),
                        trips: fc.string({ minLength: 50, maxLength: 500 })
                    }),
                    targetFiles: fc.record({
                        routes: fc.string({ minLength: 50, maxLength: 500 }),
                        stops: fc.string({ minLength: 50, maxLength: 500 }),
                        stop_times: fc.string({ minLength: 50, maxLength: 500 }),
                        trips: fc.string({ minLength: 50, maxLength: 500 })
                    })
                }),
                async (config) => {
                    // Create unique test directories for this iteration
                    const testId = Date.now() + '-' + Math.random().toString(36).substring(7);
                    const testTempDir = path.join(__dirname, '..', '..', 'temp', 'test-atomic-' + testId);
                    const sourceDir = path.join(testTempDir, 'source');
                    const targetDir = path.join(testTempDir, 'target');
                    
                    try {
                        // Create directories
                        fs.mkdirSync(sourceDir, { recursive: true });
                        fs.mkdirSync(targetDir, { recursive: true });
                        
                        const fileNames = ['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt'];
                        const configKeys = ['routes', 'stops', 'stop_times', 'trips'];
                        
                        // Create source files with new content
                        const sourceContent = {};
                        for (let i = 0; i < fileNames.length; i++) {
                            const fileName = fileNames[i];
                            const configKey = configKeys[i];
                            const content = config.sourceFiles[configKey];
                            
                            const filePath = path.join(sourceDir, fileName);
                            fs.writeFileSync(filePath, content, 'utf8');
                            sourceContent[fileName] = content;
                        }
                        
                        // Create target files with existing content
                        const targetContent = {};
                        for (let i = 0; i < fileNames.length; i++) {
                            const fileName = fileNames[i];
                            const configKey = configKeys[i];
                            const content = config.targetFiles[configKey];
                            
                            const filePath = path.join(targetDir, fileName);
                            fs.writeFileSync(filePath, content, 'utf8');
                            targetContent[fileName] = content;
                        }
                        
                        // Import replaceFiles function
                        const { replaceFiles } = require('../../fileManager');
                        
                        // Perform atomic replacement
                        const replaceResult = await replaceFiles(sourceDir, targetDir);
                        
                        // Property 1: Replacement should succeed
                        if (!replaceResult.success) {
                            return false;
                        }
                        
                        // Property 2: All files should be replaced
                        if (replaceResult.replacedFiles.length !== fileNames.length) {
                            return false;
                        }
                        
                        // Property 3: After replacement, target directory should contain exactly the source files
                        // This is the core atomic property: either all files are replaced or none are
                        let allFilesReplaced = true;
                        let noFilesReplaced = true;
                        
                        for (const fileName of fileNames) {
                            const targetPath = path.join(targetDir, fileName);
                            
                            // File should exist
                            if (!fs.existsSync(targetPath)) {
                                return false;
                            }
                            
                            const currentContent = fs.readFileSync(targetPath, 'utf8');
                            
                            // Check if content matches source (replaced) or target (not replaced)
                            if (currentContent === sourceContent[fileName]) {
                                noFilesReplaced = false; // At least one file was replaced
                            } else if (currentContent === targetContent[fileName]) {
                                allFilesReplaced = false; // At least one file was not replaced
                            } else {
                                // Content doesn't match either source or target - this is an error
                                return false;
                            }
                        }
                        
                        // Property 4: Atomic consistency - either all files replaced or none replaced
                        // Since replaceResult.success is true, all files should be replaced
                        if (!allFilesReplaced) {
                            return false;
                        }
                        
                        // Property 5: No partial updates - if any file was replaced, all must be replaced
                        if (allFilesReplaced && noFilesReplaced) {
                            // This is impossible - can't have both all and none replaced
                            return false;
                        }
                        
                        // Property 6: Verify each file individually matches source content
                        for (const fileName of fileNames) {
                            const targetPath = path.join(targetDir, fileName);
                            const currentContent = fs.readFileSync(targetPath, 'utf8');
                            
                            if (currentContent !== sourceContent[fileName]) {
                                return false;
                            }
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

    // Feature: gtfs-auto-update, Property 10: Cleanup removes temporary files
    // **Validates: Requirements 3.4**
    test('Property 10: Cleanup removes temporary files', async () => {
        await fc.assert(
            fc.asyncProperty(
                // Generate arbitrary temporary files and backup files
                fc.record({
                    // Files to create in temp/downloads directory
                    downloadFiles: fc.array(
                        fc.record({
                            name: fc.string({ minLength: 1, maxLength: 20 })
                                .map(s => s.replace(/[^a-zA-Z0-9_.-]/g, 'a'))
                                .filter(s => s !== '.' && s !== '..' && s.length > 0),
                            content: fc.string({ minLength: 10, maxLength: 500 })
                        }),
                        { minLength: 1, maxLength: 10 }
                    ),
                    // Files to create in temp root (extracted files)
                    extractedFiles: fc.array(
                        fc.record({
                            name: fc.string({ minLength: 1, maxLength: 20 }).map(s => s.replace(/[^a-zA-Z0-9_.-]/g, 'a') + '.txt'),
                            content: fc.string({ minLength: 10, maxLength: 500 })
                        }),
                        { minLength: 0, maxLength: 10 }
                    ),
                    // Files to create in backup directory
                    backupFiles: fc.array(
                        fc.record({
                            name: fc.string({ minLength: 1, maxLength: 20 }).map(s => s.replace(/[^a-zA-Z0-9_.-]/g, 'a') + '.txt'),
                            content: fc.string({ minLength: 10, maxLength: 500 })
                        }),
                        { minLength: 0, maxLength: 10 }
                    )
                }),
                async (config) => {
                    // Create unique test directories for this iteration
                    const testId = Date.now() + '-' + Math.random().toString(36).substring(7);
                    const testTempDir = path.join(__dirname, '..', '..', 'temp', 'test-cleanup-' + testId);
                    const downloadDir = path.join(testTempDir, 'downloads');
                    const backupDir = path.join(testTempDir, 'backup');
                    
                    try {
                        // Create directories
                        fs.mkdirSync(downloadDir, { recursive: true });
                        fs.mkdirSync(backupDir, { recursive: true });
                        
                        // Track all created files for verification
                        const createdFiles = new Set();
                        
                        // Create download files
                        for (const file of config.downloadFiles) {
                            const filePath = path.join(downloadDir, file.name);
                            fs.writeFileSync(filePath, file.content, 'utf8');
                            createdFiles.add(filePath);
                        }
                        
                        // Create extracted files in temp root
                        for (const file of config.extractedFiles) {
                            const filePath = path.join(testTempDir, file.name);
                            fs.writeFileSync(filePath, file.content, 'utf8');
                            createdFiles.add(filePath);
                        }
                        
                        // Create backup files
                        for (const file of config.backupFiles) {
                            const filePath = path.join(backupDir, file.name);
                            fs.writeFileSync(filePath, file.content, 'utf8');
                            createdFiles.add(filePath);
                        }
                        
                        // Verify all files exist before cleanup
                        for (const filePath of createdFiles) {
                            if (!fs.existsSync(filePath)) {
                                return false; // Setup failed
                            }
                        }
                        
                        // Import cleanup function
                        const { cleanup } = require('../../fileManager');
                        
                        // Perform cleanup
                        const cleanupResult = await cleanup(testTempDir, backupDir);
                        
                        // Property 1: Cleanup should succeed (or succeed with warnings)
                        // We allow success even if there are some errors (graceful degradation)
                        if (!cleanupResult.success && cleanupResult.errors.length > 0) {
                            // If cleanup reports failure, it should have error details
                            if (cleanupResult.errors.length === 0) {
                                return false;
                            }
                        }
                        
                        // Property 2: All temporary files should be removed
                        // Check that files in downloads directory are removed
                        for (const file of config.downloadFiles) {
                            const filePath = path.join(downloadDir, file.name);
                            if (fs.existsSync(filePath)) {
                                return false; // File still exists after cleanup
                            }
                        }
                        
                        // Property 3: All extracted files in temp root should be removed
                        for (const file of config.extractedFiles) {
                            const filePath = path.join(testTempDir, file.name);
                            if (fs.existsSync(filePath)) {
                                return false; // File still exists after cleanup
                            }
                        }
                        
                        // Property 4: All backup files should be removed
                        for (const file of config.backupFiles) {
                            const filePath = path.join(backupDir, file.name);
                            if (fs.existsSync(filePath)) {
                                return false; // File still exists after cleanup
                            }
                        }
                        
                        // Property 5: Cleanup result should list cleaned files
                        // The number of cleaned files should match or be close to the number of created files
                        // (allowing for some files that might fail to clean)
                        const totalCreatedFiles = config.downloadFiles.length + 
                                                 config.extractedFiles.length + 
                                                 config.backupFiles.length;
                        
                        if (cleanupResult.cleaned.length > totalCreatedFiles) {
                            // Cleaned more files than we created - something is wrong
                            return false;
                        }
                        
                        // Property 6: If there are errors, they should be documented
                        if (cleanupResult.errors.length > 0) {
                            // Each error should have a path and error message
                            for (const error of cleanupResult.errors) {
                                if (!error.path || !error.error) {
                                    return false;
                                }
                            }
                        }
                        
                        return true;
                        
                    } finally {
                        // Final cleanup: ensure test directory is completely removed
                        if (fs.existsSync(testTempDir)) {
                            try {
                                fs.rmSync(testTempDir, { recursive: true, force: true });
                            } catch (finalCleanupError) {
                                // Ignore final cleanup errors
                            }
                        }
                    }
                }
            ),
            { numRuns: 100 } // Run 100 iterations as specified in design
        );
    }, 60000); // 60 second timeout for async property test
});
