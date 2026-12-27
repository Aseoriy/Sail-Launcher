'use strict';

// Thunderstore's public API, and its open list of games with the install rules for each of them.

const fs = require('fs');
const path = require('path');

const SITE = 'https://thunderstore.io';
const RULES_URL = `${SITE}/api/experimental/schema/dev/latest/`;
const RULES_MAX_AGE = 3 * 24 * 3600 * 1000;
const NAME = /^[A-Za-z0-9_.]{1,128}$/;
const VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/;

const plain = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
// "Team-Name" or "Team-Name-1.2.3". Neither part can hold a dash.
function splitId(id) {
    const parts = String(id).split('-');
    if (parts.length < 2 || parts.length > 3 || !NAME.test(parts[0]) || !NAME.test(parts[1]) || parts[2] !== undefined && !VERSION.test(parts[2])) throw new Error(`Unknown mod: ${String(id).slice(0, 120)}`);
    return { namespace: parts[0], name: parts[1], version: parts[2] || '' };
}
function newer(a, b) {
    const [x, y] = [a, b].map(version => String(version).split('.').map(Number));
    for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    return false;
}

// The part of the public data that is used here, for the games it can install mods in (BepInEx ones).
function readRules(data) {
    const games = [];
    for (const entry of Object.values(data.games || {})) {
        for (const game of entry.r2modman || []) {
            if (game.packageLoader !== 'bepinex' || game.gameInstanceType !== 'game' || !(game.installRules || []).length) continue;
            const community = /\/c\/([a-z0-9-]+)\//.exec(game.packageIndex || '');
            games.push({
                community: community ? community[1] : 'riskofrain2', name: game.meta.displayName,
                steam: (game.distributions || []).filter(item => item.platform === 'steam').map(item => String(item.identifier)),
                exe: game.exeNames || [], rules: game.installRules.map(({ route, defaultFileExtensions, trackingMethod, isDefaultLocation }) => ({ route, defaultFileExtensions, trackingMethod, isDefaultLocation })),
                exclude: game.relativeFileExclusions || []
            });
        }
    }
    const loaders = (data.modloaderPackages || []).filter(item => item.loader === 'bepinex').map(item => ({ id: item.packageId, root: item.rootFolder || '' }));
    if (games.length < 50 || !loaders.length) throw new Error('Thunderstore\'s list of games could not be read.');
    return { games, loaders };
}

async function get(url, { signal, type = 'json', seconds = 20 } = {}) {
    for (let attempt = 0; ; attempt++) {
        try {
            const answer = await fetch(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(seconds * 1000)]) : AbortSignal.timeout(seconds * 1000), credentials: 'omit', referrerPolicy: 'no-referrer' });
            if (answer.status === 404) throw Object.assign(new Error('Thunderstore no longer has this.'), { final: true });
            if (answer.status === 429) throw Object.assign(new Error('Thunderstore asks for a short break. Try again in a minute.'), { final: true });
            if (!answer.ok) throw new Error(`Thunderstore did not answer (${answer.status}). Try again in a moment.`);
            return type === 'raw' ? answer : await answer.json();
        } catch (error) {
            if (signal && signal.aborted || error.final) throw error;
            if (attempt >= 1) throw /^Thunderstore/.test(error.message) ? error : new Error('Sail could not reach Thunderstore. Check your internet connection and try again.');
            await new Promise(resolve => setTimeout(resolve, 600));
        }
    }
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

class Thunderstore {
    constructor({ folder }) {
        this.cacheFile = path.join(folder, 'thunderstore-games.json');
        this.packages = new Map();
        this.filterCache = new Map();
    }

    // Read once per start; from disk first, and fetched again in the background when that copy is a few days old.
    rules() {
        if (!this.rulesPromise) this.rulesPromise = this.loadRules().catch(error => { this.rulesPromise = null; throw error; });
        return this.rulesPromise;
    }
    async loadRules() {
        let saved = null;
        try { saved = JSON.parse(await fs.promises.readFile(this.cacheFile, 'utf8')); } catch (_) { /* First use, or damaged: fetched below. */ }
        const refresh = async () => {
            const rules = readRules(await get(RULES_URL, { seconds: 60 }));
            await fs.promises.mkdir(path.dirname(this.cacheFile), { recursive: true });
            await fs.promises.writeFile(this.cacheFile, JSON.stringify({ at: Date.now(), ...rules }));
            return rules;
        };
        if (!saved || !Array.isArray(saved.games) || !Array.isArray(saved.loaders)) return refresh();
        if (Date.now() - saved.at > RULES_MAX_AGE) refresh().then(rules => { this.rulesPromise = Promise.resolve(rules); }, () => {});
        return saved;
    }
    // By Steam number when the game has one, else by its name.
    async gameFor(game) {
        const { games } = await this.rules();
        return (game.steamAppId ? games.find(item => item.steam.includes(game.steamAppId)) : games.find(item => plain(item.name) === plain(game.name))) || null;
    }

