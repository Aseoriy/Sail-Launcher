'use strict';

// One aria2 process for every Windows download, driven over JSON-RPC on the loopback
// interface. Compared with one aria2 process per file this gives:
// - a real global speed limit (max-overall-download-limit covers every transfer),
// - exact byte counts from tellStatus instead of parsing console text,
// - pause and cancel without killing processes (the partial file and its .aria2 control
//   file stay on disk, so the next attempt continues with --continue).
//
// A few aria2 options exist only globally (disable-ipv6, async-dns-server). Downloads that
// need them get their own small daemon ("lane"), so they never change the options of
// unrelated transfers. The speed limit is applied to every lane.

const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');

// aria2 1.37.0 for 64-bit Windows, as published on github.com/aria2/aria2. The zip hash
// matches the hash Scoop publishes for the same file; the exe is the one inside that zip.
const ARIA2_ZIP_SHA256 = '67d015301eef0b612191212d564c5bb0a14b5b9c4796b76454276a4d28d9b288';
const ARIA2_EXE_SHA256 = 'be2099c214f63a3cb4954b09a0becd6e2e34660b886d4c898d260febfe9d70c2';

const DEFAULT_POLL_MS = 1000;
const START_TIMEOUT_MS = 15000;
const RPC_TIMEOUT_MS = 10000;

// aria2 exit/error codes Sail explains to the user. Others keep their number.
function aria2ErrorMessage(code) {
    if (code === 22) return 'The file host returned an error (HTTP 4xx/5xx). The link is usually rate-limited, expired, or behind a captcha — try another host or "Open game page".';
    if (code === 3) return 'The file no longer exists on the host (404). Try another host or "Open game page".';
    if (code === 8) return 'The host dropped the connection and the link can\'t be resumed. Retrying with a fresh link…';
    if (code === 9) return 'Not enough disk space to finish the download.';
    return 'aria2 exit ' + code;
}

// Same unit style aria2 prints in its console summary ("512MiB", "1.2GiB"), which the
// renderer and DownloadSizeLogic already understand.
function formatAria2Bytes(value) {
    let bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes < 0) bytes = 0;
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let unit = 0;
    while (bytes >= 1024 && unit < units.length - 1) { bytes /= 1024; unit++; }
    const text = unit === 0 || bytes >= 10 ? String(Math.round(bytes)) : bytes.toFixed(1).replace(/\.0$/, '');
    return text + units[unit];
}

function formatEta(remainingBytes, bytesPerSecond) {
    const remaining = Number(remainingBytes), speed = Number(bytesPerSecond);
    if (!(remaining > 0) || !(speed > 0)) return '';
    let seconds = Math.ceil(remaining / speed);
    if (!Number.isFinite(seconds) || seconds > 99 * 86400) return '';
    const hours = Math.floor(seconds / 3600); seconds -= hours * 3600;
    const minutes = Math.floor(seconds / 60); seconds -= minutes * 60;
    return (hours ? hours + 'h' : '') + (hours || minutes ? minutes + 'm' : '') + seconds + 's';
}

// Settings store the limit in KiB/s; 0 or anything invalid means unlimited.
function speedLimitOption(kibPerSecond) {
    const value = Math.round(Number(kibPerSecond));
    return Number.isFinite(value) && value > 0 ? value + 'K' : '0';
}

function laneKey(file) {
    const dnsServers = Array.isArray(file && file.dnsServers)
        ? file.dnsServers.map(String).filter(server => net.isIP(server)).slice(0, 4)
        : [];
    return JSON.stringify({ ipv4Only: !!(file && file.disableIpv6 === true), dnsServers });
}

function laneGlobalArgs(key) {
    const lane = JSON.parse(key);
    const args = [];
    if (lane.ipv4Only) args.push('--disable-ipv6=true');
    if (lane.dnsServers.length) args.push('--async-dns=true', '--async-dns-server=' + lane.dnsServers.join(','));
    return args;
}

const isTorrent = file => file.kind === 'magnet' || file.kind === 'torrent';

