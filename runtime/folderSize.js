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

// Which folder the game page measures: the folder Sail installed the game into, otherwise the folder of
// its executable. Never a drive root or the home folder (an executable sitting there would mean
// measuring everything).
function sizeRootFor({ installRoot = '', executablePath = '', homeDirectory = '' } = {}) {
    let root = '';
    let kind = '';
    if (installRoot && path.isAbsolute(installRoot)) { root = installRoot; kind = 'install'; }
    else if (executablePath && path.isAbsolute(executablePath)) { root = path.dirname(executablePath); kind = 'folder'; }
    if (!root) return null;
    const resolved = path.resolve(root);
    if (resolved === path.parse(resolved).root) return null;
    if (homeDirectory && resolved === path.resolve(homeDirectory)) return null;
    return { root: resolved, kind };
}

module.exports = { measureFolder, sizeRootFor };
