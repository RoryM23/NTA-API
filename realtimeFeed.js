const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const fetch = require('node-fetch');

const MIN_INTERVAL_MS = 65000;
const MAX_AGE_MS = 5 * 60 * 1000;

function retryAfterTime(value, now) {
    if (!value) return null;
    const text = value.trim();
    if (/^\d+$/.test(text)) {
        const delay = Number(text) * 1000;
        if (!Number.isSafeInteger(delay) || !Number.isSafeInteger(now + delay)) return Number.MAX_SAFE_INTEGER;
        return now + delay;
    }
    const timestamp = Date.parse(text);
    return Number.isFinite(timestamp) ? timestamp : null;
}

function createRealtimeFeed({ url, apiKey, statePath, request = fetch, now = Date.now }) {
    let nextAllowedAt;
    let cache = null;
    let inFlight = null;
    let refreshFailed = false;
    let lastFailure = null;

    function loadCooldown() {
        if (nextAllowedAt !== undefined) return;
        try {
            const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
            if (!state || !Number.isSafeInteger(state.nextAllowedAt) || state.nextAllowedAt < 0) {
                throw new Error('Invalid realtime cooldown state');
            }
            nextAllowedAt = state.nextAllowedAt;
        } catch (error) {
            if (error.code === 'ENOENT') {
                nextAllowedAt = 0;
                return;
            }
            throw new Error(`Cannot read realtime cooldown state: ${error.message}`);
        }
    }

    function saveCooldown(timestamp) {
        fs.mkdirSync(path.dirname(statePath), { recursive: true });
        const temporary = `${statePath}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
        try {
            const descriptor = fs.openSync(temporary, 'wx');
            try {
                fs.writeFileSync(descriptor, JSON.stringify({ nextAllowedAt: timestamp }));
                fs.fsyncSync(descriptor);
            } finally {
                fs.closeSync(descriptor);
            }
            fs.renameSync(temporary, statePath);
        } finally {
            try {
                fs.unlinkSync(temporary);
            } catch (error) {
                if (error.code !== 'ENOENT') console.warn(`Failed to remove realtime cooldown temporary file: ${error.message}`);
            }
        }
        nextAllowedAt = timestamp;
    }

    function unavailable(message) {
        const error = new Error(message);
        error.status = 503;
        if (nextAllowedAt !== undefined && nextAllowedAt > now()) {
            error.retryAfter = Math.max(1, Math.ceil((nextAllowedAt - now()) / 1000));
        }
        return error;
    }

    function cachedResult() {
        if (!cache) return null;
        const ageMs = Math.max(0, now() - cache.fetchedAt);
        if (ageMs > MAX_AGE_MS) {
            cache = null;
            return null;
        }
        return {
            data: cache.data,
            fetchedAt: cache.fetchedAt,
            ageSeconds: Math.floor(ageMs / 1000),
            stale: refreshFailed || ageMs >= MIN_INTERVAL_MS
        };
    }

    async function refresh() {
        saveCooldown(now() + MIN_INTERVAL_MS);
        const response = await request(url, {
            method: 'GET',
            headers: { 'x-api-key': apiKey },
            timeout: 30000
        });
        if (response.status === 429) {
            const retryAt = retryAfterTime(response.headers.get('retry-after'), now());
            if (retryAt && retryAt > nextAllowedAt) {
                nextAllowedAt = retryAt;
                try {
                    saveCooldown(retryAt);
                } catch (error) {
                    throw new Error(`National Transport API returned HTTP 429; failed to persist Retry-After: ${error.message}`);
                }
            }
        }
        if (!response.ok) throw new Error(`National Transport API returned HTTP ${response.status}`);
        const data = await response.json();
        if (!data || !Array.isArray(data.entity)) {
            throw new Error('National Transport API returned an invalid GTFS-RT payload');
        }
        cache = { data, fetchedAt: now() };
        refreshFailed = false;
        lastFailure = null;
    }

    async function getFeed() {
        try {
            loadCooldown();
        } catch (error) {
            console.error(error.message);
            throw unavailable(error.message);
        }
        if (inFlight) {
            await inFlight;
        } else if (now() >= nextAllowedAt) {
            inFlight = refresh().catch(error => {
                refreshFailed = true;
                lastFailure = error.message;
                console.warn(`Realtime feed refresh failed: ${error.message}`);
            }).finally(() => { inFlight = null; });
            await inFlight;
        }
        const result = cachedResult();
        if (result) return result;
        throw unavailable(`No usable realtime feed is available${lastFailure ? `: ${lastFailure}` : ''}`);
    }

    return { getFeed };
}

module.exports = { createRealtimeFeed };
