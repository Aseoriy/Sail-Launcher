'use strict';

// Puts mods into a game's folder and takes them out again.
//
// Everything Sail knows about a game's mods lives in <game>/.sail-mods: mods.json (which file belongs to which mod),
// backup/ (files of the game, or of the person, that a mod took the place of) and off/ (files of mods that are off).
// It is all inside the game's folder, so files are only renamed, never copied between drives, and it moves with the game.
//
// A mod's files are copied into .sail-mods first. From there on a change is only renames, and all of them are written to
// mods.json as `busy` before the first one. If Sail stops halfway, the next look at the game takes them back.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const HOME = '.sail-mods';
const MAX_FILES = 50000;
const BAD_NAME = /[<>:"|?*\u0000-\u001f]|[. ]$/;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
const key = file => file.toLowerCase();

// "a\\b/../c" and the like never get through: every part has to be a plain name.
function cleanPath(file) {
    const parts = String(file).replace(/\\/g, '/').split('/').filter(part => part && part !== '.');
    if (!parts.length || parts.some(part => part === '..' || BAD_NAME.test(part) || RESERVED.test(part))) throw new Error(`This mod has a file with a name Sail does not allow: ${String(file).slice(0, 120)}`);
    if (key(parts[0]) === HOME) throw new Error('This mod tries to change Sail\'s own mod records.');
    return parts.join('/');
}

async function exists(file) { try { await fs.promises.lstat(file); return true; } catch (_) { return false; } }

// Windows, and Wine with it, takes "Mods" and "mods" for the same folder; Linux does not. Next to each other, Wine only
// sees one of them, so on Linux a name is first looked for in the spelling the game's folder already has.
const SPELLING = process.platform !== 'win32';
const namesIn = folder => fs.promises.readdir(folder).catch(() => []);
/** `file` (as "a/b/c") the way it is spelled under `root`. What is not there yet is spelled as in `known` (lower case -> spelling), or as asked. */
async function spelled(root, file, known = new Map(), listed = new Map()) {
    if (!SPELLING) return file;
    let at = '';
    for (const part of file.split('/')) {
        if (!listed.has(at)) listed.set(at, await namesIn(path.join(root, at)));
        const names = listed.get(at), wanted = at ? `${at}/${part}` : part;
        const there = names.includes(part) ? part : names.find(name => key(name) === key(part));
        const next = there ? (at ? `${at}/${there}` : there) : known.get(key(wanted)) || wanted;
        if (!known.has(key(next))) known.set(key(next), next);
        at = next;
    }
    return at;
}
const existsIn = async (root, file) => exists(path.join(root, await spelled(root, file)));
// A virus scanner often holds a new file for a moment.
async function retry(action) {
    for (let attempt = 0; ; attempt++) {
        try { return await action(); } catch (error) {
            if (attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) {
                if (['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw new Error((process.platform === 'win32' ? 'Windows' : 'The system') + ' would not let Sail change a file in the game\'s folder. Close the game and try again.');
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 80 * 2 ** attempt));
        }
    }
}

// All files under a folder as "a/b/c". Links are refused: they could point anywhere.
async function listFiles(folder) {
    const found = [];
    const walk = async (at, prefix) => {
        for (const entry of await fs.promises.readdir(at, { withFileTypes: true })) {
            const name = prefix + entry.name;
            if (entry.isSymbolicLink()) throw new Error('This mod contains a link to another folder, so Sail did not install it.');
            if (entry.isDirectory()) await walk(path.join(at, entry.name), name + '/');
            else if (entry.isFile()) { found.push(name); if (found.length > MAX_FILES) throw new Error('This mod has too many files.'); }
        }
    };
    await walk(folder, '');
    return found;
}

const TEXT_FILE = /\.(?:ini|cfg|conf|config|txt|json|xml|ya?ml|toml|lua|properties)$/i;
async function fileHash(file) {
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file, { highWaterMark: 1024 * 1024 })) hash.update(chunk);
    return hash.digest('hex');
}

