const { chromium } = require('playwright-core');
const fetch = require('node-fetch');

const STOP_CODE = '7392';
const SITE_URL = 'https://www.transportforireland.ie/plan-a-journey/live-departures/';
const TIME_TOLERANCE_MINUTES = 1;

function normalizeText(value) {
    return String(value).trim().replace(/\s+/g, ' ').toLowerCase();
}

function parseMinutes(value) {
    const text = normalizeText(value);
    if (text === 'due' || text === 'now') return 0;
    const match = /^(\d+)\s+mins?$/.exec(text);
    return match ? Number(match[1]) : null;
}

function parseClock(value) {
    const match = /^(\d{1,2}):(\d{2})(?:\s+\(scheduled\))?$/i.exec(value.trim());
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
    return Number(match[1]) * 60 + Number(match[2]);
}

function compareDepartures(site, api) {
    if (!Array.isArray(site) || site.length !== 3 ||
        site.some(item => !item || typeof item !== 'object' || Array.isArray(item)) ||
        !Array.isArray(api) || api.length < 3 || api.length > 5 ||
        api.slice(0, 3).some(item => !item || typeof item !== 'object' || Array.isArray(item)) ||
        (api.length >= 4 && typeof api[3] !== 'string') ||
        (api.length === 5 && (!api[4] || typeof api[4] !== 'object' ||
            Array.isArray(api[4]) || typeof api[4].stop_name !== 'string'))) {
        throw new Error('Expected three TFI departures and three API departures');
    }

    const differences = [];
    for (let i = 0; i < 3; i++) {
        const expected = site[i];
        const actual = api[i];
        const prefix = `Departure ${i + 1}`;
        if (typeof expected.route !== 'string' || typeof expected.destination !== 'string' ||
            typeof expected.departure !== 'string' ||
            typeof actual.route_name !== 'string' || typeof actual.stop_headsign !== 'string' ||
            typeof actual.mins_to_departure !== 'string' || typeof actual.departure_time !== 'string' ||
            typeof actual.real_time !== 'boolean') {
            differences.push(`${prefix}: missing route, destination, time or realtime status`);
            continue;
        }

        if (normalizeText(expected.route) !== normalizeText(actual.route_name)) {
            differences.push(`${prefix}: route TFI=${expected.route}, API=${actual.route_name}`);
        }
        if (normalizeText(expected.destination) !== normalizeText(actual.stop_headsign)) {
            differences.push(`${prefix}: destination TFI=${expected.destination}, API=${actual.stop_headsign}`);
        }

        const scheduled = /\(scheduled\)$/i.test(expected.departure.trim());
        if (actual.real_time === scheduled) {
            differences.push(`${prefix}: TFI=${scheduled ? 'scheduled' : 'realtime'}, API=${actual.real_time ? 'realtime' : 'scheduled'}`);
        }

        const expectedMinutes = parseMinutes(expected.departure);
        const actualMinutes = parseMinutes(actual.mins_to_departure);
        const expectedClock = parseClock(expected.departure);
        const actualClock = parseClock(actual.departure_time);
        if (expectedMinutes !== null && actualMinutes !== null) {
            if (Math.abs(expectedMinutes - actualMinutes) > TIME_TOLERANCE_MINUTES) {
                differences.push(`${prefix}: time TFI=${expected.departure}, API=${actual.mins_to_departure}`);
            }
        } else if (expectedClock !== null && actualClock !== null) {
            const difference = Math.abs(expectedClock - actualClock);
            if (Math.min(difference, 1440 - difference) > TIME_TOLERANCE_MINUTES) {
                differences.push(`${prefix}: time TFI=${expected.departure}, API=${actual.departure_time}`);
            }
        } else {
            differences.push(`${prefix}: unrecognized time TFI=${expected.departure}, API=${actual.mins_to_departure}`);
        }
    }
    return differences;
}

async function getSiteDepartures() {
    const executablePath = process.env.TFI_CHROMIUM_PATH;
    const browser = await chromium.launch(executablePath
        ? { executablePath, headless: true }
        : { channel: 'chrome', headless: true });
    try {
        const page = await browser.newPage();
        await page.goto(SITE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
        const rejectCookies = page.getByRole('button', { name: 'Reject All' });
        if (await rejectCookies.isVisible()) await rejectCookies.click();

        const frame = page.frameLocator('iframe[title="Live departures"]');
        await frame.getByRole('combobox', { name: 'Search for location, route or bus stop number' }).fill(STOP_CODE);
        await frame.getByRole('option', { name: /Stop 7392,/ }).click();
        const rows = frame.locator('lts-live-departure-card[role="row"]:visible');
        await rows.nth(2).waitFor({ state: 'visible', timeout: 30000 });

        return await rows.evaluateAll(elements => elements.slice(0, 3).map(row => {
            const cells = row.querySelectorAll('[role="gridcell"]');
            if (cells.length < 4) throw new Error('TFI departure row is missing cells');
            return {
                route: cells[0].innerText.trim(),
                destination: cells[1].innerText.trim(),
                departure: cells[3].innerText.trim()
            };
        }));
    } finally {
        await browser.close();
    }
}

async function main() {
    const port = process.env.PORT || '3000';
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
        throw new Error('PORT must be a valid TCP port');
    }

    const site = await getSiteDepartures();
    const response = await fetch(`http://127.0.0.1:${port}/stops/${STOP_CODE}`, { timeout: 30000 });
    if (response.status !== 200) {
        throw new Error(`Local API returned HTTP ${response.status} for stop ${STOP_CODE}`);
    }
    const api = await response.json();
    const differences = compareDepartures(site, api);
    console.log('TFI:', JSON.stringify(site));
    console.log('API:', JSON.stringify(api.slice(0, 3)));
    if (differences.length > 0) {
        throw new Error(`Live departures differ:\n${differences.join('\n')}`);
    }
    console.log('The next three departures match.');
}

if (require.main === module) {
    main().catch(error => {
        console.error(`Live comparison failed: ${error.message}`);
        process.exitCode = 1;
    });
}

module.exports = { compareDepartures, getSiteDepartures };
