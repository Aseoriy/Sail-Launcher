'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { plainName } = require('./cloudSaveNames');

// On a linked drive every library of every profile has a file of its own, named after both, so two PCs with the same
// profile find the same file. This PC remembers the name it used, so renaming a profile does not start a second file.

const PREFIX = 'sail_profile';
const SHARED = 'sail_library'; // up to 6.5: one file for everything
const NAME = /^sail_profile - (.+) \[([0-9a-f]{8})\]$/;

const tagOf = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 8);
const short = name => [...plainName(name)].slice(0, 40).join('').trim() || 'Library';
const spoken = name => String(name || '').trim().normalize('NFC').toLowerCase();

function copyName(profileName, libraryName, extra = '') {
    const tag = tagOf([spoken(profileName), spoken(libraryName), ...(extra ? [extra] : [])]);
    return `${PREFIX} - ${short(profileName)} - ${short(libraryName)} [${tag}]`;
}
const tagIn = name => NAME.exec(String(name || '').replace(/(_save_[0-9T-]{19})?\.(json|zip)$/i, ''))?.[2] || '';
const labelIn = name => NAME.exec(String(name || '').replace(/(_save_[0-9T-]{19})?\.(json|zip)$/i, ''))?.[1] || '';

class LauncherCopyNames {
    constructor(file, fileSystem = fs) { this.file = file; this.fs = fileSystem; this.names = null; }
    load() {
        if (this.names) return this.names;
        let saved = null;
        try { saved = JSON.parse(this.fs.readFileSync(this.file, 'utf8')).names; } catch (_) { /* none yet, or unreadable */ }
        this.names = new Map(saved && typeof saved === 'object' ? Object.entries(saved).filter(([, name]) => tagIn(name)) : []);
        return this.names;
    }
    usedElsewhere(scopeKey, name) {
        return [...this.load()].some(([key, other]) => key !== scopeKey && tagIn(other) === tagIn(name));
    }
    nameFor(scopeKey, profileName, libraryName) {
        const known = this.load().get(scopeKey);
        if (known) return known;
        const name = copyName(profileName, libraryName);
        return this.usedElsewhere(scopeKey, name) ? copyName(profileName, libraryName, scopeKey) : name;
    }
    remember(scopeKey, name) {
        if (!tagIn(name) || this.load().get(scopeKey) === name) return;
        this.names.set(scopeKey, name);
        try {
            this.fs.mkdirSync(path.dirname(this.file), { recursive: true });
            this.fs.writeFileSync(this.file + '.new', JSON.stringify({ names: Object.fromEntries(this.names) }), { mode: 0o600 });
            this.fs.renameSync(this.file + '.new', this.file);
        } catch (error) { console.warn('The name of this profile\'s copy could not be remembered:', error.message); }
    }
}

/**
 * The copies a drive has for the open library, newest first: its own file ('own'), or while there is none, the one
 * from before every profile had its own ('shared') and those of profiles this PC does not have ('other').
 */
async function listLauncherCopies(names, scopeKey, name, list, byPrefix) {
    const newestFirst = (a, b) => String(a.date) < String(b.date) ? 1 : String(a.date) > String(b.date) ? -1 : 0;
    const rows = await list(byPrefix ? PREFIX : name, 'Config');
    const own = rows.filter(row => tagIn(row.filename) === tagIn(name)).sort(newestFirst);
    if (own.length) { names.remember(scopeKey, name); return own.map(row => ({ ...row, kind: 'own' })); }
    const shared = (await list(SHARED, 'Config')).filter(row => !byPrefix || String(row.filename).toLowerCase() === `${SHARED}.json`).sort(newestFirst);
    const others = rows.filter(row => tagIn(row.filename) && !names.usedElsewhere(scopeKey, String(row.filename).replace(/\.json$/i, '')))
        .sort(newestFirst).map(row => ({ ...row, kind: 'other', label: labelIn(row.filename) }));
    return [...shared.map(row => ({ ...row, kind: 'shared' })), ...others];
}

module.exports = { LauncherCopyNames, copyName, tagIn, listLauncherCopies };
