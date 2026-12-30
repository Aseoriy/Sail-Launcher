'use strict';

// What this PC remembers about a synced library, so two PCs can be put together without losing or doubling anything:
// - play:    sessions played here that were not yet seen in another copy, { gameId: { sessionId: [seconds, idleSeconds] } }
// - removed: games removed here and when, { gameId: milliseconds }
// - cloud:   the games each kind of cloud copy held the last time it was read, { channel: [gameId] }
// Kept on this PC only: older Sails refuse a synced library with fields they don't know.

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_PLAY = 40;
const MAX_REMOVED = 5000;
// A game's list of session IDs holds the newest 50. When it is full, an older session can have dropped out of it.
const SESSION_LIST = 50;
// PCs upload their whole library. One that was open while a game was added elsewhere does not have it yet.
const SETTLED_MS = 7 * 24 * 3600 * 1000;
const STORE_IDS = ['steamAppId', 'epicId', 'gogId'];
const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);
const sessionIds = game => Array.isArray(game && game.playtimeSessionIds) ? game.playtimeSessionIds.map(String) : [];
const seconds = value => Math.max(0, Number(value) || 0);

function emptyMemory() { return { schemaVersion: 1, play: {}, removed: {}, cloud: {} }; }

/** Damaged or unknown contents are dropped: without them a merge only falls back to the bigger play time. */
function readMemory(document) {
    const memory = emptyMemory();
    if (!plain(document) || document.schemaVersion !== 1) return memory;
    for (const [gameId, sessions] of Object.entries(plain(document.play) ? document.play : {})) {
        if (!ID.test(gameId) || !plain(sessions)) continue;
        const kept = Object.entries(sessions).filter(([id, value]) => ID.test(id) && Array.isArray(value) && value.length === 2
            && value.every(number => Number.isFinite(number) && number >= 0)).slice(-MAX_PLAY);
        if (kept.length) memory.play[gameId] = Object.fromEntries(kept);
    }
    for (const [gameId, at] of Object.entries(plain(document.removed) ? document.removed : {})) if (ID.test(gameId) && Number.isFinite(at)) memory.removed[gameId] = at;
    for (const [channel, ids] of Object.entries(plain(document.cloud) ? document.cloud : {})) if (ID.test(channel) && Array.isArray(ids)) memory.cloud[channel] = ids.map(String).filter(id => ID.test(id));
    return memory;
}

/** Notes sessions that were just added to games, and forgets removals of games that are back. True when it changed. */
function noteCapture(memory, before, after) {
    let changed = false;
    const old = new Map(before.map(game => [String(game.id), game]));
    for (const game of after) {
        const id = String(game.id);
        if (Object.hasOwn(memory.removed, id)) { delete memory.removed[id]; changed = true; }
        const previous = old.get(id);
        if (!previous || previous === game) continue;
        const known = new Set(sessionIds(previous)), added = sessionIds(game).filter(item => !known.has(item) && ID.test(item));
        const gained = seconds(game.playtime) - seconds(previous.playtime);
        if (!added.length || gained <= 0) continue;
        const sessions = memory.play[id] || {};
        sessions[added.at(-1)] = [gained, Math.min(gained, Math.max(0, seconds(game.idlePlaytime) - seconds(previous.idlePlaytime)))];
        memory.play[id] = Object.fromEntries(Object.entries(sessions).slice(-MAX_PLAY));
        changed = true;
    }
    return changed;
}

function noteRemoved(memory, gameId, at) {
    memory.removed[String(gameId)] = at;
    delete memory.play[String(gameId)];
    const all = Object.entries(memory.removed);
    if (all.length > MAX_REMOVED) memory.removed = Object.fromEntries(all.sort((left, right) => left[1] - right[1]).slice(-MAX_REMOVED));
}

/** Drops the sessions the other copy already counts, and the ones too old to tell. */
function dropCountedPlay(memory, localGames, remoteGames) {
    const local = new Map(localGames.map(game => [String(game.id), new Set(sessionIds(game))]));
    const remote = new Map(remoteGames.map(game => [String(game.id), sessionIds(game)]));
    for (const [gameId, sessions] of Object.entries(memory.play)) {
        const own = local.get(gameId), other = remote.get(gameId);
        if (!own) { delete memory.play[gameId]; continue; }
        if (!other) continue;
        // A full list that still holds an older session of this PC cannot have dropped a newer one: the other PC never saw it.
        const order = [...own], known = new Set(other);
        const dropped = id => other.length >= SESSION_LIST && !order.slice(0, order.indexOf(id)).some(item => known.has(item));
        for (const id of Object.keys(sessions)) if (!own.has(id) || known.has(id) || dropped(id)) delete sessions[id];
        if (!Object.keys(sessions).length) delete memory.play[gameId];
    }
}

/** Both PCs' play time: the bigger total without what only this PC played, plus that. */
function mergedPlay(own, other, sessions, key) {
    const index = key === 'idlePlaytime' ? 1 : 0;
    const only = Object.values(sessions || {}).reduce((sum, value) => sum + value[index], 0);
    return Math.max(seconds(other && other[key]), seconds(own && own[key]) - only) + only;
}

/** Games removed on this PC stay out of it, unless they were played or added elsewhere afterwards. */
function withoutRemoved(memory, remoteGames) {
    return remoteGames.filter(game => {
        const at = memory.removed[String(game.id)];
        return at === undefined || seconds(game.lastPlayed) > at || seconds(game.addedAt) > at;
    });
}

/**
 * Games that were in this cloud copy before and are gone from it now: another PC removed them. A game this PC has
 * set up or played since stays. When most of the library is gone at once something else is wrong, and nothing is removed.
 */
function removedElsewhere(memory, channel, localGames, remoteGames, inUse, now = Date.now()) {
    const known = memory.cloud[channel];
    if (!known || !remoteGames.length) return [];
    const before = new Set(known), there = new Set(remoteGames.map(game => String(game.id)));
    const gone = localGames.filter(game => before.has(String(game.id)) && !there.has(String(game.id)));
    if (gone.length > 5 && gone.length > localGames.length / 2) return [];
    return gone.filter(game => now - seconds(game.addedAt) > SETTLED_MS && !memory.play[String(game.id)] && !inUse(String(game.id)));
}

/** The same store game added on both PCs before they first synced: [{ from: local ID, to: cloud ID }]. */
function sameStoreGames(localGames, remoteGames) {
    const localIds = new Set(localGames.map(game => String(game.id))), remoteIds = new Set(remoteGames.map(game => String(game.id)));
    const pairs = [], used = new Set();
    for (const key of STORE_IDS) {
        for (const game of localGames) {
            const store = String(game[key] || '');
            if (!store || remoteIds.has(String(game.id)) || used.has(String(game.id))) continue;
            const same = remoteGames.filter(item => String(item[key] || '') === store);
            if (same.length !== 1 || localIds.has(String(same[0].id)) || localGames.filter(item => String(item[key] || '') === store).length !== 1) continue;
            used.add(String(game.id));
            pairs.push({ from: String(game.id), to: String(same[0].id), steamAppId: key === 'steamAppId' ? store : '' });
        }
    }
    return pairs;
}

module.exports = { emptyMemory, readMemory, noteCapture, noteRemoved, dropCountedPlay, mergedPlay, withoutRemoved, removedElsewhere, sameStoreGames };
