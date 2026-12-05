/**
 * GTFS Updater Module
 * 
 * Orchestrates the complete GTFS data update workflow including:
 * - Downloading zip files
 * - Extracting and validating files
 * - Backing up current data
 * - Replacing files atomically
 * - Reloading GTFS data and its stop-time index
 * - Cleanup and rollback on failures
 */

const { downloadZip } = require('./downloadManager');
const { extractZip, validateGTFSFiles, backupFiles, rollback, replaceFiles, cleanup } = require('./fileManager');
const gtfsData = require('./gtfsData');
const path = require('path');
const fs = require('fs');
const cron = require('node-cron');
const storageManager = require('./storageManager');

/**
 * Perform complete GTFS update workflow
 * @param {object} config - Configuration object with update settings
 * @returns {Promise<object>} Update status object
 */
async function performUpdate(config) {
    if (updateInProgress) {
        return {
            status: 'skipped',
            startTime: new Date(),
            endTime: new Date(),
            filesUpdated: [],
            recordCounts: {},
            error: { message: 'Another GTFS update is already in progress', phase: 'lock' }
        };
    }
    updateInProgress = true;
    let d = Date.now();
    
    const updateStatus = {
        status: 'in_progress',
        startTime: new Date(),
        endTime: null,
        filesUpdated: [],
        recordCounts: {},
        error: null
    };
    
    // Log start of update process
    console.log(`${Date(d)}: -I- ========================================`);
    console.log(`${Date(d)}: -I- Starting GTFS update process`);
    console.log(`${Date(d)}: -I- Start time: ${updateStatus.startTime.toISOString()}`);
    console.log(`${Date(d)}: -I- Schedule frequency: every ${config.schedule_interval_hours} hours`);
    console.log(`${Date(d)}: -I- ========================================`);
    
    // Define paths
    let updateTempDir = null;
    let downloadResult = null;
    let backupCreated = false;
    let backupHasFiles = false;
    let updateBackupDir = null;
    let preserveBackup = false;
    
    try {
        await storageManager.prepareStorage(config, 'update');
        fs.mkdirSync(config.temp_directory, { recursive: true });
        updateTempDir = fs.mkdtempSync(path.join(config.temp_directory, `update-${process.pid}-`));
        const extractPath = path.join(updateTempDir, 'extracted');
        // Step 1: Download zip file
        d = Date.now();
        console.log(`${Date(d)}: -I- Step 1/7: Downloading GTFS data`);
        
        downloadResult = await downloadZip(config.url, { ...config, temp_directory: updateTempDir });
        
        if (!downloadResult.success) {
            throw {
                message: 'Download failed',
                phase: 'download',
                originalError: downloadResult.error
            };
        }
        
        d = Date.now();
        console.log(`${Date(d)}: -I- Step 1/7: Download completed successfully`);
        
        // Step 2: Extract zip file
        d = Date.now();
        console.log(`${Date(d)}: -I- Step 2/7: Extracting zip archive`);
        
        const extractResult = await extractZip(downloadResult.filePath, extractPath, [
            'routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt',
            'calendar.txt', 'calendar_dates.txt'
        ]);
        
        if (!extractResult.success) {
            throw {
                message: 'Extraction failed',
                phase: 'extract',
                originalError: extractResult.error
            };
        }
        
        d = Date.now();
        console.log(`${Date(d)}: -I- Step 2/7: Extraction completed successfully`);
        
        // Step 3: Validate extracted files
        d = Date.now();
        console.log(`${Date(d)}: -I- Step 3/7: Validating GTFS files`);
        
        const validationResult = await validateGTFSFiles(extractPath);
        
        if (!validationResult.valid) {
            const invalidFiles = Object.entries(validationResult.files)
                .filter(([_, fileResult]) => !fileResult.valid)
                .map(([fileName, fileResult]) => `${fileName}: ${fileResult.error || 'invalid'}`)
                .join(', ');
            
            throw {
                message: `Validation failed: ${invalidFiles}`,
                phase: 'validate',
                validationResult: validationResult
            };
        }
        
        d = Date.now();
        console.log(`${Date(d)}: -I- Step 3/7: Validation completed successfully`);
        
        // Step 4: Backup current files
        d = Date.now();
        console.log(`${Date(d)}: -I- Step 4/7: Backing up current GTFS files`);
        
        fs.mkdirSync(config.backup_directory, { recursive: true });
        updateBackupDir = fs.mkdtempSync(path.join(config.backup_directory, 'update-'));
        const backupResult = await backupFiles(config.gtfs_directory, updateBackupDir, { reuseSource: true });
        
        if (!backupResult.success) {
            throw {
                message: 'Backup failed',
                phase: 'backup',
                originalError: backupResult.error
            };
        }
        
        backupCreated = true;
        backupHasFiles = backupResult.backedUpFiles.length > 0;
        d = Date.now();
        console.log(`${Date(d)}: -I- Step 4/7: Backup completed successfully`);
        
        // Step 5: Replace files atomically
        d = Date.now();
        console.log(`${Date(d)}: -I- Step 5/7: Replacing GTFS files`);
        
        const replaceResult = await replaceFiles(extractPath, config.gtfs_directory, { reuseSource: true });
        
        if (!replaceResult.success) {
            throw {
                message: 'File replacement failed',
                phase: 'replace',
                originalError: replaceResult.error
            };
        }
        
        updateStatus.filesUpdated = replaceResult.replacedFiles;
        d = Date.now();
        console.log(`${Date(d)}: -I- Step 5/7: File replacement completed successfully`);
        
        // Step 6: Reload data and the stop-time index
        d = Date.now();
        console.log(`${Date(d)}: -I- Step 6/7: Reloading GTFS data and stop-time index`);
        
        try {
            // Store previous data counts for comparison
            const previousCounts = gtfsData.getRecordCounts();
            
            d = Date.now();
            console.log(`${Date(d)}: -I- Previous data counts - Routes: ${previousCounts.routes}, Stops: ${previousCounts.stops}, Stop Times: ${previousCounts.stop_times}, Trips: ${previousCounts.trips}`);
            
            // Reload data from new files
            await storageManager.checkSpace(config, 'startup');
            gtfsData.loadGTFSData(config.gtfs_directory);
            
            // Get new data counts
            updateStatus.recordCounts = gtfsData.getRecordCounts();
            
            d = Date.now();
            console.log(`${Date(d)}: -I- New data counts - Routes: ${updateStatus.recordCounts.routes}, Stops: ${updateStatus.recordCounts.stops}, Stop Times: ${updateStatus.recordCounts.stop_times}, Trips: ${updateStatus.recordCounts.trips}`);
            
            // Verify data integrity - ensure we have data loaded
            if (updateStatus.recordCounts.routes === 0 || 
                updateStatus.recordCounts.stops === 0 || 
                updateStatus.recordCounts.stop_times === 0 || 
                updateStatus.recordCounts.trips === 0) {
                throw new Error('Data integrity check failed: one or more data structures are empty after reload');
            }
            
            d = Date.now();
            console.log(`${Date(d)}: -I- Step 6/7: Data reload completed successfully, data integrity verified`);
            
        } catch (reloadError) {
            // Data reload failed - attempt rollback
            d = Date.now();
            console.log(`${Date(d)}: -E- Data reload failed: ${reloadError.message}`);
            if (backupHasFiles) {
                console.log(`${Date(d)}: -I- Attempting rollback to restore previous files and data`);
                const rollbackResult = await rollback(updateBackupDir, config.gtfs_directory, { reuseBackup: true });

                if (rollbackResult.success) {
                    d = Date.now();
                    console.log(`${Date(d)}: -I- Files rolled back successfully`);

                    // Attempt to reload previous data
                    try {
                        gtfsData.loadGTFSData(config.gtfs_directory);
                        d = Date.now();
                        console.log(`${Date(d)}: -I- Previous data restored successfully`);
                    } catch (restoreError) {
                        preserveBackup = true;
                        d = Date.now();
                        console.log(`${Date(d)}: -E- Failed to restore previous data: ${restoreError.message}`);
                    }
                } else {
                    preserveBackup = true;
                    d = Date.now();
                    console.log(`${Date(d)}: -E- Rollback failed: ${rollbackResult.error.message}`);
                }
            } else {
                console.log(`${Date(d)}: -W- No previous files were backed up; retaining the downloaded GTFS files`);
            }
            
            throw {
                message: `Data reload failed: ${reloadError.message}`,
                phase: 'reload',
                originalError: reloadError
            };
        }
        
        // Step 7: Cleanup temporary files
        d = Date.now();
        console.log(`${Date(d)}: -I- Step 7/7: Cleaning up temporary files`);
        
        const cleanupResult = await cleanup(updateTempDir, updateBackupDir);
        removeEmptyUpdateDirectory(updateTempDir);
        removeEmptyBackupDirectory(updateBackupDir);
        
        if (!cleanupResult.success) {
            d = Date.now();
            console.log(`${Date(d)}: -W- Cleanup completed with warnings`);
        } else {
            d = Date.now();
            console.log(`${Date(d)}: -I- Step 7/7: Cleanup completed successfully`);
        }
        
        // Update completed successfully
        updateStatus.status = 'success';
        updateStatus.endTime = new Date();
        
        // Get file sizes for completion summary
        const fileSizes = {};
        for (const fileName of updateStatus.filesUpdated) {
            const filePath = path.join(config.gtfs_directory, fileName);
            try {
                const stats = fs.statSync(filePath);
                fileSizes[fileName] = (stats.size / 1024).toFixed(2) + ' KB';
            } catch (err) {
                fileSizes[fileName] = 'unknown';
            }
        }
        
        d = Date.now();
        console.log(`${Date(d)}: -I- ========================================`);
        console.log(`${Date(d)}: -I- GTFS update completed successfully`);
        console.log(`${Date(d)}: -I- End time: ${updateStatus.endTime.toISOString()}`);
        console.log(`${Date(d)}: -I- Duration: ${(updateStatus.endTime - updateStatus.startTime) / 1000} seconds`);
        console.log(`${Date(d)}: -I- Files updated: ${updateStatus.filesUpdated.join(', ')}`);
        console.log(`${Date(d)}: -I- File sizes:`);
        for (const [fileName, size] of Object.entries(fileSizes)) {
            console.log(`${Date(d)}: -I-   ${fileName}: ${size}`);
        }
        console.log(`${Date(d)}: -I- Record counts:`);
        console.log(`${Date(d)}: -I-   Routes: ${updateStatus.recordCounts.routes}`);
        console.log(`${Date(d)}: -I-   Stops: ${updateStatus.recordCounts.stops}`);
        console.log(`${Date(d)}: -I-   Stop Times: ${updateStatus.recordCounts.stop_times}`);
        console.log(`${Date(d)}: -I-   Trips: ${updateStatus.recordCounts.trips}`);
        console.log(`${Date(d)}: -I- ========================================`);
        
        return updateStatus;
        
    } catch (error) {
        // Handle errors and perform rollback if necessary
        updateStatus.status = 'failed';
        updateStatus.endTime = new Date();
        updateStatus.error = {
            message: error.message || 'Unknown error',
            phase: error.phase || 'unknown',
            stack: error.stack || (error.originalError && error.originalError.stack)
        };
        if (updateStatus.error.phase === 'reload' && !backupHasFiles) {
            updateStatus.error.retainedDownloadedFiles = true;
        }
        
        d = Date.now();
        console.log(`${Date(d)}: -E- ========================================`);
        console.log(`${Date(d)}: -E- GTFS update failed`);
        console.log(`${Date(d)}: -E- Phase: ${updateStatus.error.phase}`);
        console.log(`${Date(d)}: -E- Error: ${updateStatus.error.message}`);
        
        if (updateStatus.error.stack) {
            console.log(`${Date(d)}: -E- Stack trace: ${updateStatus.error.stack}`);
        }
        
        // Perform rollback if backup was created and error occurred during/after file replacement
        if (backupCreated && backupHasFiles && (updateStatus.error.phase === 'replace' || updateStatus.error.phase === 'reload')) {
            // Only rollback if we haven't already done so in the reload error handler
            if (updateStatus.error.phase === 'replace') {
                d = Date.now();
                console.log(`${Date(d)}: -I- Attempting rollback to restore previous files`);
                
                const rollbackResult = await rollback(updateBackupDir, config.gtfs_directory, { reuseBackup: true });
                
                if (rollbackResult.success) {
                    d = Date.now();
                    console.log(`${Date(d)}: -I- Rollback completed successfully, previous files restored`);
                } else {
                    preserveBackup = true;
                    d = Date.now();
                    console.log(`${Date(d)}: -E- Rollback failed: ${rollbackResult.error.message}`);
                }
            }
            // If phase is 'reload', rollback was already attempted in the reload error handler
        }
        
        // Attempt cleanup even on failure
        try {
            if (updateTempDir) {
                await cleanup(updateTempDir, updateBackupDir, { preserveBackup });
                removeEmptyUpdateDirectory(updateTempDir);
            }
            if (updateBackupDir && !preserveBackup) removeEmptyBackupDirectory(updateBackupDir);
            if (preserveBackup) console.warn(`GTFS backup retained for recovery: ${updateBackupDir}`);
        } catch (cleanupError) {
            d = Date.now();
            console.log(`${Date(d)}: -W- Cleanup after failure encountered errors: ${cleanupError.message}`);
        }
        
        d = Date.now();
        if (updateStatus.error.retainedDownloadedFiles) {
            console.log(`${Date(d)}: -E- Downloaded GTFS files retained, but could not be loaded`);
        } else if (preserveBackup) {
            console.log(`${Date(d)}: -E- GTFS recovery was incomplete; backup retained at ${updateBackupDir}`);
        } else {
            console.log(`${Date(d)}: -E- Existing GTFS data retained`);
        }
        console.log(`${Date(d)}: -E- ========================================`);
        
        return updateStatus;
    } finally {
        updateInProgress = false;
    }
}

