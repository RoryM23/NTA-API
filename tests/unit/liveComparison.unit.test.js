const { compareDepartures } = require('../live/compareDepartures');

describe('Live TFI comparison', () => {
    const site = [
        { route: 'C4', destination: 'Maynooth', departure: 'Due' },
        { route: 'C1', destination: 'Adamstown Station', departure: '21 mins' },
        { route: 'C3', destination: 'Maynooth', departure: '13:10 (scheduled)' }
    ];
    const api = [
        { route_name: 'C4', stop_headsign: 'Maynooth', mins_to_departure: 'now', departure_time: '12:47', real_time: true },
        { route_name: 'C1', stop_headsign: 'Adamstown Station', mins_to_departure: '20 min', departure_time: '13:08', real_time: true },
        { route_name: 'C3', stop_headsign: 'Maynooth', mins_to_departure: '23 min', departure_time: '13:10', real_time: false },
        '12:47'
    ];

    test('accepts matching departures with a one-minute countdown difference', () => {
        expect(compareDepartures(site, api)).toEqual([]);
        expect(compareDepartures(site, [...api, { stop_name: 'Aston Quay' }])).toEqual([]);
    });

    test('reports differences in ordering, destination, time and realtime status', () => {
        const different = api.map(item => typeof item === 'string' ? item : { ...item });
        different[0].route_name = 'C2';
        different[0].stop_headsign = 'Other destination';
        different[1].mins_to_departure = '18 min';
        different[2].departure_time = '13:12';
        different[2].real_time = true;

        const differences = compareDepartures(site, different).join('\n');
        expect(differences).toMatch(/Departure 1: route/);
        expect(differences).toMatch(/Departure 1: destination/);
        expect(differences).toMatch(/Departure 2: time/);
        expect(differences).toMatch(/Departure 3: time/);
        expect(differences).toMatch(/Departure 3: TFI=scheduled, API=realtime/);
    });

    test('rejects incomplete or malformed responses and unknown time formats', () => {
        expect(() => compareDepartures(site, api.slice(0, 2))).toThrow(/three/);
        expect(() => compareDepartures(site, [api[0], api[1], '12:47'])).toThrow(/three/);
        expect(() => compareDepartures(site, [...api, { stop_name: 7392 }])).toThrow(/three/);
        const invalid = api.map(item => typeof item === 'string' ? item : { ...item });
        invalid[0].mins_to_departure = 'soon';
        expect(compareDepartures(site, invalid).join('\n')).toMatch(/unrecognized time/);
    });
});
