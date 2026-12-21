'use strict';

// Reads the play time and last-played date Steam keeps for each game in its per-account
// localconfig.vdf (userdata/<account>/config/localconfig.vdf), so Sail can bring them into its library.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseKeyValues } = require('./steamDiscovery');

const MAX_LOCALCONFIG_BYTES = 32 * 1024 * 1024;
const MAX_ACCOUNTS = 32;
const APP_ID = /^[1-9]\d{0,9}$/;

function linuxSteamRoots(home = os.homedir()) {
    return [path.join(home, '.steam', 'steam'), path.join(home, '.steam', 'root'), path.join(home, '.local', 'share', 'Steam'),
        path.join(home, '.steam', 'debian-installation'), path.join(home, '.var', 'app', 'com.valvesoftware.Steam', 'data', 'Steam')];
}

function child(object, name) {
    if (!object || typeof object !== 'object') return undefined;
    const key = Object.keys(object).find(item => item.toLowerCase() === name.toLowerCase());
    return key === undefined ? undefined : object[key];
}

// { appId: { playtimeMinutes, lastPlayed (unix seconds) } } from one localconfig.vdf text.
function playDataFromLocalConfig(text) {
    const tree = parseKeyValues(String(text).replace(/^﻿/, ''), { maxBytes: MAX_LOCALCONFIG_BYTES, maxToken: MAX_LOCALCONFIG_BYTES, maxTokens: 5000000, strictText: false });
    const apps = child(child(child(child(child(tree, 'UserLocalConfigStore'), 'Software'), 'Valve'), 'Steam'), 'apps');
    const result = {};
    if (!apps || typeof apps !== 'object') return result;
    for (const [appId, entry] of Object.entries(apps)) {
        if (!APP_ID.test(appId) || !entry || typeof entry !== 'object') continue;
        const minutes = Number(child(entry, 'Playtime'));
        const lastPlayed = Number(child(entry, 'LastPlayed'));
        const playtimeMinutes = Number.isFinite(minutes) && minutes > 0 ? Math.floor(minutes) : 0;
        const last = Number.isFinite(lastPlayed) && lastPlayed > 0 ? Math.floor(lastPlayed) : 0;
        if (playtimeMinutes || last) result[appId] = { playtimeMinutes, lastPlayed: last };
    }
    return result;
}

// Every Steam account on this computer, merged: for each game the most play time and the latest date.
async function readSteamPlayData({ roots, home } = {}) {
    const candidates = Array.isArray(roots) && roots.length ? roots : linuxSteamRoots(home);
    const seen = new Set();
    const games = {};
    let accounts = 0, unreadable = 0;
    for (const candidate of candidates) {
        let root;
        try { root = await fs.promises.realpath(candidate); } catch (_) { continue; }
        if (seen.has(root)) continue;
        seen.add(root);
        let users = [];
        try { users = (await fs.promises.readdir(path.join(root, 'userdata'), { withFileTypes: true })).filter(item => item.isDirectory() && /^\d{1,20}$/.test(item.name) && item.name !== '0'); }
        catch (_) { continue; }
        for (const user of users.slice(0, MAX_ACCOUNTS)) {
            const file = path.join(root, 'userdata', user.name, 'config', 'localconfig.vdf');
            let text;
            try {
                const stat = await fs.promises.stat(file);
                if (!stat.isFile() || stat.size > MAX_LOCALCONFIG_BYTES) { unreadable++; continue; }
                text = await fs.promises.readFile(file, 'utf8');
            } catch (error) { if (error.code !== 'ENOENT') unreadable++; continue; }
            let found;
            try { found = playDataFromLocalConfig(text); } catch (_) { unreadable++; continue; }
            accounts++;
            for (const [appId, entry] of Object.entries(found)) {
                const current = games[appId] || { playtimeMinutes: 0, lastPlayed: 0 };
                games[appId] = { playtimeMinutes: Math.max(current.playtimeMinutes, entry.playtimeMinutes), lastPlayed: Math.max(current.lastPlayed, entry.lastPlayed) };
            }
        }
    }
    return { games, accounts, unreadable, rootsFound: seen.size };
}

module.exports = { readSteamPlayData, playDataFromLocalConfig, linuxSteamRoots };
