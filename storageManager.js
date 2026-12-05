const fs = require('fs');
const path = require('path');
const checkDiskSpace = require('check-disk-space').default;

const INDEX_CACHE_ROOT = path.join(__dirname, 'temp');
const INDEX_FILES = new Set([
    'stop-times.sqlite', 'stop-times.sqlite-journal',
    'stop-times.sqlite-wal', 'stop-times.sqlite-shm'
]);
const GTFS_FILES = [
    'routes.txt', 'stops.txt', 'stop_times.txt', 'trips.txt',
    'calendar.txt', 'calendar_dates.txt'
];
const GIB = 1024 ** 3;

function isWithin(candidate, directory) {
    const relative = path.relative(path.resolve(directory), path.resolve(candidate));
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function isProtected(candidate, config) {
    const realPath = filePath => {
        try {
            return fs.realpathSync(filePath);
        } catch (error) {
            if (error.code === 'ENOENT') return path.resolve(filePath);
            throw error;
        }
    };
    const resolvedCandidate = realPath(candidate);
    return [config.gtfs_directory, config.backup_directory].some(directory => {
        const resolvedDirectory = realPath(directory);
        return isWithin(resolvedCandidate, resolvedDirectory) || isWithin(resolvedDirectory, resolvedCandidate);
    });
}

function processIsRunning(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        if (error.code === 'ESRCH') return false;
        if (error.code === 'EPERM') return true;
        throw error;
    }
}

function cleanAbandonedIndexes(cacheRoot, config) {
    let entries;
    try {
        entries = fs.readdirSync(cacheRoot, { withFileTypes: true });
    } catch (error) {
        if (error.code !== 'ENOENT') console.warn(`Failed to inspect GTFS index caches in ${cacheRoot}: ${error.message}`);
        return;
    }

    for (const entry of entries) {
        const match = /^gtfs-index-([1-9]\d*)-[A-Za-z0-9]{6}$/.exec(entry.name);
        if (!match || !entry.isDirectory()) continue;
        const directory = path.join(cacheRoot, entry.name);
        try {
            const pid = Number(match[1]);
            if (!Number.isSafeInteger(pid) || pid > 2147483647 || isProtected(directory, config) || processIsRunning(pid)) continue;
            const files = fs.readdirSync(directory, { withFileTypes: true });
            if (files.some(file => !INDEX_FILES.has(file.name) || !file.isFile())) {
                console.warn(`Skipping GTFS index cache with unexpected contents: ${directory}`);
                continue;
            }
            for (const file of files) fs.unlinkSync(path.join(directory, file.name));
            fs.rmdirSync(directory);
            console.log(`Removed abandoned GTFS index cache: ${directory}`);
        } catch (error) {
            console.warn(`Failed to clean GTFS index cache ${directory}: ${error.message}`);
        }
    }
}

function cleanAbandonedDownloads(config) {
    const downloadDir = path.join(config.temp_directory, 'downloads');
    let entries;
    try {
        if (fs.lstatSync(downloadDir).isSymbolicLink()) {
            console.warn(`Skipping symlinked GTFS downloads directory: ${downloadDir}`);
            return;
        }
        entries = fs.readdirSync(downloadDir, { withFileTypes: true });
    } catch (error) {
        if (error.code !== 'ENOENT') console.warn(`Failed to inspect partial downloads in ${downloadDir}: ${error.message}`);
        return;
    }

    for (const entry of entries) {
        const match = /^GTFS_Realtime\.zip\.([1-9]\d*)\.part$/.exec(entry.name);
        if (!match || !entry.isFile()) continue;
        const filePath = path.join(downloadDir, entry.name);
        try {
            const pid = Number(match[1]);
            if (!Number.isSafeInteger(pid) || pid > 2147483647 || isProtected(filePath, config) || processIsRunning(pid)) continue;
            fs.unlinkSync(filePath);
            console.log(`Removed abandoned GTFS download: ${filePath}`);
        } catch (error) {
            console.warn(`Failed to clean GTFS download ${filePath}: ${error.message}`);
        }
    }
}

