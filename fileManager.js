const yauzl = require('yauzl');
const crc32 = require('crc-32');
const fs = require('fs');
const path = require('path');
const { pipeline, Transform } = require('stream');
const { once } = require('events');
const { promisify } = require('util');
const crypto = require('crypto');
const { forEachCsvRow } = require('./csvParser');
const pipelineAsync = promisify(pipeline);

// Required GTFS files
const REQUIRED_GTFS_FILES = ['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt'];
const OPTIONAL_GTFS_FILES = ['calendar.txt', 'calendar_dates.txt'];
const MANAGED_GTFS_FILES = [...REQUIRED_GTFS_FILES, ...OPTIONAL_GTFS_FILES];

// Security limits for zip bomb protection
const MAX_EXTRACTED_SIZE = 1000 * 1024 * 1024;
const MAX_FILE_COUNT = 1000;

/**
 * Extract zip file to temporary directory with security checks
 * @param {string} zipPath - Path to the zip file
 * @param {string} extractPath - Directory to extract files to
 * @param {string[]} [allowedFiles] - Optional list of files to extract
 * @returns {Promise<object>} Result object with success status and optional error
 */
async function extractZip(zipPath, extractPath, allowedFiles) {
    let d = Date.now();
    let zip;
    
    try {
        console.log(`${Date(d)}: -I- Starting zip extraction from ${zipPath} to ${extractPath}`);
        
        // Ensure extract directory exists
        if (!fs.existsSync(extractPath)) {
            fs.mkdirSync(extractPath, { recursive: true });
            d = Date.now();
            console.log(`${Date(d)}: -I- Created extraction directory: ${extractPath}`);
        }
        
        zip = await new Promise((resolve, reject) => {
            yauzl.open(zipPath, { lazyEntries: true, autoClose: false }, (error, opened) => {
                if (error) reject(error);
                else resolve(opened);
            });
        });
        const zipEntries = await new Promise((resolve, reject) => {
            const entries = [];
            zip.on('error', reject);
            zip.on('entry', entry => {
                entries.push(entry);
                if (entries.length > MAX_FILE_COUNT) {
                    reject(new Error(`Zip file contains too many files, maximum allowed is ${MAX_FILE_COUNT}`));
                } else {
                    zip.readEntry();
                }
            });
            zip.on('end', () => resolve(entries));
            zip.readEntry();
        });
        
        d = Date.now();
        console.log(`${Date(d)}: -I- Zip file contains ${zipEntries.length} entries`);
        
        // Security check: file count limit (zip bomb protection)
        if (zipEntries.length > MAX_FILE_COUNT) {
            throw new Error(`Zip file contains too many files (${zipEntries.length}), maximum allowed is ${MAX_FILE_COUNT}`);
        }
        
        // Security check: total uncompressed size (zip bomb protection)
        let totalSize = 0;
        for (const entry of zipEntries) {
            totalSize += entry.uncompressedSize;
        }
        
        if (totalSize > MAX_EXTRACTED_SIZE) {
            const sizeMB = (totalSize / (1024 * 1024)).toFixed(2);
            const maxMB = (MAX_EXTRACTED_SIZE / (1024 * 1024)).toFixed(2);
            throw new Error(`Zip file uncompressed size (${sizeMB} MB) exceeds maximum allowed (${maxMB} MB)`);
        }
        
        d = Date.now();
        console.log(`${Date(d)}: -I- Total uncompressed size: ${(totalSize / 1024).toFixed(2)} KB`);
        
        // Extract only .txt files with path traversal protection
        let extractedCount = 0;
        for (const entry of zipEntries) {
            // Skip directories
            if (entry.fileName.endsWith('/')) {
                continue;
            }
            
            const entryName = entry.fileName;
            
            // Only extract .txt files
            if (!entryName.toLowerCase().endsWith('.txt')) {
                continue;
            }
            
            // Security check: prevent path traversal attacks
            const fileName = path.posix.basename(entryName);
            if (fileName !== entryName && entryName.includes('..')) {
                d = Date.now();
                console.log(`${Date(d)}: -W- Skipping potentially malicious file path: ${entryName}`);
                continue;
            }
            if (allowedFiles && !allowedFiles.includes(fileName)) continue;
            
            // Extract to target directory
            const targetPath = path.join(extractPath, fileName);
            
            // Additional path traversal check
            const normalizedTarget = path.normalize(targetPath);
            const normalizedExtract = path.normalize(extractPath);
            if (!normalizedTarget.startsWith(normalizedExtract)) {
                d = Date.now();
                console.log(`${Date(d)}: -W- Skipping file with path traversal attempt: ${entryName}`);
                continue;
            }
            
            // Extract the file
            const output = fs.createWriteStream(targetPath);
            await once(output, 'open');
            let checksum = 0;
            const verifyChecksum = new Transform({
                transform(chunk, encoding, callback) {
                    checksum = crc32.buf(chunk, checksum);
                    callback(null, chunk);
                },
                flush(callback) {
                    if ((checksum >>> 0) !== entry.crc32) {
                        callback(new Error(`CRC32 checksum failed for ${entryName}`));
                    } else {
                        callback();
                    }
                }
            });
            try {
                const input = await new Promise((resolve, reject) => {
                    zip.openReadStream(entry, (error, stream) => {
                        if (error) reject(error);
                        else resolve(stream);
                    });
                });
                await pipelineAsync(input, verifyChecksum, output);
            } finally {
                if (!output.closed) {
                    output.destroy();
                    await once(output, 'close');
                }
            }
            extractedCount++;
            
            d = Date.now();
            console.log(`${Date(d)}: -I- Extracted: ${fileName} (${(entry.uncompressedSize / 1024).toFixed(2)} KB)`);
        }
        
        d = Date.now();
        console.log(`${Date(d)}: -I- Extraction completed successfully, extracted ${extractedCount} txt files`);
        
        return {
            success: true,
            extractedCount: extractedCount
        };
        
    } catch (error) {
        d = Date.now();
        console.log(`${Date(d)}: -E- Extraction failed: ${error.message}`);
        if (error.stack) {
            console.log(`${Date(d)}: -E- Stack trace: ${error.stack}`);
        }
        
        return {
            success: false,
            error: error
        };
    } finally {
        if (zip) zip.close();
    }
}

