const http = require('http');
const gtfsData = require('../../gtfsData');
const { createApp } = require('../../app');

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

    beforeAll(async () => {
        gtfsData.loadGTFSData('./config/GTFS');
        await new Promise(resolve => {
            server = createApp().listen(0, '127.0.0.1', resolve);
        });
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
    });

    test('GET /health reports loaded data', async () => {
        const result = await request(server, '/health');
        expect(result.status).toBe(200);
        expect(result.body.status).toBe('ok');
        expect(result.body.gtfs.routes).toBeGreaterThan(0);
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