function removeEmptyBackupDirectory(directory) {
    try {
        fs.rmdirSync(directory);
    } catch (error) {
        if (error.code !== 'ENOENT') console.warn(`Failed to remove GTFS backup directory ${directory}: ${error.message}`);
    }
}

function removeEmptyUpdateDirectory(directory) {
    try {
        const downloads = path.join(directory, 'downloads');
        if (fs.existsSync(downloads)) fs.rmdirSync(downloads);
        fs.rmdirSync(directory);
    } catch (error) {
        if (error.code !== 'ENOENT') console.warn(`Failed to remove GTFS update directory ${directory}: ${error.message}`);
    }
}

// Scheduler state
let scheduledTask = null;
let updateConfig = null;
let updateInProgress = false;

/**
 * Start the GTFS update scheduler
 * @param {object} config - Configuration object with update settings
 */
function startUpdateScheduler(config) {
    let d = Date.now();
    
    // Store config for use by scheduler
    updateConfig = config;
    
    // Check if updates are enabled
    if (!config.enabled) {
        console.log(`${Date(d)}: -I- GTFS auto-update is disabled in configuration`);
        return;
    }
    
    // Stop existing scheduler if running
    if (scheduledTask) {
        console.log(`${Date(d)}: -I- Stopping existing update scheduler`);
        stopUpdateScheduler();
    }
    
    // Convert hours to cron expression (run every N hours)
    // Cron format: minute hour day month weekday
    // For hourly intervals, we'll run at minute 0 of every Nth hour
    const intervalHours = config.schedule_interval_hours;
    
    // Create cron expression based on interval
    let cronExpression;
    if (intervalHours === 24) {
        // Run once daily at midnight
        cronExpression = '0 0 * * *';
    } else if (intervalHours === 12) {
        // Run twice daily at midnight and noon
        cronExpression = '0 0,12 * * *';
    } else if (intervalHours === 6) {
        // Run every 6 hours
        cronExpression = '0 0,6,12,18 * * *';
    } else if (intervalHours === 1) {
        // Run every hour
        cronExpression = '0 * * * *';
    } else {
        // For other intervals, run every N hours starting at midnight
        // This is a simplified approach - for production, consider more sophisticated scheduling
        const hours = [];
        for (let h = 0; h < 24; h += intervalHours) {
            hours.push(h);
        }
        cronExpression = `0 ${hours.join(',') || '0'} * * *`;
    }
    
    console.log(`${Date(d)}: -I- Starting GTFS update scheduler`);
    console.log(`${Date(d)}: -I- Schedule: every ${intervalHours} hours (cron: ${cronExpression})`);
    console.log(`${Date(d)}: -I- URL: ${config.url}`);
    
    // Schedule the update task
    scheduledTask = cron.schedule(cronExpression, async () => {
        let d = Date.now();
        console.log(`${Date(d)}: -I- Scheduled GTFS update triggered`);
        
        try {
            await performUpdate(updateConfig);
        } catch (error) {
            d = Date.now();
            console.log(`${Date(d)}: -E- Scheduled update encountered an error: ${error.message}`);
        }
    });
    
    d = Date.now();
    console.log(`${Date(d)}: -I- GTFS update scheduler started successfully`);
}

