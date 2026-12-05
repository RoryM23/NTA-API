const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('check-disk-space', () => ({ default: jest.fn() }));
const checkDiskSpace = require('check-disk-space').default;
const { prepareStorage, checkSpace } = require('../../storageManager');

describe('GTFS storage preparation', () => {
    let root;
    let cacheRoot;
    let config;
    let killSpy;
    let logSpy;
    let warnSpy;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-storage-test-'));
        cacheRoot = path.join(root, 'indexes');
        config = {
            gtfs_directory: path.join(root, 'gtfs'),
            temp_directory: path.join(root, 'temp'),
            backup_directory: path.join(root, 'backup')
        };
        fs.mkdirSync(cacheRoot);
        fs.mkdirSync(config.gtfs_directory);
        fs.mkdirSync(path.join(config.temp_directory, 'downloads'), { recursive: true });
        fs.mkdirSync(config.backup_directory);
        checkDiskSpace.mockReset();
        checkDiskSpace.mockResolvedValue({ diskPath: 'test-volume', free: 1e10, size: 2e10 });
        killSpy = jest.spyOn(process, 'kill').mockImplementation(pid => {
            if (pid === 10001) return true;
            if (pid === 10003) {
                const error = new Error('permission denied');
                error.code = 'EPERM';
                throw error;
            }
            const error = new Error('process not found');
            error.code = 'ESRCH';
            throw error;
        });
        logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        killSpy.mockRestore();
        logSpy.mockRestore();
        warnSpy.mockRestore();
        fs.rmSync(root, { recursive: true, force: true });
    });

    test('removes only abandoned recognized caches and partial downloads', async () => {
        const index = (pid, suffix) => path.join(cacheRoot, `gtfs-index-${pid}-${suffix}`);
        const live = index(10001, 'aaaaaa');
        const dead = index(10002, 'bbbbbb');
        const inaccessible = index(10003, 'cccccc');
        const unexpected = index(10004, 'dddddd');
        const protectedDir = index(10005, 'eeeeee');
        for (const directory of [live, dead, inaccessible, unexpected, protectedDir]) {
            fs.mkdirSync(directory);
            fs.writeFileSync(path.join(directory, 'stop-times.sqlite'), 'index');
        }
        fs.writeFileSync(path.join(dead, 'stop-times.sqlite-journal'), 'journal');
        fs.writeFileSync(path.join(unexpected, 'other-data'), 'keep');
        config.backup_directory = path.join(protectedDir, 'backup');
        const downloads = path.join(config.temp_directory, 'downloads');
        const deadPart = path.join(downloads, 'GTFS_Realtime.zip.10002.part');
        const livePart = path.join(downloads, 'GTFS_Realtime.zip.10001.part');
        const other = path.join(downloads, 'other.zip.10002.part');
        for (const file of [deadPart, livePart, other]) fs.writeFileSync(file, 'data');

        await prepareStorage(config, 'startup', cacheRoot);

        expect(fs.existsSync(dead)).toBe(false);
        expect(fs.existsSync(deadPart)).toBe(false);
        for (const retained of [live, inaccessible, unexpected, protectedDir, livePart, other]) {
            expect(fs.existsSync(retained)).toBe(true);
        }
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('unexpected contents'));
    });

    test('cleans abandoned owned update directories but keeps active and unexpected data', async () => {
        const make = (pid, suffix, file) => {
            const directory = path.join(config.temp_directory, `update-${pid}-${suffix}`);
            fs.mkdirSync(path.join(directory, 'downloads'), { recursive: true });
            fs.writeFileSync(path.join(directory, 'downloads', file), 'data');
            return directory;
        };
        const dead = make(10002, 'aaaaaa', 'GTFS_Realtime.zip');
        const active = make(10001, 'bbbbbb', 'GTFS_Realtime.zip');
        const unknown = make(10004, 'cccccc', 'keep.txt');
        await prepareStorage(config, 'startup', cacheRoot);
        expect(fs.existsSync(dead)).toBe(false);
        expect(fs.existsSync(active)).toBe(true);
        expect(fs.existsSync(unknown)).toBe(true);
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('unexpected contents'));
    });

    test('warns when aggregated update space exceeds available disk space', async () => {
        fs.writeFileSync(path.join(config.gtfs_directory, 'stop_times.txt'), 'x'.repeat(100));
        fs.writeFileSync(path.join(config.gtfs_directory, 'routes.txt'), 'x'.repeat(50));
        fs.writeFileSync(path.join(config.gtfs_directory, 'stops.txt'), 'x'.repeat(25));
        fs.writeFileSync(path.join(config.gtfs_directory, 'trips.txt'), 'x'.repeat(25));
        checkDiskSpace.mockResolvedValue({ diskPath: 'test-volume', free: 1399, size: 10000 });

        await expect(prepareStorage(config, 'update', cacheRoot)).resolves.toBeUndefined();

        expect(checkDiskSpace).toHaveBeenCalledTimes(4);
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Low disk space'));
        warnSpy.mockClear();
        checkDiskSpace.mockResolvedValue({ diskPath: 'test-volume', free: 1400, size: 10000 });
        await checkSpace(config, 'update', cacheRoot);
        expect(warnSpy).not.toHaveBeenCalledWith(expect.stringContaining('Low disk space'));
    });

    test('preserves partial downloads inside the configured backup directory', async () => {
        const downloads = path.join(config.temp_directory, 'downloads');
        config.backup_directory = downloads;
        const partial = path.join(downloads, 'GTFS_Realtime.zip.10002.part');
        fs.writeFileSync(partial, 'backup');

        await prepareStorage(config, 'update', cacheRoot);

        expect(fs.readFileSync(partial, 'utf8')).toBe('backup');
    });

    test('calculates requirements independently for different filesystems', async () => {
        fs.writeFileSync(path.join(config.gtfs_directory, 'stop_times.txt'), 'x'.repeat(100));
        fs.writeFileSync(path.join(config.gtfs_directory, 'routes.txt'), 'x'.repeat(100));
        checkDiskSpace.mockImplementation(async directory => directory === cacheRoot
            ? { diskPath: 'index-volume', free: 600, size: 4000 }
            : { diskPath: 'feed-volume', free: 800, size: 4000 });

        await checkSpace(config, 'update', cacheRoot);

        expect(warnSpy).not.toHaveBeenCalledWith(expect.stringContaining('Low disk space'));
        checkDiskSpace.mockImplementation(async directory => directory === cacheRoot
            ? { diskPath: 'index-volume', free: 600, size: 4000 }
            : { diskPath: 'feed-volume', free: 799, size: 4000 });
        await checkSpace(config, 'update', cacheRoot);
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Low disk space [feed-volume]'));
    });

    test('warns when less than ten percent of a filesystem remains free', async () => {
        fs.writeFileSync(path.join(config.gtfs_directory, 'stop_times.txt'), 'x'.repeat(100));
        checkDiskSpace.mockResolvedValue({ diskPath: 'test-volume', free: 1000, size: 10000 });
        await checkSpace(config, 'startup', cacheRoot);
        expect(warnSpy).not.toHaveBeenCalledWith(expect.stringContaining('Low disk space'));

        checkDiskSpace.mockResolvedValue({ diskPath: 'test-volume', free: 999, size: 10000 });
        await checkSpace(config, 'startup', cacheRoot);
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Low disk space'));
    });

    test('reports disk-check failures without preventing startup', async () => {
        checkDiskSpace.mockRejectedValue(new Error('disk check unavailable'));

        await expect(prepareStorage(config, 'startup', cacheRoot)).resolves.toBeUndefined();
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('disk check unavailable'));
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('no local stop_times.txt'));
    });
});
