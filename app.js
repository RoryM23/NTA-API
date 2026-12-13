const express = require('express');
const path = require('path');
const { api_key } = require('./config/config.json');
const gtfsData = require('./gtfsData');
const gtfsUpdater = require('./gtfsUpdater');
const configLoader = require('./configLoader');
const { validateGTFSFiles } = require('./fileManager');
const { enableFileLogging, flushFileLogging } = require('./logger');
const storageManager = require('./storageManager');
const { createRealtimeFeed } = require('./realtimeFeed');

const REALTIME_URL = 'https://api.nationaltransport.ie/gtfsr/v2/gtfsr?format=json';
const ARRIVAL_WINDOW_MS = 2 * 60 * 60 * 1000;
const realtimeFeed = createRealtimeFeed({
    url: REALTIME_URL,
    apiKey: api_key,
    statePath: path.join(storageManager.INDEX_CACHE_ROOT, 'realtime-cooldown.json')
});

async function fetchRealtimeFeed() {
    return (await realtimeFeed.getFeed()).data;
}

function parseGtfsTime(value, baseDate = new Date()) {
    const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(value || '').trim());
    if (!match) return null;

    const date = new Date(baseDate);
    date.setHours(0, 0, 0, 0);
    date.setSeconds(Number(match[3] || 0));
    date.setMinutes(Number(match[2]));
    date.setHours(Number(match[1]));
    return date;
}

function formatMinutes(minutes) {
    if (minutes <= 0) return 'now';
    return `${minutes} min`;
}

function matchesStopTime(stopTime, tripId, stop, update) {
    if (String(stopTime.trip_id) !== String(tripId) ||
        String(stopTime.stop_id) !== String(stop.stop_id)) {
        return false;
    }
    if (update.stop_id !== undefined &&
        String(update.stop_id) !== String(stop.stop_id)) {
        return false;
    }
    if (update.stop_sequence !== undefined &&
        String(stopTime.stop_sequence) !== String(update.stop_sequence)) {
        return false;
    }
    return update.stop_id !== undefined || update.stop_sequence !== undefined;
}

function getScheduledTimestamp(stopTime, now, event) {
    const timeValue = event && event.time;
    if (timeValue !== undefined && timeValue !== null && timeValue !== '' &&
        Number.isFinite(Number(timeValue))) {
        return new Date(Number(timeValue) * 1000);
    }

    const delay = event && event.delay;
    if (delay === undefined || delay === null || delay === '' ||
        !Number.isFinite(Number(delay))) {
        return null;
    }

    const scheduledTime = stopTime.departure_time || stopTime.arrival_time;
    if (!scheduledTime) return null;
    const candidates = [-1, 0, 1]
        .map(dayOffset => {
            const serviceDate = new Date(now);
            serviceDate.setDate(serviceDate.getDate() + dayOffset);
            const scheduled = parseGtfsTime(scheduledTime, serviceDate);
            return scheduled ? new Date(scheduled.getTime() + Number(delay) * 1000) : null;
        })
        .filter(Boolean);

    return candidates.sort((a, b) =>
        Math.abs(a.getTime() - now.getTime()) - Math.abs(b.getTime() - now.getTime())
    )[0] || null;
}

function getScheduledTimestampForServiceDate(stopTime, serviceDate) {
    const scheduledTime = stopTime.departure_time || stopTime.arrival_time;
    if (!scheduledTime) return null;
    return parseGtfsTime(scheduledTime, serviceDate);
}

function isTripForCurrentServiceDate(descriptor, now) {
    if (!descriptor.start_date) return true;
    const serviceDate = [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getDate()).padStart(2, '0')
    ].join('');
    return descriptor.start_date === serviceDate;
}

