'use strict';

const fs = require('node:fs');
const path = require('node:path');

// AppID 228980 is Steamworks Common Redistributables, not a game.
const STEAMWORKS_REDISTRIBUTABLES = '228980';

// Windows paths ignore case, and the registry (c:/program files (x86)/steam) and libraryfolders.vdf
// (C:\Program Files (x86)\Steam) spell the same folder differently.
function libraryKey(folder) {
    return path.win32.normalize(String(folder)).replace(/\\+$/, '').toLowerCase();
}

// The main Steam folder first, then the other library folders from libraryfolders.vdf, each once.
function steamLibraryPaths(steamPath, vdf = '') {
    const listed = [...String(vdf).matchAll(/"path"\s+"([^"]+)"/g)].map(match => match[1].replace(/\\\\/g, '\\'));
    const seen = new Set();
    return [steamPath, ...listed].filter(folder => {
        const key = libraryKey(folder);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

// One row per installed Steam game. findBestExe guesses the game's program inside its folder.
function readSteamLibraryRows(steamPath, findBestExe) {
    const libraryFoldersPath = path.join(steamPath, 'steamapps', 'libraryfolders.vdf');
    const vdf = fs.existsSync(libraryFoldersPath) ? fs.readFileSync(libraryFoldersPath, 'utf8') : '';
    const games = [];
    const seenAppIds = new Set([STEAMWORKS_REDISTRIBUTABLES]);
    for (const library of steamLibraryPaths(steamPath, vdf)) {
        const appsPath = path.join(library, 'steamapps');
        if (!fs.existsSync(appsPath)) continue;
        const manifests = fs.readdirSync(appsPath).filter(file => file.startsWith('appmanifest_') && file.endsWith('.acf'));
        for (const manifest of manifests) {
            try {
                const acf = fs.readFileSync(path.join(appsPath, manifest), 'utf8');
                const name = acf.match(/"name"\s+"([^"]+)"/);
                const appId = acf.match(/"appid"\s+"([^"]+)"/);
                const installDir = acf.match(/"installdir"\s+"([^"]+)"/);
                if (!name || !appId || !installDir || seenAppIds.has(appId[1])) continue;
                const executablePath = findBestExe(path.join(appsPath, 'common', installDir[1]), name[1]) || '';
                games.push({ name: name[1], steamAppId: appId[1], executablePath, platform: 'steam' });
                seenAppIds.add(appId[1]);
            } catch (_) { /* Skip a manifest that cannot be read. */ }
        }
    }
    return games;
}

/** Whether Steam has this app in any of its library folders, not only the main one. */
function steamLibraryHasApp(steamPath, appId) {
    if (!steamPath || !/^[1-9]\d{0,9}$/.test(String(appId || ''))) return false;
    let vdf = '';
    try { vdf = fs.readFileSync(path.join(steamPath, 'steamapps', 'libraryfolders.vdf'), 'utf8'); } catch (_) { /* Only the main folder then. */ }
    return steamLibraryPaths(steamPath, vdf).some(library => fs.existsSync(path.join(library, 'steamapps', `appmanifest_${appId}.acf`)));
}

module.exports = { readSteamLibraryRows, steamLibraryHasApp, steamLibraryPaths };
