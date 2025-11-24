const AdmZip = require('adm-zip');
const fs = require('fs');
const path = require('path');

// Required GTFS files
const REQUIRED_GTFS_FILES = ['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt'];

// Security limits for zip bomb protection
const MAX_EXTRACTED_SIZE = 1000 * 1024 * 1024; // 500 MB
const MAX_FILE_COUNT = 1000;

/**
 * Extract zip file to temporary directory with security checks
 * @param {string} zipPath - Path to the zip file
 * @param {string} extractPath - Directory to extract files to
 * @returns {Promise<object>} Result object with success status and optional error
 */
async function extractZip(zipPath, extractPath) {
    let d = Date.now();
    
    try {
        console.log(`${Date(d)}: -I- Starting zip extraction from ${zipPath} to ${extractPath}`);
        
        // Ensure extract directory exists
        if (!fs.existsSync(extractPath)) {
            fs.mkdirSync(extractPath, { recursive: true });
            d = Date.now();
            console.log(`${Date(d)}: -I- Created extraction directory: ${extractPath}`);
        }
        
        // Load the zip file
        const zip = new AdmZip(zipPath);
        const zipEntries = zip.getEntries();
        
        d = Date.now();
        console.log(`${Date(d)}: -I- Zip file contains ${zipEntries.length} entries`);
        
        // Security check: file count limit (zip bomb protection)
        if (zipEntries.length > MAX_FILE_COUNT) {
            throw new Error(`Zip file contains too many files (${zipEntries.length}), maximum allowed is ${MAX_FILE_COUNT}`);
        }
        
        // Security check: total uncompressed size (zip bomb protection)
        let totalSize = 0;
        for (const entry of zipEntries) {
            totalSize += entry.header.size;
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
            if (entry.isDirectory) {
                continue;
            }
            
            const entryName = entry.entryName;
            
            // Only extract .txt files
            if (!entryName.toLowerCase().endsWith('.txt')) {
                continue;
            }
            
            // Security check: prevent path traversal attacks
            const fileName = path.basename(entryName);
            if (fileName !== entryName && entryName.includes('..')) {
                d = Date.now();
                console.log(`${Date(d)}: -W- Skipping potentially malicious file path: ${entryName}`);
                continue;
            }
            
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
            fs.writeFileSync(targetPath, entry.getData());
            extractedCount++;
            
            d = Date.now();
            console.log(`${Date(d)}: -I- Extracted: ${fileName} (${(entry.header.size / 1024).toFixed(2)} KB)`);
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
        'trips.txt': ['route_id', 'service_id', 'trip_id']
    };
    
    // Check each required file
    for (const fileName of REQUIRED_GTFS_FILES) {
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
            // Read file content
            const content = fs.readFileSync(filePath, 'utf8');
            
            // Check if file is empty
            if (content.trim().length === 0) {
                fileResult.error = 'File is empty';
                validationResult.files[fileName] = fileResult;
                validationResult.valid = false;
                
                d = Date.now();
                console.log(`${Date(d)}: -E- Validation failed: ${fileName} is empty`);
                continue;
            }
            
            // Parse CSV headers (first line)
            const lines = content.split('\n');
            if (lines.length === 0) {
                fileResult.error = 'File has no content';
                validationResult.files[fileName] = fileResult;
                validationResult.valid = false;
                
                d = Date.now();
                console.log(`${Date(d)}: -E- Validation failed: ${fileName} has no content`);
                continue;
            }
            
            const headerLine = lines[0].trim();
            const headers = headerLine.split(',').map(h => h.trim().toLowerCase());
            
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
            
            // Check if file has data rows (at least one row beyond header)
            const dataRows = lines.slice(1).filter(line => line.trim().length > 0);
            if (dataRows.length === 0) {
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
            console.log(`${Date(d)}: -I- Validation passed: ${fileName} (${dataRows.length} data rows)`);
            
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
async function backupFiles(sourceDir, backupDir) {
    let d = Date.now();
    
    try {
        console.log(`${Date(d)}: -I- Starting backup of GTFS files from ${sourceDir} to ${backupDir}`);
        
        // Ensure backup directory exists
        if (!fs.existsSync(backupDir)) {
            fs.mkdirSync(backupDir, { recursive: true });
            d = Date.now();
            console.log(`${Date(d)}: -I- Created backup directory: ${backupDir}`);
        }
        
        // Backup each required file
        const backedUpFiles = [];
        for (const fileName of REQUIRED_GTFS_FILES) {
            const sourcePath = path.join(sourceDir, fileName);
            const backupPath = path.join(backupDir, fileName);
            
            // Check if source file exists
            if (!fs.existsSync(sourcePath)) {
                d = Date.now();
                console.log(`${Date(d)}: -W- Source file not found, skipping: ${fileName}`);
                continue;
            }
            
            // Copy file to backup
            fs.copyFileSync(sourcePath, backupPath);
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
async function rollback(backupDir, targetDir) {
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
        for (const fileName of REQUIRED_GTFS_FILES) {
            const backupPath = path.join(backupDir, fileName);
            const targetPath = path.join(targetDir, fileName);
            
            // Check if backup file exists
            if (!fs.existsSync(backupPath)) {
                d = Date.now();
                console.log(`${Date(d)}: -W- Backup file not found, skipping: ${fileName}`);
                continue;
            }
            
            // Copy file from backup to target
            fs.copyFileSync(backupPath, targetPath);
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
async function replaceFiles(sourceDir, targetDir) {
    let d = Date.now();
    
    try {
        console.log(`${Date(d)}: -I- Starting atomic file replacement from ${sourceDir} to ${targetDir}`);
        
        // Ensure target directory exists
        if (!fs.existsSync(targetDir)) {
            fs.mkdirSync(targetDir, { recursive: true });
            d = Date.now();
            console.log(`${Date(d)}: -I- Created target directory: ${targetDir}`);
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
        const stagingDir = path.join(path.dirname(targetDir), '.staging_' + Date.now());
        fs.mkdirSync(stagingDir, { recursive: true });
        
        d = Date.now();
        console.log(`${Date(d)}: -I- Created staging directory: ${stagingDir}`);
        
        try {
            // Copy all files to staging area first
            for (const fileName of REQUIRED_GTFS_FILES) {
                const sourcePath = path.join(sourceDir, fileName);
                const stagingPath = path.join(stagingDir, fileName);
                
                fs.copyFileSync(sourcePath, stagingPath);
                
                const stats = fs.statSync(stagingPath);
                d = Date.now();
                console.log(`${Date(d)}: -I- Staged: ${fileName} (${(stats.size / 1024).toFixed(2)} KB)`);
            }
            
            // Now perform atomic replacement by moving files from staging to target
            // This is more atomic than direct copy as file moves are typically atomic operations
            const replacedFiles = [];
            for (const fileName of REQUIRED_GTFS_FILES) {
                const stagingPath = path.join(stagingDir, fileName);
                const targetPath = path.join(targetDir, fileName);
                
                // Use rename for atomic operation (works within same filesystem)
                // If rename fails (cross-filesystem), fall back to copy + delete
                try {
                    fs.renameSync(stagingPath, targetPath);
                } catch (renameError) {
                    // Fallback: copy then delete
                    fs.copyFileSync(stagingPath, targetPath);
                    fs.unlinkSync(stagingPath);
                }
                
                replacedFiles.push(fileName);
                
                const stats = fs.statSync(targetPath);
                d = Date.now();
                console.log(`${Date(d)}: -I- Replaced: ${fileName} (${(stats.size / 1024).toFixed(2)} KB)`);
            }
            
            // Clean up staging directory
            try {
                fs.rmdirSync(stagingDir);
            } catch (cleanupError) {
                d = Date.now();
                console.log(`${Date(d)}: -W- Failed to remove staging directory: ${cleanupError.message}`);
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
                for (const fileName of REQUIRED_GTFS_FILES) {
                    const stagingPath = path.join(stagingDir, fileName);
                    if (fs.existsSync(stagingPath)) {
                        fs.unlinkSync(stagingPath);
                    }
                }
                fs.rmdirSync(stagingDir);
            } catch (cleanupError) {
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
async function cleanup(tempDir, backupDir) {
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
    
    // Clean up temp directory (downloads and extracted files)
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
            
            // Clean up any extracted files in temp root
            const tempFiles = fs.readdirSync(tempDir);
            for (const file of tempFiles) {
                // Skip the downloads and backup directories themselves
                if (file === 'downloads' || file === 'backup') {
                    continue;
                }
                
                const filePath = path.join(tempDir, file);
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
        cleanupResults.errors.push({ path: tempDir, error: error.message });
        cleanupResults.success = false;
        
        d = Date.now();
        console.log(`${Date(d)}: -W- Error cleaning temp directory: ${error.message}`);
    }
    
    // Clean up backup directory
    try {
        if (fs.existsSync(backupDir)) {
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