class ModStore {
    constructor(root) {
        this.root = path.resolve(root);
        this.home = path.join(this.root, HOME);
        this.queue = Promise.resolve();
    }

    at(...parts) { return path.join(this.root, ...parts); }
    // One change at a time per game.
    run(action) {
        const next = this.queue.then(action);
        this.queue = next.catch(() => {});
        return next;
    }

    async read() {
        let text;
        try { text = await fs.promises.readFile(path.join(this.home, 'mods.json'), 'utf8'); } catch (error) {
            if (error.code === 'ENOENT') return { version: 1, mods: [], busy: null, paused: null };
            throw error;
        }
        let state;
        try { state = JSON.parse(text); } catch (_) { throw new Error('Sail\'s list of this game\'s mods is damaged (.sail-mods/mods.json in the game\'s folder).'); }
        if (!state || state.version !== 1 || !Array.isArray(state.mods)) throw new Error('This game\'s mods were installed by a newer Sail. Update Sail first.');
        return state;
    }
    async write(state) {
        await fs.promises.mkdir(this.home, { recursive: true });
        const file = path.join(this.home, 'mods.json');
        await fs.promises.writeFile(file + '.new', JSON.stringify(state, null, 1));
        await retry(() => fs.promises.rename(file + '.new', file));
    }

    // The folder a file goes in must really be inside the game, also when one of its parents is a link.
    async checkInside(file) {
        const real = await fs.promises.realpath(this.root);
        let parent = path.dirname(file);
        while (!await exists(parent)) parent = path.dirname(parent);
        const relative = path.relative(real, await fs.promises.realpath(parent));
        if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('A folder in this game leads somewhere else, so Sail did not touch it.');
    }
    async move(from, to) {
        await this.checkInside(to);
        await fs.promises.mkdir(path.dirname(to), { recursive: true });
        await retry(() => fs.promises.rename(from, to));
    }
    // Removes the folders that are empty now, never the game's folder itself.
    async tidy(files) {
        const folders = new Set();
        for (const file of files) for (let at = path.posix.dirname(file); at !== '.'; at = path.posix.dirname(at)) folders.add(at);
        for (const folder of [...folders].sort((a, b) => b.length - a.length)) { try { await fs.promises.rmdir(this.at(folder)); } catch (_) { /* Not empty, or already gone. */ } }
    }

    // Takes back a change that was cut off. Going backwards, a rename was done when its new place is filled and its old
    // place is empty; anything else was never reached, and is left alone.
    async recover(state) {
        if (!state.busy) return state;
        const { moves, temp } = state.busy;
        for (const [from, to] of [...moves].reverse()) if (await exists(this.at(to)) && !await exists(this.at(from))) await this.move(this.at(to), this.at(from));
        await this.tidy(moves.map(([, to]) => to));
        state.mods = state.busy.before;
        state.busy = null;
        await this.write(state);
        await this.drop(temp);
        return state;
    }
    async drop(temp) { await fs.promises.rm(this.at(HOME, temp), { recursive: true, force: true, maxRetries: 3 }).catch(() => {}); }