// Per-download options. `target` is { dir, out } already worked out by the caller.
function downloadOptions(file, target, userAgent) {
    const connections = Math.max(1, Math.min(16, Number(file.maxConn) || 16));
    const options = {
        dir: target.dir,
        'allow-overwrite': 'true',
        'auto-file-renaming': 'false',
        continue: 'true',
        // Mark NTFS files sparse before parallel segments write at high offsets.
        'file-allocation': 'trunc',
        'max-connection-per-server': String(connections),
        split: String(connections),
        'min-split-size': '1M',
        'check-certificate': 'true',
        'max-tries': '3',
        'retry-wait': '3',
        'connect-timeout': '30',
        timeout: '60',
        'user-agent': userAgent
    };
    if (target.out) options.out = target.out;
    if (isTorrent(file)) Object.assign(options, { 'seed-time': '0', 'bt-stop-timeout': '180', 'bt-max-peers': String(file.maxPeers || 80) });
    const headers = Array.isArray(file.headers) ? file.headers.filter(Boolean).map(String)
        : file.headers && file.headers.Cookie ? ['Cookie: ' + file.headers.Cookie] : [];
    if (headers.length) options.header = headers;
    return options;
}

function freeLoopbackPort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
}

class Aria2Daemon {
    constructor(options = {}) {
        this.binPath = options.binPath;
        // [executable, ...leadingArgs]; tests run the Windows build under Wine this way.
        this.command = options.command || null;
        this.spawn = options.spawn || spawn;
        this.watchPid = options.watchPid === undefined ? process.pid : options.watchPid;
        this.extraArgs = options.extraArgs || [];
        this.speedLimit = speedLimitOption(options.speedLimit);
        this.proc = null;
        this.port = 0;
        this.secret = '';
        this.starting = null;
        this.diagnostic = '';
        this.requestId = 0;
    }

    get running() { return !!this.proc && this.proc.exitCode === null && !this.proc.killed; }

    async ensureStarted() {
        if (this.running && this.port) return this;
        if (!this.starting) {
            this.starting = this.start().finally(() => { this.starting = null; });
        }
        return this.starting;
    }

    async start() {
        let lastError = null;
        // The port is chosen before aria2 binds it; another program could take it in between.
        for (let attempt = 0; attempt < 3; attempt++) {
            const port = await freeLoopbackPort();
            const secret = crypto.randomBytes(24).toString('hex');
            const args = [
                '--enable-rpc=true', '--rpc-listen-all=false', '--rpc-listen-port=' + port,
                '--rpc-secret=' + secret, '--rpc-max-request-size=4M',
                // Sail's own queue decides how many downloads run; aria2 never queues them.
                '--max-concurrent-downloads=64',
                '--max-overall-download-limit=' + this.speedLimit,
                // Progress is saved every second, so a crash or power loss can still resume.
                '--auto-save-interval=1',
                '--console-log-level=warn', '--summary-interval=0', '--show-console-readout=false',
                ...this.extraArgs
            ];
            if (this.watchPid) args.push('--stop-with-process=' + this.watchPid);
            const [executable, ...leading] = this.command || [this.binPath];
            const proc = this.spawn(executable, [...leading, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
            const keepDiagnostic = chunk => { this.diagnostic = (this.diagnostic + chunk.toString()).slice(-4096); };
            if (proc.stdout) proc.stdout.on('data', keepDiagnostic);
            if (proc.stderr) proc.stderr.on('data', keepDiagnostic);
            proc.on('error', error => { lastError = error; });
            proc.on('exit', () => { if (this.proc === proc) { this.proc = null; this.port = 0; } });
            this.proc = proc; this.port = port; this.secret = secret;
            try {
                await this.waitUntilReady(proc);
                return this;
            } catch (error) {
                lastError = error;
                try { proc.kill(); } catch (_) {}
                if (this.proc === proc) { this.proc = null; this.port = 0; }
            }
        }
        throw new Error('The download engine could not start' + (lastError ? ': ' + lastError.message : '.'));
    }

    async waitUntilReady(proc) {
        const deadline = Date.now() + START_TIMEOUT_MS;
        while (Date.now() < deadline) {
            if (proc.exitCode !== null) throw new Error('aria2 exited with code ' + proc.exitCode);
            try { await this.call('getVersion', [], 1500); return; } catch (_) {}
            await new Promise(resolve => setTimeout(resolve, 150));
        }
        throw new Error('aria2 did not answer in time');
    }

    call(method, params = [], timeoutMs = RPC_TIMEOUT_MS) {
        const port = this.port;
        if (!port) return Promise.reject(new Error('The download engine is not running.'));
        const body = JSON.stringify({
            jsonrpc: '2.0', id: String(++this.requestId), method: 'aria2.' + method, params: ['token:' + this.secret, ...params]
        });
        return new Promise((resolve, reject) => {
            const req = http.request({
                host: '127.0.0.1', port, path: '/jsonrpc', method: 'POST', timeout: timeoutMs,
                headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
            }, res => {
                const chunks = [];
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => {
                    let payload = null;
                    try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) {}
                    if (payload && payload.error) {
                        const error = new Error(String(payload.error.message || 'aria2 RPC error'));
                        error.rpcCode = payload.error.code;
                        return reject(error);
                    }
                    if (!payload || !('result' in payload)) return reject(new Error('aria2 sent an unreadable answer (HTTP ' + res.statusCode + ').'));
                    resolve(payload.result);
                });
            });
            req.on('timeout', () => req.destroy(new Error('aria2 did not answer in time.')));
            req.on('error', reject);
            req.end(body);
        });
    }

