'use strict';

// Nexus Mods: which games it has (an open list they publish, no key needed) and, with the person's own API key, its mods.
// Sail's main process keeps the key and talks to Nexus (runtime/nexusMods.js); this file never sees it.

const fs = require('fs');
const path = require('path');
const thunderstore = require('./thunderstore');

const LIST_URL = 'https://data.nexusmods.com/file/nexus-data/games.json';
const LIST_MAX_AGE = 24 * 3600 * 1000;
// Games that go by another name there, by Steam number.
const OTHER_NAMES = {
    271590: 'gta5', 3240220: 'gta5enhanced', 72850: 'skyrim', 489830: 'skyrimspecialedition', 22320: 'morrowind', 22330: 'oblivion', 2623190: 'oblivionremastered', 22370: 'fallout3', 22380: 'newvegas',
    20920: 'witcher2', 374320: 'darksouls3', 1462040: 'finalfantasy7remake', 2050650: 'residentevil42023'
};
const ALSO_NAMED = { grandtheftauto5: 'gta5' };
const SERIES = /^the elder scrolls (?:[ivx]+|\d): /i;
const EDITION = /[\s:–-]+(?:(?:game of the year|goty|definitive|complete|deluxe|ultimate|gold|enhanced|standard|premium|anniversary)(?:\s+edition)?|digital deluxe edition|director['’]s cut)\s*$/i;
// Mod loaders Sail brings by itself.
const LOADER = /\b(bepinex|melonloader|smapi)\b/i;
const GROUPS = { MAIN: 0, UPDATE: 1, OPTIONAL: 2, MISCELLANEOUS: 3, OLD_VERSION: 4 };
const OLD_SHOWN = 15;

const SORTS = [
    { value: 'downloads', label: 'Most downloaded' }, { value: 'trending', label: 'Trending' }, { value: 'endorsements', label: 'Top rated' },
    { value: 'updated', label: 'Last updated' }, { value: 'newest', label: 'Newest' }, { value: 'discussed', label: 'Recently discussed' },
    { value: 'size', label: 'Largest' }, { value: 'name', label: 'Name (A–Z)' }, { value: 'random', label: 'Random' }
];
const WHEN = [{ value: 'week', label: 'Last 7 days' }, { value: 'month', label: 'Last 30 days' }, { value: 'quarter', label: 'Last 3 months' }, { value: 'year', label: 'Last year' }];
const atLeast = numbers => numbers.map(number => ({ value: String(number), label: `${number.toLocaleString('en')}+` }));
const SIZES = [{ value: '-1024', label: 'Up to 1 MB' }, { value: '-10240', label: 'Up to 10 MB' }, { value: '-102400', label: 'Up to 100 MB' }, { value: '102400', label: 'Over 100 MB' }, { value: '1048576', label: 'Over 1 GB' }];

// “DARK SOULS III” is “Dark Souls 3” there, and the other way round.
const ROMAN = { ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9 };
const plain = name => thunderstore.plain(String(name).replace(/\b(?:ii|iii|iv|v|vi|vii|viii|ix)\b/gi, word => ROMAN[word.toLowerCase()]));

/** The part of their list that is used: [{ id, name, domain, mods }]. */
function readGames(data) {
    const games = (Array.isArray(data) ? data : []).filter(game => game && /^[a-z0-9]{1,80}$/.test(game.domain_name) && Number.isInteger(game.id)).map(game => ({ id: game.id, name: String(game.name), domain: game.domain_name, mods: Number(game.mods) || 0 }));
    if (games.length < 500) throw new Error('The list of games on Nexus Mods could not be read.');
    return games;
}
function findGame(games, game) {
    const named = domain => games.find(item => item.domain === domain);
    const byName = name => { const wanted = plain(name); return wanted && (games.find(item => plain(item.name) === wanted) || ALSO_NAMED[wanted] && named(ALSO_NAMED[wanted])); };
    return OTHER_NAMES[game.steamAppId] && named(OTHER_NAMES[game.steamAppId]) || byName(game.name) || byName(String(game.name).replace(EDITION, '').replace(SERIES, '')) || null;
}

/** Their pages are written in BBCode with a few entities and <br />. What comes out is cleaned again before it is shown. */
function pageOf(source) {
    let html = String(source || '').slice(0, 400000).replace(/\r/g, '').replace(/\n?<br\s*\/?>/gi, '<br>').replace(/\n/g, '<br>');
    const address = url => String(url).replace(/^["']|["']$/g, '').trim().replace(/"/g, '%22').replace(/[<>\s]/g, '');
    const swap = (pattern, by) => { html = html.replace(pattern, by); };
    swap(/\[img[^\]]*\]([\s\S]*?)\[\/img\]/gi, (_, url) => `<img src="${address(url)}">`);
    swap(/\[youtube\]([\w-]{6,20})\[\/youtube\]/gi, '<a href="https://www.youtube.com/watch?v=$1">YouTube</a>');
    swap(/\[url=([^\]]+)\]/gi, (_, url) => `<a href="${address(url)}">`);
    swap(/\[url\]([\s\S]*?)\[\/url\]/gi, (_, url) => `<a href="${address(url)}">${url}</a>`);
    swap(/\[\/url\]/gi, '</a>');
    swap(/\[heading\]/gi, '<h3>'); swap(/\[\/heading\]/gi, '</h3>');
    swap(/\[(\/?)(b|i|u|s)\]/gi, '<$1$2>');
    swap(/\[(\/?)quote[^\]]*\]/gi, '<$1blockquote>');
    swap(/\[code[^\]]*\]([\s\S]*?)\[\/code\]/gi, (_, code) => `<pre><code>${code.replace(/<br>/g, '\n')}</code></pre>`);
    swap(/\[spoiler[^\]]*\]/gi, '<details><summary>Spoiler</summary>'); swap(/\[\/spoiler\]/gi, '</details>');
    swap(/\[list=[^\]]*\]([\s\S]*?)\[\/list\]/gi, (_, items) => `<ol>${items}</ol>`);
    swap(/\[list\]/gi, '<ul>'); swap(/\[\/list\]/gi, '</ul>');
    swap(/\[\*\]([\s\S]*?)(?:\[\/\*\])?(?=\[\*\]|<\/?[uo]l>|$)/gi, (_, item) => `<li>${item.replace(/^(?:<br>)+|(?:<br>)+$/g, '')}</li>`);
    swap(/\[\/?\*\]/g, '');
    swap(/\[line\]/gi, '<hr>');
    swap(/\[\/?(?:size|color|font|center|left|right|justify|indent)[^\]]*\]/gi, '');
    swap(/(?:\s*<br>\s*){3,}/g, '<br><br>');
    return html.replace(/^(?:\s*<br>)+|(?:<br>\s*)+$/g, '');
}

