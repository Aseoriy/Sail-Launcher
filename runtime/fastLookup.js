'use strict';

/**
 * Faster host lookups on Windows behind a VPN.
 *
 * Windows asks the DNS server of the VPN adapter first. When that server can't be reached through the tunnel (a home
 * DNS server set in the VPN app, for example) every lookup waits about 11 seconds before Windows tries another way.
 * So when Windows has not answered after a moment, the same DNS server is asked directly as well, and the first answer
 * is used. Only a DNS server in a private network is asked this way: a direct question is not encrypted, so it must
 * not leave for the internet. The hosts file keeps its say because Windows gets a head start.
 */
const nodeDns = require('dns');
const net = require('net');

const HEAD_START_MS = 250;

function askable(host, family) {
    const name = String(host || '').toLowerCase();
    return !!name && !net.isIP(name) && name.includes('.') && ![6, 'IPv6'].includes(family)
        && !/(?:^|\.)(?:localhost|local|lan|home|internal|home\.arpa)\.?$/.test(name);
}

const privateServer = server => /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(String(server || ''));

function createFastLookup({ system, servers, createResolver, headStartMs = HEAD_START_MS }) {
    return function lookup(hostname, options, callback) {
        if (typeof options === 'function') { callback = options; options = {}; }
        const settings = typeof options === 'number' ? { family: options } : { ...(options || {}) };
        if (typeof callback !== 'function' || !askable(hostname, settings.family)) return system(hostname, options, callback);
        let done = false, timer = null, resolver = null;
        const finish = (error, records) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (resolver) try { resolver.cancel(); } catch (_) {}
            if (error) callback(error);
            else if (settings.all) callback(null, records);
            else callback(null, records[0].address, records[0].family);
        };
        const request = system(hostname, { ...settings, all: true }, finish); // reports a wrong option by throwing, before any timer
        timer = setTimeout(() => {
            try {
                const server = servers()[0];
                if (!privateServer(server)) return;
                resolver = createResolver();
                resolver.setServers([server]);
                resolver.resolve4(hostname, (error, addresses) => {
                    // Without an answer here, the one from Windows decides.
                    if (!error && addresses && addresses.length) finish(null, addresses.map(address => ({ address, family: 4 })));
                });
            } catch (_) { /* Windows still answers */ }
        }, headStartMs);
        return request;
    };
}

/** Every request Node makes looks its host up through these two, so nothing else has to change. */
function installFastLookup(dns = nodeDns, platform = process.platform) {
    if (platform !== 'win32') return false;
    const lookup = createFastLookup({
        system: dns.lookup.bind(dns),
        servers: () => dns.getServers(),
        createResolver: () => new dns.Resolver({ timeout: 2000, tries: 2 })
    });
    const systemPromise = dns.promises.lookup.bind(dns.promises);
    dns.lookup = lookup;
    dns.promises.lookup = (hostname, options) => {
        const settings = typeof options === 'number' ? { family: options } : { ...(options || {}) };
        if (!askable(hostname, settings.family)) return systemPromise(hostname, options);
        return new Promise((resolve, reject) => lookup(hostname, settings, (error, address, family) => {
            if (error) reject(error); else resolve(settings.all ? address : { address, family });
        }));
    };
    return true;
}

module.exports = { createFastLookup, installFastLookup };
