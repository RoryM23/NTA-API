/**
 * GTFS Data Module
 * 
 * Encapsulates GTFS data loading and access, providing a centralized
 * module for managing GTFS data and its disk-backed stop-time index.
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { forEachCsvRow, parseCsvFile } = require('./csvParser');
const { INDEX_CACHE_ROOT } = require('./storageManager');

// In-memory data structures
let stopTimesDatabase = null;
let stopTimesCount = 0;
let routes = [];
let stops = [];
let planned_trips = [];
let serviceCalendars = [];
let serviceExceptions = [];
let routesById = new Map();
let routesByShortName = new Map();
let stopsByCode = new Map();
let tripsById = new Map();
let stopTimesCacheDirectory = null;

function removeStopTimesCache(database, directory) {
    if (database) database.close();
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
        const filePath = path.join(directory, `stop-times.sqlite${suffix}`);
        try {
            fs.unlinkSync(filePath);
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
    }
    fs.rmdirSync(directory);
}

process.once('exit', () => {
    if (stopTimesDatabase) {
        try {
            removeStopTimesCache(stopTimesDatabase, stopTimesCacheDirectory);
        } catch (error) {
            console.error(`Failed to remove GTFS stop-time cache: ${error.message}`);
        }
    }
});

function buildStopTimesIndex(filePath) {
    const cacheRoot = INDEX_CACHE_ROOT;
    fs.mkdirSync(cacheRoot, { recursive: true });
    const directory = fs.mkdtempSync(path.join(cacheRoot, `gtfs-index-${process.pid}-`));
    let database;
    try {
        database = new Database(path.join(directory, 'stop-times.sqlite'));
        database.pragma('cache_size = -4096');
        database.pragma('temp_store = FILE');
        database.exec('CREATE TABLE stop_times (trip_id TEXT NOT NULL, stop_id TEXT NOT NULL, record TEXT NOT NULL)');
        const insert = database.prepare('INSERT INTO stop_times (trip_id, stop_id, record) VALUES (?, ?, ?)');
        let headers = null;
        let count = 0;
        database.transaction(() => {
            forEachCsvRow(filePath, fields => {
                if (headers === null) {
                    headers = fields.map(header => header.trim());
                    return;
                }
                const record = {};
                headers.forEach((header, index) => {
                    record[header] = fields[index] === undefined ? '' : fields[index].trim();
                });
                count++;
                for (const field of ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence']) {
                    if (record[field] === undefined || record[field] === '') {
                        throw new Error(`stop_times.txt row ${count} is missing required field ${field}`);
                    }
                }
                insert.run(record.trip_id, record.stop_id, JSON.stringify(record));
            });
            if (count === 0) throw new Error('stop_times.txt contains no usable data rows');
            database.exec('CREATE INDEX stop_times_by_stop ON stop_times (stop_id); CREATE INDEX stop_times_by_trip ON stop_times (trip_id)');
        })();
        return { database, directory, count };
    } catch (error) {
        try {
            removeStopTimesCache(database, directory);
        } catch (cleanupError) {
            console.error(`Failed to remove GTFS stop-time cache ${directory}: ${cleanupError.message}`);
        }
        throw error;
    }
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
            trips: 'trips.txt',
            calendar: 'calendar.txt',
            calendar_dates: 'calendar_dates.txt'
        };
        
        // Verify all files exist before loading
        for (const filename of [
            files.stop_times,
            files.routes,
            files.stops,
            files.trips
        ]) {
            const filePath = path.join(gtfsDirectory, filename);
            if (!fs.existsSync(filePath)) {
                throw new Error(`Required GTFS file not found: ${filePath}`);
            }
        }
        
        // Load each file with error handling
        // Use temporary variables to avoid modifying state until all files are parsed
        let new_routes, new_stops, new_planned_trips;
        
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
        const new_service_calendars = fs.existsSync(path.join(gtfsDirectory, files.calendar))
            ? parseCsvFile(path.join(gtfsDirectory, files.calendar))
            : [];
        const new_service_exceptions = fs.existsSync(path.join(gtfsDirectory, files.calendar_dates))
            ? parseCsvFile(path.join(gtfsDirectory, files.calendar_dates))
            : [];

        validateLoadedRecords(new_routes, new_stops, new_planned_trips);

        const indexes = createIndexes(new_routes, new_stops, new_planned_trips);
        const newStopTimes = buildStopTimesIndex(path.join(gtfsDirectory, files.stop_times));
        console.log(`${Date(d)}: -I- Loaded ${newStopTimes.count} stop_times records`);

        const oldDatabase = stopTimesDatabase;
        const oldDirectory = stopTimesCacheDirectory;
        stopTimesDatabase = newStopTimes.database;
        stopTimesCacheDirectory = newStopTimes.directory;
        stopTimesCount = newStopTimes.count;
        routes = new_routes;
        stops = new_stops;
        planned_trips = new_planned_trips;
        serviceCalendars = new_service_calendars;
        serviceExceptions = new_service_exceptions;
        routesById = indexes.routesById;
        routesByShortName = indexes.routesByShortName;
        stopsByCode = indexes.stopsByCode;
        tripsById = indexes.tripsById;
        if (oldDatabase) {
            try {
                removeStopTimesCache(oldDatabase, oldDirectory);
            } catch (error) {
                console.error(`Failed to remove old GTFS stop-time cache: ${error.message}`);
            }
        }
        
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
    if (!stopTimesDatabase) return [];
    return stopTimesDatabase.prepare('SELECT record FROM stop_times ORDER BY rowid').all()
        .map(row => JSON.parse(row.record));
}

function getRecordCounts() {
    return {
        routes: routes.length,
        stops: stops.length,
        stop_times: stopTimesCount,
        trips: planned_trips.length
    };
}

/**
 * Get trips data (planned_trips)
 * @returns {Array} Array of trip objects
 */