/**
 * Validate GTFS files in a directory
 * @param {string} directory - Directory containing GTFS files
 * @returns {Promise<object>} Validation result object
 */
async function validateGTFSFiles(directory) {
    let d = Date.now();
    
    console.log(`${Date(d)}: -I- Starting GTFS file validation in ${directory}`);
    
    const validationResult = {
        valid: true,
        files: {}
    };
    
    // Required headers for each file type
    const requiredHeaders = {
        'routes.txt': ['route_id', 'route_short_name', 'route_long_name', 'route_type'],
        'stops.txt': ['stop_id', 'stop_name', 'stop_lat', 'stop_lon'],
        'stop_times.txt': ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence'],
        'trips.txt': ['route_id', 'service_id', 'trip_id'],
        'calendar.txt': [
            'service_id', 'monday', 'tuesday', 'wednesday', 'thursday',
            'friday', 'saturday', 'sunday', 'start_date', 'end_date'
        ],
        'calendar_dates.txt': ['service_id', 'date', 'exception_type']
    };
    
    const filesToValidate = [
        ...REQUIRED_GTFS_FILES,
        ...OPTIONAL_GTFS_FILES.filter(fileName =>
            fs.existsSync(path.join(directory, fileName))
        )
    ];
    for (const fileName of filesToValidate) {
        const filePath = path.join(directory, fileName);
        const fileResult = {
            present: false,
            valid: false
        };
        
        // Check if file exists
        if (!fs.existsSync(filePath)) {
            fileResult.error = 'File not found';
            validationResult.files[fileName] = fileResult;
            validationResult.valid = false;
            
            d = Date.now();
            console.log(`${Date(d)}: -E- Validation failed: ${fileName} not found`);
            continue;
        }
        
        fileResult.present = true;
        
        try {
            let headers = null;
            let dataRows = 0;
            let hasContent = false;

            forEachCsvRow(filePath, fields => {
                if (fields.some(field => field.trim().length > 0)) hasContent = true;
                if (headers === null) {
                    headers = fields.map(header => header.trim().toLowerCase());
                } else if (fields.some(field => field.trim().length > 0)) {
                    dataRows++;
                }
            });

            if (!hasContent) {
                fileResult.error = 'File is empty';
                validationResult.files[fileName] = fileResult;
                validationResult.valid = false;
                
                d = Date.now();
                console.log(`${Date(d)}: -E- Validation failed: ${fileName} is empty`);
                continue;
            }
            
            if (headers === null) {
                fileResult.error = 'File has no content';
                validationResult.files[fileName] = fileResult;
                validationResult.valid = false;
                
                d = Date.now();
                console.log(`${Date(d)}: -E- Validation failed: ${fileName} has no content`);
                continue;
            }

            // Check for required headers
            const required = requiredHeaders[fileName];
            const missingHeaders = [];
            
            for (const requiredHeader of required) {
                if (!headers.includes(requiredHeader.toLowerCase())) {
                    missingHeaders.push(requiredHeader);
                }
            }
            
            if (missingHeaders.length > 0) {
                fileResult.error = `Missing required headers: ${missingHeaders.join(', ')}`;
                validationResult.files[fileName] = fileResult;
                validationResult.valid = false;
                
                d = Date.now();
                console.log(`${Date(d)}: -E- Validation failed: ${fileName} missing headers: ${missingHeaders.join(', ')}`);
                continue;
            }
            
            if (dataRows === 0) {
                fileResult.error = 'File has no data rows';
                validationResult.files[fileName] = fileResult;
                validationResult.valid = false;
                
                d = Date.now();
                console.log(`${Date(d)}: -E- Validation failed: ${fileName} has no data rows`);
                continue;
            }
            
            // File is valid
            fileResult.valid = true;
            validationResult.files[fileName] = fileResult;
            
            d = Date.now();
            console.log(`${Date(d)}: -I- Validation passed: ${fileName} (${dataRows} data rows)`);
            
        } catch (error) {
            fileResult.error = `Error reading or parsing file: ${error.message}`;
            validationResult.files[fileName] = fileResult;
            validationResult.valid = false;
            
            d = Date.now();
            console.log(`${Date(d)}: -E- Validation failed: ${fileName} - ${error.message}`);
        }
    }
    
    d = Date.now();
    if (validationResult.valid) {
        console.log(`${Date(d)}: -I- All GTFS files validated successfully`);
    } else {
        console.log(`${Date(d)}: -E- GTFS file validation failed`);
    }
    
    return validationResult;
}

