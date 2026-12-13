const { spawnSync } = require('child_process');
const path = require('path');

const linuxTest = process.platform === 'win32' ? test.skip : test;

linuxTest('Linux launcher manages the optional ngrok agent', () => {
    const result = spawnSync('bash', [path.join(__dirname, 'run-sh.integration.sh')], {
        encoding: 'utf8',
        timeout: 20000
    });

    expect(result.error).toBeUndefined();
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
    expect(result.stdout).toContain('run.sh integration tests passed');
});
