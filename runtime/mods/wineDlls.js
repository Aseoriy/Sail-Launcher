'use strict';

// Mod loaders start through a .dll next to the game's program that has the name of one of Windows' own (winhttp.dll,
// version.dll...). Windows takes the one next to the program by itself; Wine and Proton have to be told to.

const fs = require('fs');
const path = require('path');

const HOME = '.sail-mods';
const MAX_LIST = 16 * 1024 * 1024;
const PROXIES = new Set(['d3d9', 'd3d10', 'd3d11', 'd3d12', 'dinput8', 'dsound', 'dxgi', 'version', 'wininet', 'winhttp', 'winmm', 'xinput1_3', 'xinput1_4', 'xinput9_1_0']);

/** The names of these files that `mods` (the list in mods.json) put in `folder`, seen from the game's folder ('' is that folder itself; null: anywhere). */
function proxiesOf(mods, folder = null) {
    const found = new Set();
    for (const mod of Array.isArray(mods) ? mods : []) {
        if (!mod || mod.enabled !== true || !Array.isArray(mod.files)) continue;
        for (const file of mod.files) {
            const at = String(file && file.path || '').toLowerCase().split('/'), name = at.pop();
            if (name.endsWith('.dll') && PROXIES.has(name.slice(0, -4)) && (folder === null || at.join('/') === folder.toLowerCase())) found.add(name.slice(0, -4));
        }
    }
    return [...found].sort();
}
const overridesFor = names => names.map(name => `${name}=n,b`).join(';');

/** `approved` (what the person set for this game) and what the game's mods need. What the person set always wins. */
function withModOverrides(approved, executable) {
    let folder = path.dirname(executable);
    for (let up = 0; up < 5; up++, folder = path.dirname(folder)) {
        const list = path.join(folder, HOME, 'mods.json');
        let state;
        try {
            const stat = fs.lstatSync(list);
            if (!stat.isFile() || stat.size > MAX_LIST) return approved;
            state = JSON.parse(fs.readFileSync(list, 'utf8'));
        } catch (error) {
            if (['ENOENT', 'ENOTDIR'].includes(error.code)) continue;
            return approved; // a damaged list never stops the game
        }
        const own = new Set(String(approved || '').split(';').flatMap(entry => entry.split('=')[0].split(',')).map(name => name.toLowerCase().replace(/\.dll$/, '')));
        const names = proxiesOf(state && state.mods, path.relative(folder, path.dirname(executable)).split(path.sep).join('/')).filter(name => !own.has(name));
        return [approved, overridesFor(names)].filter(Boolean).join(';');
    }
    return approved;
}

module.exports = { proxiesOf, overridesFor, withModOverrides };
