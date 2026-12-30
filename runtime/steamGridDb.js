'use strict';

/**
 * Covers from SteamGridDB (https://www.steamgriddb.com/api/v2) with the person's own free API key.
 *
 * - The key is stored encrypted on this PC only. It is never handed back to the window, and only ever sent to
 *   www.steamgriddb.com.
 * - Only still covers without adult content are asked for. A picked cover is downloaded by runtime/imageLinks.js.
 */
const fs = require('node:fs');
const path = require('node:path');

const COVER_SEARCH_CHANNEL = 'cover-search';
const API = 'https://www.steamgriddb.com/api/v2';
const PAGE_SIZE = 50; // the most they answer with
const TIMEOUT_MS = 15000;
const SHAPES = Object.freeze({
    wide: ['920x430', '460x215'],
    tall: ['600x900', '660x930', '342x482'],
    square: ['1024x1024', '512x512']
});
const STYLES = Object.freeze(['alternate', 'blurred', 'white_logo', 'material', 'no_logo']);
const MIMES = Object.freeze({ png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' });

const NO_KEY = 'Connect your SteamGridDB key first.';
const text = (value, max) => String(value === undefined || value === null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const problem = (message, needsKey = false) => Object.assign(new Error(message), { cover: true, needsKey });

function imageUrl(value) {
    let url;
    try { url = new URL(String(value)); } catch (_) { return ''; }
    const theirs = /(^|\.)steamgriddb\.com$/.test(url.hostname) || url.hostname === 's3.amazonaws.com' && url.pathname.startsWith('/steamgriddb/');
    return theirs && url.protocol === 'https:' && !url.username && !url.password && !url.port ? url.href : '';
}

function createSteamGridDb({ filePath, safeStorage, fetch }) {
    let sessionKey = ''; // used while the key cannot be stored encrypted

    function storedKey() {
        if (sessionKey) return sessionKey;
        try { return safeStorage.decryptString(Buffer.from(JSON.parse(fs.readFileSync(filePath, 'utf8')).key, 'base64')); } catch (_) { return ''; }
    }
    function store(key) {
        let canStore = false;
        try { canStore = !!safeStorage.isEncryptionAvailable(); } catch (_) { /* Kept for this session only. */ }
        if (!canStore) { sessionKey = key; return; }
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const temporary = `${filePath}.tmp`;
        fs.writeFileSync(temporary, JSON.stringify({ key: safeStorage.encryptString(key).toString('base64') }), { mode: 0o600 });
        fs.renameSync(temporary, filePath);
        sessionKey = '';
    }

    async function ask(address, key = storedKey()) {
        if (!key) throw problem(NO_KEY, true);
        let response, body = null;
        try {
            response = await fetch(`${API}${address}`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
            body = await response.json().catch(() => null);
        } catch (_) {
            throw problem('SteamGridDB could not be reached. Check that you are online and try again.');
        }
        if (response.status === 401 || response.status === 403) throw problem('SteamGridDB did not accept that key. Copy it again from your SteamGridDB preferences.', true);
        if (response.status === 404) return { data: [] };
        if (response.status === 429) throw problem('SteamGridDB is getting too many requests. Wait a minute and try again.');
        if (!response.ok || !body || body.success !== true) throw problem('SteamGridDB answered with an error. Try again later.');
        return body;
    }
    const rows = body => (Array.isArray(body.data) ? body.data : []);

    async function search(term, key) {
        const query = text(term, 100);
        if (!query) return { games: [] };
        return { games: rows(await ask(`/search/autocomplete/${encodeURIComponent(query)}`, key)).flatMap(game => {
            if (!game || !Number.isSafeInteger(game.id) || game.id < 1 || !text(game.name, 200)) return [];
            const year = Number(game.release_date) > 0 ? new Date(Number(game.release_date) * 1000).getUTCFullYear() : 0;
            return [{ id: game.id, name: text(game.name, 200), year: year || 0 }];
        }) };
    }

    return {
        status: () => ({ connected: !!storedKey() }),
        async connect(value) {
            const key = String(value || '').trim();
            if (!/^[\w-]{16,128}$/.test(key)) throw problem('That does not look like a SteamGridDB key. Copy it from your SteamGridDB preferences.', true);
            await search('Portal', key); // refuses a wrong key before it is stored
            store(key);
            return { connected: true };
        },
        disconnect() {
            sessionKey = '';
            fs.rmSync(filePath, { force: true });
            return { connected: false };
        },
        search: input => search(input.term),
        async covers(input) {
            const id = Number(input.gameId), page = Number(input.page) || 0;
            const sizes = Object.hasOwn(SHAPES, input.shape) ? SHAPES[input.shape] : null;
            if (!Number.isSafeInteger(id) || id < 1 || !sizes || !Number.isSafeInteger(page) || page < 0 || page > 1000) throw problem('That cover search is not valid.');
            const query = new URLSearchParams({
                dimensions: sizes.includes(input.size) ? input.size : sizes.join(','),
                types: 'static', nsfw: 'false', epilepsy: 'false', humor: input.jokes === true ? 'any' : 'false',
                limit: String(PAGE_SIZE), page: String(page)
            });
            if (STYLES.includes(input.style)) query.set('styles', input.style);
            if (Object.hasOwn(MIMES, input.type)) query.set('mimes', MIMES[input.type]);
            const body = await ask(`/grids/game/${id}?${query}`);
            const found = rows(body);
            const total = Number.isSafeInteger(body.total) ? body.total : null;
            return {
                covers: found.flatMap(cover => {
                    const url = imageUrl(cover && cover.url);
                    if (!url || cover.nsfw === true) return [];
                    return [{ id: Number(cover.id) || 0, url, thumb: imageUrl(cover.thumb) || url, width: Number(cover.width) || 0, height: Number(cover.height) || 0,
                        style: STYLES.includes(cover.style) ? cover.style : '', author: text(cover.author && cover.author.name, 80) }];
                }),
                more: found.length > 0 && (total === null ? found.length >= PAGE_SIZE : (page + 1) * PAGE_SIZE < total)
            };
        }
    };
}

/** Problems come back as an answer, so the window can tell "no key" from "offline". */
function registerCoverSearchIpc({ ipcMain, service }) {
    const actions = new Set(['status', 'connect', 'disconnect', 'search', 'covers']);
    ipcMain.handle(COVER_SEARCH_CHANNEL, async (_event, payload) => {
        const { action, request } = payload && typeof payload === 'object' ? payload : {};
        if (!actions.has(action)) throw new Error('Unknown cover search request.');
        const input = request && typeof request === 'object' ? request : {};
        try {
            const api = service();
            return { ok: true, ...await (action === 'connect' ? api.connect(input.key) : api[action](input)) };
        } catch (error) {
            if (!error.cover) console.error('Cover search failed:', error && error.message);
            return { ok: false, message: error.cover ? error.message : 'The covers could not be loaded.', needsKey: !!error.needsKey };
        }
    });
}

module.exports = { COVER_SEARCH_CHANNEL, SHAPES, STYLES, createSteamGridDb, registerCoverSearchIpc };
