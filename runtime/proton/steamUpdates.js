'use strict';

// Steam updates its own Proton versions in place, which replaces the approved `proton` file. The folder the person
// approved is still the same one, so Sail goes on with the new file instead of asking for the version again.
const fs = require('node:fs');
const path = require('node:path');
const { identityMatches } = require('../../security/capabilityStore');
const { parseKeyValues } = require('../steamDiscovery');
const { validateProtonInstallation } = require('./installation');

const MAX_MANIFEST_BYTES = 1024 * 1024;
const FULLY_INSTALLED = 4;

const field = (object, name) => object && typeof object === 'object'
    ? object[Object.keys(object).find(key => key.toLowerCase() === name.toLowerCase())] : undefined;

function readManifest(file) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.uid !== process.getuid() || stat.size > MAX_MANIFEST_BYTES) return null;
        return field(parseKeyValues(fs.readFileSync(fd, 'utf8')), 'AppState');
    } finally { fs.closeSync(fd); }
}

/** Whether Steam says it installed this folder (<library>/steamapps/common/<name>) and is not in the middle of it. */
function installedBySteam(root) {
    const common = path.dirname(root), apps = path.dirname(common);
    if (path.basename(common) !== 'common' || path.basename(apps) !== 'steamapps') return false;
    let names;
    try { names = fs.readdirSync(apps); } catch (_) { return false; }
    return names.some(name => {
        if (!/^appmanifest_[1-9]\d{0,9}\.acf$/.test(name)) return false;
        try {
            const state = readManifest(path.join(apps, name));
            return field(state, 'installdir') === path.basename(root) && (Number(field(state, 'StateFlags')) & FULLY_INSTALLED) !== 0;
        } catch (_) { return false; }
    });
}

/** The catalog entry with the file Steam put there, or the entry as it was when this is not such an update. */
function withSteamUpdate(entry, options = {}) {
    try {
        const current = validateProtonInstallation(entry.protonRoot, options);
        if (current.root !== entry.protonRoot || !identityMatches(entry.rootIdentity, current.rootIdentity)
            || identityMatches(entry.protonIdentity, current.protonIdentity) || !installedBySteam(current.root)) return entry;
        return { ...entry, protonIdentity: current.protonIdentity };
    } catch (_) { return entry; }
}

/** The same for an umu-run that belongs to the system: only the system's own updates can change that file. */
function withSystemUmuUpdate(entry, options = {}) {
    try {
        const stat = fs.lstatSync(entry.umuPath);
        if (!stat.isFile() || stat.uid !== 0 || stat.mode & 0o022) return entry;
        const current = require('../native/protocol').validateNativeExecutable(entry.umuPath, { allowScripts: true, ...options });
        return current.realPath !== entry.umuPath || identityMatches(entry.umuIdentity, current) ? entry : { ...entry, umuIdentity: current };
    } catch (_) { return entry; }
}

module.exports = { withSteamUpdate, withSystemUmuUpdate };