    // moves: [from, to] inside the game's folder, done in order. copies: files from outside, put in the change's own
    // folder first. `temp` is that folder, inside .sail-mods; what is in it when the change is done is thrown away.
    async change(state, { temp, copies = [], moves }, apply) {
        const before = JSON.parse(JSON.stringify(state.mods));
        state.busy = { before, moves, temp, at: Date.now() };
        await this.write(state);
        try {
            for (const { source, to } of copies) {
                await fs.promises.mkdir(path.dirname(this.at(to)), { recursive: true });
                await fs.promises.copyFile(source, this.at(to));
            }
            for (const [from, to] of moves) {
                if (await exists(this.at(to))) throw new Error(`Something is in the way: ${to}`);
                await this.move(this.at(from), this.at(to));
            }
            apply(state);
            const { busy } = state;
            state.busy = null;
            try { await this.write(state); } catch (error) { state.busy = busy; throw error; }
        } catch (error) {
            await this.recover(state);
            throw error;
        }
        await this.tidy(moves.map(([from]) => from));
        await this.drop(temp);
    }
    // The game's update can have replaced a file a mod had replaced. Then the file there is the game's newer one, and the
    // kept old one must not come back. Settings a person changed are not that: those are text.
    async replacedByGame(entry, file) {
        if (!entry.enabled || !file.backup || !file.hash || TEXT_FILE.test(file.path)) return false;
        const at = this.at(file.path);
        try { return (await fs.promises.stat(at)).size !== file.size || await fileHash(at) !== file.hash; } catch (_) { return false; }
    }
    newTemp() { return 'temp-' + crypto.randomBytes(6).toString('hex'); }

    list() { return this.run(async () => (await this.recover(await this.read())).mods); }

    // files: [{ source, path, keep }]; keep marks settings: never written over, and left alone when the mod goes.
    install(mod, files) {
        return this.run(async () => {
            const state = await this.recover(await this.read());
            const old = state.mods.find(entry => entry.id === mod.id);
            const owner = new Map();
            for (const entry of state.mods) if (entry !== old) for (const file of entry.files) if (!file.keep) owner.set(key(file.path), entry);
            const wanted = new Map(), known = new Map(), listed = new Map();
            // Folders of mods that are off are not there now, but come back.
            for (const entry of state.mods) for (const file of entry.files) for (let at = path.posix.dirname(file.path); at !== '.'; at = path.posix.dirname(at)) if (!known.has(key(at))) known.set(key(at), at);
            for (const file of files) { const target = await spelled(this.root, cleanPath(file.path), known, listed); wanted.set(key(target), { source: file.source, path: target, keep: file.keep === true }); }
            if (!wanted.size) throw new Error('There was nothing to install in this mod.');
            for (const [name, file] of wanted) {
                const other = owner.get(name);
                if (other && !file.keep) throw new Error(`“${mod.name}” and “${other.name}” both want ${file.path}. Remove “${other.name}” first if you want this one.`);
            }
            const temp = this.newTemp();
            const moves = [], copies = [], records = [];
            // An update: the old files step aside until the new ones are in place.
            const stepped = new Set(), backups = new Map();
            if (old) for (const file of old.files) {
                if (file.keep) continue;
                if (await this.replacedByGame(old, file)) {
                    // Now the game's own file; the older one kept for it goes.
                    if (await exists(this.at(`${HOME}/backup/${file.path}`))) moves.push([`${HOME}/backup/${file.path}`, `${HOME}/${temp}/older/${file.path}`]);
                    continue;
                }
                const place = old.enabled ? file.path : `${HOME}/off/${old.dir}/${file.path}`;
                if (await exists(this.at(place))) moves.push([place, `${HOME}/${temp}/old/${file.path}`]);
                if (!old.enabled) continue;
                stepped.add(key(file.path));
                if (file.backup) backups.set(key(file.path), file);
            }
            for (const [name, file] of wanted) {
                const there = !stepped.has(name) && await exists(this.at(file.path));
                const record = { path: file.path };
                records.push(record);
                if (file.keep) {
                    record.keep = true;
                    if (there) continue;
                } else if (there) {
                    // A file of the game, or one the person put there: kept safe, and put back when the mod goes.
                    if (!(await fs.promises.lstat(this.at(file.path))).isFile()) throw new Error(`Something is in the way: ${file.path}`);
                    moves.push([file.path, `${HOME}/backup/${file.path}`]);
                    record.backup = true;
                } else if (backups.has(name)) { record.backup = true; backups.delete(name); }
                record.size = (await fs.promises.stat(file.source)).size;
                record.hash = await fileHash(file.source);
                copies.push({ source: file.source, to: `${HOME}/${temp}/new/${file.path}` });
                moves.push([`${HOME}/${temp}/new/${file.path}`, file.path]);
            }
            // Files the new version no longer replaces: the game's own come back.
            for (const file of backups.values()) moves.push([`${HOME}/backup/${file.path}`, file.path]);
            const entry = { ...mod, dir: old ? old.dir : crypto.randomBytes(6).toString('hex'), enabled: true, installedAt: old ? old.installedAt : Date.now(), updatedAt: Date.now(), files: records };
            await this.change(state, { temp, copies, moves }, next => { next.mods = old ? next.mods.map(item => item.id === mod.id ? entry : item) : [...next.mods, entry]; });
            return entry;
        });
    }