/**
 * Stop the GTFS update scheduler
 */
function stopUpdateScheduler() {
    let d = Date.now();
    
    if (scheduledTask) {
        scheduledTask.stop();
        scheduledTask = null;
        console.log(`${Date(d)}: -I- GTFS update scheduler stopped`);
    } else {
        console.log(`${Date(d)}: -I- No active scheduler to stop`);
    }
}

/**
 * Manually trigger a GTFS update
 * @returns {Promise<object>} Update status object
 */
async function triggerUpdate() {
    let d = Date.now();
    
    console.log(`${Date(d)}: -I- Manual GTFS update triggered`);
    
    if (!updateConfig) {
        const error = new Error('Update scheduler not initialized. Call startUpdateScheduler() first.');
        console.log(`${Date(d)}: -E- ${error.message}`);
        throw error;
    }
    
    try {
        const result = await performUpdate(updateConfig);
        d = Date.now();
        console.log(`${Date(d)}: -I- Manual update completed with status: ${result.status}`);
        return result;
    } catch (error) {
        d = Date.now();
        console.log(`${Date(d)}: -E- Manual update failed: ${error.message}`);
        throw error;
    }
}

module.exports = {
    performUpdate,
    startUpdateScheduler,
    stopUpdateScheduler,
    triggerUpdate
};
