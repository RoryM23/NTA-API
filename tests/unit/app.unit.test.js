const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const nock = require('nock');
const { compareDepartures } = require('../live/compareDepartures');

jest.mock('../../storageManager', () => ({
    ...jest.requireActual('../../storageManager'),
    INDEX_CACHE_ROOT: require('../helpers/indexCache').createIndexRoot(),
    prepareStorage: jest.fn().mockResolvedValue(),
    checkSpace: jest.fn().mockResolvedValue()
}));
jest.mock('../../config/config.json', () => ({ api_key: 'test-api-key' }), { virtual: true });

const gtfsData = require('../../gtfsData');
const gtfsUpdater = require('../../gtfsUpdater');
const configLoader = require('../../configLoader');
const storageManager = require('../../storageManager');
const { cleanupIndexRoot } = require('../helpers/indexCache');
const { createApp, getRealtimeArrivals, startServer } = require('../../app');
const { createRealtimeFeed } = require('../../realtimeFeed');

afterAll(() => cleanupIndexRoot(gtfsData, storageManager.INDEX_CACHE_ROOT));

function request(server, requestPath) {
    return new Promise((resolve, reject) => {
        const address = server.address();
        http.get({ hostname: '127.0.0.1', port: address.port, path: requestPath }, response => {
            let body = '';
            response.on('data', chunk => {
                body += chunk;
            });
            response.on('end', () => {
                resolve({
                    status: response.statusCode,
                    headers: response.headers,
                    body: body ? JSON.parse(body) : null
                });
            });
        }).on('error', reject);
    });
}

describe('Express API', () => {
    let server;
    let dataSpies = [];

    beforeAll(async () => {
        dataSpies = [
            jest.spyOn(gtfsData, 'getRoutes').mockReturnValue([{ route_id: 'R1' }]),
            jest.spyOn(gtfsData, 'getStops').mockReturnValue([{ stop_id: 'S1' }]),
            jest.spyOn(gtfsData, 'getStopTimes').mockReturnValue([{ trip_id: 'T1' }]),
            jest.spyOn(gtfsData, 'getTrips').mockReturnValue([{ trip_id: 'T1' }]),
            jest.spyOn(gtfsData, 'getRecordCounts').mockReturnValue({
                routes: 1, stops: 1, stop_times: 1, trips: 1
            }),
            jest.spyOn(gtfsData, 'findRouteByShortName').mockReturnValue(null),
            jest.spyOn(gtfsData, 'findStopsByCode').mockReturnValue([])
        ];
        await new Promise(resolve => {
            server = createApp().listen(0, '127.0.0.1', resolve);
        });
    });

    afterAll(async () => {
        if (server) await new Promise(resolve => server.close(resolve));
        dataSpies.forEach(spy => spy.mockRestore());
    });

    test('GET /health reports loaded data', async () => {
        const result = await request(server, '/health');
        expect(result.status).toBe(200);
        expect(result.body.status).toBe('ok');
        expect(result.body.gtfs.routes).toBe(1);
    });

    test('logs requests and response statuses without query strings', async () => {
        const log = jest.spyOn(console, 'log').mockImplementation(() => {});
        try {
            await request(server, '/health?secret=private');
            await request(server, '/stops/NOT-A-REAL-STOP?secret=private');
            expect(log.mock.calls.map(([message]) => message)).toEqual([
                expect.stringMatching(/^HTTP GET "\/health" 200 \d+\.\dms$/),
                expect.stringMatching(/^HTTP GET "\/stops\/NOT-A-REAL-STOP" 404 \d+\.\dms$/)
            ]);
        } finally {
            log.mockRestore();
        }
    });

    test('logs invalid JSON requests even when body parsing fails', async () => {
        const log = jest.spyOn(console, 'log').mockImplementation(() => {});
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const status = await new Promise((resolve, reject) => {
                const req = http.request({
                    hostname: '127.0.0.1',
                    port: server.address().port,
                    path: '/health?secret=private',
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' }
                }, res => {
                    res.resume();
                    res.on('end', () => resolve(res.statusCode));
                });
                req.on('error', reject);
                req.end('{');
            });
            expect(status).toBe(400);
            expect(log).toHaveBeenCalledWith(
                expect.stringMatching(/^HTTP POST "\/health" 400 \d+\.\dms$/)
            );
            expect(error.mock.calls[0][0]).not.toContain('secret=private');
        } finally {
            log.mockRestore();
            error.mockRestore();
        }
    });

    test('logs interrupted responses as aborted', async () => {
        const log = jest.spyOn(console, 'log').mockImplementation(() => {});
        const app = createApp();
        app.get('/abort', (_req, res) => res.destroy());
        const abortServer = app.listen(0, '127.0.0.1');
        try {
            await new Promise(resolve => abortServer.once('listening', resolve));
            await expect(request(abortServer, '/abort')).rejects.toMatchObject({ code: 'ECONNRESET' });
            expect(log).toHaveBeenCalledWith(
                expect.stringMatching(/^HTTP GET "\/abort" aborted \d+\.\dms$/)
            );
        } finally {
            await new Promise(resolve => abortServer.close(resolve));
            log.mockRestore();
        }
    });

    test('GET /trips/:route returns 404 for an unknown route', async () => {
        const result = await request(server, '/trips/NOT-A-REAL-ROUTE');
        expect(result.status).toBe(404);
        expect(result.body.message).toBe('Route not found');
    });

    test('GET /stops/:code returns 404 for an unknown stop', async () => {
        const result = await request(server, '/stops/NOT-A-REAL-STOP');
        expect(result.status).toBe(404);
        expect(result.body.message).toBe('Stop not found');
    });

    test('shares one concurrent upstream request between stop and trip endpoints and exposes stale status', async () => {
        let clock = Date.parse('2026-12-05T12:00:00Z');
        const upstream = jest.fn()
            .mockImplementationOnce(async () => ({
                ok: true, status: 200, json: async () => ({ entity: [] })
            }))
            .mockImplementationOnce(async () => ({
                ok: false, status: 429, headers: { get: () => '400' }
            }));
        const feed = createRealtimeFeed({
            url: 'https://example.test/feed', apiKey: 'test',
            statePath: path.join(storageManager.INDEX_CACHE_ROOT, 'shared-endpoints-cooldown.json'),
            request: upstream, now: () => clock
        });
        gtfsData.findRouteByShortName.mockReturnValue({ route_id: 'R1' });
        gtfsData.findStopsByCode.mockReturnValue([{ stop_id: 'S1', stop_name: 'Stop' }]);
        const stopTimes = jest.spyOn(gtfsData, 'findStopTimesByStopId').mockReturnValue([]);
        const services = jest.spyOn(gtfsData, 'getActiveServiceIds').mockReturnValue(null);
        const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const appServer = createApp({ feed }).listen(0, '127.0.0.1');
        try {
            await new Promise(resolve => appServer.once('listening', resolve));
            const [stop, trip] = await Promise.all([request(appServer, '/stops/1'), request(appServer, '/trips/1')]);
            expect(upstream).toHaveBeenCalledTimes(1);
            expect(stop.status).toBe(202);
            expect(trip.status).toBe(202);
            expect(stop.headers['x-realtime-stale']).toBe('false');
            expect(trip.headers['x-realtime-fetched-at']).toBe('2026-12-05T12:00:00.000Z');
            clock += 65000;
            const stale = await request(appServer, '/trips/1');
            expect(stale.headers['x-realtime-stale']).toBe('true');
            expect(stale.headers['x-realtime-age']).toBe('65');
            clock += 235001;
            const unavailable = await request(appServer, '/stops/1');
            expect(unavailable.status).toBe(503);
            expect(unavailable.headers['retry-after']).toBeDefined();
        } finally {
            await new Promise(resolve => appServer.close(resolve));
            gtfsData.findRouteByShortName.mockReturnValue(null);
            gtfsData.findStopsByCode.mockReturnValue([]);
            stopTimes.mockRestore();
            services.mockRestore();
            warning.mockRestore();
        }
    });
});

