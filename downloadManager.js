const fetch = require('node-fetch');
const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');
const { pipeline } = require('stream');
const { once } = require('events');
const { promisify } = require('util');
const { clearTimeout } = require('timers');
const pipelineAsync = promisify(pipeline);

/**
 * Download a zip file with retry logic and exponential backoff
 * @param {string} url - URL to download from
 * @param {object} config - Configuration object with retry settings
 * @param {number} config.retry_attempts - Maximum number of retry attempts
 * @param {number} config.retry_delay_seconds - Initial delay between retries in seconds
 * @param {string} config.temp_directory - Directory to save downloaded file
 * @returns {Promise<object>} Result object with success status, filePath, and optional error
 */
async function downloadZip(url, config) {
    let d = Date.now();
    const { retry_attempts, retry_delay_seconds, temp_directory } = config;
    
    console.log(`${Date(d)}: -I- Starting GTFS data download from ${url}`);
    console.log(`${Date(d)}: -I- Retry configuration: ${retry_attempts} max attempts, ${retry_delay_seconds}s initial delay`);
    
    // Ensure temp directory exists
    const downloadDir = path.join(temp_directory, 'downloads');
    if (!fs.existsSync(downloadDir)) {
        fs.mkdirSync(downloadDir, { recursive: true });
        d = Date.now();
        console.log(`${Date(d)}: -I- Created download directory: ${downloadDir}`);
    }
    
    const filePath = path.join(downloadDir, 'GTFS_Realtime.zip');
    const partialPath = `${filePath}.${process.pid}.part`;
    let lastError = null;
    
    // Try download with retries
    for (let attempt = 0; attempt <= retry_attempts; attempt++) {
        try {
            console.log(`${Date(d)}: -I- Download attempt ${attempt + 1}/${retry_attempts + 1} for ${url}`);
            
            // Handle file:// URLs for testing (copy file directly instead of using fetch)
            if (url.startsWith('file://')) {
                const sourceFilePath = fileURLToPath(url);
                
                if (!fs.existsSync(sourceFilePath)) {
                    throw new Error(`File not found: ${sourceFilePath}`);
                }
                
                fs.copyFileSync(sourceFilePath, partialPath);
                const fileSizeKB = (fs.statSync(partialPath).size / 1024).toFixed(2);
                fs.renameSync(partialPath, filePath);
                
                d = Date.now();
                console.log(`${Date(d)}: -I- Downloaded ${fileSizeKB} KB from local file`);
                
                d = Date.now();
                console.log(`${Date(d)}: -I- Download completed successfully, saved to ${filePath}`);
                
                return {
                    success: true,
                    filePath: filePath
                };
            }
            
            // Perform the download via HTTP/HTTPS
            const response = await fetch(url, {
                timeout: 30000 // 30 second timeout
            });
            
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }
            
            const output = fs.createWriteStream(partialPath);
            await once(output, 'open');
            const bodyTimeout = setTimeout(() => {
                response.body.destroy(new Error('Response body download timed out after 30000ms'));
            }, 30000);
            try {
                await pipelineAsync(response.body, output);
            } finally {
                clearTimeout(bodyTimeout);
                if (!output.closed) {
                    output.destroy();
                    await once(output, 'close');
                }
            }
            const fileSizeKB = (fs.statSync(partialPath).size / 1024).toFixed(2);
            fs.renameSync(partialPath, filePath);
            
            d = Date.now();
            console.log(`${Date(d)}: -I- Downloaded ${fileSizeKB} KB`);
            
            d = Date.now();
            console.log(`${Date(d)}: -I- Download completed successfully, saved to ${filePath}`);
            
            return {
                success: true,
                filePath: filePath
            };
            
        } catch (error) {
            lastError = error;
            d = Date.now();
            try {
                if (fs.existsSync(partialPath)) fs.unlinkSync(partialPath);
            } catch (cleanupError) {
                console.error(`${Date(d)}: -E- Failed to remove partial download: ${cleanupError.message}`);
            }
            
            // Categorize error type for better logging
            let errorType = 'Unknown error';
            if (error.code === 'ENOTFOUND' || error.code === 'ECONNREFUSED') {
                errorType = 'Network connection error';
            } else if (error.code === 'ETIMEDOUT' || error.type === 'request-timeout') {
                errorType = 'Request timeout';
            } else if (error.message.includes('HTTP error')) {
                errorType = 'HTTP error';
            }
            
            console.log(`${Date(d)}: -E- Download attempt ${attempt + 1} failed: ${errorType} - ${error.message}`);
            
            // If this was the last attempt, don't wait
            if (attempt < retry_attempts) {
                // Calculate exponential backoff delay
                const delayMs = retry_delay_seconds * 1000 * Math.pow(2, attempt);
                d = Date.now();
                console.log(`${Date(d)}: -I- Retrying in ${delayMs / 1000} seconds (exponential backoff)...`);
                
                // Wait before retrying
                await sleep(delayMs);
            }
        }
    }
    
    // All attempts failed
    d = Date.now();
    console.log(`${Date(d)}: -E- CRITICAL: Download failed after ${retry_attempts + 1} attempts`);
    console.log(`${Date(d)}: -E- Error: ${lastError.message}`);
    if (lastError.stack) {
        console.log(`${Date(d)}: -E- Stack trace: ${lastError.stack}`);
    }
    
    return {
        success: false,
        error: lastError
    };
}

/**
 * Sleep for specified milliseconds
 * @param {number} ms - Milliseconds to sleep
 * @returns {Promise<void>}
 */
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = {
    downloadZip
};