/**
 * Backup current GTFS files to backup directory
 * @param {string} sourceDir - Source directory containing GTFS files
 * @param {string} backupDir - Backup directory to copy files to
 * @returns {Promise<object>} Result object with success status and optional error
 */
async function backupFiles(sourceDir, backupDir, { reuseSource = false } = {}) {
    let d = Date.now();
    
    try {
        console.log(`${Date(d)}: -I- Starting backup of GTFS files from ${sourceDir} to ${backupDir}`);
        
        // Ensure backup directory exists
        if (!fs.existsSync(backupDir)) {
            fs.mkdirSync(backupDir, { recursive: true });
            d = Date.now();
            console.log(`${Date(d)}: -I- Created backup directory: ${backupDir}`);
        }
        
        // Back up required and optional service-calendar files.
        const backedUpFiles = [];
        for (const fileName of MANAGED_GTFS_FILES) {
            const sourcePath = path.join(sourceDir, fileName);
            const backupPath = path.join(backupDir, fileName);
            
            // Check if source file exists
            if (!fs.existsSync(sourcePath)) {
                if (OPTIONAL_GTFS_FILES.includes(fileName) && fs.existsSync(backupPath)) {
                    fs.unlinkSync(backupPath);
                }
                d = Date.now();
                console.log(`${Date(d)}: -W- Source file not found, skipping: ${fileName}`);
                continue;
            }
            
            if (reuseSource && fs.lstatSync(sourcePath).isFile()) {
                try {
                    fs.linkSync(sourcePath, backupPath);
                } catch (error) {
                    if (!['EXDEV', 'EPERM', 'EOPNOTSUPP', 'ENOTSUP', 'ENOSYS'].includes(error.code)) throw error;
                    console.warn(`Cannot link ${sourcePath} into backup (${error.code}); copying instead`);
                    fs.copyFileSync(sourcePath, backupPath);
                }
            } else {
                fs.copyFileSync(sourcePath, backupPath);
            }
            backedUpFiles.push(fileName);
            
            const stats = fs.statSync(backupPath);
            d = Date.now();
            console.log(`${Date(d)}: -I- Backed up: ${fileName} (${(stats.size / 1024).toFixed(2)} KB)`);
        }
        
        d = Date.now();
        console.log(`${Date(d)}: -I- Backup completed successfully, backed up ${backedUpFiles.length} files`);
        
        return {
            success: true,
            backedUpFiles: backedUpFiles
        };
        
    } catch (error) {
        d = Date.now();
        console.log(`${Date(d)}: -E- Backup failed: ${error.message}`);
        if (error.stack) {
            console.log(`${Date(d)}: -E- Stack trace: ${error.stack}`);
        }
        
        return {
            success: false,
            error: error
        };
    }
}