function getRealtimeArrivals(stop, now, realtimeEntities, diagnostics = {}) {
    const stops = Array.isArray(stop) ? stop : [stop];
    const stopIds = new Set(stops.map(item => String(item.stop_id)));
    const windowStart = new Date(now.getTime() - ARRIVAL_WINDOW_MS);
    const cutoff = new Date(now.getTime() + ARRIVAL_WINDOW_MS);
    const arrivalsByTripInstance = new Map();
    diagnostics.entities = realtimeEntities.length;
    diagnostics.matchedStopUpdates = 0;
    diagnostics.timedStopUpdates = 0;
    diagnostics.predictionsInWindow = 0;
    diagnostics.upcomingPredictions = 0;
    diagnostics.scheduledFallbackPredictions = 0;
    diagnostics.serviceCalendarAvailable = false;
    diagnostics.pastDepartures = [];
    const timedTripsAtStop = new Set();
    const skippedTripsAtStop = new Set();
    const canceledTrips = new Set();

    for (const entity of realtimeEntities) {
        const tripUpdate = entity && entity.trip_update;
        const descriptor = tripUpdate && tripUpdate.trip;
        if (!descriptor || !descriptor.trip_id) {
            continue;
        }

        const tripId = descriptor.trip_id;
        if (['CANCELED', 'DELETED'].includes(descriptor.schedule_relationship)) {
            canceledTrips.add(tripId);
            continue;
        }
        if (!isTripForCurrentServiceDate(descriptor, now)) continue;
        const staticTrip = gtfsData.findTripById(tripId);
        const routeId = staticTrip ? staticTrip.route_id : descriptor.route_id;
        const route = routeId ? gtfsData.findRouteById(routeId) : null;
        if (!route) continue;

        for (const stopUpdate of tripUpdate.stop_time_update || []) {
            const stopTime = gtfsData.findStopTimesByTripId(tripId)
                .find(item => stops.some(candidate =>
                    matchesStopTime(item, tripId, candidate, stopUpdate)
                ));
            const updateMatchesStop = stopUpdate.stop_id !== undefined &&
                stopIds.has(String(stopUpdate.stop_id));
            const matchedStopTime = stopTime || (updateMatchesStop
                ? {
                    trip_id: tripId,
                    stop_id: String(stopUpdate.stop_id),
                    stop_sequence: stopUpdate.stop_sequence,
                    stop_headsign: null
                }
                : null);
            if (!matchedStopTime) continue;
            if (stopUpdate.schedule_relationship === 'SKIPPED') {
                skippedTripsAtStop.add(tripId);
                continue;
            }
            if (stopUpdate.schedule_relationship === 'NO_DATA') continue;
            diagnostics.matchedStopUpdates++;

            const departureEvent = stopUpdate.departure;
            const arrivalEvent = stopUpdate.arrival;
            const event = departureEvent &&
                (departureEvent.time != null || departureEvent.delay != null)
                ? departureEvent
                : arrivalEvent;
            if (!event || (event.time == null && event.delay == null)) continue;
            diagnostics.timedStopUpdates++;
            timedTripsAtStop.add(tripId);

            const departure = getScheduledTimestamp(matchedStopTime, now, event);
            if (!departure || departure < windowStart || departure > cutoff) continue;
            diagnostics.predictionsInWindow++;
            if (departure < now) {
                diagnostics.pastDepartures.push({
                    route: route.route_short_name || routeId,
                    predictedAt: departure.toISOString(),
                    minutesFromNow: Math.floor((departure.getTime() - now.getTime()) / 60000),
                    scheduledTime: matchedStopTime.departure_time ||
                        matchedStopTime.arrival_time || null,
                    realtimeTime: event.time == null ? null : event.time,
                    delaySeconds: event.delay == null ? null : event.delay
                });
                continue;
            } else {
                diagnostics.upcomingPredictions++;
            }

            const arrival = {
                stopTime: matchedStopTime,
                departure,
                staticTrip,
                route,
                routeId,
                realTime: true
            };
            const serviceDate = descriptor.start_date || now.toISOString().slice(0, 10).replace(/-/g, '');
            const arrivalKey = `${tripId}:${serviceDate}`;
            const previous = arrivalsByTripInstance.get(arrivalKey);
            if (!previous || departure < previous.departure) {
                arrivalsByTripInstance.set(arrivalKey, arrival);
            }
        }
    }

    const stopTimes = new Map();
    for (const candidate of stops) {
        for (const stopTime of gtfsData.findStopTimesByStopId(candidate.stop_id)) {
            stopTimes.set(`${stopTime.trip_id}:${stopTime.stop_sequence}`, stopTime);
        }
    }

    for (const dayOffset of [-1, 0, 1]) {
        const serviceDate = new Date(now);
        serviceDate.setHours(0, 0, 0, 0);
        serviceDate.setDate(serviceDate.getDate() + dayOffset);
        const activeServiceIds = gtfsData.getActiveServiceIds(serviceDate);
        if (activeServiceIds === null) continue;
        diagnostics.serviceCalendarAvailable = true;

        for (const stopTime of stopTimes.values()) {
            const tripId = stopTime.trip_id;
            if (timedTripsAtStop.has(tripId) ||
                skippedTripsAtStop.has(tripId) ||
                canceledTrips.has(tripId)) {
                continue;
            }
            const staticTrip = gtfsData.findTripById(tripId);
            if (!staticTrip || !activeServiceIds.has(staticTrip.service_id)) continue;

            const departure = getScheduledTimestampForServiceDate(stopTime, serviceDate);
            if (!departure ||
                departure < now ||
                departure > cutoff) {
                continue;
            }
            diagnostics.scheduledFallbackPredictions++;

            const route = gtfsData.findRouteById(staticTrip.route_id);
            if (!route) continue;
            const arrival = {
                stopTime,
                departure,
                staticTrip,
                route,
                routeId: staticTrip.route_id,
                realTime: false
            };
            const serviceDateKey = serviceDate.toISOString().slice(0, 10).replace(/-/g, '');
            const arrivalKey = `${tripId}:${serviceDateKey}`;
            const previous = arrivalsByTripInstance.get(arrivalKey);
            if (!previous || departure < previous.departure) {
                arrivalsByTripInstance.set(arrivalKey, arrival);
            }
        }
    }

    const orderedArrivals = [...arrivalsByTripInstance.values()]
        .sort((a, b) => a.departure - b.departure);
    diagnostics.eligibleRoutes = orderedArrivals.map(item =>
        item.route.route_short_name || item.routeId
    );
    diagnostics.eligibleArrivals = orderedArrivals.map(item => ({
        route: item.route.route_short_name || item.routeId,
        tripId: item.stopTime.trip_id,
        departure: item.departure.toISOString(),
        realTime: item.realTime
    }));
    const selectedArrivals = orderedArrivals.slice(0, 3);
    diagnostics.returnedRoutes = selectedArrivals.map(item =>
        item.route.route_short_name || item.routeId
    );
    diagnostics.returnedArrivals = selectedArrivals.map(item => ({
        route: item.route.route_short_name || item.routeId,
        tripId: item.stopTime.trip_id,
        departure: item.departure.toISOString(),
        realTime: item.realTime
    }));
    return selectedArrivals.map(item => formatStopArrival(item, now));
}

