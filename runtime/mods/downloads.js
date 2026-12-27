'use strict';

// Waits for a mod the person downloads from Nexus Mods in their own browser. Only looks at names, sizes and where
// Windows says a file came from (on Linux: how it is named), and only at archives that appear while waiting.

const fs = require('fs');
const path = require('path');
const { nexusName } = require('./rules');

const ARCHIVE = /\.(zip|7z|rar)$/i;
const LOOK_EVERY = 1000;

// Browsers on Windows note the website next to a downloaded file. '' when there is no note, as on Linux: there the name decides.
async function cameFrom(file) {
    if (process.platform !== 'win32') return '';
    let note;
    try { note = await fs.promises.readFile(file + ':Zone.Identifier', 'utf8'); } catch (_) { return ''; }
    const hosts = [...note.matchAll(/^(?:HostUrl|ReferrerUrl)=(\S+)/gim)].map(match => { try { return new URL(match[1]).hostname.toLowerCase(); } catch (_) { return ''; } }).filter(Boolean);
    return hosts.find(isNexus) || hosts[0] || '';
}
const isNexus = host => /(^|\.)(nexusmods\.com|nexus-cdn\.com)$/.test(host);
// The website decides when it is known; else the way Nexus names its files.
async function isFromNexus(file) {
    const host = await cameFrom(file);
    return host ? isNexus(host) : !!nexusName(file);
}

async function look(folder) {
    const found = new Map();
    for (const name of await fs.promises.readdir(folder)) {
        if (!ARCHIVE.test(name)) continue;
        try { const stat = await fs.promises.stat(path.join(folder, name)); if (stat.isFile()) found.set(name, `${stat.size}|${stat.mtimeMs}`); } catch (_) { /* Gone again. */ }
    }
    return found;
}

// onArchive(file) is called once for every finished Nexus download, one at a time. Returns a function that stops waiting.
async function waitForDownloads(folder, { onArchive, onError = () => {}, every = LOOK_EVERY }) {
    const seen = await look(folder);
    const last = new Map();
    let timer = null, stopped = false;
    const tick = async () => {
        try {
            const now = await look(folder);
            for (const [name, mark] of now) {
                if (stopped) return;
                if (seen.get(name) === mark || mark.startsWith('0|')) continue;
                // Finished once it has stayed the same between two looks and nothing else still has it open.
                if (last.get(name) !== mark) { last.set(name, mark); continue; }
                const file = path.join(folder, name);
                try { await (await fs.promises.open(file, 'r+')).close(); } catch (error) { if (['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) continue; throw error; }
                seen.set(name, mark);
                if (await isFromNexus(file) && !stopped) await onArchive(file);
            }
        } catch (error) { if (!stopped) onError(error); }
        if (!stopped) timer = setTimeout(tick, every);
    };
    timer = setTimeout(tick, every);
    return () => { stopped = true; clearTimeout(timer); };
}

module.exports = { waitForDownloads, isFromNexus };