/**
 * Restore GTFS files from backup directory (rollback)
 * @param {string} backupDir - Backup directory containing files to restore
 * @param {string} targetDir - Target directory to restore files to
 * @returns {Promise<object>} Result object with success status and optional error
 */
async function rollback(backupDir, targetDir, { reuseBackup = false } = {}) {
    let d = Date.now();
    
    try {
        console.log(`${Date(d)}: -I- Starting rollback from ${backupDir} to ${targetDir}`);
        
        // Check if backup directory exists
        if (!fs.existsSync(backupDir)) {
            throw new Error(`Backup directory not found: ${backupDir}`);
        }
        
        // Ensure target directory exists
        if (!fs.existsSync(targetDir)) {
            fs.mkdirSync(targetDir, { recursive: true });
            d = Date.now();
            console.log(`${Date(d)}: -I- Created target directory: ${targetDir}`);
        }
        // Restore each backed up file
        const restoredFiles = [];
        for (const fileName of MANAGED_GTFS_FILES) {
            const backupPath = path.join(backupDir, fileName);
            const targetPath = path.join(targetDir, fileName);
            
            // Check if backup file exists
            if (!fs.existsSync(backupPath)) {
                if (OPTIONAL_GTFS_FILES.includes(fileName) && fs.existsSync(targetPath)) {
                    fs.unlinkSync(targetPath);
                    d = Date.now();
                    console.log(`${Date(d)}: -I- Removed optional file absent from backup: ${fileName}`);
                    continue;
                }
                d = Date.now();
                console.log(`${Date(d)}: -W- Backup file not found, skipping: ${fileName}`);
                continue;
            }
            
            // A failed swap can leave the target and backup as links to the same file.
            const backupStats = fs.statSync(backupPath);
            let targetStats;
            try {
                targetStats = fs.statSync(targetPath);
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
            }
            if (!targetStats || backupStats.dev !== targetStats.dev || backupStats.ino !== targetStats.ino) {
                if (reuseBackup && fs.lstatSync(backupPath).isFile()) {
                    const staged = path.join(targetDir, `.restore-${process.pid}-${crypto.randomBytes(8).toString('hex')}`);
                    try {
                        try {
                            fs.linkSync(backupPath, staged);
                        } catch (error) {
                            if (!['EXDEV', 'EPERM', 'EOPNOTSUPP', 'ENOTSUP', 'ENOSYS'].includes(error.code)) throw error;
                            console.warn(`Cannot link ${backupPath} for rollback (${error.code}); copying instead`);
                            fs.copyFileSync(backupPath, staged, fs.constants.COPYFILE_EXCL);
                        }
                        fs.renameSync(staged, targetPath);
                    } finally {
                        try {
                            fs.unlinkSync(staged);
                        } catch (error) {
                            if (error.code !== 'ENOENT') console.warn(`Failed to remove rollback staging file ${staged}: ${error.message}`);
                        }
                    }
                } else {
                    fs.copyFileSync(backupPath, targetPath);
                }
            }
            restoredFiles.push(fileName);
            
            const stats = fs.statSync(targetPath);
            d = Date.now();
            console.log(`${Date(d)}: -I- Restored: ${fileName} (${(stats.size / 1024).toFixed(2)} KB)`);
        }
        
        d = Date.now();
        console.log(`${Date(d)}: -I- Rollback completed successfully, restored ${restoredFiles.length} files`);
        
        return {
            success: true,
            restoredFiles: restoredFiles
        };
        
    } catch (error) {
        d = Date.now();
        console.log(`${Date(d)}: -E- Rollback failed: ${error.message}`);
        if (error.stack) {
            console.log(`${Date(d)}: -E- Stack trace: ${error.stack}`);
        }
        
        return {
            success: false,
            error: error
        };
    }
}