function getTrips() {
    return planned_trips;
}

function getActiveServiceIds(date) {
    if (serviceCalendars.length === 0 && serviceExceptions.length === 0) return null;

    const dateParts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Dublin',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        weekday: 'long'
    }).formatToParts(date).reduce((parts, part) => {
        if (part.type !== 'literal') parts[part.type] = part.value;
        return parts;
    }, {});
    const dateKey = `${dateParts.year}${dateParts.month}${dateParts.day}`;
    const activeServices = new Set();

    for (const calendar of serviceCalendars) {
        if (calendar.start_date > dateKey || calendar.end_date < dateKey) continue;
        if (calendar[dateParts.weekday.toLowerCase()] === '1') {
            activeServices.add(calendar.service_id);
        }
    }

    for (const exception of serviceExceptions) {
        if (exception.date !== dateKey) continue;
        if (exception.exception_type === '1') {
            activeServices.add(exception.service_id);
        } else if (exception.exception_type === '2') {
            activeServices.delete(exception.service_id);
        }
    }

    return activeServices;
}

function validateLoadedRecords(newRoutes, newStops, newTrips) {
    const requiredFields = {
        'routes.txt': ['route_id', 'route_short_name', 'route_long_name', 'route_type'],
        'stops.txt': ['stop_id', 'stop_name', 'stop_lat', 'stop_lon'],
        'trips.txt': ['route_id', 'service_id', 'trip_id']
    };
    const datasets = [
        ['routes.txt', newRoutes],
        ['stops.txt', newStops],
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

function createIndexes(loadedRoutes, loadedStops, loadedTrips) {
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
    return {
        routesById: newRoutesById,
        routesByShortName: newRoutesByShortName,
        stopsByCode: newStopsByCode,
        tripsById: newTripsById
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
    if (!stopTimesDatabase) return [];
    return stopTimesDatabase.prepare('SELECT record FROM stop_times WHERE stop_id = ? ORDER BY rowid')
        .all(stopId).map(row => JSON.parse(row.record));
}

function findStopTimesByTripId(tripId) {
    if (!stopTimesDatabase) return [];
    return stopTimesDatabase.prepare('SELECT record FROM stop_times WHERE trip_id = ? ORDER BY rowid')
        .all(tripId).map(row => JSON.parse(row.record));
}

module.exports = {
    loadGTFSData,
    getRoutes,
    getStops,
    getStopTimes,
    getRecordCounts,
    getTrips,
    getActiveServiceIds,
    findRouteByShortName,
    findRouteById,
    findStopByCode,
    findStopsByCode,
    findTripById,
    findStopTimesByStopId,
    findStopTimesByTripId
};
