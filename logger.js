const fs = require('fs');
const path = require('path');
const util = require('util');
const { createStream } = require('rotating-file-stream');
const { setImmediate } = require('timers');

const LOG_SIZE = 10 * 1024 * 1024;
const LOG_BACKUPS = 3;

let logStream = null;
let originalConsole = null;
let logSize = 0;
let pendingFlush = null;

function formatLogLine(method, args) {
    const formattedMessage = util.format(...args);
    const legacyPrefix = formattedMessage.match(/^.*?: -([IWE])- /);
    const legacyLevels = { I: 'INFO', W: 'WARN', E: 'ERROR' };
    const level = legacyPrefix
        ? legacyLevels[legacyPrefix[1]]
        : method === 'log' || method === 'info'
            ? 'INFO'
            : method.toUpperCase();
    const message = legacyPrefix
        ? formattedMessage.slice(legacyPrefix[0].length)
        : formattedMessage;

    return `${new Date().toISOString()} ${level} ${message.replace(/\r?\n/g, '\n  ')}`;
}

function enableFileLogging(logDirectory = path.join(__dirname, 'logs')) {
    if (logStream) return;
    if (pendingFlush) throw new Error('Cannot enable file logging while a flush is in progress');

    fs.mkdirSync(logDirectory, { recursive: true });
    const logPath = path.join(logDirectory, 'logs.txt');
    try {
        logSize = fs.statSync(logPath).size;
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        logSize = 0;
    }
    if (logSize >= LOG_SIZE) logSize = 0;
    logStream = createStream('logs.txt', { path: logDirectory, size: '10M', rotate: LOG_BACKUPS });
    originalConsole = {};
    const output = originalConsole;

    for (const method of ['log', 'info', 'warn', 'error']) {
        originalConsole[method] = console[method].bind(console);
        console[method] = (...args) => {
            const line = formatLogLine(method, args);
            const level = line.slice(line.indexOf(' ') + 1).split(' ', 1)[0].toLowerCase();
            output[level](line);
            const buffer = Buffer.from(`${line}\n`);
            for (let offset = 0; offset < buffer.length;) {
                const length = Math.min(LOG_SIZE - logSize, buffer.length - offset);
                logStream.write(buffer.subarray(offset, offset + length));
                offset += length;
                logSize = (logSize + length) % LOG_SIZE;
            }
        };
    }

    logStream.on('error', error => {
        const line = `${new Date().toISOString()} ERROR Failed to write application log: ${error.message}`;
        output.error(line);
    });
    logStream.on('warning', error => output.warn(`Log rotation warning: ${error.message}`));

    console.info(`File logging enabled: ${logPath}`);
}

function flushFileLogging(callback) {
    if (!logStream) {
        if (pendingFlush) pendingFlush.push(callback);
        else callback();
        return;
    }

    const stream = logStream;
    logStream = null;
    pendingFlush = [callback];
    if (originalConsole) {
        for (const method of ['log', 'info', 'warn', 'error']) {
            console[method] = originalConsole[method];
        }
        originalConsole = null;
    }
    stream.end(() => {
        setImmediate(() => {
            const callbacks = pendingFlush;
            pendingFlush = null;
            callbacks.forEach(done => done());
        });
    });
}

module.exports = {
    enableFileLogging,
    flushFileLogging
};
