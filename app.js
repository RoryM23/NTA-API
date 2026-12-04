const express = require('express');
const fetch = require('node-fetch');
const path = require('path');
const { api_key } = require('./config/config.json');
const gtfsData = require('./gtfsData');
const gtfsUpdater = require('./gtfsUpdater');
const configLoader = require('./configLoader');
const { validateGTFSFiles } = require('./fileManager');
const { enableFileLogging, flushFileLogging } = require('./logger');

const REALTIME_URL = 'https://api.nationaltransport.ie/gtfsr/v2/gtfsr?format=json';
const ARRIVAL_WINDOW_MS = 2 * 60 * 60 * 1000;
const RECENT_PAST_GRACE_MS = 5 * 60 * 1000;
let realtimeCache = { expiresAt: 0, data: null };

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

async function fetchRealtimeFeed() {
    const now = Date.now();
    if (realtimeCache.data && realtimeCache.expiresAt > now) {
        return realtimeCache.data;
    }

    const response = await fetch(REALTIME_URL, {
        method: 'GET',
        headers: { 'x-api-key': api_key },
        timeout: 30000
    });

    if (!response.ok) {
        throw new Error(`National Transport API returned HTTP ${response.status}`);
    }

    const data = await response.json();
    if (!Array.isArray(data.entity)) {
        throw new Error('National Transport API returned an invalid GTFS-RT payload');
    }

    realtimeCache = { expiresAt: now + 10000, data };
    return data;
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

function getNextScheduledTimestamp(stopTime, now) {
    const scheduledTime = stopTime.departure_time || stopTime.arrival_time;
    if (!scheduledTime) return null;

    return [-1, 0, 1]
        .map(dayOffset => {
            const serviceDate = new Date(now);
            serviceDate.setDate(serviceDate.getDate() + dayOffset);
            return parseGtfsTime(scheduledTime, serviceDate);
        })
        .filter(departure => departure && departure >= now)
        .sort((a, b) => a - b)[0] || null;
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
    const arrivalsByRoute = new Map();
    diagnostics.entities = realtimeEntities.length;
    diagnostics.matchedStopUpdates = 0;
    diagnostics.timedStopUpdates = 0;
    diagnostics.predictionsInWindow = 0;
    diagnostics.upcomingPredictions = 0;
    diagnostics.recentPastPredictions = 0;
    diagnostics.pastPredictionsReturned = 0;
    diagnostics.scheduledFallbackPredictions = 0;
    diagnostics.pastDepartures = [];
    const activeTrips = new Map();
    const timedTripsAtStop = new Set();

    for (const entity of realtimeEntities) {
        const tripUpdate = entity && entity.trip_update;
        const descriptor = tripUpdate && tripUpdate.trip;
        if (!descriptor || !descriptor.trip_id ||
            ['CANCELED', 'DELETED'].includes(descriptor.schedule_relationship)) {
            continue;
        }

        const tripId = descriptor.trip_id;
        if (isTripForCurrentServiceDate(descriptor, now)) {
            activeTrips.set(tripId, descriptor);
        }
        const staticTrip = gtfsData.findTripById(tripId);
        const routeId = staticTrip ? staticTrip.route_id : descriptor.route_id;
        const route = routeId ? gtfsData.findRouteById(routeId) : null;
        if (!route) continue;

        for (const stopUpdate of tripUpdate.stop_time_update || []) {
            if (['SKIPPED', 'NO_DATA'].includes(stopUpdate.schedule_relationship)) continue;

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
                if (now.getTime() - departure.getTime() > RECENT_PAST_GRACE_MS) continue;
                diagnostics.recentPastPredictions++;
            } else {
                diagnostics.upcomingPredictions++;
            }

            const routeName = route.route_short_name;
            const routeKey = String(routeName || routeId);
            const arrival = {
                stopTime: matchedStopTime,
                departure,
                staticTrip,
                route,
                routeId,
                realTime: true
            };
            const previous = arrivalsByRoute.get(routeKey);
            const isUpcoming = departure >= now;
            const previousIsUpcoming = previous && previous.departure >= now;
            if (!previous ||
                (isUpcoming && !previousIsUpcoming) ||
                (isUpcoming === previousIsUpcoming &&
                    (isUpcoming
                        ? departure < previous.departure
                        : departure > previous.departure))) {
                arrivalsByRoute.set(routeKey, arrival);
            }
        }
    }

    for (const [tripId, descriptor] of activeTrips) {
        if (timedTripsAtStop.has(tripId)) continue;
        const staticTrip = gtfsData.findTripById(tripId);
        const routeId = staticTrip ? staticTrip.route_id : descriptor.route_id;
        const route = routeId ? gtfsData.findRouteById(routeId) : null;
        if (!route) continue;

        const stopTime = gtfsData.findStopTimesByTripId(tripId).find(item =>
            stops.some(candidate =>
                String(item.stop_id) === String(candidate.stop_id)
            )
        );
        if (!stopTime) continue;

        const departure = getNextScheduledTimestamp(stopTime, now);
        if (!departure || departure > cutoff) continue;
        diagnostics.scheduledFallbackPredictions++;

        const routeKey = String(route.route_short_name || routeId);
        const arrival = {
            stopTime,
            departure,
            staticTrip,
            route,
            routeId,
            realTime: false
        };
        const previous = arrivalsByRoute.get(routeKey);
        if (!previous || departure < previous.departure) {
            arrivalsByRoute.set(routeKey, arrival);
        }
    }

    const orderedArrivals = [...arrivalsByRoute.values()]
        .sort((a, b) => {
            const aIsUpcoming = a.departure >= now;
            const bIsUpcoming = b.departure >= now;
            if (aIsUpcoming !== bIsUpcoming) return aIsUpcoming ? -1 : 1;
            return aIsUpcoming
                ? a.departure - b.departure
                : b.departure - a.departure;
        });
    diagnostics.eligibleRoutes = orderedArrivals.map(item =>
        item.route.route_short_name || item.routeId
    );
    const selectedArrivals = orderedArrivals.slice(0, 3);
    diagnostics.returnedRoutes = selectedArrivals.map(item =>
        item.route.route_short_name || item.routeId
    );
    diagnostics.pastPredictionsReturned = selectedArrivals.filter(item =>
        item.departure < now
    ).length;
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

function createApp() {
    const app = express();
    app.disable('x-powered-by');
    app.use(express.json({ limit: '100kb' }));

    app.get('/health', (req, res) => {
        res.json({
            status: 'ok',
            gtfs: {
                routes: gtfsData.getRoutes().length,
                stops: gtfsData.getStops().length,
                stop_times: gtfsData.getStopTimes().length,
                trips: gtfsData.getTrips().length
            }
        });
    });

    app.get('/trips/:route', async (req, res, next) => {
        try {
            const routeInfo = gtfsData.findRouteByShortName(req.params.route);
            if (!routeInfo) {
                return res.status(404).json({ message: 'Route not found', route: req.params.route });
            }

            const realtime = await fetchRealtimeFeed();
            const trips = realtime.entity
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

            const realtime = await fetchRealtimeFeed();
            const now = new Date();
            const diagnostics = {};
            const items = getRealtimeArrivals(stops, now, realtime.entity, diagnostics);
            console.log(
                `Stop ${req.params.code}: server time=${now.toISOString()}, ` +
                `static stop IDs=[${stops.map(item => item.stop_id).join(', ')}], ` +
                `realtime entities=${diagnostics.entities}, ` +
                `matching stop updates=${diagnostics.matchedStopUpdates}, ` +
                `timed updates=${diagnostics.timedStopUpdates}, ` +
                `predictions within +/-2 hours=${diagnostics.predictionsInWindow}, ` +
                `upcoming predictions within 2 hours=${diagnostics.upcomingPredictions}, ` +
                `recent past predictions within 5 minutes=${diagnostics.recentPastPredictions}, ` +
                `past predictions returned=${diagnostics.pastPredictionsReturned}, ` +
                `scheduled fallback predictions=${diagnostics.scheduledFallbackPredictions}, ` +
                `past predictions=[${diagnostics.pastDepartures.map(item =>
                    `${item.route}@${item.predictedAt} (${item.minutesFromNow} min; ` +
                    `scheduled=${item.scheduledTime || 'unknown'}, ` +
                    `realtimeTime=${item.realtimeTime == null ? 'none' : item.realtimeTime}, ` +
                    `delay=${item.delaySeconds == null ? 'none' : item.delaySeconds}s)`
                ).join(', ')}], ` +
                `eligible routes=[${diagnostics.eligibleRoutes.join(', ')}], ` +
                `returned routes=[${diagnostics.returnedRoutes.join(', ')}]`
            );

            if (items.length === 0) {
                return res.status(202).json({
                    message: 'No realtime arrivals within two hours of the current time',
                    stop_code: req.params.code
                });
            }

            const response = [...items];
            response.push(new Date().toISOString().slice(11, 16));
            return res.json(response);
        } catch (error) {
            return next(error);
        }
    });

    app.use((error, req, res, _next) => {
        console.error(`${new Date().toISOString()}: -E- ${req.method} ${req.originalUrl}: ${error.message}`);
        res.status(error.status || 502).json({
            message: 'Upstream transit service unavailable',
            error: error.message
        });
    });

    return app;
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
