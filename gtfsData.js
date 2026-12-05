/**
 * GTFS Data Module
 * 
 * Encapsulates GTFS data loading and access, providing a centralized
 * module for managing GTFS data and its disk-backed stop-time index.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const { forEachCsvRow, parseCsvFile } = require('./csvParser');
const { INDEX_CACHE_ROOT } = require('./storageManager');

// In-memory data structures
let stopTimesDatabase = null;
let stopTimesCount = 0;
let stopTimeColumns = [];
let stopTimeIndexVersion = 0;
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

// Increment when the indexed record format or indexing semantics change.
const INDEX_VERSION = 2;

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

function closeStopTimesIndex() {
    if (stopTimesDatabase) {
        const database = stopTimesDatabase;
        const directory = stopTimesCacheDirectory;
        stopTimesDatabase = null;
        stopTimesCacheDirectory = null;
        stopTimesCount = 0;
        stopTimeColumns = [];
        stopTimeIndexVersion = 0;
        removeStopTimesCache(database, directory);
    }
}

process.once('exit', () => {
    try {
        closeStopTimesIndex();
    } catch (error) {
        console.error(`Failed to remove GTFS stop-time cache: ${error.message}`);
    }
});

function hashFile(filePath) {
    const hash = crypto.createHash('sha256');
    const descriptor = fs.openSync(filePath, 'r');
    const buffer = Buffer.alloc(64 * 1024);
    try {
        const before = fs.fstatSync(descriptor);
        let bytesRead;
        while ((bytesRead = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
            hash.update(buffer.subarray(0, bytesRead));
        }
        const after = fs.fstatSync(descriptor);
        if (!sameFileState(before, after) || !sameFileState(after, fs.statSync(filePath))) {
            throw new Error('stop_times.txt changed while calculating its hash');
        }
        return { digest: hash.digest('hex'), state: after };
    } finally {
        fs.closeSync(descriptor);
    }
}

function sameFileState(first, second) {
    return ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].every(field => first[field] === second[field]);
}

function assertSourceUnchanged(filePath, state, operation) {
    if (!sameFileState(state, fs.statSync(filePath))) {
        throw new Error(`stop_times.txt changed while ${operation}`);
    }
}

function cachePaths(filePath, digest, version = INDEX_VERSION) {
    const feedId = crypto.createHash('sha256').update(path.resolve(filePath)).digest('hex');
    const directory = path.join(INDEX_CACHE_ROOT, 'persistent');
    const prefix = `stop-times-v${version}-${feedId}-`;
    return { directory, feedId, file: path.join(directory, `${prefix}${digest}.sqlite`) };
}

function openCachedStopTimesIndex(cache, digest, version = INDEX_VERSION) {
    try {
        if (!fs.lstatSync(cache.file).isFile()) {
            console.warn(`Skipping non-file GTFS stop-time index: ${cache.file}`);
            return null;
        }
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
    const directory = fs.mkdtempSync(path.join(INDEX_CACHE_ROOT, `gtfs-index-${process.pid}-`));
    let database;
    let linked = false;
    let invalid = false;
    try {
        fs.linkSync(cache.file, path.join(directory, 'stop-times.sqlite'));
        linked = true;
        database = new Database(path.join(directory, 'stop-times.sqlite'), { readonly: true, fileMustExist: true });
        database.pragma('cache_size = -4096');
        const metadata = database.prepare(version === 1
            ? 'SELECT version, digest, row_count FROM index_metadata'
            : 'SELECT version, digest, row_count, columns FROM index_metadata').get();
        const indexes = database.prepare(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('stop_times_by_stop', 'stop_times_by_trip')"
        ).all();
        let columns = [];
        if (version !== 1) {
            try {
                columns = metadata && JSON.parse(metadata.columns);
            } catch {
                invalid = true;
                throw new Error('Cached stop-time index has invalid column metadata');
            }
        }
        if (!metadata || metadata.version !== version || metadata.digest !== digest ||
            !Number.isSafeInteger(metadata.row_count) || metadata.row_count <= 0 ||
            (version !== 1 && (!Array.isArray(columns) || columns.some(column => typeof column !== 'string') ||
            new Set(columns).size !== columns.length || !columns.includes('trip_id') || !columns.includes('stop_id'))) ||
            indexes.length !== 2 || database.pragma('quick_check(1)', { simple: true }) !== 'ok') {
            invalid = true;
            throw new Error('Cached stop-time index failed validation');
        }
        return { database, directory, count: metadata.row_count, columns, cache, version, persisted: true };
    } catch (error) {
        try {
            removeStopTimesCache(database, directory);
        } catch (cleanupError) {
            console.error(`Failed to remove GTFS stop-time cache ${directory}: ${cleanupError.message}`);
        }
        if (error.code === 'ENOENT') return null;
        console.warn(`Failed to reuse GTFS stop-time index ${cache.file}: ${error.message}`);
        const corrupt = typeof error.code === 'string' && error.code.startsWith('SQLITE_CORRUPT');
        if (linked && (invalid || corrupt || ['SQLITE_NOTADB', 'SQLITE_ERROR'].includes(error.code))) {
            try {
                fs.unlinkSync(cache.file);
            } catch (removeError) {
                if (removeError.code !== 'ENOENT') {
                    console.warn(`Failed to remove invalid GTFS stop-time index ${cache.file}: ${removeError.message}`);
                }
            }
        }
        return null;
    }
}

function buildStopTimesIndex(filePath) {
    const cacheRoot = INDEX_CACHE_ROOT;
    fs.mkdirSync(cacheRoot, { recursive: true });
    const source = hashFile(filePath);
    const cache = cachePaths(filePath, source.digest);
    const cached = openCachedStopTimesIndex(cache, source.digest);
    if (cached) {
        try {
            assertSourceUnchanged(filePath, source.state, 'loading its cached index');
        } catch (error) {
            try {
                removeStopTimesCache(cached.database, cached.directory);
            } catch (cleanupError) {
                console.error(`Failed to remove GTFS stop-time cache ${cached.directory}: ${cleanupError.message}`);
            }
            throw error;
        }
        console.log(`Reused cached GTFS stop-time index: ${cache.file}`);
        return cached;
    }

    let directory;
    let database;
    try {
        directory = fs.mkdtempSync(path.join(cacheRoot, `gtfs-index-${process.pid}-`));
        database = new Database(path.join(directory, 'stop-times.sqlite'));
        database.pragma('cache_size = -4096');
        database.pragma('temp_store = FILE');
        database.exec('CREATE TABLE stop_times (trip_id TEXT NOT NULL, stop_id TEXT NOT NULL, record TEXT NOT NULL)');
        database.exec('CREATE TABLE index_metadata (version INTEGER NOT NULL, digest TEXT NOT NULL, row_count INTEGER NOT NULL, columns TEXT NOT NULL)');
        const insert = database.prepare('INSERT INTO stop_times (trip_id, stop_id, record) VALUES (?, ?, ?)');
        const sourceHash = crypto.createHash('sha256');
        let headers = null;
        let columns = null;
        let valueColumns = null;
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
                if (columns === null) {
                    columns = Object.keys(record);
                    valueColumns = columns.filter(column => column !== 'trip_id' && column !== 'stop_id');
                }
                insert.run(record.trip_id, record.stop_id, JSON.stringify(valueColumns.map(column => record[column])));
            }, chunk => sourceHash.update(chunk));
            if (count === 0) throw new Error('stop_times.txt contains no usable data rows');
            if (sourceHash.digest('hex') !== source.digest) throw new Error('stop_times.txt changed while building its index');
            database.exec('CREATE INDEX stop_times_by_stop ON stop_times (stop_id); CREATE INDEX stop_times_by_trip ON stop_times (trip_id)');
            database.prepare('INSERT INTO index_metadata (version, digest, row_count, columns) VALUES (?, ?, ?, ?)')
                .run(INDEX_VERSION, source.digest, count, JSON.stringify(columns));
            assertSourceUnchanged(filePath, source.state, 'building its index');
        })();
        let persisted = false;
        try {
            fs.mkdirSync(cache.directory, { recursive: true });
            fs.linkSync(path.join(directory, 'stop-times.sqlite'), cache.file);
            persisted = true;
            console.log(`Saved GTFS stop-time index for reuse: ${cache.file}`);
        } catch (error) {
            console.warn(`Failed to persist GTFS stop-time index ${cache.file}: ${error.message}`);
        }
        return { database, directory, count, columns, cache, version: INDEX_VERSION, persisted };
    } catch (error) {
        try {
            if (directory) removeStopTimesCache(database, directory);
        } catch (cleanupError) {
            console.error(`Failed to remove GTFS stop-time cache ${directory}: ${cleanupError.message}`);
        }
        if (error.code === 'ENOSPC' || error.code === 'SQLITE_FULL') {
            const legacy = openCachedStopTimesIndex(cachePaths(filePath, source.digest, 1), source.digest, 1);
            if (legacy) {
                try {
                    assertSourceUnchanged(filePath, source.state, 'loading its legacy cached index');
                } catch (sourceError) {
                    removeStopTimesCache(legacy.database, legacy.directory);
                    throw sourceError;
                }
                console.warn(`Insufficient disk space for compact GTFS index; using legacy index: ${legacy.cache.file}`);
                return legacy;
            }
        }
        throw error;
    }
}

function removeOlderCachedIndexes(cache) {
    let entries;
    try {
        entries = fs.readdirSync(cache.directory, { withFileTypes: true });
    } catch (error) {
        if (error.code !== 'ENOENT') console.warn(`Failed to inspect persistent GTFS indexes: ${error.message}`);
        return;
    }
    const pattern = new RegExp(`^stop-times-v([1-9]\\d*)-${cache.feedId}-[a-f0-9]{64}\\.sqlite$`);
    for (const entry of entries) {
        const filePath = path.join(cache.directory, entry.name);
        const match = pattern.exec(entry.name);
        if (!entry.isFile() || !match || Number(match[1]) > INDEX_VERSION || filePath === cache.file) continue;
        try {
            fs.unlinkSync(filePath);
            console.log(`Removed outdated GTFS stop-time index: ${filePath}`);
        } catch (error) {
            if (error.code !== 'ENOENT') console.warn(`Failed to remove outdated GTFS stop-time index ${filePath}: ${error.message}`);
        }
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
        stopTimeColumns = newStopTimes.columns;
        stopTimeIndexVersion = newStopTimes.version;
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
        if (newStopTimes.version === INDEX_VERSION && newStopTimes.persisted && fs.existsSync(newStopTimes.cache.file)) {
            removeOlderCachedIndexes(newStopTimes.cache);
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
    return stopTimesDatabase.prepare('SELECT trip_id, stop_id, record FROM stop_times ORDER BY rowid').all()
        .map(decodeStopTime);
}

function decodeStopTime(row) {
    const values = JSON.parse(row.record);
    if (stopTimeIndexVersion === 1) return values;
    if (!Array.isArray(values) || values.length !== stopTimeColumns.length - 2) {
        throw new Error('Invalid stop-time record in GTFS index');
    }
    const record = {};
    let valueIndex = 0;
    for (const column of stopTimeColumns) {
        record[column] = column === 'trip_id' ? row.trip_id
            : column === 'stop_id' ? row.stop_id : values[valueIndex++];
    }
    return record;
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
    return stopTimesDatabase.prepare('SELECT trip_id, stop_id, record FROM stop_times WHERE stop_id = ? ORDER BY rowid')
        .all(stopId).map(decodeStopTime);
}

function findStopTimesByTripId(tripId) {
    if (!stopTimesDatabase) return [];
    return stopTimesDatabase.prepare('SELECT trip_id, stop_id, record FROM stop_times WHERE trip_id = ? ORDER BY rowid')
        .all(tripId).map(decodeStopTime);
}

module.exports = {
    loadGTFSData,
    closeStopTimesIndex,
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
