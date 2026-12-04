const fs = require('fs');
const os = require('os');
const path = require('path');
const { enableFileLogging, flushFileLogging } = require('../../logger');

describe('Application logger', () => {
    test('normalizes legacy and plain messages in file and console output', async () => {
        const logDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-api-logs-'));
        const consoleSpies = ['log', 'info', 'warn', 'error']
            .map(method => jest.spyOn(console, method).mockImplementation(() => {}));

        try {
            enableFileLogging(logDirectory);
            console.log('Fri Dec 04 2026 12:00:00 GMT+0000 (Coordinated Universal Time): -I- Loaded routes');
            console.log('2026-12-04T12:00:00.000Z: -W- Calendar file is unavailable');
            console.error('Update failed\nError: invalid feed');

            await new Promise(resolve => flushFileLogging(resolve));

            const logLines = fs.readFileSync(path.join(logDirectory, 'logs.txt'), 'utf8')
                .trimEnd()
                .split('\n');
            expect(logLines).toHaveLength(5);
            expect(logLines[0]).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z INFO File logging enabled:/);
            expect(logLines[1]).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z INFO Loaded routes$/);
            expect(logLines[2]).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z WARN Calendar file is unavailable$/);
            expect(logLines[3]).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z ERROR Update failed$/);
            expect(logLines[4]).toBe('  Error: invalid feed');
        } finally {
            await new Promise(resolve => flushFileLogging(resolve));
            consoleSpies.forEach(spy => spy.mockRestore());
            fs.rmSync(logDirectory, { recursive: true, force: true });
        }
    });
});
