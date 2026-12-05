const fs = require('fs');
const os = require('os');
const path = require('path');

function createIndexRoot() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'nta-test-index-'));
}

function cleanupIndexRoot(gtfsData, root) {
    gtfsData.closeStopTimesIndex();
    fs.rmSync(root, { recursive: true, force: true });
}

module.exports = { createIndexRoot, cleanupIndexRoot };
