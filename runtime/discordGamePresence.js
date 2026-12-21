'use strict';

// Shows the game being played in Discord the way Discord shows a game it detects by itself ("Playing <game>" with
// the game's own icon), instead of "Playing Sail Launcher". Discord publishes the games it knows, each with its own
// application ID; while a game runs, Sail sets the activity under that game's ID. Games Discord does not know fall
// back to Sail's own activity with the game's name and Steam cover art.

const fs = require('node:fs');
const path = require('node:path');

const DETECTABLE_URL = 'https://discord.com/api/v9/applications/detectable';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const RETRY_MS = 60 * 60 * 1000;
const APP_ID = /^\d{5,25}$/;
const STEAM_ID = /^[1-9]\d{0,9}$/;

function normalizeName(value) {
    return String(value || '').normalize('NFKD').toLowerCase().replace(/[̀-ͯ]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
}

// Keeps only what Sail needs from Discord's list (about 13 MB) so the cache stays small.
function buildDetectableIndex(list) {
    const steam = {}, names = {};
    for (const app of Array.isArray(list) ? list : []) {
        if (!app || !APP_ID.test(String(app.id || '')) || typeof app.name !== 'string' || !app.name.trim()) continue;
        const entry = [String(app.id), app.name.trim().slice(0, 128)];
        for (const sku of Array.isArray(app.third_party_skus) ? app.third_party_skus : []) {
            if (sku && sku.distributor === 'steam' && STEAM_ID.test(String(sku.id || '')) && !steam[sku.id]) steam[String(sku.id)] = entry;
        }
        for (const name of [app.name, ...(Array.isArray(app.aliases) ? app.aliases : [])]) {
            const key = normalizeName(name);
            if (key.length >= 3 && !names[key]) names[key] = entry;
        }
    }
    return { steam, names };
}

function findInIndex(index, { steamAppId, name } = {}) {
    if (!index) return null;
    const hit = STEAM_ID.test(String(steamAppId || '')) && index.steam && index.steam[String(steamAppId)]
        || (normalizeName(name).length >= 3 && index.names && index.names[normalizeName(name)]);
    return hit ? { id: hit[0], name: hit[1] } : null;
}

function createDetectableLookup({ cacheFile, fetchList = defaultFetchList, now = Date.now, fileSystem = fs } = {}) {
    let cached = null, loading = null, lastFailure = 0;
    function readCache() {
        if (cached) return cached;
        try {
            const data = JSON.parse(fileSystem.readFileSync(cacheFile, 'utf8'));
            if (data && Number.isFinite(data.fetchedAt) && data.index && data.index.steam && data.index.names) cached = data;
        } catch (_) { /* no cache yet */ }
        return cached;
    }
    async function refresh() {
        const index = buildDetectableIndex(await fetchList());
        if (!Object.keys(index.names).length) throw new Error('Discord returned no games.');
        cached = { fetchedAt: now(), index };
        try {
            fileSystem.mkdirSync(path.dirname(cacheFile), { recursive: true });
            fileSystem.writeFileSync(cacheFile, JSON.stringify(cached), { mode: 0o600 });
        } catch (_) { /* the list still works for this run */ }
        return cached;
    }
    async function find(game) {
        let data = readCache();
        const stale = !data || now() - data.fetchedAt > MAX_AGE_MS;
        const missing = data && !findInIndex(data.index, game) && now() - data.fetchedAt > RETRY_MS;
        if ((stale || missing) && now() - lastFailure > RETRY_MS) {
            loading = loading || refresh().catch(error => { lastFailure = now(); console.warn('Discord game list unavailable:', error.message); return null; })
                .finally(() => { loading = null; });
            data = (await loading) || data;
        }
        return data ? findInIndex(data.index, game) : null;
    }
    return { find };
}

async function defaultFetchList() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
        const response = await fetch(DETECTABLE_URL, { signal: controller.signal, headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
    } finally { clearTimeout(timer); }
}

// Steam's portrait art crops well into Discord's square image.
function steamCoverUrl(steamAppId) {
    return STEAM_ID.test(String(steamAppId || '')) ? `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${steamAppId}/library_600x900.jpg` : '';
}

// The activity sent under Sail's own Discord app when Discord does not know the game. status_display_type 2 makes
// the member list read "Playing <game>" instead of "Playing Sail Launcher".
function sailGameActivity(game, websiteUrl) {
    const name = String(game.name || 'a game').slice(0, 128);
    const cover = /^https:\/\//.test(String(game.cover || '')) ? String(game.cover) : steamCoverUrl(game.steamAppId);
    return {
        details: name.length >= 2 ? name : `${name} `,
        state: 'via Sail Launcher',
        timestamps: { start: Math.round(Number(game.startedAt) || Date.now()) },
        ...(cover ? { assets: { large_image: cover, large_text: name } } : {}),
        buttons: [{ label: 'Sail Launcher', url: websiteUrl }],
        status_display_type: 2,
        instance: false
    };
}

// Holds the connection made under the game's own Discord ID.
// onLost runs when Discord closes the game's connection on its own, so the caller can show the game again.
function createGameClientPresence({ createClient, log = () => {}, onLost = () => {} }) {
    let current = null;
    async function close() {
        const previous = current; current = null;
        if (!previous) return;
        try { await previous.client.clearActivity(); } catch (_) { /* already gone */ }
        try { await previous.client.destroy(); } catch (_) { /* already gone */ }
    }
    async function show(appId, game) {
        if (current && current.appId !== appId) await close();
        if (!current) {
            const client = createClient();
            const entry = { appId, client };
            current = entry;
            client.on('disconnected', () => { if (current === entry) { current = null; log('Discord closed the game activity.'); onLost(appId); } });
            try { await client.login({ clientId: appId }); }
            catch (error) { if (current === entry) current = null; log(`Discord did not accept the game's activity: ${error.message}`); try { await client.destroy(); } catch (_) {} return false; }
        }
        try {
            await current.client.setActivity({ startTimestamp: Math.round(Number(game.startedAt) || Date.now()), instance: false });
            return true;
        } catch (error) { log(`Discord game activity failed: ${error.message}`); await close(); return false; }
    }
    return { show, close, active: () => current && current.appId };
}

module.exports = { DETECTABLE_URL, normalizeName, buildDetectableIndex, findInIndex, createDetectableLookup, steamCoverUrl, sailGameActivity, createGameClientPresence };