function formatStopArrival(item, now = new Date()) {
    const numericMinutes = Math.floor((item.departure - now) / 60000);

    return {
        trip_id: item.stopTime.trip_id,
        stop_id: item.stopTime.stop_id,
        route_id: item.routeId,
        route_name: item.route.route_short_name,
        stop_headsign: (item.staticTrip && item.staticTrip.trip_headsign) ||
            item.stopTime.stop_headsign || item.route.route_long_name || null,
        operating_day: item.departure.toISOString().slice(0, 10),
        departure_time: item.departure.toTimeString().slice(0, 5),
        mins_to_departure: formatMinutes(numericMinutes),
        real_time: item.realTime
    };
}

function createApp({ feed = realtimeFeed } = {}) {
    const app = express();
    app.disable('x-powered-by');
    app.use((req, res, next) => {
        const start = process.hrtime.bigint();
        const requestPath = JSON.stringify(req.originalUrl.split('?', 1)[0]);
        const logRequest = outcome => {
            const duration = Number(process.hrtime.bigint() - start) / 1e6;
            console.log(`HTTP ${req.method} ${requestPath} ${outcome} ${duration.toFixed(1)}ms`);
        };
        res.once('finish', () => logRequest(res.statusCode));
        res.once('close', () => {
            if (!res.writableFinished) logRequest('aborted');
        });
        next();
    });
    app.use(express.json({ limit: '100kb' }));

    app.get('/health', (req, res) => {
        res.json({
            status: 'ok',
            gtfs: gtfsData.getRecordCounts()
        });
    });

    app.get('/trips/:route', async (req, res, next) => {
        try {
            const routeInfo = gtfsData.findRouteByShortName(req.params.route);
            if (!routeInfo) {
                return res.status(404).json({ message: 'Route not found', route: req.params.route });
            }

            const realtime = await feed.getFeed();
            setRealtimeHeaders(res, realtime);
            const trips = realtime.data.entity
                .map(entity => entity.trip_update)
                .filter(tripUpdate =>
                    tripUpdate &&
                    tripUpdate.trip &&
                    tripUpdate.trip.route_id === routeInfo.route_id &&
                    tripUpdate.trip.direction_id === 1
                )
                .slice(0, 3);

            if (trips.length === 0) {
                return res.status(202).json({ message: 'No trips found for route' });
            }
            return res.json(trips);
        } catch (error) {
            return next(error);
        }
    });

    app.get('/stops/:code', async (req, res, next) => {
        try {
            const stops = gtfsData.findStopsByCode(req.params.code);
            if (stops.length === 0) {
                return res.status(404).json({ message: 'Stop not found', code: req.params.code });
            }

            const realtime = await feed.getFeed();
            setRealtimeHeaders(res, realtime);
            const now = new Date();
            const diagnostics = {};
            const items = getRealtimeArrivals(stops, now, realtime.data.entity, diagnostics);
            console.log(
                `Stop ${req.params.code}: server time=${now.toISOString()}, ` +
                `static stop IDs=[${stops.map(item => item.stop_id).join(', ')}], ` +
                `realtime entities=${diagnostics.entities}, ` +
                `matching stop updates=${diagnostics.matchedStopUpdates}, ` +
                `timed updates=${diagnostics.timedStopUpdates}, ` +
                `predictions within +/-2 hours=${diagnostics.predictionsInWindow}, ` +
                `upcoming predictions within 2 hours=${diagnostics.upcomingPredictions}, ` +
                `service calendar available=${diagnostics.serviceCalendarAvailable}, ` +
                `scheduled fallback predictions=${diagnostics.scheduledFallbackPredictions}, ` +
                `past predictions=[${diagnostics.pastDepartures.map(item =>
                    `${item.route}@${item.predictedAt} (${item.minutesFromNow} min; ` +
                    `scheduled=${item.scheduledTime || 'unknown'}, ` +
                    `realtimeTime=${item.realtimeTime == null ? 'none' : item.realtimeTime}, ` +
                    `delay=${item.delaySeconds == null ? 'none' : item.delaySeconds}s)`
                ).join(', ')}], ` +
                `eligible arrivals=[${diagnostics.eligibleArrivals.map(item =>
                    `${item.route}@${item.departure}#${item.tripId}${item.realTime ? ':RT' : ':schedule'}`
                ).join(', ')}], ` +
                `returned arrivals=[${diagnostics.returnedArrivals.map(item =>
                    `${item.route}@${item.departure}#${item.tripId}${item.realTime ? ':RT' : ':schedule'}`
                ).join(', ')}]`
            );

            if (items.length === 0) {
                return res.status(202).json({
                    message: 'No realtime arrivals within two hours of the current time',
                    stop_code: req.params.code,
                    stop_name: stops[0].stop_name
                });
            }

            const response = [...items];
            response.push(new Date().toISOString().slice(11, 16));
            response.push({ stop_name: stops[0].stop_name });
            return res.json(response);
        } catch (error) {
            return next(error);
        }
    });

    app.use((error, req, res, _next) => {
        const requestPath = JSON.stringify(req.originalUrl.split('?', 1)[0]);
        console.error(`${new Date().toISOString()}: -E- ${req.method} ${requestPath}: ${error.message}`);
        if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
        res.status(error.status || 502).json({
            message: 'Upstream transit service unavailable',
            error: error.message
        });
    });

    return app;
}

function setRealtimeHeaders(res, feed) {
    res.set({
        'X-Realtime-Fetched-At': new Date(feed.fetchedAt).toISOString(),
        'X-Realtime-Age': String(feed.ageSeconds),
        'X-Realtime-Stale': String(feed.stale),
        'Cache-Control': 'no-store'
    });
}

async function loadLocalGTFSIfValid(gtfsDirectory) {
    const validation = await validateGTFSFiles(gtfsDirectory);
    if (!validation.valid) {
        const failures = Object.entries(validation.files)
            .filter(([, result]) => !result.valid)
            .map(([fileName, result]) => `${fileName}: ${result.error || 'invalid'}`)
            .join('; ');
        return { valid: false, error: failures };
    }

    try {
        gtfsData.loadGTFSData(gtfsDirectory);
        return { valid: true };
    } catch (error) {
        return { valid: false, error: error.message };
    }
}

async function startServer(options = {}) {
    if (options.fileLogging !== false) {
        enableFileLogging(options.logDirectory);
    }
    const updateConfig = configLoader.loadGTFSUpdateConfig();
    for (const key of ['gtfs_directory', 'temp_directory', 'backup_directory']) {
        if (!path.isAbsolute(updateConfig[key])) {
            updateConfig[key] = path.resolve(__dirname, updateConfig[key]);
        }
    }

    await storageManager.prepareStorage(updateConfig, 'startup');
    let localFeed = await loadLocalGTFSIfValid(updateConfig.gtfs_directory);
    let updateResult = null;

    if (localFeed.valid) {
        console.log(`${new Date().toISOString()}: -I- Existing GTFS data is valid; skipping startup download`);
    } else if (updateConfig.enabled) {
        console.log(`${new Date().toISOString()}: -I- Downloading fresh GTFS data before server startup`);
        try {
            updateResult = await gtfsUpdater.performUpdate(updateConfig);
        } catch (error) {
            updateResult = {
                status: 'failed',
                error: { message: error.message }
            };
        }
        if (updateResult.status !== 'success') {
            console.warn(
                `${new Date().toISOString()}: -W- Startup GTFS update failed: ${
                    updateResult.error ? updateResult.error.message : updateResult.status
                }`
            );
        }

        if (updateResult.status === 'success') {
            localFeed = { valid: true };
        } else if (updateResult.error && updateResult.error.retainedDownloadedFiles) {
            localFeed = { valid: false, error: 'Downloaded GTFS files could not be loaded.' };
        } else {
            localFeed = await loadLocalGTFSIfValid(updateConfig.gtfs_directory);
        }
    }

    if (!localFeed.valid) {
        const updateError = updateResult && updateResult.error
            ? ` Startup update error: ${updateResult.error.message}.`
            : '';
        throw new Error(
            `Cannot start: no valid GTFS data in ${updateConfig.gtfs_directory}. ` +
            `${localFeed.error || 'Automatic updates are disabled.'}${updateError}`
        );
    }

    gtfsUpdater.startUpdateScheduler(updateConfig);

    const port = Number(options.port || process.env.PORT || 3000);
    const app = createApp();
    const server = app.listen(port);

    server.on('listening', () => {
        console.log(`${new Date().toISOString()}: -I- Server running on port ${port}`);
    });

    let shuttingDown = false;
    const shutdown = signal => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`${new Date().toISOString()}: -I- ${signal} received, starting graceful shutdown`);
        gtfsUpdater.stopUpdateScheduler();
        server.close(() => flushFileLogging(() => process.exit(0)));
        setTimeout(() => flushFileLogging(() => process.exit(1)), 30000).unref();
    };

    if (options.handleSignals !== false) {
        process.once('SIGTERM', () => shutdown('SIGTERM'));
        process.once('SIGINT', () => shutdown('SIGINT'));
    }
    return server;
}

if (require.main === module) {
    startServer();
}

module.exports = {
    createApp,
    startServer,
    parseGtfsTime,
    fetchRealtimeFeed,
    getRealtimeArrivals
};
