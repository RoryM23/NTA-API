const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const gtfsData = require('../../gtfsData');
const gtfsUpdater = require('../../gtfsUpdater');
const configLoader = require('../../configLoader');
const { createApp, startServer } = require('../../app');

function request(server, path) {
    return new Promise((resolve, reject) => {
        const address = server.address();
        http.get({ hostname: '127.0.0.1', port: address.port, path }, response => {
            let body = '';
            response.on('data', chunk => {
                body += chunk;
            });
            response.on('end', () => {
                resolve({
                    status: response.statusCode,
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
            jest.spyOn(gtfsData, 'findRouteByShortName').mockReturnValue(null),
            jest.spyOn(gtfsData, 'findStopByCode').mockReturnValue(null)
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
});

describe('Server startup', () => {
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
            await expect(startServer({ port: 0, handleSignals: false }))
                .rejects.toThrow(/Startup update error: Download failed/);
            expect(startScheduler).not.toHaveBeenCalled();
        } finally {
            loadConfig.mockRestore();
            performUpdate.mockRestore();
            startScheduler.mockRestore();
            fs.rmSync(testDirectory, { recursive: true, force: true });
        }
    });
});
