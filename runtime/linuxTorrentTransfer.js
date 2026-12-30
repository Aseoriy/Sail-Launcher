'use strict';
// Torrents on Linux: the aria2 that comes with Sail downloads a magnet link or .torrent file straight from the people
// sharing it, the same way the Windows app does. No debrid service is needed.
const fs = require('node:fs'), path = require('node:path');
const { runDownload } = require('./aria2Rpc');
const { downloadUrl, responseFor, BROWSER_UA } = require('./linuxDownloadTransfer');
const TORRENT_LIMIT = 16 * 1024 ** 2, SPARE = 128 * 1024 ** 2;
// aria2 stops looking for people at 80% of this and also counts those who never answer, so it has to be generous.
const MAX_PEERS = 200;
const FOLDER = /^torrent-\d{1,4}$/;

function enginePath({ packaged, resourcesPath }) {
    return packaged ? path.join(resourcesPath, 'native', 'aria2c') : path.join(__dirname, '../native/linux/x64/aria2c');
}
// The engine reads no settings of the user's own aria2, and needs to be told where this system keeps its certificates.
function engineArgs({ cacheDirectory, fsImpl = fs }) {
    const certificates = ['/etc/ssl/certs/ca-certificates.crt', '/etc/pki/tls/certs/ca-bundle.crt', '/etc/ssl/ca-bundle.pem', '/etc/ssl/cert.pem'].find(file => fsImpl.existsSync(file));
    return ['--no-conf=true', '--dht-file-path=' + path.join(cacheDirectory, 'dht.dat'), '--dht-file-path6=' + path.join(cacheDirectory, 'dht6.dat'),
        ...(certificates ? ['--ca-certificate=' + certificates] : [])];
}
const isTorrentFile = value => { try { return /\.torrent$/i.test(decodeURIComponent(new URL(value).pathname)); } catch (_) { return false; } };
/** The checked torrent source of a resolved download, or null when it is an ordinary file. */
function torrentSource(file) {
    const url = String(file?.url || '');
    if (/^magnet:/i.test(url)) {
        const topics = new URLSearchParams(url.slice(url.indexOf('?') + 1)).getAll('xt');
        if (url.length > 8192 || /[\u0000-\u0020\u007f]/.test(url) || !topics.some(topic => /^urn:btih:(?:[0-9a-f]{40}|[a-z2-7]{32})$/i.test(topic))) throw Error('This magnet link is damaged. Try another one.');
        return { url, kind: 'magnet' };
    }
    if (file?.kind === 'magnet') throw Error('This magnet link is damaged. Try another one.');
    return isTorrentFile(url) ? { url: downloadUrl(url).href, kind: 'torrent' } : null;
}
async function fetchTorrent(url, headers, signal) {
    const { response } = await responseFor(url, signal, 0, { headers });
    const chunks = []; let bytes = 0;
    try {
        for await (const chunk of response) { bytes += chunk.length; if (bytes > TORRENT_LIMIT) throw Error('This torrent file is too large.'); chunks.push(chunk); }
    } finally { response.destroy(); }
    const data = Buffer.concat(chunks);
    if (data[0] !== 0x64 || !data.includes('4:info')) throw Error('The link did not return a torrent file. Try another mirror.');
    return data.toString('base64');
}
/** Downloads one torrent into its own folder. Stopped, it keeps what it has and continues there the next time. */
async function transfer({ pool, source, headers = {}, directory, work, progress, pollMs }) {
    const abort = new AbortController(), ctl = { cancelled: false, proc: null };
    await work.setStop(() => { ctl.cancelled = true; abort.abort(); ctl.proc?.kill(); });
    try {
        if (!fs.existsSync(directory)) fs.mkdirSync(directory, { mode: 0o700 });
        if (!fs.lstatSync(directory).isDirectory()) throw Error('The folder for this torrent changed. Start the download again.');
        const torrentData = source.kind === 'torrent' ? await fetchTorrent(source.url, headers, abort.signal) : null;
        await work.checkpoint();
        await runDownload({
            pool, ctl, userAgent: BROWSER_UA, target: { dir: directory }, ...(pollMs ? { pollMs } : {}),
            file: { url: source.url, kind: source.kind, maxPeers: MAX_PEERS, ...(torrentData ? { torrentData } : {}) },
            onTotal(total, done) {
                const free = fs.statfsSync(directory);
                if (free.bavail * free.bsize < total - done + SPARE) throw Error('Not enough free space for this download.');
                return false;
            },
            onProgress: data => progress(data.phase === 'downloading'
                ? { downloaded: data.downloadedBytes, total: data.totalBytes, speed: data.speedBytes, percent: data.percent }
                : { label: data.label })
        });
        await work.checkpoint();
        return directory;
    } catch (error) {
        if (error.aria2Code === 7) throw Error('Nobody is sharing this torrent right now. Try again later or choose another mirror.');
        throw error;
    } finally { await work.setStop(null); }
}
/** Bytes on disk. aria2 gives files their full length at once, so their length says nothing. */
function bytesIn(directory) {
    let bytes = 0;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) bytes += bytesIn(file);
        else if (entry.isFile() && !entry.name.endsWith('.aria2')) { const stat = fs.lstatSync(file); bytes += Math.min(stat.size, stat.blocks * 512); }
    }
    return bytes;
}
module.exports = { FOLDER, bytesIn, engineArgs, enginePath, torrentSource, transfer };