/** What can be installed, best first: [{ id, version, label, date, name }]. `version` is different for each of them. */
function filesOf(files) {
    const used = new Set();
    let old = 0;
    return (files || []).filter(file => file.category in GROUPS)
        .sort((a, b) => GROUPS[a.category] - GROUPS[b.category] || b.primary - a.primary || b.date - a.date)
        .filter(file => file.category !== 'OLD_VERSION' || ++old <= OLD_SHOWN)
        .map(file => {
            const number = String(file.version || '').trim().slice(0, 24) || '1.0';
            const version = used.has(number) ? `${number} (${file.fileId})` : number;
            used.add(version);
            return { id: String(file.fileId), version, label: `${file.name}${file.name.includes(number) ? '' : ` ${number}`}${file.category === 'OLD_VERSION' ? ' (old)' : ''}`, date: file.date * 1000, name: file.name };
        });
}

class Nexus {
    // api: Sail's Nexus account (nexusMods in index.html), or nothing.
    constructor({ folder, api = null, fetch = (...request) => globalThis.fetch(...request) }) {
        this.cacheFile = path.join(folder, 'nexus-games.json');
        Object.assign(this, { api, fetch });
    }
    games() {
        if (!this.gamesPromise) this.gamesPromise = this.loadGames().catch(error => { this.gamesPromise = null; throw error; });
        return this.gamesPromise;
    }
    async loadGames() {
        let saved = null;
        try { saved = JSON.parse(await fs.promises.readFile(this.cacheFile, 'utf8')); } catch (_) { /* First use, or damaged: fetched below. */ }
        const refresh = async () => {
            const answer = await this.fetch(LIST_URL, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(30000) });
            if (!answer.ok) throw new Error('The list of games on Nexus Mods could not be read.');
            const games = readGames(await answer.json());
            await fs.promises.mkdir(path.dirname(this.cacheFile), { recursive: true });
            await fs.promises.writeFile(this.cacheFile, JSON.stringify({ at: Date.now(), games }));
            return games;
        };
        if (!saved || !Array.isArray(saved.games) || !saved.games.length) return refresh();
        if (Date.now() - saved.at > LIST_MAX_AGE) refresh().then(games => { this.gamesPromise = Promise.resolve(games); }, () => {});
        return saved.games;
    }
    /** { id, name, domain, mods }, or null when Nexus does not have the game or no mods for it. */
    async gameFor(game) { const found = findGame(await this.games(), game); return found && found.mods > 0 ? found : null; }

    item(mod) {
        return {
            id: String(mod.modId), name: mod.name, author: mod.author, summary: String(mod.summary || '').replace(/<[^>]*>/g, ' '), icon: mod.thumbnailLargeUrl || mod.thumbnailUrl || mod.pictureUrl,
            downloads: mod.downloads, rating: mod.endorsements, updated: mod.updatedAt, size: mod.fileSize ? mod.fileSize * 1024 : null, categories: mod.modCategory ? [mod.modCategory.name] : []
        };
    }
    async search(game, { query, sort, category, filters, page }) {
        const found = await this.api.mods({ domain: game.domain, search: query, sort, category, filters, page });
        return { total: found.total, hasMore: found.hasMore, items: found.items.map(mod => this.item(mod)) };
    }
    async filters(game) {
        const { categories, tags, languages } = await this.api.facets({ domain: game.domain });
        const counted = list => list.slice(0, 70).map(({ name, count }) => ({ value: name, label: `${name} (${count.toLocaleString('en')})` }));
        const hide = [...(tags.some(tag => /^AI[ -]/.test(tag.name)) ? [{ value: '#ai', label: 'AI content' }] : []), ...tags.slice(0, 70).map(({ name }) => ({ value: name, label: name }))];
        return {
            sorts: SORTS, categories: categories.map(({ name }) => ({ value: name, label: name })),
            groups: [
                { id: 'updated', label: 'Updated', choices: WHEN }, { id: 'added', label: 'Added', choices: WHEN }, { id: 'downloads', label: 'Downloads', choices: atLeast([100, 1000, 10000, 100000]) },
                { id: 'likes', label: 'Likes', choices: atLeast([10, 100, 1000]) }, { id: 'size', label: 'Size', choices: SIZES }, { id: 'tag', label: 'Tag', choices: counted(tags) },
                { id: 'language', label: 'Language', choices: counted(languages) }, { id: 'hide', label: 'Hide', any: 'Nothing', choices: hide }
            ].filter(group => group.choices.length)
        };
    }
    async mod(game, modId) {
        const found = await this.api.mod({ gameId: String(game.id), modId: String(modId) });
        const needs = found.modRequirements.nexusRequirements.nodes.filter(need => !need.externalRequirement && String(need.gameId) === String(game.id) && !LOADER.test(need.modName)).map(need => ({ id: String(need.modId), name: need.modName }));
        return { ...this.item(found), version: found.version, html: pageOf(found.description), files: filesOf(found.files), needs };
    }
}

module.exports = { Nexus, readGames, findGame, pageOf, filesOf };
