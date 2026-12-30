'use strict';

// Asks a magnet link's own UDP trackers how many people share the torrent (BEP 15 "scrape").
// Nothing is downloaded and Sail does not join the torrent.
const dgram = require('node:dgram');
const dns = require('node:dns');
const crypto = require('node:crypto');
const { isPublicAddress } = require('../security/remoteData');

const MAX_TRACKERS = 12;
const PROTOCOL_ID = Buffer.from('0000041727101980', 'hex');

function parseMagnet(value) {
    const raw = String(value || '');
    const match = raw.length <= 8192 && raw.match(/^magnet:\?xt=urn:btih:([0-9a-f]{40}|[a-z2-7]{32})(?:&|$)/i);
    if (!match) return null;
    let infoHash;
    if (match[1].length === 40) infoHash = Buffer.from(match[1], 'hex');
    else {
        const bits = [...match[1].toUpperCase()]
            .map(char => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char).toString(2).padStart(5, '0')).join('');
        infoHash = Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)));
    }
    const trackers = new Map();
    for (const tracker of new URLSearchParams(raw.slice(raw.indexOf('?') + 1)).getAll('tr')) {
        let url;
        try { url = new URL(tracker); } catch (_) { continue; }
        const port = Number(url.port);
        if (url.protocol !== 'udp:' || !url.hostname || !port || trackers.size >= MAX_TRACKERS) continue;
        trackers.set(`${url.hostname}:${port}`, { host: url.hostname, port });
    }
    return { infoHash, trackers: [...trackers.values()] };
}

function scrapeTracker(tracker, infoHash, { signal, lookup, allowAddress }) {
    return new Promise(resolve => {
        let socket = null, retry = null, packet = null, transaction = null, connected = false;
        const finish = value => {
            clearInterval(retry);
            signal.removeEventListener('abort', stop);
            if (socket) { try { socket.close(); } catch (_) {} socket = null; }
            resolve(value);
        };
        const stop = () => finish(null);
        const send = (head, action, tail) => {
            transaction = crypto.randomBytes(4);
            packet = Buffer.concat([head, Buffer.from([0, 0, 0, action]), transaction, tail]);
            socket.send(packet, () => {});
        };
        if (signal.aborted) return resolve(null);
        signal.addEventListener('abort', stop);
        lookup(tracker.host, { family: 4 }, (error, address) => {
            if (signal.aborted) return;
            // The address comes from a web page, so it must not reach into the home network.
            if (error || !allowAddress(address)) return finish(null);
            try {
                socket = dgram.createSocket('udp4');
                socket.on('error', stop);
                socket.on('message', reply => {
                    if (reply.length < 8 || !reply.subarray(4, 8).equals(transaction)) return;
                    const action = reply.readUInt32BE(0);
                    if (!connected && action === 0 && reply.length >= 16) {
                        connected = true;
                        send(reply.subarray(8, 16), 2, infoHash);
                    } else if (connected && action === 2 && reply.length >= 20) {
                        finish({ seeders: reply.readUInt32BE(8), leechers: reply.readUInt32BE(16) });
                    } else finish(null);
                });
                // A connected socket only takes answers from the tracker itself.
                socket.connect(tracker.port, address, connectError => {
                    if (!socket) return;
                    if (connectError) return finish(null);
                    send(PROTOCOL_ID, 0, Buffer.alloc(0));
                    retry = setInterval(() => socket.send(packet, () => {}), 1000);
                });
            } catch (_) { finish(null); }
        });
    });
}

// Trackers know mostly the same people, so the highest counts are used and never the sum.
async function askTrackers(parsed, options) {
    const controller = new AbortController();
    const context = {
        signal: controller.signal,
        lookup: options.lookup || dns.lookup,
        allowAddress: options.allowAddress || isPublicAddress
    };
    const timers = [setTimeout(() => controller.abort(), options.timeoutMs || 5000)];
    let best = null;
    try {
        await Promise.all(parsed.trackers.map(async tracker => {
            const counts = await scrapeTracker(tracker, parsed.infoHash, context);
            if (!counts) return;
            best = best ? { seeders: Math.max(best.seeders, counts.seeders), leechers: Math.max(best.leechers, counts.leechers) } : counts;
            // Dead trackers are common. Once one knows the torrent, the others get one more second.
            if (counts.seeders > 0 && timers.length === 1) timers.push(setTimeout(() => controller.abort(), 1000));
        }));
    } finally { timers.forEach(clearTimeout); }
    return best;
}

async function checkTorrentHealth(magnet, options = {}) {
    const parsed = parseMagnet(magnet);
    if (!parsed) return { status: 'unknown', reason: 'invalid-magnet' };
    if (!parsed.trackers.length) return { status: 'unknown', reason: 'no-trackers' };
    // The first round can run out of time on slow address lookups, which the second one finds ready.
    const best = await askTrackers(parsed, options) || await askTrackers(parsed, options);
    if (!best) return { status: 'unknown', reason: 'trackers-unreachable' };
    return best.seeders > 0
        ? { status: 'available', reason: 'torrent-seeded', ...best }
        : { status: 'unknown', reason: 'torrent-no-seeders', ...best };
}

module.exports = { checkTorrentHealth, parseMagnet };
