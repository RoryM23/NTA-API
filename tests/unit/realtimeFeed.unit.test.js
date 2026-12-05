const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRealtimeFeed } = require('../../realtimeFeed');

describe('Realtime feed request coordination', () => {
    let directory;
    let statePath;
    let clock;
    let request;
    let warning;
    let errorLog;

    function response(status, data = { entity: [] }, retryAfter = null) {
        return {
            ok: status >= 200 && status < 300,
            status,
            headers: { get: () => retryAfter },
            json: async () => data
        };
    }

    function makeFeed() {
        return createRealtimeFeed({
            url: 'https://example.test/feed',
            apiKey: 'test-key',
            statePath,
            request,
            now: () => clock
        });
    }

    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-realtime-test-'));
        statePath = path.join(directory, 'cooldown.json');
        clock = Date.parse('2026-12-05T12:00:00Z');
        request = jest.fn().mockResolvedValue(response(200));
        warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
        errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        warning.mockRestore();
        errorLog.mockRestore();
        fs.rmSync(directory, { recursive: true, force: true });
    });

    test('coalesces concurrent requests and spaces successful refreshes at least 65 seconds apart', async () => {
        let resolve;
        request.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
        const feed = makeFeed();
        const first = feed.getFeed();
        const second = feed.getFeed();
        expect(request).toHaveBeenCalledTimes(1);
        resolve(response(200, { entity: [{ id: 'one' }] }));
        const [one, two] = await Promise.all([first, second]);
        expect(one.data).toEqual(two.data);
        expect(one.stale).toBe(false);
        clock += 64999;
        expect((await feed.getFeed()).data.entity[0].id).toBe('one');
        expect(request).toHaveBeenCalledTimes(1);
        clock++;
        await feed.getFeed();
        expect(request).toHaveBeenCalledTimes(2);
    });

    test('persists cooldown across restart, including after a failed request', async () => {
        request.mockRejectedValueOnce(new Error('network error'));
        await expect(makeFeed().getFeed()).rejects.toMatchObject({ status: 503, retryAfter: 65 });
        clock += 1000;
        const restarted = makeFeed();
        await expect(restarted.getFeed()).rejects.toMatchObject({ status: 503, retryAfter: 64 });
        expect(request).toHaveBeenCalledTimes(1);
        clock += 64000;
        await expect(restarted.getFeed()).resolves.toMatchObject({ stale: false });
        expect(request).toHaveBeenCalledTimes(2);
    });

    test('coalesces failures and does not retry on subsequent client requests during cooldown', async () => {
        let reject;
        request.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
        const feed = makeFeed();
        const first = feed.getFeed();
        const second = feed.getFeed();
        reject(new Error('network error'));
        const outcomes = await Promise.allSettled([first, second]);
        expect(outcomes.map(result => result.status)).toEqual(['rejected', 'rejected']);
        await expect(feed.getFeed()).rejects.toMatchObject({ status: 503, retryAfter: 65 });
        expect(request).toHaveBeenCalledTimes(1);
    });

    test('starts the minimum interval before the request even when its response is slow', async () => {
        request.mockImplementationOnce(async () => {
            clock += 30000;
            return response(200);
        });
        const feed = makeFeed();
        await expect(feed.getFeed()).resolves.toMatchObject({ ageSeconds: 0 });
        clock += 34999;
        await feed.getFeed();
        expect(request).toHaveBeenCalledTimes(1);
        clock++;
        await feed.getFeed();
        expect(request).toHaveBeenCalledTimes(2);
    });

    test.each([
        ['seconds', '180', 180],
        ['HTTP date', 'Sat, 05 Dec 2026 12:03:00 GMT', 180],
        ['invalid header', 'invalid', 65]
    ])('honours Retry-After expressed as %s and persists it', async (_label, header, seconds) => {
        request.mockResolvedValueOnce(response(429, null, header));
        await expect(makeFeed().getFeed()).rejects.toMatchObject({ status: 503, retryAfter: seconds });
        clock += 1000;
        await expect(makeFeed().getFeed()).rejects.toMatchObject({ status: 503, retryAfter: seconds - 1 });
        expect(request).toHaveBeenCalledTimes(1);
        expect(warning).toHaveBeenCalledWith(expect.stringContaining('HTTP 429'));
    });

    test('serves explicitly stale data on failure for at most five minutes', async () => {
        const feed = makeFeed();
        await feed.getFeed();
        request.mockResolvedValueOnce(response(429, null, '400'));
        clock += 65000;
        await expect(feed.getFeed()).resolves.toMatchObject({ stale: true, ageSeconds: 65 });
        clock += 235000;
        await expect(feed.getFeed()).resolves.toMatchObject({ stale: true, ageSeconds: 300 });
        clock++;
        await expect(feed.getFeed()).rejects.toMatchObject({ status: 503 });
        expect(request).toHaveBeenCalledTimes(2);
    });

    test('does not replace cached data with an invalid response and recovers on refresh', async () => {
        const feed = makeFeed();
        await feed.getFeed();
        clock += 65000;
        request.mockResolvedValueOnce(response(200, {}));
        await expect(feed.getFeed()).resolves.toMatchObject({ stale: true, ageSeconds: 65 });
        clock += 65000;
        await expect(feed.getFeed()).resolves.toMatchObject({ stale: false, ageSeconds: 0 });
        expect(warning).toHaveBeenCalledWith(expect.stringContaining('invalid GTFS-RT payload'));
    });

    test('fails closed without an upstream call if persisted cooldown state is invalid', async () => {
        fs.writeFileSync(statePath, 'invalid');
        await expect(makeFeed().getFeed()).rejects.toMatchObject({ status: 503 });
        expect(request).not.toHaveBeenCalled();
    });

    test('does not make an upstream call if the cooldown cannot be saved', async () => {
        const rename = jest.spyOn(fs, 'renameSync').mockImplementation(() => {
            throw new Error('disk write failed');
        });
        try {
            await expect(makeFeed().getFeed()).rejects.toMatchObject({
                status: 503, message: expect.stringContaining('disk write failed')
            });
            expect(request).not.toHaveBeenCalled();
            expect(warning).toHaveBeenCalledWith(expect.stringContaining('disk write failed'));
        } finally {
            rename.mockRestore();
        }
    });

    test('keeps an extended 429 cooldown in memory if saving it fails', async () => {
        const feed = makeFeed();
        await feed.getFeed();
        request.mockResolvedValueOnce(response(429, null, '400'));
        clock += 65000;
        const rename = fs.renameSync;
        const spy = jest.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
            const state = JSON.parse(fs.readFileSync(source, 'utf8'));
            if (state.nextAllowedAt === clock + 400000) throw new Error('disk write failed');
            return rename(source, target);
        });
        try {
            await expect(feed.getFeed()).resolves.toMatchObject({ stale: true });
            clock += 66000;
            await expect(feed.getFeed()).resolves.toMatchObject({ stale: true });
            expect(request).toHaveBeenCalledTimes(2);
            expect(warning).toHaveBeenCalledWith(expect.stringContaining('disk write failed'));
        } finally {
            spy.mockRestore();
        }
    });
});
