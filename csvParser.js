const fs = require('fs');
const { StringDecoder } = require('string_decoder');

function forEachCsvRow(filePath, onRow, onChunk) {
    const fileDescriptor = fs.openSync(filePath, 'r');
    const buffer = Buffer.alloc(64 * 1024);
    const decoder = new StringDecoder('utf8');
    let row = [];
    let value = '';
    let inQuotes = false;
    let pendingQuote = false;
    let skipLineFeed = false;
    let firstCharacter = true;

    function processChunk(chunk) {
        for (let index = 0; index < chunk.length; index++) {
            const character = chunk[index];
            if (firstCharacter) {
                firstCharacter = false;
                if (character === '\uFEFF') continue;
            }

            if (skipLineFeed) {
                skipLineFeed = false;
                if (character === '\n') continue;
            }

            if (pendingQuote) {
                pendingQuote = false;
                if (character === '"') {
                    value += '"';
                    continue;
                }
                inQuotes = false;
            }

            if (character === '"') {
                if (inQuotes) {
                    pendingQuote = true;
                } else {
                    inQuotes = true;
                }
            } else if (character === ',' && !inQuotes) {
                row.push(value);
                value = '';
            } else if ((character === '\n' || character === '\r') && !inQuotes) {
                row.push(value);
                value = '';
                if (row.some(field => field.length > 0)) onRow(row);
                row = [];
                if (character === '\r') skipLineFeed = true;
            } else {
                value += character;
            }
        }
    }

    try {
        let bytesRead;
        while ((bytesRead = fs.readSync(fileDescriptor, buffer, 0, buffer.length, null)) > 0) {
            if (onChunk) onChunk(buffer.subarray(0, bytesRead));
            processChunk(decoder.write(buffer.subarray(0, bytesRead)));
        }
        processChunk(decoder.end());

        if (pendingQuote) {
            pendingQuote = false;
            inQuotes = false;
        }
        if (value.length > 0 || row.length > 0) {
            row.push(value);
            if (row.some(field => field.length > 0)) onRow(row);
        }
    } finally {
        fs.closeSync(fileDescriptor);
    }
}

function parseCsvFile(filePath) {
    let headers = null;
    const records = [];

    forEachCsvRow(filePath, fields => {
        if (headers === null) {
            headers = fields.map(header => header.trim());
            return;
        }

        const record = {};
        headers.forEach((header, index) => {
            record[header] = fields[index] === undefined ? '' : fields[index].trim();
        });
        records.push(record);
    });

    return records;
}

module.exports = { forEachCsvRow, parseCsvFile };
