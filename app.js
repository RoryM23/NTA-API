const express = require('express');
const fetch = require('node-fetch');
const path = require('path');
const fs = require('fs');
const { api_key } = require('./config/config.json');
const gtfsData = require('./gtfsData');
const gtfsUpdater = require('./gtfsUpdater');
const configLoader = require('./configLoader');

const REALTIME_URL = 'https://api.nationaltransport.ie/gtfsr/v2/gtfsr?format=json';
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
    if (minutes === 0) return 'now';
    return `${minutes} min`;
}

function getPlannedDepartures(stop, from, to) {
    return gtfsData.findStopTimesByStopId(stop.stop_id)
        .filter(stopTime => String(stopTime.pickup_type || '0') === '0')
        .map(stopTime => {
            const departure = parseGtfsTime(stopTime.departure_time, from);
            return departure ? { stopTime, departure } : null;
        })
        .filter(item => item && item.departure >= from && item.departure < to)
        .sort((a, b) => a.departure - b.departure);
}

function applyRealtimeUpdate(item, realtimeEntities) {
    const trip = realtimeEntities
        .map(entity => entity.trip_update)
        .find(update => update && update.trip && update.trip.trip_id === item.stopTime.trip_id);

    if (!trip) return item;

    const stopUpdate = (trip.stop_time_update || []).find(update =>
        update.stop_id === item.stopTime.stop_id &&
        update.schedule_relationship !== 'SKIPPED'
    );
    if (!stopUpdate) return item;

    const delaySeconds = stopUpdate.departure && stopUpdate.departure.delay;
    if (Number.isFinite(Number(delaySeconds))) {
        item.departure = new Date(item.departure.getTime() + Number(delaySeconds) * 1000);
    }
    item.realTime = true;
    return item;
}

function formatStopArrival(item) {
    const trip = gtfsData.findTripById(item.stopTime.trip_id);
    const route = trip ? gtfsData.findRouteById(trip.route_id) : null;
    const numericMinutes = Math.floor((item.departure - new Date()) / 60000);

    return {
        trip_id: item.stopTime.trip_id,
        stop_id: item.stopTime.stop_id,
        route_id: trip ? trip.route_id : null,
        route_name: route ? route.route_short_name : null,
        stop_headsign: trip ? trip.trip_headsign : item.stopTime.stop_headsign || null,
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
            const stop = gtfsData.findStopByCode(req.params.code);
            if (!stop) {
                return res.status(404).json({ message: 'Stop not found', code: req.params.code });
            }

            const now = new Date();
            const to = new Date(now.getTime() + 2 * 60 * 60 * 1000);
            let items = getPlannedDepartures(stop, now, to).slice(0, 20);

            let realtimeEntities = [];
            try {
                const realtime = await fetchRealtimeFeed();
                realtimeEntities = realtime.entity;
            } catch (error) {
                console.error(`${new Date().toISOString()}: -E- Realtime feed unavailable: ${error.message}`);
            }

            items = items
                .map(item => applyRealtimeUpdate(item, realtimeEntities))
                .filter(item => item.departure >= new Date())
                .sort((a, b) => a.departure - b.departure)
                .slice(0, 3)
                .map(formatStopArrival);

            if (items.length === 0) {
                return res.status(202).json({ message: 'No upcoming departures found', stop_code: req.params.code });
            }

            const response = [...items];
            response.push({ current_time: new Date().toISOString().slice(11, 16) });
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

async function startServer(options = {}) {
    const updateConfig = configLoader.loadGTFSUpdateConfig();
    for (const key of ['gtfs_directory', 'temp_directory', 'backup_directory']) {
        if (!path.isAbsolute(updateConfig[key])) {
            updateConfig[key] = path.resolve(__dirname, updateConfig[key]);
        }
    }

    let updateResult = null;
    if (updateConfig.enabled) {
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
    }

    const gtfsDirectory = updateConfig.gtfs_directory;
    const requiredFiles = ['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt'];
    const missingFiles = requiredFiles.filter(fileName =>
        !fs.existsSync(path.join(gtfsDirectory, fileName))
    );
    if (missingFiles.length > 0) {
        const updateError = updateResult && updateResult.error
            ? ` Startup update error: ${updateResult.error.message}`
            : '';
        throw new Error(
            `Cannot start: missing GTFS files in ${gtfsDirectory}: ${missingFiles.join(', ')}.${updateError}`
        );
    }

    if (!updateResult || updateResult.status !== 'success') {
        gtfsData.loadGTFSData(gtfsDirectory);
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
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(1), 30000).unref();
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
    fetchRealtimeFeed
};