describe('Realtime stop arrivals', () => {
    test('the stop API returns the three departures observed on TFI', async () => {
        let isolatedData;
        let isolatedCreateApp;
        jest.isolateModules(() => {
            isolatedData = require('../../gtfsData');
            isolatedCreateApp = require('../../app').createApp;
        });
        const stopId = '8220DB007392';
        const routes = {
            C2: 'Adamstown Station',
            C4: 'Maynooth',
            C1: 'Adamstown Station',
            C3: 'Maynooth',
            52: 'Leixlip Intel'
        };
        const spies = [
            jest.spyOn(isolatedData, 'findStopsByCode').mockReturnValue([
                { stop_id: stopId, stop_name: 'Aston Quay' },
                { stop_id: 'SECOND', stop_name: 'Second Platform' }
            ]),
            jest.spyOn(isolatedData, 'findTripById')
                .mockImplementation(id => ({ route_id: id, trip_headsign: routes[id] })),
            jest.spyOn(isolatedData, 'findRouteById')
                .mockImplementation(id => ({ route_short_name: id })),
            jest.spyOn(isolatedData, 'findStopTimesByTripId').mockReturnValue([]),
            jest.spyOn(isolatedData, 'findStopTimesByStopId').mockReturnValue([]),
            jest.spyOn(isolatedData, 'getActiveServiceIds').mockReturnValue(null)
        ];
        const now = Date.now();
        const predictions = [
            ['C2', -47], ['C4', 663], ['C1', 1285], ['C3', 1378], ['52', 1588]
        ].map(([route, offset]) => ({
            trip_update: {
                trip: { trip_id: route },
                stop_time_update: [{
                    stop_id: route === 'C1' ? 'SECOND' : stopId,
                    departure: { time: Math.floor(now / 1000) + offset }
                }]
            }
        }));
        const upstream = nock('https://api.nationaltransport.ie')
            .get('/gtfsr/v2/gtfsr')
            .query({ format: 'json' })
            .reply(200, { entity: predictions });
        const feed = createRealtimeFeed({
            url: 'https://api.nationaltransport.ie/gtfsr/v2/gtfsr?format=json',
            apiKey: 'test-api-key',
            statePath: path.join(storageManager.INDEX_CACHE_ROOT, 'arrivals-cooldown.json')
        });
        const server = isolatedCreateApp({ feed }).listen(0, '127.0.0.1');

        try {
            await new Promise(resolve => server.once('listening', resolve));
            const result = await request(server, '/stops/7392');
            expect(result.status).toBe(200);
            expect(isolatedData.findStopsByCode).toHaveBeenCalledWith('7392');
            expect(result.body.slice(0, 3).every(item => !('stop_name' in item))).toBe(true);
            expect(result.body[3]).toMatch(/^\d{2}:\d{2}$/);
            expect(result.body[4]).toEqual({ stop_name: 'Aston Quay' });
            expect(result.body).toHaveLength(5);
            expect(compareDepartures([
                { route: 'C4', destination: 'Maynooth', departure: '11 mins' },
                { route: 'C1', destination: 'Adamstown Station', departure: '21 mins' },
                { route: 'C3', destination: 'Maynooth', departure: '22 mins' }
            ], result.body)).toEqual([]);
            expect(upstream.isDone()).toBe(true);
        } finally {
            await new Promise(resolve => server.close(resolve));
            spies.forEach(spy => spy.mockRestore());
            nock.cleanAll();
        }
    });

    test('the stop API includes the stop name when no arrivals are available', async () => {
        let isolatedData;
        let isolatedCreateApp;
        jest.isolateModules(() => {
            isolatedData = require('../../gtfsData');
            isolatedCreateApp = require('../../app').createApp;
        });
        const spies = [
            jest.spyOn(isolatedData, 'findStopsByCode').mockReturnValue([
                { stop_id: 'S1', stop_name: 'Main Street' },
                { stop_id: 'S2', stop_name: 'Other Platform' }
            ]),
            jest.spyOn(isolatedData, 'findStopTimesByStopId').mockReturnValue([]),
            jest.spyOn(isolatedData, 'getActiveServiceIds').mockReturnValue(null)
        ];
        const upstream = nock('https://api.nationaltransport.ie')
            .get('/gtfsr/v2/gtfsr')
            .query({ format: 'json' })
            .reply(200, { entity: [] });
        const feed = createRealtimeFeed({
            url: 'https://api.nationaltransport.ie/gtfsr/v2/gtfsr?format=json',
            apiKey: 'test-api-key',
            statePath: path.join(storageManager.INDEX_CACHE_ROOT, 'no-arrivals-cooldown.json')
        });
        const server = isolatedCreateApp({ feed }).listen(0, '127.0.0.1');

        try {
            await new Promise(resolve => server.once('listening', resolve));
            const result = await request(server, '/stops/7392');
            expect(result.status).toBe(202);
            expect(result.body).toEqual({
                message: 'No realtime arrivals within two hours of the current time',
                stop_code: '7392',
                stop_name: 'Main Street'
            });
            expect(upstream.isDone()).toBe(true);
        } finally {
            await new Promise(resolve => server.close(resolve));
            spies.forEach(spy => spy.mockRestore());
            nock.cleanAll();
        }
    });

    test('matches the next three observed departures at stop 7392, excluding a past prediction', () => {
        const now = new Date('2026-12-05T12:47:16.642Z');
        const stopId = '8220DB007392';
        const predictions = [
            ['C2', '2026-12-05T12:46:29Z'],
            ['C4', '2026-12-05T12:58:20Z'],
            ['C1', '2026-12-05T13:08:42Z'],
            ['C3', '2026-12-05T13:10:15Z'],
            ['52', '2026-12-05T13:13:45Z']
        ];
        const spies = [
            jest.spyOn(gtfsData, 'findTripById')
                .mockImplementation(tripId => ({ route_id: tripId })),
            jest.spyOn(gtfsData, 'findRouteById')
                .mockImplementation(routeId => ({ route_short_name: routeId })),
            jest.spyOn(gtfsData, 'findStopTimesByTripId').mockReturnValue([]),
            jest.spyOn(gtfsData, 'findStopTimesByStopId').mockReturnValue([]),
            jest.spyOn(gtfsData, 'getActiveServiceIds').mockReturnValue(null)
        ];

        try {
            const entities = predictions.map(([route, time]) => ({
                trip_update: {
                    trip: { trip_id: route, start_date: '20261205' },
                    stop_time_update: [{
                        stop_id: stopId,
                        departure: { time: Date.parse(time) / 1000 }
                    }]
                }
            }));
            const arrivals = getRealtimeArrivals({ stop_id: stopId }, now, entities);

            expect(arrivals.map(arrival => arrival.route_name)).toEqual(['C4', 'C1', 'C3']);
            expect(arrivals.map(arrival => arrival.mins_to_departure))
                .toEqual(['11 min', '21 min', '22 min']);
        } finally {
            spies.forEach(spy => spy.mockRestore());
        }
    });

    test('uses stop-ID-matched absolute predictions when static trip data is unavailable', () => {
        const now = new Date('2026-07-01T10:00:00.000Z');
        const tripLookup = jest.spyOn(gtfsData, 'findTripById').mockReturnValue(null);
        const routeLookup = jest.spyOn(gtfsData, 'findRouteById')
            .mockReturnValue({ route_short_name: '52', route_long_name: 'Town' });
        const stopTimeLookup = jest.spyOn(gtfsData, 'findStopTimesByTripId').mockReturnValue([]);

        try {
            const arrivals = getRealtimeArrivals([
                { stop_id: 'STOP0' },
                { stop_id: 'STOP1' }
            ], now, [{
                trip_update: {
                    trip: { trip_id: 'T1', route_id: 'R52' },
                    stop_time_update: [{
                        stop_id: 'STOP1',
                        departure: { time: Math.floor((now.getTime() + 120000) / 1000) }
                    }]
                }
            }]);
            expect(arrivals).toHaveLength(1);
            expect(arrivals[0].route_name).toBe('52');
            expect(arrivals[0].stop_headsign).toBe('Town');
            expect(arrivals[0].real_time).toBe(true);
        } finally {
            tripLookup.mockRestore();
            routeLookup.mockRestore();
            stopTimeLookup.mockRestore();
        }
    });

    test('uses realtime delay to include a trip whose scheduled departure has passed', () => {
        const now = new Date(2026, 6, 1, 10, 0, 0);
        const tripLookup = jest.spyOn(gtfsData, 'findTripById')
            .mockReturnValue({ route_id: 'R1', trip_headsign: 'Town' });
        const routeLookup = jest.spyOn(gtfsData, 'findRouteById')
            .mockReturnValue({ route_short_name: '1' });
        const stopTimeLookup = jest.spyOn(gtfsData, 'findStopTimesByTripId')
            .mockReturnValue([{
                trip_id: 'T1',
                stop_id: 'STOP1',
                stop_sequence: '1',
                departure_time: '09:55:00'
            }]);

        try {
            const arrivals = getRealtimeArrivals({ stop_id: 'STOP1' }, now, [{
                trip_update: {
                    trip: { trip_id: 'T1' },
                    stop_time_update: [{
                        stop_id: 'STOP1',
                        departure: { delay: 600 }
                    }]
                }
            }]);

            expect(arrivals).toHaveLength(1);
            expect(arrivals[0].route_name).toBe('1');
            expect(arrivals[0].departure_time).toBe('10:05');
            expect(arrivals[0].real_time).toBe(true);
        } finally {
            tripLookup.mockRestore();
            routeLookup.mockRestore();
            stopTimeLookup.mockRestore();
        }
    });

    test('excludes a recent past departure before later routes', () => {
        const now = new Date('2026-12-04T11:34:39.401Z');
        const trips = {
            W6: { route_id: 'RW6', service_id: 'S1', trip_headsign: 'The Square' },
            C4: { route_id: 'RC4', service_id: 'S1', trip_headsign: 'Ringsend Road' },
            L59: { route_id: 'RL59', service_id: 'S1', trip_headsign: 'Hazelhatch Station' }
        };
        const routes = {
            RW6: { route_short_name: 'W6' },
            RC4: { route_short_name: 'C4' },
            RL59: { route_short_name: 'L59' }
        };
        const stopTimes = {
            W6: [{ trip_id: 'W6', stop_id: 'STOP1', stop_sequence: '1', departure_time: '11:29:00' }],
            C4: [{ trip_id: 'C4', stop_id: 'STOP1', stop_sequence: '1' }],
            L59: [{ trip_id: 'L59', stop_id: 'STOP1', stop_sequence: '1' }]
        };
        const tripLookup = jest.spyOn(gtfsData, 'findTripById')
            .mockImplementation(tripId => trips[tripId]);
        const routeLookup = jest.spyOn(gtfsData, 'findRouteById')
            .mockImplementation(routeId => routes[routeId]);
        const stopTimeLookup = jest.spyOn(gtfsData, 'findStopTimesByTripId')
            .mockImplementation(tripId => stopTimes[tripId]);
        const serviceLookup = jest.spyOn(gtfsData, 'getActiveServiceIds').mockReturnValue(null);

        try {
            const arrivals = getRealtimeArrivals({ stop_id: 'STOP1' }, now, [
                {
                    trip_update: {
                        trip: { trip_id: 'C4' },
                        stop_time_update: [{
                            stop_id: 'STOP1',
                            departure: { time: Math.floor((now.getTime() + 18 * 60000) / 1000) }
                        }]
                    }
                },
                {
                    trip_update: {
                        trip: { trip_id: 'L59' },
                        stop_time_update: [{
                            stop_id: 'STOP1',
                            departure: { time: Math.floor((now.getTime() + 27 * 60000) / 1000) }
                        }]
                    }
                },
                {
                    trip_update: {
                        trip: { trip_id: 'W6' },
                        stop_time_update: [{
                            stop_id: 'STOP1',
                            departure: { delay: 68 }
                        }]
                    }
                }
            ]);

            expect(arrivals.map(arrival => arrival.route_name)).toEqual(['C4', 'L59']);
            expect(arrivals.map(arrival => arrival.mins_to_departure))
                .toEqual(['17 min', '26 min']);
        } finally {
            tripLookup.mockRestore();
            routeLookup.mockRestore();
            stopTimeLookup.mockRestore();
            serviceLookup.mockRestore();
        }
    });

    test('uses only future GTFS times for services active on that date', () => {
        const now = new Date(2026, 6, 1, 10, 0, 0);
        const trips = {
            ACTIVE: { route_id: 'R6', service_id: 'S1', trip_headsign: 'Ringsend Road' },
            CANCELED: { route_id: 'R7', service_id: 'S1', trip_headsign: 'Cancelled' },
            DUE: { route_id: 'R4', service_id: 'S1', trip_headsign: 'Ringsend Road' },
            SKIPPED: { route_id: 'R9', service_id: 'S1', trip_headsign: 'Skipped' },
            INACTIVE: { route_id: 'R8', service_id: 'S2', trip_headsign: 'Not running' }
        };
        const routes = {
            R6: { route_short_name: 'C6' },
            R7: { route_short_name: 'C7' },
            R4: { route_short_name: 'C4' },
            R9: { route_short_name: 'C9' },
            R8: { route_short_name: 'C8' }
        };
        const tripLookup = jest.spyOn(gtfsData, 'findTripById')
            .mockImplementation(tripId => trips[tripId]);
        const routeLookup = jest.spyOn(gtfsData, 'findRouteById')
            .mockImplementation(routeId => routes[routeId]);
        const stopTimes = [
            ...['ACTIVE', 'CANCELED', 'INACTIVE', 'SKIPPED'].map(tripId => ({
                trip_id: tripId,
                service_id: 'S1',
                stop_id: 'STOP1',
                stop_sequence: '1',
                arrival_time: '10:15:00',
                departure_time: '10:15:00'
            })),
            {
                trip_id: 'DUE',
                service_id: 'S1',
                stop_id: 'STOP1',
                stop_sequence: '1',
                arrival_time: '09:59:45',
                departure_time: '09:59:45'
            }
        ];
        const stopTimeLookup = jest.spyOn(gtfsData, 'findStopTimesByStopId')
            .mockReturnValue(stopTimes);
        const serviceLookup = jest.spyOn(gtfsData, 'getActiveServiceIds')
            .mockReturnValue(new Set(['S1']));

        try {
            const diagnostics = {};
            const arrivals = getRealtimeArrivals({ stop_id: 'STOP1' }, now, [
                {
                    trip_update: {
                        trip: {
                            trip_id: 'CANCELED',
                            start_date: '20260701',
                            schedule_relationship: 'CANCELED'
                        }
                    }
                },
                {
                    trip_update: {
                        trip: { trip_id: 'SKIPPED', start_date: '20260701' },
                        stop_time_update: [{
                            stop_id: 'STOP1',
                            schedule_relationship: 'SKIPPED'
                        }]
                    }
                }
            ], diagnostics);

            expect(arrivals).toHaveLength(1);
            expect(arrivals.map(arrival => arrival.route_name)).toEqual(['C6']);
            expect(arrivals[0]).toMatchObject({
                departure_time: '10:15',
                mins_to_departure: '15 min',
                real_time: false
            });
            expect(diagnostics.scheduledFallbackPredictions).toBe(1);
            expect(diagnostics.returnedArrivals.map(arrival => arrival.tripId))
                .toEqual(['ACTIVE']);
        } finally {
            tripLookup.mockRestore();
            routeLookup.mockRestore();
            stopTimeLookup.mockRestore();
            serviceLookup.mockRestore();
        }
    });

    test('excludes both recent and stale past realtime predictions', () => {
        const now = new Date('2026-07-01T10:00:00.000Z');
        const trips = {
            RECENT: { route_id: 'RRECENT', trip_headsign: 'Recent' },
            PAST: { route_id: 'RPAST', trip_headsign: 'Past' },
            OUTSIDE_WINDOW: { route_id: 'ROUTSIDE', trip_headsign: 'Outside window' }
        };
        const routes = {
            RRECENT: { route_short_name: 'R' },
            RPAST: { route_short_name: 'P' },
            ROUTSIDE: { route_short_name: 'O' }
        };
        const tripLookup = jest.spyOn(gtfsData, 'findTripById')
            .mockImplementation(tripId => trips[tripId]);
        const routeLookup = jest.spyOn(gtfsData, 'findRouteById')
            .mockImplementation(routeId => routes[routeId]);
        const stopTimeLookup = jest.spyOn(gtfsData, 'findStopTimesByTripId')
            .mockImplementation(tripId => [{
                trip_id: tripId,
                stop_id: 'STOP1',
                stop_sequence: '1',
                departure_time: '10:00:00'
            }]);
        const eventTime = minutes => Math.floor((now.getTime() + minutes * 60000) / 1000);

        try {
            const diagnostics = {};
            const arrivals = getRealtimeArrivals({ stop_id: 'STOP1' }, now, [
                {
                    trip_update: {
                        trip: { trip_id: 'RECENT' },
                        stop_time_update: [{
                            stop_id: 'STOP1',
                            departure: { time: eventTime(-3) }
                        }]
                    }
                },
                {
                    trip_update: {
                        trip: { trip_id: 'PAST' },
                        stop_time_update: [{
                            stop_id: 'STOP1',
                            departure: { time: eventTime(-16) }
                        }]
                    }
                },
                {
                    trip_update: {
                        trip: { trip_id: 'OUTSIDE_WINDOW' },
                        stop_time_update: [{
                            stop_id: 'STOP1',
                            departure: { time: eventTime(-121) }
                        }]
                    }
                }
            ], diagnostics);

            expect(arrivals).toHaveLength(0);
            expect(diagnostics.upcomingPredictions).toBe(0);
            expect(diagnostics.returnedRoutes).toEqual([]);
        } finally {
            tripLookup.mockRestore();
            routeLookup.mockRestore();
            stopTimeLookup.mockRestore();
        }
    });

    test('returns the three soonest realtime arrivals, including repeated routes', () => {
        const now = new Date('2026-07-01T10:00:00.000Z');
        const departures = {
            T52: '10:02:00',
            C1A: '10:03:00',
            C1B: '10:04:00',
            C4: '10:18:00',
            WITHIN_LIMIT: '11:59:00',
            OUTSIDE_LIMIT: '12:01:00',
            PAST_WITHIN_LIMIT: '09:00:00',
            PAST_OUTSIDE_LIMIT: '07:59:00',
            NO_UPDATE: '10:05:00',
            SKIPPED: '10:06:00',
            WRONG_STOP: '10:01:00'
        };
        const trips = {
            T52: { route_id: 'R52', trip_headsign: 'Town' },
            C1A: { route_id: 'RC1', trip_headsign: 'Station' },
            C1B: { route_id: 'RC1', trip_headsign: 'Station' },
            C4: { route_id: 'RC4', trip_headsign: 'Maynooth' },
            WITHIN_LIMIT: { route_id: 'RLIMIT', trip_headsign: 'Within limit' },
            OUTSIDE_LIMIT: { route_id: 'ROUTSIDE', trip_headsign: 'Outside limit' },
            PAST_WITHIN_LIMIT: { route_id: 'RPAST', trip_headsign: 'Past' },
            PAST_OUTSIDE_LIMIT: { route_id: 'RPASTOUT', trip_headsign: 'Past outside limit' },
            NO_UPDATE: { route_id: 'RNONE', trip_headsign: 'No update' },
            SKIPPED: { route_id: 'RSKIP', trip_headsign: 'Skipped' },
            WRONG_STOP: { route_id: 'RWRONG', trip_headsign: 'Other stop' }
        };
        const routes = {
            R52: { route_short_name: '52' },
            RC1: { route_short_name: 'C1' },
            RC4: { route_short_name: 'C4' },
            RLIMIT: { route_short_name: 'L' },
            ROUTSIDE: { route_short_name: 'O' },
            RPAST: { route_short_name: 'P' },
            RPASTOUT: { route_short_name: 'X' },
            RNONE: { route_short_name: 'N' },
            RSKIP: { route_short_name: 'S' },
            RWRONG: { route_short_name: 'W' }
        };
        const tripLookup = jest.spyOn(gtfsData, 'findTripById')
            .mockImplementation(tripId => trips[tripId]);
        const routeLookup = jest.spyOn(gtfsData, 'findRouteById')
            .mockImplementation(routeId => routes[routeId]);
        const stopTimeLookup = jest.spyOn(gtfsData, 'findStopTimesByTripId')
            .mockImplementation(tripId => [{
                trip_id: tripId,
                stop_id: 'STOP1',
                stop_sequence: '1',
                departure_time: departures[tripId]
            }]);
        const eventTime = minutes => Math.floor((now.getTime() + minutes * 60000) / 1000);
        const realtime = [
            ['T52', { stop_id: 'STOP1', departure: { time: eventTime(2) } }],
            ['C1A', { stop_id: 'STOP1', departure: { time: eventTime(3) } }],
            ['C1A', { stop_id: 'STOP1', departure: { time: eventTime(3) } }],
            ['C1B', { stop_id: 'STOP1', departure: { time: eventTime(4) } }],
            ['C4', { stop_id: 'STOP1', departure: { time: eventTime(18) } }],
            ['WITHIN_LIMIT', { stop_id: 'STOP1', departure: { time: eventTime(119) } }],
            ['OUTSIDE_LIMIT', { stop_id: 'STOP1', departure: { time: eventTime(121) } }],
            ['PAST_WITHIN_LIMIT', { stop_id: 'STOP1', departure: { time: eventTime(-60) } }],
            ['PAST_OUTSIDE_LIMIT', { stop_id: 'STOP1', departure: { time: eventTime(-121) } }],
            ['NO_UPDATE', { stop_id: 'STOP1' }],
            ['SKIPPED', { stop_id: 'STOP1', schedule_relationship: 'SKIPPED', departure: { time: eventTime(6) } }],
            ['WRONG_STOP', { stop_id: 'STOP2', departure: { time: eventTime(1) } }]
        ].map(([tripId, stopTimeUpdate]) => ({
            trip_update: { trip: { trip_id: tripId }, stop_time_update: [stopTimeUpdate] }
        }));

        try {
            const diagnostics = {};
            const arrivals = getRealtimeArrivals({ stop_id: 'STOP1' }, now, realtime, diagnostics);
            expect(arrivals).toHaveLength(3);
            expect(arrivals.map(arrival => arrival.route_name)).toEqual(['52', 'C1', 'C1']);
            expect(arrivals.every(arrival => arrival.real_time)).toBe(true);
            expect(arrivals.map(arrival => arrival.trip_id)).toEqual(['T52', 'C1A', 'C1B']);
            expect(diagnostics.predictionsInWindow).toBe(7);
            expect(diagnostics.upcomingPredictions).toBe(6);
            expect(diagnostics.pastDepartures).toEqual([{
                route: 'P',
                predictedAt: '2026-07-01T09:00:00.000Z',
                minutesFromNow: -60,
                scheduledTime: '09:00:00',
                realtimeTime: 1782896400,
                delaySeconds: null
            }]);
            expect(diagnostics.eligibleRoutes).toEqual(['52', 'C1', 'C1', 'C4', 'L']);
            expect(diagnostics.returnedRoutes).toEqual(['52', 'C1', 'C1']);
        } finally {
            tripLookup.mockRestore();
            routeLookup.mockRestore();
            stopTimeLookup.mockRestore();
        }
    });
});

