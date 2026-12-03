const fs = require('fs');
const path = require('path');
const util = require('util');

let logStream = null;
let originalConsole = null;

function enableFileLogging(logDirectory = path.join(__dirname, 'logs')) {
    if (logStream) return;

    fs.mkdirSync(logDirectory, { recursive: true });
    logStream = fs.createWriteStream(path.join(logDirectory, 'logs.txt'), { flags: 'a' });
    originalConsole = {};

    for (const method of ['log', 'info', 'warn', 'error']) {
        originalConsole[method] = console[method].bind(console);
        console[method] = (...args) => {
            originalConsole[method](...args);
            logStream.write(`${util.format(...args)}\n`);
        };
    }

    logStream.on('error', error => {
        originalConsole.error(`Failed to write application log: ${error.message}`);
    });
}

function flushFileLogging(callback) {
    if (!logStream) {
        callback();
        return;
    }

    const stream = logStream;
    stream.end(() => {
        logStream = null;
        if (originalConsole) {
            for (const method of ['log', 'info', 'warn', 'error']) {
                console[method] = originalConsole[method];
            }
            originalConsole = null;
        }
        callback();
    });
}

module.exports = {
    enableFileLogging,
    flushFileLogging
};
