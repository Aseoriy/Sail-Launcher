'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Cloud saves are kept in a folder with the game's name. Two games with the same name must not share it, and a renamed
// game must still find its saves. This PC remembers in a small file under which names it has kept each game's saves.

const MAX_NAMES = 12;

function plainName(name) {
    return String(name || 'Game').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '').slice(0, 120) || 'Game';
}
const tagOf = text => crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 8);
const ownName = (game, tag = tagOf(game.id)) => `${plainName(game.name)} [${tag}]`;
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const has = (names, name) => names.some(item => same(item, name));

class CloudSaveNames {
    constructor(file, fileSystem = fs) { this.file = file; this.fs = fileSystem; this.data = null; }
    load() {
        if (this.data) return this.data;
        try { this.data = JSON.parse(this.fs.readFileSync(this.file, 'utf8')).libraries; } catch (_) { /* none yet, or unreadable */ }
        if (!this.data || typeof this.data !== 'object' || Array.isArray(this.data)) this.data = {};
        return this.data;
    }
    library(libraryId) {
        const data = this.load();
        return Object.hasOwn(data, libraryId) ? data[libraryId] : (data[libraryId] = {});
    }
    save() {
        try {
            this.fs.mkdirSync(path.dirname(this.file), { recursive: true });
            this.fs.writeFileSync(this.file + '.new', JSON.stringify({ libraries: this.data }), { mode: 0o600 });
            this.fs.renameSync(this.file + '.new', this.file);
        } catch (error) { console.warn('Cloud save names could not be remembered:', error.message); }
    }
    entry(libraryId, gameId) {
        const library = this.library(libraryId), saved = Object.hasOwn(library, gameId) ? library[gameId] : null;
        return { names: Array.isArray(saved?.names) ? saved.names.filter(name => typeof name === 'string') : [], own: saved?.own === true,
            tag: /^[0-9a-f]{8}$/.test(saved?.tag || '') ? saved.tag : '' };
    }
    /** What games in other libraries (another profile, say) on this PC save under. */
    elsewhere(libraryId) {
        return Object.entries(this.load()).filter(([id]) => id !== libraryId).flatMap(([id, library]) => Object.keys(library || {})
            .map(gameId => ({ gameId, ...this.entry(id, gameId) })).filter(item => item.names.length).map(item => ({ gameId: item.gameId, name: item.names[0], tag: item.tag })));
    }
    /** A copy of a game in another library has the same id, so its mark needs the library too. */
    tagFor(libraryId, gameId) {
        const saved = this.entry(libraryId, gameId).tag;
        if (saved) return saved;
        return this.elsewhere(libraryId).some(item => item.gameId === gameId) ? tagOf(`${libraryId}\n${gameId}`) : tagOf(gameId);
    }
    /** The name every game of the library saves under. Of two games with one name, the one that had it first keeps it. */
    current(libraryId, games) {
        const result = new Map(), taken = new Set(), elsewhere = this.elsewhere(libraryId).map(item => item.name);
        const rank = game => [has(this.entry(libraryId, String(game.id)).names, plainName(game.name)) ? 0 : 1, String(game.addedAt || ''), String(game.id)];
        const ordered = [...games].map(game => ({ game, rank: rank(game) })).sort((a, b) => {
            for (let index = 0; index < 3; index++) if (a.rank[index] !== b.rank[index]) return a.rank[index] < b.rank[index] ? -1 : 1;
            return 0;
        });
        for (const { game } of ordered) {
            const id = String(game.id), plain = plainName(game.name), entry = this.entry(libraryId, id);
            const own = entry.own || taken.has(plain.toLowerCase()) || !has(entry.names, plain) && has(elsewhere, plain);
            if (!own) taken.add(plain.toLowerCase());
            result.set(id, own ? ownName(game, this.tagFor(libraryId, id)) : plain);
        }
        return result;
    }
    /** Notes the present names, so a later rename still finds what was saved under them. */
    remember(libraryId, games) {
        const current = this.current(libraryId, games), library = this.library(libraryId);
        let changed = false;
        for (const game of games) {
            const id = String(game.id), entry = this.entry(libraryId, id), name = current.get(id), own = name !== plainName(game.name);
            if (has(entry.names, name) && entry.own === own) continue;
            library[id] = { names: [name, ...entry.names.filter(item => !same(item, name))].slice(0, MAX_NAMES), ...(own ? { own: true, tag: this.tagFor(libraryId, id) } : {}) };
            changed = true;
        }
        if (changed) this.save();
        return current;
    }
    nameFor(libraryId, games, gameId) { return this.remember(libraryId, games).get(String(gameId)); }
    /** Where to look for a game's saves: `own` holds only this game's; `shared` counts while `own` is empty. */
    placesFor(libraryId, games, gameId) {
        const current = this.remember(libraryId, games), id = String(gameId), entry = this.entry(libraryId, id);
        const game = games.find(item => String(item.id) === id);
        const others = [...[...current].filter(([other]) => other !== id).map(([, name]) => name), ...this.elsewhere(libraryId).map(item => item.name)];
        const tag = this.tagFor(libraryId, id), isOwn = name => name.endsWith(` [${tag}]`);
        const own = [...new Set([...entry.names.filter(isOwn), ownName(game, tag)])];
        const shared = entry.own ? [] : entry.names.filter(name => !isOwn(name) && !has(others, name));
        return { own, shared };
    }
    /** Another PC already keeps this game's saves apart; do the same here. */
    keepApart(libraryId, gameId) {
        const entry = this.entry(libraryId, String(gameId));
        if (entry.own) return;
        this.library(libraryId)[String(gameId)] = { names: entry.names, own: true, tag: this.tagFor(libraryId, String(gameId)) };
        this.save();
    }
}

/** All versions of a game's saves, newest first. `list(name)` asks the provider for one name. */
async function listGameSaves(names, { libraryId, games, gameId, list }) {
    const { own, shared } = names.placesFor(libraryId, games, gameId);
    const [ownRows, sharedRows] = await Promise.all([own, shared].map(async places => (await Promise.all(places.map(list))).flat()));
    if (ownRows.length) names.keepApart(libraryId, gameId);
    const stamp = row => /_save_(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})\.zip$/.exec(String(row.filename || row.name || ''))?.[1] || '';
    return (ownRows.length ? ownRows : sharedRows).sort((a, b) => stamp(a) < stamp(b) ? 1 : stamp(a) > stamp(b) ? -1 : 0);
}

module.exports = { CloudSaveNames, listGameSaves, plainName, ownName };
