'use strict';

// Works out where the files of a mod archive belong in a game. Nothing here touches the disk: the input is a list of
// file names, the answer a list of { from, path, keep }.

const METADATA = new Set(['manifest.json', 'icon.png', 'readme.md', 'changelog.md', 'license', 'license.md', 'license.txt', 'licence']);
const last = file => file.split('/').pop();
const lower = value => value.toLowerCase();
const folderName = value => String(value || '').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 80) || 'mod';

// Most archives hold one folder with everything in it. Takes such folders off as long as `known` says the names below
// them mean nothing yet.
function unwrap(files, known) {
    let prefix = '';
    for (;;) {
        const rest = files.map(file => file.slice(prefix.length));
        const tops = new Set(rest.map(file => file.split('/')[0]));
        if (rest.some(file => !file.includes('/')) || tops.size !== 1 || known([...tops][0])) return prefix;
        prefix += [...tops][0] + '/';
    }
}

// --- BepInEx, by Thunderstore's own rules for the game (its public ecosystem data). ---
// A folder with the name of a route (plugins, config, core...) sends what is in it there. Other folders fall away.
function bepinex(files, { rules, exclude = [], folder }) {
    const main = rules.find(rule => rule.isDefaultLocation) || rules[0];
    const skip = new Set(exclude.map(lower));
    const byName = new Map(rules.map(rule => [lower(last(rule.route)), rule]));
    const place = (rule, rest) => ({
        path: rule.trackingMethod === 'subdir' ? `${rule.route}/${folder}/${rest}` : `${rule.route}/${rest}`,
        keep: rule.trackingMethod === 'none'
    });
    return files.filter(file => !skip.has(lower(file))).map(from => {
        const parts = from.split('/');
        const at = parts.slice(0, -1).findIndex(part => byName.has(lower(part)));
        if (at >= 0) return { from, ...place(byName.get(lower(parts[at])), parts.slice(at + 1).join('/')) };
        const name = lower(last(from));
        const special = rules.flatMap(rule => (rule.defaultFileExtensions || []).map(end => [lower(end), rule])).filter(([end]) => name.endsWith(end)).sort((a, b) => b[0].length - a[0].length)[0];
        return { from, ...place(special ? special[1] : main, last(from)) };
    });
}
// The loader itself: what is in its root folder goes next to the game's program.
function loader(files, rootFolder) {
    const prefix = rootFolder ? rootFolder + '/' : '';
    return files.filter(file => prefix ? file.startsWith(prefix) : !METADATA.has(lower(file)))
        .map(from => ({ from, path: from.slice(prefix.length), keep: /^bepinex\/config\//i.test(from.slice(prefix.length)) }));
}
const isBepInEx = files => files.some(file => /(^|\/)bepinex\/core\/bepinex[^/]*\.dll$/i.test(file)) && files.some(file => /(^|\/)(winhttp|version|doorstop[^/]*)\.dll$/i.test(file));
function looseLoader(files) {
    const core = files.find(file => /(^|\/)bepinex\/core\//i.test(file));
    return loader(files, core.slice(0, core.toLowerCase().indexOf('bepinex/core/')).replace(/\/$/, ''));
}

// --- Stardew Valley: every folder with a manifest.json is a mod and goes into Mods. ---
function stardew(files, name) {
    const roots = files.filter(file => lower(last(file)) === 'manifest.json').map(file => file.split('/').slice(0, -1).join('/')).sort((a, b) => a.length - b.length);
    const mods = [];
    for (const root of roots) if (!mods.some(mod => mod === '' || root === mod || root.startsWith(mod + '/'))) mods.push(root);
    if (!mods.length) return null;
    return {
        manifests: mods.map(mod => files.find(file => lower(file) === lower((mod ? mod + '/' : '') + 'manifest.json'))),
        files: files.flatMap(from => {
            const mod = mods.find(root => root === '' || from.startsWith(root + '/'));
            return mod === undefined ? [] : [{ from, path: `Mods/${mod === '' ? folderName(name) : last(mod)}/${mod === '' ? from : from.slice(mod.length + 1)}` }];
        })
    };
}
const isSmapi = files => files.some(file => /(^|\/)internal\/(windows|linux)\/install\.dat$/i.test(file));

// --- Cyberpunk 2077: most mods are laid out like the game's own folder. ---
const CYBERPUNK = new Set(['archive', 'bin', 'engine', 'mods', 'r6', 'red4ext']);
function cyberpunk(files, name) {
    const prefix = unwrap(files, top => CYBERPUNK.has(lower(top)));
    const inside = files.map(from => [from, from.slice(prefix.length)]);
    const known = inside.filter(([, file]) => file.includes('/') && CYBERPUNK.has(lower(file.split('/')[0])));
    if (known.length) return known.map(([from, file]) => ({ from, path: file }));
    const script = inside.find(([, file]) => lower(last(file)) === 'init.lua');
    if (script) {
        const root = script[1].slice(0, -'init.lua'.length);
        return inside.filter(([, file]) => file.startsWith(root)).map(([from, file]) => ({ from, path: `bin/x64/plugins/cyber_engine_tweaks/mods/${folderName(name)}/${file.slice(root.length)}` }));
    }
    const placed = inside.flatMap(([from, file]) => {
        if (/\.(archive|xl)$/i.test(file)) return [{ from, path: `archive/pc/mod/${last(file)}` }];
        if (/\.reds$/i.test(file)) return [{ from, path: `r6/scripts/${folderName(name)}/${last(file)}` }];
        if (/\.(ya?ml|tweak)$/i.test(file)) return [{ from, path: `r6/tweaks/${folderName(name)}/${last(file)}` }];
        return [];
    });
    return placed.length ? placed : null;
}

// --- Unity games without rules of their own. ---
const BEPINEX_ROUTES = [
    { route: 'BepInEx/plugins', defaultFileExtensions: ['.dll'], trackingMethod: 'subdir', isDefaultLocation: true },
    { route: 'BepInEx/core', trackingMethod: 'subdir' }, { route: 'BepInEx/patchers', trackingMethod: 'subdir' },
    { route: 'BepInEx/monomod', defaultFileExtensions: ['.mm.dll'], trackingMethod: 'subdir' }, { route: 'BepInEx/config', trackingMethod: 'none' }];
const MELON = new Map([['mods', 'Mods'], ['plugins', 'Plugins'], ['userlibs', 'UserLibs'], ['userdata', 'UserData']]);
const isMelonLoader = files => files.some(file => /(^|\/)melonloader\/net[^/]*\/melonloader\.dll$/i.test(file));
// `base` is where the loader looks for its folders: '' or 'MLLoader'.
function melon(files, base = '') {
    const under = base ? base + '/' : '';
    return files.flatMap(from => {
        const parts = from.split('/');
        const at = parts.slice(0, -1).findIndex(part => MELON.has(lower(part)));
        if (at >= 0) return [{ from, path: `${under}${MELON.get(lower(parts[at]))}/${parts.slice(at + 1).join('/')}`, keep: lower(parts[at]) === 'userdata' }];
        return /\.dll$/i.test(from) ? [{ from, path: `${under}Mods/${last(from)}` }] : [];
    });
}

// --- Unreal games: packed content goes into ~mods, which the engine reads by itself. ---
function unreal(files, project, name) {
    const packed = files.filter(file => /\.(pak|utoc|ucas|sig)$/i.test(file));
    return packed.map(from => {
        const inside = /(?:^|\/)content\/paks\/(.+)$/i.exec(from);
        const logic = /(?:^|\/)(logicmods\/.+)$/i.exec(from);
        return { from, path: `${project}/Content/Paks/${logic ? 'LogicMods/' + logic[1].slice('logicmods/'.length) : inside && inside[1].includes('/') ? inside[1] : `~mods/${folderName(name)}/${last(from)}`}` };
    });
}

// --- Anything else: an archive laid out like the game's own folder. `isFolder` knows the folders the game has. ---
function sameLayout(files, isFolder) {
    const prefix = unwrap(files, isFolder);
    const inside = files.filter(file => file.startsWith(prefix)).map(from => ({ from, path: from.slice(prefix.length) }));
    if (!inside.some(item => item.path.includes('/') && isFolder(item.path.split('/')[0]))) return null;
    return inside.filter(item => item.path.includes('/') ? isFolder(item.path.split('/')[0]) : /\.(dll|asi|ini)$/i.test(item.path));
}

// Mods with their own set-up questions (FOMOD): guessing would install every choice at once.
const hasInstallerMenu = files => files.some(file => /(^|\/)fomod\/moduleconfig\.xml$/i.test(file));

// "Content Patcher 2.9.1-1915-2-9-1-1764445550.zip" and "SkyUI_5_2_SE-12604-5-2SE.7z", as Nexus names its files.
function nexusName(file) {
    const base = last(String(file).replace(/\\/g, '/')).replace(/\.(zip|7z|rar)$/i, '').replace(/ ?\(\d+\)$/, '');
    const full = /^(.+?)-(\d{1,8})-(.+)-(\d{9,11})$/.exec(base);
    if (!full) return null;
    return { name: full[1].replace(/[_\s]+/g, ' ').trim(), modId: full[2], version: full[3].replace(/-/g, '.'), uploaded: Number(full[4]) };
}

// SMAPI allows comments and trailing commas in manifest.json. Strings are matched first, so "https://" is not a comment.
function looseJson(text) {
    const clean = String(text).replace(/^\uFEFF/, '').replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, part => part[0] === '"' ? part : ' ');
    return JSON.parse(clean.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, part => part[0] === '"' ? part : ''));
}

module.exports = { bepinex, loader, isBepInEx, looseLoader, stardew, isSmapi, cyberpunk, BEPINEX_ROUTES, isMelonLoader, melon, unreal, sameLayout, hasInstallerMenu, nexusName, looseJson, folderName, unwrap };
