const fs = require('fs');
const path = require('path');

// Default configuration values
const DEFAULT_CONFIG = {
    enabled: true,
    url: "https://www.transportforireland.ie/transitData/Data/GTFS_Realtime.zip",
    schedule_interval_hours: 24,
    retry_attempts: 3,
    retry_delay_seconds: 300,
    gtfs_directory: "./config/GTFS",
    temp_directory: "./temp",
    backup_directory: "./temp/backup"
};

/**
 * Load and validate GTFS update configuration
 * @param {string} configPath - Path to config.json file
 * @returns {object} Validated configuration with defaults applied
 */
function loadGTFSUpdateConfig(configPath = path.join(__dirname, 'config', 'config.json')) {
    let d = Date.now();
    let config = {};
    
    try {
        // Load configuration file
        const configFile = fs.readFileSync(configPath, 'utf8');
        const fullConfig = JSON.parse(configFile);
        
        // Extract gtfs_update section
        config = fullConfig.gtfs_update || {};
        
        if (!fullConfig.gtfs_update) {
            console.log(`${Date(d)}: -W- No gtfs_update section found in config, using defaults`);
        }
    } catch (error) {
        console.log(`${Date(d)}: -W- Error loading config file: ${error.message}, using defaults`);
        config = {};
    }
    
    // Apply defaults and validate
    const validatedConfig = applyDefaultsAndValidate(config);
    
    return validatedConfig;
}

/**
 * Apply default values and validate configuration
 * @param {object} config - Configuration object to validate
 * @returns {object} Validated configuration with defaults applied
 */
function applyDefaultsAndValidate(config) {
    let d = Date.now();
    const result = {};
    
    // Validate and apply enabled flag
    if (typeof config.enabled === 'boolean') {
        result.enabled = config.enabled;
    } else if (config.enabled !== undefined) {
        console.log(`${Date(d)}: -W- Invalid value for gtfs_update.enabled, using default: ${DEFAULT_CONFIG.enabled}`);
        result.enabled = DEFAULT_CONFIG.enabled;
    } else {
        result.enabled = DEFAULT_CONFIG.enabled;
    }
    
    // Validate and apply URL
    if (typeof config.url === 'string' && config.url.length > 0) {
        result.url = config.url;
    } else if (config.url !== undefined) {
        console.log(`${Date(d)}: -W- Invalid value for gtfs_update.url, using default: ${DEFAULT_CONFIG.url}`);
        result.url = DEFAULT_CONFIG.url;
    } else {
        result.url = DEFAULT_CONFIG.url;
    }
    
    // Validate and apply schedule_interval_hours
    if (typeof config.schedule_interval_hours === 'number' && config.schedule_interval_hours > 0) {
        result.schedule_interval_hours = config.schedule_interval_hours;
    } else if (config.schedule_interval_hours !== undefined) {
        console.log(`${Date(d)}: -W- Invalid value for gtfs_update.schedule_interval_hours, using default: ${DEFAULT_CONFIG.schedule_interval_hours}`);
        result.schedule_interval_hours = DEFAULT_CONFIG.schedule_interval_hours;
    } else {
        result.schedule_interval_hours = DEFAULT_CONFIG.schedule_interval_hours;
    }
    
    // Validate and apply retry_attempts
    if (typeof config.retry_attempts === 'number' && config.retry_attempts >= 0 && Number.isInteger(config.retry_attempts)) {
        result.retry_attempts = config.retry_attempts;
    } else if (config.retry_attempts !== undefined) {
        console.log(`${Date(d)}: -W- Invalid value for gtfs_update.retry_attempts, using default: ${DEFAULT_CONFIG.retry_attempts}`);
        result.retry_attempts = DEFAULT_CONFIG.retry_attempts;
    } else {
        result.retry_attempts = DEFAULT_CONFIG.retry_attempts;
    }
    
    // Validate and apply retry_delay_seconds
    if (typeof config.retry_delay_seconds === 'number' && config.retry_delay_seconds >= 0) {
        result.retry_delay_seconds = config.retry_delay_seconds;
    } else if (config.retry_delay_seconds !== undefined) {
        console.log(`${Date(d)}: -W- Invalid value for gtfs_update.retry_delay_seconds, using default: ${DEFAULT_CONFIG.retry_delay_seconds}`);
        result.retry_delay_seconds = DEFAULT_CONFIG.retry_delay_seconds;
    } else {
        result.retry_delay_seconds = DEFAULT_CONFIG.retry_delay_seconds;
    }
    
    // Validate and apply gtfs_directory
    if (typeof config.gtfs_directory === 'string' && config.gtfs_directory.length > 0) {
        result.gtfs_directory = config.gtfs_directory;
    } else if (config.gtfs_directory !== undefined) {
        console.log(`${Date(d)}: -W- Invalid value for gtfs_update.gtfs_directory, using default: ${DEFAULT_CONFIG.gtfs_directory}`);
        result.gtfs_directory = DEFAULT_CONFIG.gtfs_directory;
    } else {
        result.gtfs_directory = DEFAULT_CONFIG.gtfs_directory;
    }
    
    // Validate and apply temp_directory
    if (typeof config.temp_directory === 'string' && config.temp_directory.length > 0) {
        result.temp_directory = config.temp_directory;
    } else if (config.temp_directory !== undefined) {
        console.log(`${Date(d)}: -W- Invalid value for gtfs_update.temp_directory, using default: ${DEFAULT_CONFIG.temp_directory}`);
        result.temp_directory = DEFAULT_CONFIG.temp_directory;
    } else {
        result.temp_directory = DEFAULT_CONFIG.temp_directory;
    }
    
    // Validate and apply backup_directory
    if (typeof config.backup_directory === 'string' && config.backup_directory.length > 0) {
        result.backup_directory = config.backup_directory;
    } else if (config.backup_directory !== undefined) {
        console.log(`${Date(d)}: -W- Invalid value for gtfs_update.backup_directory, using default: ${DEFAULT_CONFIG.backup_directory}`);
        result.backup_directory = DEFAULT_CONFIG.backup_directory;
    } else {
        result.backup_directory = DEFAULT_CONFIG.backup_directory;
    }
    
    return result;
}

/**
 * Get default configuration
 * @returns {object} Default configuration object
 */
function getDefaultConfig() {
    return { ...DEFAULT_CONFIG };
}

module.exports = {
    loadGTFSUpdateConfig,
    applyDefaultsAndValidate,
    getDefaultConfig
};
