'use strict';

// What Steam says about each game, kept on this device so a game's page is complete the moment it opens.
// Steam is asked when nothing is known yet, and behind the page once the copy is a day old. Nothing here is synced.

const DB_NAME = 'sail-steam-details';
const STORE = 'games';
const FRESH_MS = 24 * 60 * 60 * 1000;
const MAX_KEPT = 400;
const incomplete = entry => entry.data.short_description === undefined; // kept by an older Sail
const FIELDS = ['name', 'detailed_description', 'short_description', 'supported_languages', 'header_image', 'pc_requirements', 'developers',
    'publishers', 'categories', 'screenshots', 'recommendations', 'release_date', 'metacritic'];

function keptPart(data) {
    const kept = {};
    for (const field of FIELDS) if (data[field] !== undefined) kept[field] = data[field];
    if (Array.isArray(kept.screenshots)) kept.screenshots = kept.screenshots.slice(0, 12);
    kept.short_description = String(kept.short_description || '');
    return kept;
}

/**
 * @param {IDBFactory|null} indexedDB without it, answers last until the launcher closes
 * @param {(appId: string, language: string) => Promise<object>} request asks Steam
 */
function createSteamDetails({ indexedDB, request, now = Date.now, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
    const known = new Map(); // key -> { key, at, data }
    const asking = new Map();
    const keyOf = (appId, language) => `${appId}:${language || 'english'}`;

    const database = !indexedDB ? Promise.resolve(null) : new Promise(resolve => {
        try {
            const opening = indexedDB.open(DB_NAME, 1);
            opening.onupgradeneeded = () => opening.result.createObjectStore(STORE, { keyPath: 'key' });
            opening.onsuccess = () => resolve(opening.result);
            opening.onerror = opening.onblocked = () => resolve(null);
        } catch (_) { resolve(null); }
    });
    const loaded = database.then(db => db && new Promise(resolve => {
        const reading = db.transaction(STORE).objectStore(STORE).getAll();
        reading.onsuccess = () => {
            for (const entry of reading.result) if (entry && entry.data && !known.has(entry.key)) known.set(entry.key, entry);
            resolve();
        };
        reading.onerror = () => resolve();
    })).catch(() => {});

    async function keep(entry) {
        known.set(entry.key, entry);
        const extra = known.size > MAX_KEPT ? [...known.values()].sort((a, b) => a.at - b.at).slice(0, known.size - MAX_KEPT) : [];
        extra.forEach(old => known.delete(old.key));
        const db = await database;
        if (!db) return;
        const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
        store.put(entry);
        extra.forEach(old => store.delete(old.key));
    }

    function ask(appId, language) {
        const key = keyOf(appId, language);
        if (asking.has(key)) return asking.get(key);
        const pending = (async () => {
            const reply = await request(String(appId), language || 'english');
            const entry = reply && reply[appId];
            if (!entry || !entry.success || !entry.data) throw Object.assign(new Error('Steam has no details for this game.'), { answered: true });
            const data = keptPart(entry.data);
            keep({ key, at: now(), data }).catch(() => {}); // still known until the launcher closes
            return data;
        })().finally(() => asking.delete(key));
        asking.set(key, pending);
        return pending;
    }

    /** What is known right now, or null. An old answer is renewed for the next visit. */
    function peek(appId, language) {
        const entry = known.get(keyOf(appId, language));
        if (!entry) return null;
        if (now() - entry.at > FRESH_MS || incomplete(entry)) ask(appId, language).catch(() => {});
        return entry.data;
    }

    /** Whether Steam lists a Workshop for the game: true, false, or null when that is not known yet. Asks nothing. */
    function hasWorkshop(appId) {
        for (const [key, { data }] of known) if (key.startsWith(`${appId}:`) && Array.isArray(data.categories)) return data.categories.some(entry => Number(entry.id) === 30);
        return null;
    }

    async function get(appId, language) {
        await loaded;
        return peek(appId, language) || ask(appId, language);
    }

    /** Asks ahead for the games that nothing is known about, one at a time. Stops when Steam can't be reached. */
    async function prepare(appIds, language) {
        await loaded;
        let failures = 0;
        let missing = appIds.filter(appId => { const entry = known.get(keyOf(appId, language)); return !entry || incomplete(entry); });
        // With nothing missing one answer is renewed anyway: finding Steam's address can take Windows over 10 seconds,
        // which would otherwise be left for the next new game.
        if (!missing.length) missing = appIds.slice(0, 1);
        for (const appId of missing) {
            try { await ask(appId, language); failures = 0; } catch (error) { if (!error.answered && ++failures >= 3) return; }
            await wait(1500);
        }
    }

    return Object.freeze({ peek, get, prepare, loaded, hasWorkshop });
}

module.exports = { createSteamDetails, FRESH_MS, MAX_KEPT };
