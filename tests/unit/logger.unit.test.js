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

    test('rotates at 10 MiB, retains three backups, and resumes after restart', async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-api-rotation-'));
        const consoleSpies = ['log', 'info', 'warn', 'error']
            .map(method => jest.spyOn(console, method).mockImplementation(() => {}));
        const limit = 10 * 1024 * 1024;
        try {
            enableFileLogging(directory);
            for (let i = 0; i < 5; i++) console.log(`ENTRY-${i}:` + 'x'.repeat(limit - 100));
            await new Promise(resolve => flushFileLogging(resolve));
            enableFileLogging(directory);
            console.log('after restart');
            await new Promise(resolve => flushFileLogging(resolve));
            const files = fs.readdirSync(directory);
            expect(files).toHaveLength(4);
            for (const file of files) expect(fs.statSync(path.join(directory, file)).size).toBeLessThanOrEqual(limit);
            const contents = ['logs.txt.3', 'logs.txt.2', 'logs.txt.1', 'logs.txt']
                .map(file => fs.readFileSync(path.join(directory, file), 'utf8')).join('');
            expect(contents).not.toContain('ENTRY-0:');
            const entries = [...contents.matchAll(/ENTRY-(\d):/g)].map(match => Number(match[1]));
            expect(entries).toEqual([1, 2, 3, 4]);
            expect(contents).toContain('after restart');
            expect(consoleSpies[3]).not.toHaveBeenCalled();
        } finally {
            await new Promise(resolve => flushFileLogging(resolve));
            consoleSpies.forEach(spy => spy.mockRestore());
            fs.rmSync(directory, { recursive: true, force: true });
        }
    }, 30000);

    test('reports stream errors before a flush completes', async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-api-log-error-'));
        fs.mkdirSync(path.join(directory, 'logs.txt'));
        const consoleSpies = ['log', 'info', 'warn', 'error']
            .map(method => jest.spyOn(console, method).mockImplementation(() => {}));
        try {
            enableFileLogging(directory);
            console.log('message');
            await new Promise(resolve => flushFileLogging(resolve));
            expect(consoleSpies[3]).toHaveBeenCalledWith(expect.stringContaining('Failed to write application log'));
        } finally {
            await new Promise(resolve => flushFileLogging(resolve));
            consoleSpies.forEach(spy => spy.mockRestore());
            fs.rmdirSync(path.join(directory, 'logs.txt'));
            fs.rmdirSync(directory);
        }
    });
});
