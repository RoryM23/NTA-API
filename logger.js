const fs = require('fs');
const path = require('path');
const util = require('util');

let logStream = null;
let originalConsole = null;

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

    fs.mkdirSync(logDirectory, { recursive: true });
    const logPath = path.join(logDirectory, 'logs.txt');
    logStream = fs.createWriteStream(logPath, { flags: 'a' });
    originalConsole = {};

    for (const method of ['log', 'info', 'warn', 'error']) {
        originalConsole[method] = console[method].bind(console);
        console[method] = (...args) => {
            const line = formatLogLine(method, args);
            const level = line.slice(line.indexOf(' ') + 1).split(' ', 1)[0].toLowerCase();
            originalConsole[level](line);
            logStream.write(`${line}\n`);
        };
    }

    logStream.on('error', error => {
        const line = `${new Date().toISOString()} ERROR Failed to write application log: ${error.message}`;
        originalConsole.error(line);
    });

    console.info(`File logging enabled: ${logPath}`);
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
