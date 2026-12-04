/**
 * GTFS Data Module
 * 
 * Encapsulates GTFS data loading and access, providing a centralized
 * module for managing in-memory GTFS data structures.
 */

const fs = require('fs');
const path = require('path');

// In-memory data structures
let stop_times = [];
let routes = [];
let stops = [];
let planned_trips = [];
let routesById = new Map();
let routesByShortName = new Map();
let stopsByCode = new Map();
let tripsById = new Map();
let stopTimesByStopId = new Map();
let stopTimesByTripId = new Map();

function parseCsvFile(filePath) {
    const content = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let value = '';
    let inQuotes = false;

    for (let index = 0; index < content.length; index++) {
        const character = content[index];
        if (character === '"') {
            if (inQuotes && content[index + 1] === '"') {
                value += '"';
                index++;
            } else {
                inQuotes = !inQuotes;
            }
        } else if (character === ',' && !inQuotes) {
            row.push(value);
            value = '';
        } else if ((character === '\n' || character === '\r') && !inQuotes) {
            if (character === '\r' && content[index + 1] === '\n') index++;
            row.push(value);
            value = '';
            if (row.some(field => field.length > 0)) rows.push(row);
            row = [];
        } else {
            value += character;
        }
    }

    if (value.length > 0 || row.length > 0) {
        row.push(value);
        if (row.some(field => field.length > 0)) rows.push(row);
    }

    if (rows.length === 0) return [];
    const headers = rows[0].map(header => header.trim());
    return rows.slice(1).map(fields => {
        const record = {};
        headers.forEach((header, index) => {
            record[header] = fields[index] === undefined ? '' : fields[index].trim();
        });
        return record;
    });
}

/**
 * Load or reload GTFS data from files
 * @param {string} gtfsDirectory - Path to directory containing GTFS files
 * @throws {Error} If files cannot be read or parsed
 */
function resolveProjectPath(directory) {
    if (path.isAbsolute(directory)) return directory;
    return path.resolve(__dirname, directory);
}