    async switchMoves(entry, on, temp, replaced) {
        const moves = [];
        for (const file of entry.files) {
            if (file.keep) continue;
            const off = `${HOME}/off/${entry.dir}/${file.path}`, backup = `${HOME}/backup/${file.path}`;
            if (on) {
                if (!await exists(this.at(off))) continue;
                if (await exists(this.at(file.path))) {
                    if (!file.backup || await exists(this.at(backup))) throw new Error(`Something else put ${file.path} in the game. Remove it, or remove “${entry.name}” and install it again.`);
                    moves.push([file.path, backup]);
                }
                moves.push([off, file.path]);
            } else if (await this.replacedByGame(entry, file)) {
                if (await exists(this.at(backup))) moves.push([backup, `${HOME}/${temp}/older/${file.path}`]);
                replaced.push(file.path); // the mod's own copy is gone, so the file is no longer the mod's
            } else {
                if (await exists(this.at(file.path))) moves.push([file.path, off]);
                if (file.backup && await exists(this.at(backup))) moves.push([backup, file.path]);
            }
        }
        return moves;
    }
    // ids: the mods to switch; the ones already right are left alone.
    setEnabled(ids, on, { paused } = {}) {
        return this.run(async () => {
            const state = await this.recover(await this.read());
            const change = state.mods.filter(entry => ids.includes(entry.id) && entry.enabled !== on);
            const moves = [], replaced = [], temp = this.newTemp();
            for (const entry of change) moves.push(...await this.switchMoves(entry, on, temp, replaced));
            await this.change(state, { temp, moves }, next => { for (const entry of change) { entry.enabled = on; entry.files = entry.files.filter(file => !replaced.includes(file.path)); } if (paused !== undefined) next.paused = paused; });
        });
    }
    paused() { return this.run(async () => (await this.read()).paused || null); }

    remove(ids) {
        return this.run(async () => {
            const state = await this.recover(await this.read());
            const gone = state.mods.filter(entry => ids.includes(entry.id));
            const temp = this.newTemp();
            const moves = [];
            for (const entry of gone) for (const file of entry.files) {
                if (file.keep) continue;
                if (await this.replacedByGame(entry, file)) {
                    if (await exists(this.at(HOME, 'backup', file.path))) moves.push([`${HOME}/backup/${file.path}`, `${HOME}/${temp}/older/${file.path}`]);
                    continue;
                }
                const place = entry.enabled ? file.path : `${HOME}/off/${entry.dir}/${file.path}`;
                if (await exists(this.at(place))) moves.push([place, `${HOME}/${temp}/${entry.dir}/${file.path}`]);
                if (entry.enabled && file.backup && await exists(this.at(HOME, 'backup', file.path))) moves.push([`${HOME}/backup/${file.path}`, file.path]);
            }
            await this.change(state, { temp, moves }, next => { next.mods = next.mods.filter(entry => !gone.includes(entry)); if (!next.mods.length) next.paused = null; });
            if (!state.mods.length) await fs.promises.rm(this.home, { recursive: true, force: true }).catch(() => {});
        });
    }
}

module.exports = { ModStore, cleanPath, listFiles, exists, existsIn, HOME };