/**
 * Replace GTFS files atomically (all-or-nothing)
 * @param {string} sourceDir - Source directory containing new files
 * @param {string} targetDir - Target directory to replace files in
 * @returns {Promise<object>} Result object with success status and optional error
 */
async function replaceFiles(sourceDir, targetDir, { reuseSource = false } = {}) {
    let d = Date.now();
    
    try {
        console.log(`${Date(d)}: -I- Starting atomic file replacement from ${sourceDir} to ${targetDir}`);
        
        // Ensure target directory exists
        if (!fs.existsSync(targetDir)) {
            fs.mkdirSync(targetDir, { recursive: true });
            d = Date.now();
            console.log(`${Date(d)}: -I- Created target directory: ${targetDir}`);
        }
        
        if (fs.lstatSync(targetDir).isSymbolicLink()) {
            throw new Error(`Cannot replace symlinked GTFS directory: ${targetDir}`);
        }
        const unexpected = fs.readdirSync(targetDir, { withFileTypes: true })
            .filter(entry => !entry.isFile() || !MANAGED_GTFS_FILES.includes(entry.name))
            .map(entry => entry.name);
        if (unexpected.length) {
            throw new Error(`Cannot replace GTFS directory containing unexpected files: ${unexpected.join(', ')}`);
        }

        // First, verify all source files exist (pre-flight check)
        const missingFiles = [];
        for (const fileName of REQUIRED_GTFS_FILES) {
            const sourcePath = path.join(sourceDir, fileName);
            if (!fs.existsSync(sourcePath)) {
                missingFiles.push(fileName);
            }
        }
        
        if (missingFiles.length > 0) {
            throw new Error(`Cannot perform atomic replacement: missing source files: ${missingFiles.join(', ')}`);
        }
        
        d = Date.now();
        console.log(`${Date(d)}: -I- Pre-flight check passed: all source files present`);
        
        // Create temporary staging area for atomic replacement
        const stagingDir = fs.mkdtempSync(path.join(path.dirname(targetDir), '.staging_'));
        const filesToReplace = [
            ...REQUIRED_GTFS_FILES,
            ...OPTIONAL_GTFS_FILES.filter(fileName =>
                fs.existsSync(path.join(sourceDir, fileName))
            )
        ];
        
        d = Date.now();
        console.log(`${Date(d)}: -I- Created staging directory: ${stagingDir}`);
        
        try {
            // Updater-owned extracted files can share storage with staging.
            for (const fileName of filesToReplace) {
                const sourcePath = path.join(sourceDir, fileName);
                const stagingPath = path.join(stagingDir, fileName);
                
                if (reuseSource) {
                    try {
                        fs.linkSync(sourcePath, stagingPath);
                    } catch (error) {
                        if (!['EXDEV', 'EPERM', 'EOPNOTSUPP', 'ENOTSUP', 'ENOSYS'].includes(error.code)) throw error;
                        console.warn(`Cannot link ${sourcePath} into staging (${error.code}); copying instead`);
                        fs.copyFileSync(sourcePath, stagingPath);
                    }
                } else {
                    fs.copyFileSync(sourcePath, stagingPath);
                }
                
                const stats = fs.statSync(stagingPath);
                d = Date.now();
                console.log(`${Date(d)}: -I- Staged: ${fileName} (${(stats.size / 1024).toFixed(2)} KB)`);
            }
            
            // Swap the complete directory. Both directories are on the same
            // filesystem, so the rename operations are atomic at directory level.
            const replacedFiles = [...filesToReplace];
            const previousDir = path.join(path.dirname(targetDir), `.previous_${crypto.randomBytes(8).toString('hex')}`);
            if (fs.existsSync(targetDir)) {
                fs.renameSync(targetDir, previousDir);
            }

            try {
                fs.renameSync(stagingDir, targetDir);
            } catch (swapError) {
                if (fs.existsSync(previousDir)) {
                    fs.renameSync(previousDir, targetDir);
                }
                throw swapError;
            }

            if (fs.existsSync(previousDir)) {
                try {
                    const entries = fs.readdirSync(previousDir, { withFileTypes: true });
                    if (entries.some(entry => !entry.isFile() || !MANAGED_GTFS_FILES.includes(entry.name))) {
                        console.warn(`Previous GTFS directory contains unexpected files and was retained: ${previousDir}`);
                    } else {
                        for (const entry of entries) fs.unlinkSync(path.join(previousDir, entry.name));
                        fs.rmdirSync(previousDir);
                    }
                } catch (error) {
                    console.warn(`Failed to remove previous GTFS directory ${previousDir}: ${error.message}`);
                }
            }
            
            d = Date.now();
            console.log(`${Date(d)}: -I- Atomic file replacement completed successfully, replaced ${replacedFiles.length} files`);
            
            return {
                success: true,
                replacedFiles: replacedFiles
            };
            
        } catch (stagingError) {
            // Clean up staging directory on error
            try {
                for (const fileName of filesToReplace) {
                    const stagingPath = path.join(stagingDir, fileName);
                    if (fs.existsSync(stagingPath)) {
                        fs.unlinkSync(stagingPath);
                    }
                }
                fs.rmdirSync(stagingDir);
            } catch {
                // Ignore cleanup errors
            }
            
            throw stagingError;
        }
        
    } catch (error) {
        d = Date.now();
        console.log(`${Date(d)}: -E- File replacement failed: ${error.message}`);
        if (error.stack) {
            console.log(`${Date(d)}: -E- Stack trace: ${error.stack}`);
        }
        
        return {
            success: false,
            error: error
        };
    }
}