    async addUri(uris, options) { await this.ensureStarted(); return this.call('addUri', [uris, options]); }
    async addTorrent(data, options) { await this.ensureStarted(); return this.call('addTorrent', [data, [], options]); }
    tellStatus(gid) {
        return this.call('tellStatus', [gid, ['gid', 'status', 'totalLength', 'completedLength', 'downloadSpeed', 'errorCode', 'errorMessage', 'followedBy', 'numSeeders', 'connections']]);
    }
    // Stops a transfer and forgets it. Files and the .aria2 control file stay on disk.
    async remove(gid) {
        try { await this.call('forceRemove', [gid]); } catch (_) {}
        try { await this.call('removeDownloadResult', [gid]); } catch (_) {}
    }
    async setSpeedLimit(kibPerSecond) {
        this.speedLimit = speedLimitOption(kibPerSecond);
        if (!this.running) return;
        await this.call('changeGlobalOption', [{ 'max-overall-download-limit': this.speedLimit }]);
    }
    async pauseAll() { if (this.running) await this.call('forcePauseAll'); }
    async unpauseAll() { if (this.running) await this.call('unpauseAll'); }

    async shutdown() {
        const proc = this.proc;
        if (!proc) return;
        try { await this.call('forceShutdown', [], 2000); } catch (_) {}
        await new Promise(resolve => {
            if (proc.exitCode !== null) return resolve();
            const timer = setTimeout(() => { try { proc.kill(); } catch (_) {} resolve(); }, 3000);
            proc.once('exit', () => { clearTimeout(timer); resolve(); });
        });
        if (this.proc === proc) { this.proc = null; this.port = 0; }
    }
}

// All daemons Sail runs: one default lane, plus one per set of global-only options.
class Aria2DaemonPool {
    constructor(options = {}) {
        this.options = options;
        this.lanes = new Map();
        this.speedLimit = options.speedLimit || 0;
        // Held while a game is running: every transfer pauses in place and resumes afterwards.
        this.held = !!options.held;
    }
    lane(file) {
        const key = laneKey(file);
        let daemon = this.lanes.get(key);
        if (!daemon) {
            daemon = new Aria2Daemon({ ...this.options, speedLimit: this.speedLimit, extraArgs: [...(this.options.extraArgs || []), ...laneGlobalArgs(key)] });
            this.lanes.set(key, daemon);
        }
        return daemon;
    }
    async setSpeedLimit(kibPerSecond) {
        this.speedLimit = kibPerSecond;
        await Promise.all([...this.lanes.values()].map(daemon => daemon.setSpeedLimit(kibPerSecond).catch(() => {})));
    }
    async setHeld(held) {
        this.held = !!held;
        await Promise.all([...this.lanes.values()].map(daemon => (this.held ? daemon.pauseAll() : daemon.unpauseAll()).catch(() => {})));
    }
    async shutdown() {
        await Promise.all([...this.lanes.values()].map(daemon => daemon.shutdown().catch(() => {})));
        this.lanes.clear();
    }
}