    async filters(community) {
        if (!this.filterCache.has(community)) {
            const found = await get(`${SITE}/api/cyberstorm/community/${community}/filters/`);
            this.filterCache.set(community, {
                categories: (found.package_categories || []).map(item => ({ value: String(item.id), label: item.name })),
                sections: (found.sections || []).filter(item => UUID.test(item.uuid)).map(item => ({ value: item.uuid, label: item.name }))
            });
        }
        return this.filterCache.get(community);
    }

    async search({ community, query, sort, category, filters = {}, page, deprecated, signal }) {
        const wanted = new URLSearchParams({ page: String(page || 1), ordering: sort || 'most-downloaded', nsfw: 'False', deprecated: deprecated ? 'True' : 'False' });
        if (query) wanted.set('q', query);
        if (/^\d+$/.test(category || '')) wanted.set('included_categories', category);
        if (/^\d+$/.test(filters.hide || '')) wanted.set('excluded_categories', filters.hide);
        if (UUID.test(filters.section || '')) wanted.set('section', filters.section);
        const found = await get(`${SITE}/api/cyberstorm/listing/${community}/?${wanted}`, { signal });
        return {
            total: found.count, hasMore: !!found.next,
            items: (found.results || []).filter(item => !item.is_nsfw).map(item => ({
                id: `${item.namespace}-${item.name}`, name: item.name.replace(/_/g, ' '), author: item.namespace, summary: item.description, icon: item.icon_url,
                downloads: item.download_count, rating: item.rating_count, updated: item.last_updated, size: item.size, pinned: item.is_pinned,
                categories: (item.categories || []).map(entry => entry.name)
            }))
        };
    }

    async details({ community, id, signal }) {
        const { namespace, name } = splitId(id);
        const [item, versions, readme] = await Promise.all([
            get(`${SITE}/api/cyberstorm/listing/${community}/${namespace}/${name}/`, { signal }),
            get(`${SITE}/api/cyberstorm/package/${namespace}/${name}/versions/`, { signal }).catch(() => []),
            get(`${SITE}/api/cyberstorm/package/${namespace}/${name}/latest/readme/`, { signal }).catch(() => ({ html: '' }))
        ]);
        return {
            id, name: item.name.replace(/_/g, ' '), author: item.namespace, summary: item.description, icon: item.icon_url, downloads: item.download_count, rating: item.rating_count,
            updated: item.version_created || item.last_updated, size: item.size, categories: (item.categories || []).map(entry => entry.name), html: readme.html,
            versions: versions.map(entry => ({ version: entry.version_number, date: entry.datetime_created })).sort((a, b) => newer(a.version, b.version) ? -1 : 1),
            dependencies: (item.dependencies || []).map(entry => ({ id: `${entry.namespace}-${entry.name}`, name: entry.name.replace(/_/g, ' '), icon: entry.icon_url })),
            links: [{ label: 'Thunderstore', url: `${SITE}/c/${community}/p/${namespace}/${name}/` }, ...(item.website_url ? [{ label: 'Website', url: item.website_url }] : [])]
        };
    }

    // One version of a package: { id, version, dependencies, icon, url }. Without a version, the newest.
    async version(id, version) {
        const parts = splitId(id);
        const cacheKey = `${parts.namespace}-${parts.name}@${version || ''}`;
        const known = this.packages.get(cacheKey);
        if (known && Date.now() - known.at < 10 * 60 * 1000) return known.item;
        const found = await get(`${SITE}/api/experimental/package/${parts.namespace}/${parts.name}/${version ? version + '/' : ''}`);
        const latest = version ? found : found.latest;
        if (!latest || !VERSION.test(latest.version_number)) throw new Error('Thunderstore no longer has this.');
        const listing = (found.community_listings || [])[0];
        const item = {
            id: `${latest.namespace}-${latest.name}`, name: latest.name.replace(/_/g, ' '), author: latest.namespace, version: latest.version_number, icon: latest.icon,
            dependencies: (latest.dependencies || []).filter(entry => { try { splitId(entry); return true; } catch (_) { return false; } }),
            isPack: !!listing && (listing.categories || []).some(entry => /modpack/i.test(entry))
        };
        this.packages.set(cacheKey, { at: Date.now(), item });
        return item;
    }

    async download({ id, version }, file, onPercent = () => {}) {
        const { namespace, name } = splitId(id);
        const answer = await get(`${SITE}/package/download/${namespace}/${name}/${version}/`, { type: 'raw', seconds: 30 * 60 });
        const total = Number(answer.headers.get('content-length')) || 0;
        const out = await fs.promises.open(file, 'w');
        let done = 0;
        try {
            const reader = answer.body.getReader();
            for (;;) {
                // Not one byte for a minute: the connection is gone.
                let timer;
                const part = await Promise.race([reader.read(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The download stopped. Try again.')), 60000); })]).finally(() => clearTimeout(timer));
                if (part.done) break;
                await out.write(part.value);
                done += part.value.length;
                if (total) onPercent(Math.min(100, Math.round(done / total * 100)));
            }
        } finally { await out.close(); }
        if (!done || total && done !== total) throw new Error('The download was not complete. Try again.');
    }
}

module.exports = { Thunderstore, readRules, splitId, newer, plain };