function cleanAbandonedUpdates(config) {
    let entries;
    try {
        entries = fs.readdirSync(config.temp_directory, { withFileTypes: true });
    } catch (error) {
        if (error.code !== 'ENOENT') console.warn(`Failed to inspect GTFS update directories: ${error.message}`);
        return;
    }
    for (const entry of entries) {
        const match = /^update-([1-9]\d*)-[A-Za-z0-9]{6}$/.exec(entry.name);
        if (!match || !entry.isDirectory()) continue;
        const directory = path.join(config.temp_directory, entry.name);
        try {
            const pid = Number(match[1]);
            if (!Number.isSafeInteger(pid) || pid > 2147483647 || isProtected(directory, config) || processIsRunning(pid)) continue;
            const contents = fs.readdirSync(directory, { withFileTypes: true });
            if (contents.some(item => !item.isDirectory() || !['downloads', 'extracted'].includes(item.name))) {
                console.warn(`Skipping GTFS update directory with unexpected contents: ${directory}`);
                continue;
            }
            const files = [];
            let unexpected = false;
            for (const subdir of contents) {
                const childDir = path.join(directory, subdir.name);
                for (const file of fs.readdirSync(childDir, { withFileTypes: true })) {
                    const allowed = subdir.name === 'extracted'
                        ? GTFS_FILES.includes(file.name)
                        : file.name === 'GTFS_Realtime.zip' || file.name === `GTFS_Realtime.zip.${pid}.part`;
                    if (!file.isFile() || !allowed) unexpected = true;
                    files.push(path.join(childDir, file.name));
                }
            }
            if (unexpected) {
                console.warn(`Skipping GTFS update directory with unexpected contents: ${directory}`);
                continue;
            }
            for (const file of files) fs.unlinkSync(file);
            for (const subdir of contents) fs.rmdirSync(path.join(directory, subdir.name));
            fs.rmdirSync(directory);
            console.log(`Removed abandoned GTFS update directory: ${directory}`);
        } catch (error) {
            console.warn(`Failed to clean GTFS update directory ${directory}: ${error.message}`);
        }
    }
}

function feedSizes(gtfsDirectory) {
    let total = 0;
    let stopTimes = 0;
    for (const name of GTFS_FILES) {
        const filePath = path.join(gtfsDirectory, name);
        try {
            const size = fs.statSync(filePath).size;
            total += size;
            if (name === 'stop_times.txt') stopTimes = size;
        } catch (error) {
            if (error.code !== 'ENOENT') console.warn(`Failed to inspect GTFS file ${filePath}: ${error.message}`);
        }
    }
    return { total, stopTimes };
}

function existingParent(directory) {
    let current = path.resolve(directory);
    for (;;) {
        try {
            fs.statSync(current);
            return current;
        } catch (error) {
            if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
            const parent = path.dirname(current);
            if (parent === current) throw new Error(`No existing parent for ${directory}`);
            current = parent;
        }
    }
}

async function checkSpace(config, operation, cacheRoot = INDEX_CACHE_ROOT) {
    const sizes = feedSizes(config.gtfs_directory);
    const locations = [{ directory: cacheRoot, bytes: sizes.stopTimes * 6 }];
    if (operation === 'update') {
        locations.push(
            { directory: config.temp_directory, bytes: sizes.total * 2 },
            { directory: config.backup_directory, bytes: sizes.total },
            { directory: config.gtfs_directory, bytes: sizes.total }
        );
    }

    const volumes = new Map();
    for (const location of locations) {
        try {
            const disk = await checkDiskSpace(existingParent(location.directory));
            const volume = volumes.get(disk.diskPath) || { free: disk.free, size: disk.size, estimated: 0 };
            volume.free = Math.min(volume.free, disk.free);
            volume.estimated += location.bytes;
            volumes.set(disk.diskPath, volume);
        } catch (error) {
            console.warn(`Failed to check disk space for ${location.directory}: ${error.message}`);
        }
    }

    for (const [diskPath, volume] of volumes) {
        const available = (volume.free / GIB).toFixed(2);
        const estimate = sizes.stopTimes
            ? `${(volume.estimated / GIB).toFixed(2)} GiB`
            : 'unavailable (no local stop_times.txt)';
        const work = operation === 'startup' ? 'startup if the index is rebuilt' : operation;
        console.log(`GTFS disk space [${diskPath}]: ${available} GiB available; estimated additional ${work} space: ${estimate}`);
        if (volume.estimated > volume.free || (volume.size > 0 && volume.free / volume.size < 0.1)) {
            console.warn(`Low disk space [${diskPath}]: ${available} GiB available; estimated additional ${work} space: ${estimate}. The estimate is approximate.`);
        }
    }
    if (!sizes.stopTimes) {
        console.warn(`Cannot estimate GTFS ${operation} disk requirements: no local stop_times.txt size is available`);
    }
}

async function prepareStorage(config, operation, cacheRoot = INDEX_CACHE_ROOT) {
    cleanAbandonedIndexes(cacheRoot, config);
    cleanAbandonedDownloads(config);
    cleanAbandonedUpdates(config);
    await checkSpace(config, operation, cacheRoot);
}

module.exports = { INDEX_CACHE_ROOT, prepareStorage, checkSpace };
