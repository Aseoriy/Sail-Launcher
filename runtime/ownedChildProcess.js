'use strict';

const { spawn } = require('node:child_process');

function runOwnedChildProcess(command, args, work, options = {}) {
    const spawnImpl = options.spawn || spawn;
    return new Promise((resolve, reject) => {
        let child;
        try { child = spawnImpl(command, args, Object.assign({ windowsHide: true }, options.spawnOptions || {})); }
        catch (error) { reject(error); return; }
        let errBuf = '';
        let outBuf = '';
        if (child.stderr) child.stderr.on('data', chunk => { errBuf += chunk.toString(); });
        // Opt-in: keep the end of stdout (capped) for commands whose answer is printed last, like
        // the totals line of an archive listing.
        if (options.captureStdout && child.stdout) {
            const limit = Number(options.maxStdoutBytes) || 1024 * 1024;
            child.stdout.on('data', chunk => { outBuf = (outBuf + chunk.toString()).slice(-limit); });
        }
        Promise.resolve(work && work.setStop(() => { try { child.kill(); } catch (_) {} })).catch(() => {});
        child.once('error', reject);
        child.once('close', code => {
            Promise.resolve(work && work.setStop(null)).catch(() => {}).finally(() => {
                if (code === 0) resolve(options.captureStdout ? { code, stderr: errBuf, stdout: outBuf } : { code, stderr: errBuf });
                else reject(Object.assign(new Error(errBuf.trim().split(/\r?\n/)[0] || `Owned process exited with code ${code}.`), { code, stdout: outBuf, stderr: errBuf }));
            });
        });
    });
}

module.exports = { runOwnedChildProcess };