// Runs one file to completion. Same contract the per-process runner had:
// resolves when the file is complete, rejects with 'Cancelled' / 'Paused' when ctl says so,
// and rejects with err.aria2Code for aria2 failures. ctl.proc.kill() stops the transfer.
async function runDownload({ pool, file, target, userAgent, ctl, onProgress, onTotal, pollMs = DEFAULT_POLL_MS }) {
    const daemon = pool.lane(file);
    const uri = String(file.url);
    const settings = downloadOptions(file, target, userAgent);
    let gid = await (file.torrentData ? daemon.addTorrent(file.torrentData, settings) : daemon.addUri([uri], settings));
    // A file that starts while a game is running waits paused, like the rest.
    const holdIfNeeded = async () => { if (pool.held) { try { await daemon.call('forcePause', [gid]); } catch (_) {} } };
    await holdIfNeeded();
    let stopped = false;
    const stop = () => { stopped = true; return daemon.remove(gid); };
    ctl.proc = { kill: () => { stop().catch(() => {}); }, rpc: true };
    if (ctl.cancelled || ctl.paused) await stop();
    const startingLabel = isTorrent(file)
        ? 'Connecting to torrent peers and fetching file metadata…'
        : 'Connecting to the host and preparing the file…';
    try { onProgress({ phase: 'starting', percent: 0, label: startingLabel }); } catch (_) {}
    const startedAt = Date.now();
    let sawTransfer = false, sentSlowLabel = false, failures = 0;
    try {
        for (;;) {
            if (stopped || ctl.cancelled || ctl.paused) {
                if (!stopped) await stop();
                throw new Error(ctl.cancelled ? 'Cancelled' : 'Paused');
            }
            let status;
            try {
                status = await daemon.tellStatus(gid);
                failures = 0;
            } catch (error) {
                if (stopped || ctl.cancelled || ctl.paused) continue;
                // The daemon went away (crash or killed). The retry loop above starts a new one.
                if (++failures >= 3 || !daemon.running) throw Object.assign(new Error('The download engine stopped unexpectedly.'), { engineStopped: true });
                await new Promise(resolve => setTimeout(resolve, pollMs));
                continue;
            }
            if (status.status === 'complete') {
                // A magnet or .torrent first downloads metadata, then hands over to the real transfer.
                if (Array.isArray(status.followedBy) && status.followedBy.length) {
                    try { await daemon.call('removeDownloadResult', [gid]); } catch (_) {}
                    gid = status.followedBy[0];
                    await holdIfNeeded();
                    continue;
                }
                try { await daemon.call('removeDownloadResult', [gid]); } catch (_) {}
                return;
            }
            if (status.status === 'error') {
                const code = Number(status.errorCode) || 1;
                const detail = String(status.errorMessage || '').replace(/https?:\/\/\S+/gi, '[url]').slice(0, 500);
                if (detail) console.warn(`[download-resolver] aria2 error ${code}: ${detail}`);
                try { await daemon.call('removeDownloadResult', [gid]); } catch (_) {}
                throw Object.assign(new Error(aria2ErrorMessage(code)), { aria2Code: code });
            }
            if (status.status === 'removed') throw new Error(ctl.paused ? 'Paused' : 'Cancelled');
            // Only a hold pauses inside aria2 (a user's pause removes the transfer). aria2 pauses
            // asynchronously, so a game that closes within a second can release the hold before the
            // pause lands: unpauseAll then finds nothing paused and the file would wait forever.
            if (status.status === 'paused' && !pool.held) {
                try { await daemon.call('unpause', [gid]); } catch (_) {}
            }
            const total = Number(status.totalLength) || 0;
            const done = Number(status.completedLength) || 0;
            const speed = Number(status.downloadSpeed) || 0;
            if (total > 0) {
                if (!sawTransfer && typeof onTotal === 'function') {
                    // The first known size: the caller may pause (returns true) or refuse (throws,
                    // e.g. not enough disk space). A refusal stops the transfer before it grows.
                    let pause;
                    try { pause = onTotal(total, done); }
                    catch (error) { if (!stopped) await stop(); throw error; }
                    if (pause) continue;
                }
                sawTransfer = true;
                try {
                    onProgress({
                        phase: 'downloading', held: status.status === 'paused',
                        downloaded: formatAria2Bytes(done), total: formatAria2Bytes(total),
                        downloadedBytes: done, totalBytes: total, speedBytes: speed,
                        percent: Math.min(100, Math.floor(done * 100 / total)),
                        speed: formatAria2Bytes(speed), eta: formatEta(total - done, speed)
                    });
                } catch (_) {}
            } else if (!sentSlowLabel && Date.now() - startedAt > 8000) {
                sentSlowLabel = true;
                const label = isTorrent(file)
                    ? 'Still fetching torrent metadata — peer availability controls this step…'
                    : 'The link is ready — waiting for the host to send the first bytes…';
                try { onProgress({ phase: 'starting', percent: 0, label }); } catch (_) {}
            }
            await new Promise(resolve => setTimeout(resolve, pollMs));
        }
    } finally {
        if (ctl.proc && ctl.proc.rpc) ctl.proc = null;
    }
}

module.exports = {
    ARIA2_EXE_SHA256,
    ARIA2_ZIP_SHA256,
    Aria2Daemon,
    Aria2DaemonPool,
    aria2ErrorMessage,
    downloadOptions,
    formatAria2Bytes,
    formatEta,
    laneKey,
    runDownload,
    speedLimitOption
};