/**
 * Clean up temporary files and directories
 * @param {string} tempDir - Temporary directory containing downloaded/extracted files
 * @param {string} backupDir - Backup directory to clean up
 * @returns {Promise<object>} Result object with success status and optional error
 */
async function cleanup(tempDir, backupDir, { preserveBackup = false } = {}) {
    let d = Date.now();
    
    console.log(`${Date(d)}: -I- Starting cleanup of temporary files`);
    
    const cleanupResults = {
        success: true,
        cleaned: [],
        errors: []
    };
    
    // Helper function to recursively delete directory
    const deleteDirectory = (dirPath) => {
        if (!fs.existsSync(dirPath)) {
            return;
        }
        
        const files = fs.readdirSync(dirPath);
        for (const file of files) {
            const filePath = path.join(dirPath, file);
            const stat = fs.statSync(filePath);
            
            if (stat.isDirectory()) {
                deleteDirectory(filePath);
            } else {
                fs.unlinkSync(filePath);
            }
        }
        
        fs.rmdirSync(dirPath);
    };
    
    // Clean up only updater-owned directories. Never scan the temp root:
    // gtfs_directory may intentionally live inside temp_directory.
    try {
        if (fs.existsSync(tempDir)) {
            const downloadDir = path.join(tempDir, 'downloads');
            
            // Clean up downloads directory
            if (fs.existsSync(downloadDir)) {
                const files = fs.readdirSync(downloadDir);
                for (const file of files) {
                    const filePath = path.join(downloadDir, file);
                    try {
                        const stat = fs.statSync(filePath);
                        if (stat.isDirectory()) {
                            deleteDirectory(filePath);
                        } else {
                            fs.unlinkSync(filePath);
                        }
                        cleanupResults.cleaned.push(filePath);
                        
                        d = Date.now();
                        console.log(`${Date(d)}: -I- Deleted: ${filePath}`);
                    } catch (fileError) {
                        cleanupResults.errors.push({ path: filePath, error: fileError.message });
                        d = Date.now();
                        console.log(`${Date(d)}: -W- Failed to delete ${filePath}: ${fileError.message}`);
                    }
                }
            }
            
            const extractedDir = path.join(tempDir, 'extracted');
            if (fs.existsSync(extractedDir)) {
                deleteDirectory(extractedDir);
                cleanupResults.cleaned.push(extractedDir);
                d = Date.now();
                console.log(`${Date(d)}: -I- Deleted: ${extractedDir}`);
            }
        }
    } catch (error) {
        cleanupResults.errors.push({ path: tempDir, error: error.message });
        cleanupResults.success = false;
        
        d = Date.now();
        console.log(`${Date(d)}: -W- Error cleaning temp directory: ${error.message}`);
    }
    
    // Clean up backup directory
    try {
        if (!preserveBackup && backupDir && fs.existsSync(backupDir)) {
            const files = fs.readdirSync(backupDir);
            for (const file of files) {
                const filePath = path.join(backupDir, file);
                try {
                    const stat = fs.statSync(filePath);
                    if (stat.isDirectory()) {
                        deleteDirectory(filePath);
                    } else {
                        fs.unlinkSync(filePath);
                    }
                    cleanupResults.cleaned.push(filePath);
                    
                    d = Date.now();
                    console.log(`${Date(d)}: -I- Deleted: ${filePath}`);
                } catch (fileError) {
                    cleanupResults.errors.push({ path: filePath, error: fileError.message });
                    d = Date.now();
                    console.log(`${Date(d)}: -W- Failed to delete ${filePath}: ${fileError.message}`);
                }
            }
        }
    } catch (error) {
        cleanupResults.errors.push({ path: backupDir, error: error.message });
        cleanupResults.success = false;
        
        d = Date.now();
        console.log(`${Date(d)}: -W- Error cleaning backup directory: ${error.message}`);
    }
    
    d = Date.now();
    if (cleanupResults.errors.length === 0) {
        console.log(`${Date(d)}: -I- Cleanup completed successfully, removed ${cleanupResults.cleaned.length} items`);
    } else {
        console.log(`${Date(d)}: -W- Cleanup completed with ${cleanupResults.errors.length} errors, removed ${cleanupResults.cleaned.length} items`);
    }
    
    return cleanupResults;
}

// Export all functions
module.exports = {
    extractZip,
    validateGTFSFiles,
    backupFiles,
    rollback,
    replaceFiles,
    cleanup
};
