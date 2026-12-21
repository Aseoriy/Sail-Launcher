'use strict';

// Steam store names and artwork for library games.
//
// Newer Steam games keep their art in hashed folders (apps/<id>/<hash>/library_hero.jpg), so the plain
// apps/<id>/library_hero.jpg link Sail used to build is missing for them and the game page fell back to
// the small 460x215 header. Steam's IStoreBrowseService/GetItems lists the real file paths.
//
// Steam's install manifests also carry the developer's internal name ("PUKEY GODDESS SHOT TRICK"),
// not the store name ("Drunken Goddess Reflux"), so imported games are renamed to the store name
// unless the user has renamed them already.

const ART_ROOT = 'https://shared.akamai.steamstatic.com/store_item_assets/';
const IMPORT_SOURCES = new Set(['steam-import', 'steam-import-linux']);
const APP_ID = /^[1-9]\d{0,11}$/;
const PORTRAIT_CACHE_KEY = 'sailSteamStorePortraits';
const PORTRAIT_CACHE_LIMIT = 3000;
const BATCH_SIZE = 50;

function cleanName(value) {
    return String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 160);
}

function assetUrl(assets, key) {
    const format = String(assets && assets.asset_url_format || '');
    const file = String(assets && assets[key] || '');
    if (!/^steam\/apps\/\d{1,12}\/\$\{FILENAME\}(?:\?t=\d{1,12})?$/.test(format)) return '';
    if (!/^(?:[0-9a-f]{40}\/)?[a-z0-9_]{1,64}\.(?:jpg|png)$/i.test(file)) return '';
    return ART_ROOT + format.replace('${FILENAME}', file);
}

// One GetItems answer -> Map(appId -> { name, hero, header, portrait }). Apps Steam does not know are left out.
function storeInfoMap(json) {
    const items = json && json.response && Array.isArray(json.response.store_items) ? json.response.store_items : [];
    const result = new Map();
    for (const item of items) {
        if (!item || item.success !== 1) continue;
        const appId = String(item.appid || item.id || '');
        if (!APP_ID.test(appId)) continue;
        const assets = item.assets || {};
        result.set(appId, {
            name: cleanName(item.name),
            hero: assetUrl(assets, 'library_hero'),
            header: assetUrl(assets, 'header'),
            portrait: assetUrl(assets, 'library_capsule_2x') || assetUrl(assets, 'library_capsule')
        });
    }
    return result;
}

// True when the link came from the Steam store for this app: either a hashed folder (newer games)
// or the store's ?t= version stamp (older games keep the plain path). Links Sail built itself have neither.
function hasStoreArt(url, appId) {
    const match = /\/steam\/apps\/(\d{1,12})\/(?:([0-9a-f]{40})\/)?[a-z0-9_]{1,64}\.(?:jpg|png)(\?t=\d{1,12})?$/i.exec(String(url || ''));
    return !!match && (!!match[2] || !!match[3]) && (appId === undefined || match[1] === String(appId));
}

function importedUnderManifestName(game) {
    return !!game && IMPORT_SOURCES.has(game.source) && !!game.sourceTitle && game.name === game.sourceTitle;
}

function needsStoreInfo(game, portraits) {
    if (!game || !APP_ID.test(String(game.steamAppId || ''))) return false;
    return !hasStoreArt(game.steamHeroUrl, game.steamAppId)
        || importedUnderManifestName(game)
        || !!(portraits && !portraits.has(String(game.steamAppId)));
}

// Returns true when the game changed.
function applyStoreInfo(game, info) {
    if (!game || !info) return false;
    const appId = String(game.steamAppId || '');
    let changed = false;
    // A game with no library hero keeps showing its header, which is what the page fell back to anyway.
    const hero = info.hero || info.header;
    if (hero && game.steamHeroUrl !== hero && !hasStoreArt(game.steamHeroUrl, appId)) { game.steamHeroUrl = hero; changed = true; }
    if (info.header && game.steamImageUrl !== info.header && !hasStoreArt(game.steamImageUrl, appId)) { game.steamImageUrl = info.header; changed = true; }
    if (info.name && importedUnderManifestName(game) && info.name !== game.name) { game.name = info.name; changed = true; }
    return changed;
}

function batches(ids) {
    const unique = [...new Set(ids.map(String).filter(id => APP_ID.test(id)))];
    const result = [];
    for (let i = 0; i < unique.length; i += BATCH_SIZE) result.push(unique.slice(i, i + BATCH_SIZE));
    return result;
}

function loadPortraitCache(storage) {
    try {
        const raw = JSON.parse(storage.getItem(PORTRAIT_CACHE_KEY) || '{}');
        const cache = new Map();
        for (const [appId, url] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
            if (APP_ID.test(appId) && typeof url === 'string' && (!url || url.startsWith(ART_ROOT))) cache.set(appId, url);
        }
        return cache;
    } catch (_) {
        return new Map();
    }
}

function savePortraitCache(storage, cache) {
    try {
        const entries = [...cache].slice(-PORTRAIT_CACHE_LIMIT);
        storage.setItem(PORTRAIT_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch (_) {}
}

// Add Game search: Steam Community's app search misses newer games, so the store search is asked too.
// Rows are { appid, name, logo, icon }; exact and prefix matches come first, otherwise the order is kept.
function mergeSearchResults(query, communityItems, storeJson) {
    const rows = [];
    const seen = new Set();
    const add = (appid, name, logo, icon) => {
        const id = String(appid || '');
        if (!APP_ID.test(id) || seen.has(id)) return;
        seen.add(id);
        rows.push({ appid: id, name: String(name || '').slice(0, 256), logo: logo || '', icon: icon || '' });
    };
    const store = storeJson && Array.isArray(storeJson.items) ? storeJson.items : [];
    for (const item of store) if (item && (!item.type || item.type === 'app')) add(item.id, item.name, item.tiny_image, '');
    for (const item of Array.isArray(communityItems) ? communityItems : []) if (item) add(item.appid, item.name, item.logo, item.icon);
    const wanted = String(query || '').trim().toLocaleLowerCase('en-US');
    const rank = row => {
        const name = row.name.toLocaleLowerCase('en-US');
        return name === wanted ? 0 : name.startsWith(wanted) ? 1 : 2;
    };
    return rows.map((row, index) => ({ row, index }))
        .sort((a, b) => rank(a.row) - rank(b.row) || a.index - b.index)
        .map(entry => entry.row)
        .slice(0, 50);
}

module.exports = {
    BATCH_SIZE,
    PORTRAIT_CACHE_KEY,
    applyStoreInfo,
    assetUrl,
    batches,
    hasStoreArt,
    loadPortraitCache,
    mergeSearchResults,
    needsStoreInfo,
    savePortraitCache,
    storeInfoMap
};