describe('Server startup', () => {
    test('uses a valid local GTFS feed without downloading on startup', async () => {
        const testDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-startup-valid-'));
        const gtfsDirectory = path.join(testDirectory, 'GTFS');
        fs.mkdirSync(gtfsDirectory);
        fs.writeFileSync(
            path.join(gtfsDirectory, 'routes.txt'),
            'route_id,route_short_name,route_long_name,route_type\nR1,1,Route One,3\n'
        );
        fs.writeFileSync(
            path.join(gtfsDirectory, 'stops.txt'),
            'stop_id,stop_name,stop_lat,stop_lon\nS1,Stop One,53.0,-6.0\n'
        );
        fs.writeFileSync(
            path.join(gtfsDirectory, 'stop_times.txt'),
            'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT1,10:00:00,10:00:00,S1,1\n'
        );
        fs.writeFileSync(
            path.join(gtfsDirectory, 'trips.txt'),
            'route_id,service_id,trip_id\nR1,WK,T1\n'
        );
        const config = {
            enabled: true,
            url: 'https://example.test/gtfs.zip',
            schedule_interval_hours: 24,
            retry_attempts: 0,
            retry_delay_seconds: 0,
            gtfs_directory: gtfsDirectory,
            temp_directory: path.join(testDirectory, 'temp'),
            backup_directory: path.join(testDirectory, 'temp', 'backup')
        };
        const loadConfig = jest.spyOn(configLoader, 'loadGTFSUpdateConfig').mockReturnValue(config);
        const performUpdate = jest.spyOn(gtfsUpdater, 'performUpdate');
        const startScheduler = jest.spyOn(gtfsUpdater, 'startUpdateScheduler').mockImplementation(() => {});

        let server;
        try {
            server = await startServer({ port: 0, handleSignals: false, fileLogging: false });
            expect(storageManager.prepareStorage).toHaveBeenCalledWith(config, 'startup');
            expect(performUpdate).not.toHaveBeenCalled();
            expect(startScheduler).toHaveBeenCalled();
            expect(gtfsData.getRoutes()[0].route_short_name).toBe('1');
        } finally {
            if (server) await new Promise(resolve => server.close(resolve));
            loadConfig.mockRestore();
            performUpdate.mockRestore();
            startScheduler.mockRestore();
            fs.rmSync(testDirectory, { recursive: true, force: true });
        }
    });

    test('downloads GTFS data before listening when automatic updates are enabled', async () => {
        const testDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-startup-test-'));
        const gtfsDirectory = path.join(testDirectory, 'GTFS');
        fs.mkdirSync(gtfsDirectory);
        for (const fileName of ['routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt']) {
            fs.writeFileSync(path.join(gtfsDirectory, fileName), 'test');
        }
        const config = {
            enabled: true,
            url: 'https://example.test/gtfs.zip',
            schedule_interval_hours: 24,
            retry_attempts: 0,
            retry_delay_seconds: 0,
            gtfs_directory: gtfsDirectory,
            temp_directory: path.join(testDirectory, 'temp'),
            backup_directory: path.join(testDirectory, 'temp', 'backup')
        };
        const loadConfig = jest.spyOn(configLoader, 'loadGTFSUpdateConfig').mockReturnValue(config);
        const performUpdate = jest.spyOn(gtfsUpdater, 'performUpdate').mockResolvedValue({
            status: 'success'
        });
        const startScheduler = jest.spyOn(gtfsUpdater, 'startUpdateScheduler').mockImplementation(() => {});
        const loadData = jest.spyOn(gtfsData, 'loadGTFSData');

        let server;
        try {
            server = await startServer({ port: 0, handleSignals: false });
            expect(performUpdate).toHaveBeenCalledWith(expect.objectContaining({
                gtfs_directory: gtfsDirectory,
                temp_directory: path.join(testDirectory, 'temp')
            }));
            expect(startScheduler).toHaveBeenCalled();
            expect(loadData).not.toHaveBeenCalled();
        } finally {
            if (server) await new Promise(resolve => server.close(resolve));
            loadConfig.mockRestore();
            performUpdate.mockRestore();
            startScheduler.mockRestore();
            loadData.mockRestore();
            fs.rmSync(testDirectory, { recursive: true, force: true });
        }
    });

    test('fails clearly when startup download fails and no local GTFS feed exists', async () => {
        const testDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-startup-missing-'));
        const config = {
            enabled: true,
            url: 'https://example.test/gtfs.zip',
            schedule_interval_hours: 24,
            retry_attempts: 0,
            retry_delay_seconds: 0,
            gtfs_directory: path.join(testDirectory, 'GTFS'),
            temp_directory: path.join(testDirectory, 'temp'),
            backup_directory: path.join(testDirectory, 'temp', 'backup')
        };
        const loadConfig = jest.spyOn(configLoader, 'loadGTFSUpdateConfig').mockReturnValue(config);
        const performUpdate = jest.spyOn(gtfsUpdater, 'performUpdate').mockResolvedValue({
            status: 'failed',
            error: { message: 'Download failed' }
        });
        const startScheduler = jest.spyOn(gtfsUpdater, 'startUpdateScheduler').mockImplementation(() => {});

        try {
            await expect(startServer({ port: 0, handleSignals: false, fileLogging: false }))
                .rejects.toThrow(/Startup update error: Download failed/);
            expect(startScheduler).not.toHaveBeenCalled();
        } finally {
            loadConfig.mockRestore();
            performUpdate.mockRestore();
            startScheduler.mockRestore();
            fs.rmSync(testDirectory, { recursive: true, force: true });
        }
    });

    test('does not retry the same downloaded feed after an initial indexing failure', async () => {
        const testDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-startup-index-failure-'));
        const config = {
            enabled: true,
            url: 'https://example.test/gtfs.zip',
            schedule_interval_hours: 24,
            retry_attempts: 0,
            retry_delay_seconds: 0,
            gtfs_directory: path.join(testDirectory, 'GTFS'),
            temp_directory: path.join(testDirectory, 'temp'),
            backup_directory: path.join(testDirectory, 'temp', 'backup')
        };
        const loadConfig = jest.spyOn(configLoader, 'loadGTFSUpdateConfig').mockReturnValue(config);
        const performUpdate = jest.spyOn(gtfsUpdater, 'performUpdate').mockImplementation(async () => {
            fs.mkdirSync(config.gtfs_directory);
            fs.writeFileSync(path.join(config.gtfs_directory, 'routes.txt'),
                'route_id,route_short_name,route_long_name,route_type\nR1,1,Route One,3\n');
            fs.writeFileSync(path.join(config.gtfs_directory, 'stops.txt'),
                'stop_id,stop_name,stop_lat,stop_lon\nS1,Stop One,53.0,-6.0\n');
            fs.writeFileSync(path.join(config.gtfs_directory, 'stop_times.txt'),
                'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT1,10:00:00,10:00:00,S1,1\n');
            fs.writeFileSync(path.join(config.gtfs_directory, 'trips.txt'),
                'route_id,service_id,trip_id\nR1,WK,T1\n');
            return {
                status: 'failed',
                error: { message: 'simulated index failure', retainedDownloadedFiles: true }
            };
        });
        const loadData = jest.spyOn(gtfsData, 'loadGTFSData');
        const startScheduler = jest.spyOn(gtfsUpdater, 'startUpdateScheduler').mockImplementation(() => {});

        try {
            await expect(startServer({ port: 0, handleSignals: false, fileLogging: false }))
                .rejects.toThrow(/Startup update error: simulated index failure/);
            expect(loadData).not.toHaveBeenCalled();
            expect(startScheduler).not.toHaveBeenCalled();
        } finally {
            loadConfig.mockRestore();
            performUpdate.mockRestore();
            loadData.mockRestore();
            startScheduler.mockRestore();
            fs.rmSync(testDirectory, { recursive: true, force: true });
        }
    });
});
