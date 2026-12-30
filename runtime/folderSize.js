'use strict';

// Size on disk of a game folder for the game page. Read-only, never follows links (a link to a drive
// root can't make it walk the whole disk), and stops at a file count or time limit, reporting what it
// counted as partial rather than hanging the page.

const fs = require('fs');
const path = require('path');

async function measureFolder(root, { maxEntries = 250000, timeLimitMs = 8000, now = () => Date.now() } = {}) {
    const started = now();
    let bytes = 0;
    let files = 0;
    let entries = 0;
    let partial = false;
    const stack = [path.resolve(String(root || ''))];
    const rootStat = await fs.promises.lstat(stack[0]);
    if (!rootStat.isDirectory()) return { bytes: rootStat.size, files: 1, partial: false };
    while (stack.length) {
        if (entries >= maxEntries || now() - started > timeLimitMs) { partial = true; break; }
        const folder = stack.pop();
        let directory;
        try { directory = await fs.promises.opendir(folder); } catch (_) { partial = true; continue; }
        for await (const entry of directory) {
            entries += 1;
            const full = path.join(folder, entry.name);
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) { stack.push(full); continue; }
            if (!entry.isFile()) continue;
            try { bytes += (await fs.promises.lstat(full)).size; files += 1; } catch (_) { partial = true; }
            if (entries >= maxEntries) { partial = true; break; }
        }
    }
    return { bytes, files, partial };
}

// Epic, GOG and Steam leave a mark on the folder a game is installed in.
function isStoreInstall(folder) {
    if (/[\\/]steamapps[\\/]common[\\/][^\\/]+$/i.test(folder)) return true;
    try { return fs.readdirSync(folder).some(name => /^(?:\.egstore|goggame-\d+\.info)$/i.test(name)); } catch (_) { return false; }
}

// The executable is often a few folders down (Rocket League: Binaries\Win64), which is a small part of the game.
// Goes up only to a folder that is known to be the game's, so it never measures a folder full of games.
function gameFolderOf(executablePath, homeDirectory) {
    const own = path.dirname(path.resolve(executablePath));
    const home = homeDirectory ? path.resolve(homeDirectory) : '';
    let folder = own;
    for (let up = 0; up < 7 && folder !== path.dirname(folder) && folder !== home; up += 1) {
        if (isStoreInstall(folder)) return folder;
        folder = path.dirname(folder);
    }
    // Unreal Engine games from anywhere: <game>/<project>/Binaries/Win64, next to <game>/Engine.
    if (/^(?:win(?:64|32|gdk)|linux)$/i.test(path.basename(own)) && /^binaries$/i.test(path.basename(path.dirname(own)))) {
        const project = path.dirname(path.dirname(own)), game = path.dirname(project);
        for (const candidate of [game, project]) {
            if (candidate !== home && candidate !== path.dirname(candidate) && fs.existsSync(path.join(candidate, 'Engine'))) return candidate;
        }
    }
    return own;
}

// Which folder the game page measures: the folder Sail installed the game into, otherwise the game's folder
// around its executable. Never a drive root or the home folder (an executable sitting there would mean
// measuring everything).
function sizeRootFor({ installRoot = '', executablePath = '', homeDirectory = '' } = {}) {
    let root = '';
    let kind = '';
    if (installRoot && path.isAbsolute(installRoot)) { root = installRoot; kind = 'install'; }
    else if (executablePath && path.isAbsolute(executablePath)) { root = gameFolderOf(executablePath, homeDirectory); kind = 'folder'; }
    if (!root) return null;
    const resolved = path.resolve(root);
    if (resolved === path.parse(resolved).root) return null;
    if (homeDirectory && resolved === path.resolve(homeDirectory)) return null;
    return { root: resolved, kind };
}

module.exports = { gameFolderOf, measureFolder, sizeRootFor };
