'use strict';

// Where each plugin's "settings" button goes: the same spots as Sail's own buttons (Bottom, Top Header,
// Dropdown) or none. Kept on this PC next to the plugin settings, not in the synced launcher settings,
// because plugins are installed per PC and the synced button list only knows Sail's own buttons.

const LOCATIONS = [['hidden', 'No button'], ['bottom', 'Bottom'], ['top', 'Top Header'], ['dropdown', 'Dropdown (Top Header)']];
const VALID = new Set(LOCATIONS.map(([value]) => value));
const PREFIX = 'plugin:';

const buttonId = folder => `${PREFIX}${folder}`;
const folderOf = id => typeof id === 'string' && id.startsWith(PREFIX) ? id.slice(PREFIX.length) : null;
const isPluginButton = id => folderOf(id) !== null;

function createPluginButtonStore({ fs, path, getFile }) {
    let values = null;
    function load() {
        if (values) return values;
        values = {};
        const file = getFile();
        if (!file) return values;
        try {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
            const stored = parsed && parsed.locations;
            if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
                for (const [folder, location] of Object.entries(stored)) if (VALID.has(location) && location !== 'hidden') values[folder] = location;
            }
        } catch (_) { /* Missing or damaged: no buttons. */ }
        return values;
    }
    function save() {
        const file = getFile();
        if (!file) return;
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            const temporary = `${file}.${process.pid}.tmp`;
            fs.writeFileSync(temporary, JSON.stringify({ version: 1, locations: values }, null, 2));
            fs.renameSync(temporary, file);
        } catch (error) { console.error('[Plugin buttons] Could not save', error); }
    }
    return {
        get: folder => load()[folder] || 'hidden',
        set(folder, location) {
            if (!folder || !VALID.has(location)) return false;
            load();
            if ((values[folder] || 'hidden') === location) return true;
            if (location === 'hidden') delete values[folder]; else values[folder] = location;
            save();
            return true;
        },
        remove(folder) { load(); if (folder in values) { delete values[folder]; save(); } },
        reload() { values = null; return load(); }
    };
}

// A plugin's own icon, from "icon" in its plugin.json: one of Sail's icon names ("image"), or a small picture
// file inside the plugin's folder ("icon.svg", "assets/icon.png"). Anything else gives null (Sail's puzzle icon).
const ICON_FILE = /\.(?:png|jpe?g|webp|gif|svg)$/i;
const ICON_MAX_BYTES = 256 * 1024;
function pluginIcon(manifest, { fs, path, pathToFileURL, iconNames }) {
    const value = manifest && typeof manifest.icon === 'string' ? manifest.icon.trim() : '';
    if (!value || value.length > 200) return null;
    if (/^[a-z][a-z0-9-]{0,40}$/.test(value)) return iconNames && iconNames.has(value) ? { kind: 'builtin', name: value } : null;
    const folder = manifest._path;
    if (!folder || !ICON_FILE.test(value) || path.isAbsolute(value) || /^[A-Za-z]:/.test(value)) return null;
    if (value.split(/[\\/]+/).some(part => part === '..')) return null;
    try {
        const root = fs.realpathSync(folder);
        const file = fs.realpathSync(path.join(root, value));
        const relative = path.relative(root, file);
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > ICON_MAX_BYTES) return null;
        return { kind: 'file', url: pathToFileURL(file).href };
    } catch (_) { return null; }
}

// Icons on the library buttons: all on or all off, and any single button can differ ("Individual").
// iconsHidden is the main switch; overrides holds { <button id>: true (show) | false (hide) }.
function buttonIconShown(settings, id) {
    const overrides = settings && settings.buttonIconOverrides;
    if (overrides && typeof overrides === 'object' && typeof overrides[id] === 'boolean') return overrides[id];
    return !(settings && settings.buttonIconsHidden === true);
}

module.exports = { LOCATIONS, buttonId, folderOf, isPluginButton, createPluginButtonStore, pluginIcon, buttonIconShown, ICON_MAX_BYTES };
