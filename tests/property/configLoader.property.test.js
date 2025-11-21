/**
 * Property-Based Tests for Configuration Loader
 * 
 * Tests correctness properties related to configuration loading and defaults
 */

const fc = require('fast-check');
const { applyDefaultsAndValidate, getDefaultConfig } = require('../../configLoader');

describe('Configuration Loader - Property Tests', () => {
    
    // Feature: gtfs-auto-update, Property 17: Configuration defaults
    // **Validates: Requirements 6.4, 6.5**
    test('Property 17: Configuration defaults', () => {
        // Capture console.log output to verify warnings
        const originalLog = console.log;
        
        fc.assert(
            fc.property(
                // Generate arbitrary configuration objects with potentially missing or invalid values
                fc.record({
                    enabled: fc.option(fc.oneof(
                        fc.boolean(),
                        fc.string(), // Invalid type
                        fc.integer(), // Invalid type
                        fc.constant(null)
                    ), { nil: undefined }),
                    
                    url: fc.option(fc.oneof(
                        fc.string({ minLength: 1, maxLength: 100 }),
                        fc.constant(''), // Invalid: empty string
                        fc.integer(), // Invalid type
                        fc.constant(null)
                    ), { nil: undefined }),
                    
                    schedule_interval_hours: fc.option(fc.oneof(
                        fc.integer({ min: 1, max: 168 }), // Valid positive number
                        fc.integer({ min: -10, max: 0 }), // Invalid: non-positive
                        fc.double(), // Invalid: non-integer
                        fc.string(), // Invalid type
                        fc.constant(null)
                    ), { nil: undefined }),
                    
                    retry_attempts: fc.option(fc.oneof(
                        fc.integer({ min: 0, max: 10 }), // Valid non-negative integer
                        fc.integer({ min: -5, max: -1 }), // Invalid: negative
                        fc.double(), // Invalid: non-integer
                        fc.string(), // Invalid type
                        fc.constant(null)
                    ), { nil: undefined }),
                    
                    retry_delay_seconds: fc.option(fc.oneof(
                        fc.integer({ min: 0, max: 3600 }), // Valid non-negative
                        fc.integer({ min: -100, max: -1 }), // Invalid: negative
                        fc.string(), // Invalid type
                        fc.constant(null)
                    ), { nil: undefined }),
                    
                    gtfs_directory: fc.option(fc.oneof(
                        fc.string({ minLength: 1, maxLength: 50 }),
                        fc.constant(''), // Invalid: empty string
                        fc.integer(), // Invalid type
                        fc.constant(null)
                    ), { nil: undefined }),
                    
                    temp_directory: fc.option(fc.oneof(
                        fc.string({ minLength: 1, maxLength: 50 }),
                        fc.constant(''), // Invalid: empty string
                        fc.integer(), // Invalid type
                        fc.constant(null)
                    ), { nil: undefined }),
                    
                    backup_directory: fc.option(fc.oneof(
                        fc.string({ minLength: 1, maxLength: 50 }),
                        fc.constant(''), // Invalid: empty string
                        fc.integer(), // Invalid type
                        fc.constant(null)
                    ), { nil: undefined })
                }),
                (config) => {
                    // Reset log messages for this iteration
                    let logMessages = [];
                    console.log = (...args) => {
                        logMessages.push(args.join(' '));
                    };
                    
                    // Get default configuration
                    const defaults = getDefaultConfig();
                    
                    // Apply defaults and validate
                    const result = applyDefaultsAndValidate(config);
                    
                    // Property 1: Result should always have all required fields
                    const hasAllFields = 
                        result.hasOwnProperty('enabled') &&
                        result.hasOwnProperty('url') &&
                        result.hasOwnProperty('schedule_interval_hours') &&
                        result.hasOwnProperty('retry_attempts') &&
                        result.hasOwnProperty('retry_delay_seconds') &&
                        result.hasOwnProperty('gtfs_directory') &&
                        result.hasOwnProperty('temp_directory') &&
                        result.hasOwnProperty('backup_directory');
                    
                    if (!hasAllFields) {
                        return false;
                    }
                    
                    // Property 2: Missing values should use defaults
                    if (config.enabled === undefined) {
                        if (result.enabled !== defaults.enabled) return false;
                    }
                    if (config.url === undefined) {
                        if (result.url !== defaults.url) return false;
                    }
                    if (config.schedule_interval_hours === undefined) {
                        if (result.schedule_interval_hours !== defaults.schedule_interval_hours) return false;
                    }
                    if (config.retry_attempts === undefined) {
                        if (result.retry_attempts !== defaults.retry_attempts) return false;
                    }
                    if (config.retry_delay_seconds === undefined) {
                        if (result.retry_delay_seconds !== defaults.retry_delay_seconds) return false;
                    }
                    if (config.gtfs_directory === undefined) {
                        if (result.gtfs_directory !== defaults.gtfs_directory) return false;
                    }
                    if (config.temp_directory === undefined) {
                        if (result.temp_directory !== defaults.temp_directory) return false;
                    }
                    if (config.backup_directory === undefined) {
                        if (result.backup_directory !== defaults.backup_directory) return false;
                    }
                    
                    // Property 3: Invalid values should use defaults and log warnings
                    // Check enabled
                    if (config.enabled !== undefined && typeof config.enabled !== 'boolean') {
                        if (result.enabled !== defaults.enabled) return false;
                        // Should have logged a warning
                        const hasWarning = logMessages.some(msg => msg.includes('-W-') && msg.includes('enabled'));
                        if (!hasWarning) return false;
                    }
                    
                    // Check url
                    if (config.url !== undefined && (typeof config.url !== 'string' || config.url.length === 0)) {
                        if (result.url !== defaults.url) return false;
                        const hasWarning = logMessages.some(msg => msg.includes('-W-') && msg.includes('url'));
                        if (!hasWarning) return false;
                    }
                    
                    // Check schedule_interval_hours
                    if (config.schedule_interval_hours !== undefined && 
                        (typeof config.schedule_interval_hours !== 'number' || config.schedule_interval_hours <= 0)) {
                        if (result.schedule_interval_hours !== defaults.schedule_interval_hours) return false;
                        const hasWarning = logMessages.some(msg => msg.includes('-W-') && msg.includes('schedule_interval_hours'));
                        if (!hasWarning) return false;
                    }
                    
                    // Check retry_attempts
                    if (config.retry_attempts !== undefined && 
                        (typeof config.retry_attempts !== 'number' || 
                         config.retry_attempts < 0 || 
                         !Number.isInteger(config.retry_attempts))) {
                        if (result.retry_attempts !== defaults.retry_attempts) return false;
                        const hasWarning = logMessages.some(msg => msg.includes('-W-') && msg.includes('retry_attempts'));
                        if (!hasWarning) return false;
                    }
                    
                    // Check retry_delay_seconds
                    if (config.retry_delay_seconds !== undefined && 
                        (typeof config.retry_delay_seconds !== 'number' || config.retry_delay_seconds < 0)) {
                        if (result.retry_delay_seconds !== defaults.retry_delay_seconds) return false;
                        const hasWarning = logMessages.some(msg => msg.includes('-W-') && msg.includes('retry_delay_seconds'));
                        if (!hasWarning) return false;
                    }
                    
                    // Check gtfs_directory
                    if (config.gtfs_directory !== undefined && 
                        (typeof config.gtfs_directory !== 'string' || config.gtfs_directory.length === 0)) {
                        if (result.gtfs_directory !== defaults.gtfs_directory) return false;
                        const hasWarning = logMessages.some(msg => msg.includes('-W-') && msg.includes('gtfs_directory'));
                        if (!hasWarning) return false;
                    }
                    
                    // Check temp_directory
                    if (config.temp_directory !== undefined && 
                        (typeof config.temp_directory !== 'string' || config.temp_directory.length === 0)) {
                        if (result.temp_directory !== defaults.temp_directory) return false;
                        const hasWarning = logMessages.some(msg => msg.includes('-W-') && msg.includes('temp_directory'));
                        if (!hasWarning) return false;
                    }
                    
                    // Check backup_directory
                    if (config.backup_directory !== undefined && 
                        (typeof config.backup_directory !== 'string' || config.backup_directory.length === 0)) {
                        if (result.backup_directory !== defaults.backup_directory) return false;
                        const hasWarning = logMessages.some(msg => msg.includes('-W-') && msg.includes('backup_directory'));
                        if (!hasWarning) return false;
                    }
                    
                    // Property 4: Valid values should be preserved
                    if (typeof config.enabled === 'boolean') {
                        if (result.enabled !== config.enabled) return false;
                    }
                    if (typeof config.url === 'string' && config.url.length > 0) {
                        if (result.url !== config.url) return false;
                    }
                    if (typeof config.schedule_interval_hours === 'number' && config.schedule_interval_hours > 0) {
                        if (result.schedule_interval_hours !== config.schedule_interval_hours) return false;
                    }
                    if (typeof config.retry_attempts === 'number' && 
                        config.retry_attempts >= 0 && 
                        Number.isInteger(config.retry_attempts)) {
                        if (result.retry_attempts !== config.retry_attempts) return false;
                    }
                    if (typeof config.retry_delay_seconds === 'number' && config.retry_delay_seconds >= 0) {
                        if (result.retry_delay_seconds !== config.retry_delay_seconds) return false;
                    }
                    if (typeof config.gtfs_directory === 'string' && config.gtfs_directory.length > 0) {
                        if (result.gtfs_directory !== config.gtfs_directory) return false;
                    }
                    if (typeof config.temp_directory === 'string' && config.temp_directory.length > 0) {
                        if (result.temp_directory !== config.temp_directory) return false;
                    }
                    if (typeof config.backup_directory === 'string' && config.backup_directory.length > 0) {
                        if (result.backup_directory !== config.backup_directory) return false;
                    }
                    
                    return true;
                }
            ),
            { numRuns: 100 } // Run 100 iterations as specified in design
        );
        
        // Restore console.log
        console.log = originalLog;
    });
});
