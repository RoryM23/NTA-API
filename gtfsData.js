/**
 * GTFS Data Module
 * 
 * Encapsulates GTFS data loading and access, providing a centralized
 * module for managing in-memory GTFS data structures.
 */

const csvToJson = require('convert-csv-to-json');
const fs = require('fs');
const path = require('path');

// In-memory data structures
let stop_times = [];
let routes = [];
let stops = [];
let planned_trips = [];

/**
 * Load or reload GTFS data from files
 * @param {string} gtfsDirectory - Path to directory containing GTFS files
 * @throws {Error} If files cannot be read or parsed
 */
function loadGTFSData(gtfsDirectory = './config/GTFS') {
    const d = Date.now();
    
    // Backup current state before attempting to load new data
    // Use deep cloning to ensure backup is independent of original data
    const backup = {
        stop_times: JSON.parse(JSON.stringify(stop_times)),
        routes: JSON.parse(JSON.stringify(routes)),
        stops: JSON.parse(JSON.stringify(stops)),
        planned_trips: JSON.parse(JSON.stringify(planned_trips))
    };
    
    try {
        console.log(`${Date(d)}: -I- Loading GTFS data from ${gtfsDirectory}`);
        
        // Define required files
        const files = {
            stop_times: 'stop_times.txt',
            routes: 'routes.txt',
            stops: 'stops.txt',
            trips: 'trips.txt'
        };
        
        // Verify all files exist before loading
        for (const [key, filename] of Object.entries(files)) {
            const filePath = path.join(gtfsDirectory, filename);
            if (!fs.existsSync(filePath)) {
                throw new Error(`Required GTFS file not found: ${filePath}`);
            }
        }
        
        // Load each file with error handling
        // Use temporary variables to avoid modifying state until all files are parsed
        let new_stop_times, new_routes, new_stops, new_planned_trips;
        
        try {
            new_stop_times = csvToJson.fieldDelimiter(',').getJsonFromCsv(
                path.join(gtfsDirectory, files.stop_times)
            );
            console.log(`${Date(d)}: -I- Loaded ${new_stop_times.length} stop_times records`);
        } catch (error) {
            throw new Error(`Failed to parse stop_times.txt: ${error.message}`);
        }
        
        try {
            new_routes = csvToJson.fieldDelimiter(',').getJsonFromCsv(
                path.join(gtfsDirectory, files.routes)
            );
            console.log(`${Date(d)}: -I- Loaded ${new_routes.length} routes records`);
        } catch (error) {
            throw new Error(`Failed to parse routes.txt: ${error.message}`);
        }
        
        try {
            new_stops = csvToJson.fieldDelimiter(',').getJsonFromCsv(
                path.join(gtfsDirectory, files.stops)
            );
            console.log(`${Date(d)}: -I- Loaded ${new_stops.length} stops records`);
        } catch (error) {
            throw new Error(`Failed to parse stops.txt: ${error.message}`);
        }
        
        try {
            new_planned_trips = csvToJson.fieldDelimiter(',').getJsonFromCsv(
                path.join(gtfsDirectory, files.trips)
            );
            console.log(`${Date(d)}: -I- Loaded ${new_planned_trips.length} trips records`);
        } catch (error) {
            throw new Error(`Failed to parse trips.txt: ${error.message}`);
        }
        
        // All files parsed successfully, now update the module-level variables
        stop_times = new_stop_times;
        routes = new_routes;
        stops = new_stops;
        planned_trips = new_planned_trips;
        
        console.log(`${Date(d)}: -I- GTFS data loaded successfully`);
        
    } catch (error) {
        // Restore previous state on failure
        stop_times = backup.stop_times;
        routes = backup.routes;
        stops = backup.stops;
        planned_trips = backup.planned_trips;
        
        const errorMsg = `Failed to load GTFS data: ${error.message}`;
        console.error(`${Date(d)}: -E- ${errorMsg}`);
        throw error;
    }
}

/**
 * Get routes data
 * @returns {Array} Array of route objects
 */
function getRoutes() {
    return routes;
}

/**
 * Get stops data
 * @returns {Array} Array of stop objects
 */
function getStops() {
    return stops;
}

/**
 * Get stop times data
 * @returns {Array} Array of stop time objects
 */
function getStopTimes() {
    return stop_times;
}

/**
 * Get trips data (planned_trips)
 * @returns {Array} Array of trip objects
 */
function getTrips() {
    return planned_trips;
}

module.exports = {
    loadGTFSData,
    getRoutes,
    getStops,
    getStopTimes,
    getTrips
};