function loadGTFSData(gtfsDirectory = './config/GTFS') {
    gtfsDirectory = resolveProjectPath(gtfsDirectory);
    const d = Date.now();
    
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
        for (const [, filename] of Object.entries(files)) {
            const filePath = path.join(gtfsDirectory, filename);
            if (!fs.existsSync(filePath)) {
                throw new Error(`Required GTFS file not found: ${filePath}`);
            }
        }
        
        // Load each file with error handling
        // Use temporary variables to avoid modifying state until all files are parsed
        let new_stop_times, new_routes, new_stops, new_planned_trips;
        
        try {
            new_stop_times = parseCsvFile(path.join(gtfsDirectory, files.stop_times));
            console.log(`${Date(d)}: -I- Loaded ${new_stop_times.length} stop_times records`);
        } catch (error) {
            throw new Error(`Failed to parse stop_times.txt: ${error.message}`);
        }
        
        try {
            new_routes = parseCsvFile(path.join(gtfsDirectory, files.routes));
            console.log(`${Date(d)}: -I- Loaded ${new_routes.length} routes records`);
        } catch (error) {
            throw new Error(`Failed to parse routes.txt: ${error.message}`);
        }
        
        try {
            new_stops = parseCsvFile(path.join(gtfsDirectory, files.stops));
            console.log(`${Date(d)}: -I- Loaded ${new_stops.length} stops records`);
        } catch (error) {
            throw new Error(`Failed to parse stops.txt: ${error.message}`);
        }
        
        try {
            new_planned_trips = parseCsvFile(path.join(gtfsDirectory, files.trips));
            console.log(`${Date(d)}: -I- Loaded ${new_planned_trips.length} trips records`);
        } catch (error) {
            throw new Error(`Failed to parse trips.txt: ${error.message}`);
        }

        validateLoadedRecords(new_routes, new_stops, new_stop_times, new_planned_trips);

        const indexes = createIndexes(new_routes, new_stops, new_planned_trips, new_stop_times);

        stop_times = new_stop_times;
        routes = new_routes;
        stops = new_stops;
        planned_trips = new_planned_trips;
        routesById = indexes.routesById;
        routesByShortName = indexes.routesByShortName;
        stopsByCode = indexes.stopsByCode;
        tripsById = indexes.tripsById;
        stopTimesByStopId = indexes.stopTimesByStopId;
        stopTimesByTripId = indexes.stopTimesByTripId;
        
        console.log(`${Date(d)}: -I- GTFS data loaded successfully`);
        
    } catch (error) {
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

function validateLoadedRecords(newRoutes, newStops, newStopTimes, newTrips) {
    const requiredFields = {
        'routes.txt': ['route_id', 'route_short_name', 'route_long_name', 'route_type'],
        'stops.txt': ['stop_id', 'stop_name', 'stop_lat', 'stop_lon'],
        'stop_times.txt': ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence'],
        'trips.txt': ['route_id', 'service_id', 'trip_id']
    };
    const datasets = [
        ['routes.txt', newRoutes],
        ['stops.txt', newStops],
        ['stop_times.txt', newStopTimes],
        ['trips.txt', newTrips]
    ];

    for (const [fileName, records] of datasets) {
        if (!Array.isArray(records) || records.length === 0) {
            throw new Error(`${fileName} contains no usable data rows`);
        }
        for (let index = 0; index < records.length; index++) {
            for (const field of requiredFields[fileName]) {
                if (records[index][field] === undefined || String(records[index][field]).trim() === '') {
                    throw new Error(`${fileName} row ${index + 1} is missing required field ${field}`);
                }
            }
        }
    }

}

function createIndexes(loadedRoutes, loadedStops, loadedTrips, loadedStopTimes) {
    const newRoutesById = new Map(loadedRoutes.map(route => [route.route_id, route]));
    const newRoutesByShortName = new Map(
        loadedRoutes.map(route => [String(route.route_short_name).toUpperCase(), route])
    );
    const newStopsByCode = new Map();
    for (const stop of loadedStops) {
        if (!stop.stop_code) continue;
        const code = String(stop.stop_code).toUpperCase();
        if (!newStopsByCode.has(code)) newStopsByCode.set(code, []);
        newStopsByCode.get(code).push(stop);
    }
    const newTripsById = new Map(loadedTrips.map(trip => [trip.trip_id, trip]));
    const newStopTimesByStopId = new Map();
    const newStopTimesByTripId = new Map();

    for (const stopTime of loadedStopTimes) {
        if (!newStopTimesByStopId.has(stopTime.stop_id)) {
            newStopTimesByStopId.set(stopTime.stop_id, []);
        }
        newStopTimesByStopId.get(stopTime.stop_id).push(stopTime);

        if (!newStopTimesByTripId.has(stopTime.trip_id)) {
            newStopTimesByTripId.set(stopTime.trip_id, []);
        }
        newStopTimesByTripId.get(stopTime.trip_id).push(stopTime);
    }

    return {
        routesById: newRoutesById,
        routesByShortName: newRoutesByShortName,
        stopsByCode: newStopsByCode,
        tripsById: newTripsById,
        stopTimesByStopId: newStopTimesByStopId,
        stopTimesByTripId: newStopTimesByTripId
    };
}

function findRouteByShortName(shortName) {
    return routesByShortName.get(String(shortName).toUpperCase()) || null;
}

function findStopByCode(code) {
    return findStopsByCode(code)[0] || null;
}

function findStopsByCode(code) {
    return stopsByCode.get(String(code).toUpperCase()) || [];
}

function findTripById(tripId) {
    return tripsById.get(tripId) || null;
}

function findRouteById(routeId) {
    return routesById.get(routeId) || null;
}

function findStopTimesByStopId(stopId) {
    return stopTimesByStopId.get(stopId) || [];
}

function findStopTimesByTripId(tripId) {
    return stopTimesByTripId.get(tripId) || [];
}

module.exports = {
    loadGTFSData,
    getRoutes,
    getStops,
    getStopTimes,
    getTrips,
    findRouteByShortName,
    findRouteById,
    findStopByCode,
    findStopsByCode,
    findTripById,
    findStopTimesByStopId,
    findStopTimesByTripId
};
