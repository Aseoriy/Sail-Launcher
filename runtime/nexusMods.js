'use strict';

/**
 * Nexus Mods with the person's own account.
 *
 * - People sign in in their browser (nexusSignIn.js). That needs CLIENT_ID, which Nexus Mods gives to Sail. While it is
 *   empty, test builds ask for a personal API key instead.
 * - The tokens (or the key) are stored encrypted on this PC only. This file never hands them out again: not to the
 *   window, sync or logs. They are only ever sent to api.nexusmods.com and users.nexusmods.com.
 * - Only their API is read, never their website. A download still begins with the person pressing the button on the
 *   mod's page (nexusWindow.js); accounts with Premium get the file directly, as their API allows.
 * - Nexus allows personal keys for testing and personal use only. TESTING has to be false in a public release. Without a
 *   CLIENT_ID all of Nexus Mods is hidden then (runtime/mods/index.js), and with one the key is not used at all.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createNexusSignIn } = require('./nexusSignIn');

const TESTING = false;
const CLIENT_ID = '';
const SIGN_IN_PORT = 38417; // registered with them as http://127.0.0.1:38417/callback
const EARLY_MS = 60000; // tokens are renewed this long before they end
const API = 'https://api.nexusmods.com';
const PAGE_SIZE = 24;
const SORTS = { downloads: 'downloads', endorsements: 'endorsements', updated: 'updatedAt', newest: 'createdAt', discussed: 'lastComment', size: 'size', name: 'name' };
const DAYS = { week: 7, month: 30, quarter: 90, year: 365 };
const TRENDING_DAYS = [7, 30, 90, 365], TRENDING_ENOUGH = 20;
// Their three tags for it, as one choice.
const AI = '#ai', AI_TAGS = ['AI Media', 'AI-Generated Content', 'AI Assisted'];
// Newer files there have no name with an ending, so the first bytes say what it is.
const ARCHIVES = { '504b0304': '.zip', '377abcaf': '.7z', '52617221': '.rar' };
const FILE_HOST = /(^|\.)(nexusmods\.com|nexus-cdn\.com)$/i;
const IDLE_MS = 60000;
const MOD = 'modId name summary author downloads endorsements fileSize updatedAt thumbnailUrl thumbnailLargeUrl pictureUrl adultContent status modCategory { name }';

const text = (value, max) => String(value === undefined || value === null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const domainOf = value => { if (!/^[a-z0-9]{1,80}$/.test(String(value))) throw new Error('Unknown game on Nexus Mods.'); return String(value); };
const idOf = value => { if (!/^\d{1,10}$/.test(String(value))) throw new Error('Unknown mod on Nexus Mods.'); return String(value); };
const cleanKey = value => { const key = String(value || '').trim(); return /^[\w+/=.-]{20,600}$/.test(key) ? key : ''; };
const cancelled = () => Object.assign(new Error('The download was cancelled.'), { cancelled: true });

/** nxm://<game>/mods/<mod>/files/<file>?key=...&expires=... , what their “Mod manager download” button hands over. */
function readLink(link) {
    let url;
    try { url = new URL(String(link)); } catch (_) { return null; }
    const parts = /^\/mods\/(\d{1,10})\/files\/(\d{1,10})\/?$/.exec(url.pathname);
    if (url.protocol !== 'nxm:' || !parts || !/^[a-z0-9]{1,80}$/i.test(url.hostname)) return null;
    const key = url.searchParams.get('key') || '', expires = url.searchParams.get('expires') || '';
    if (key && !/^[\w+/=.-]{1,300}$/.test(key) || expires && !/^\d{1,15}$/.test(expires)) return null;
    return { domain: url.hostname.toLowerCase(), modId: parts[1], fileId: parts[2], key, expires };
}

/**
 * @param {object} options
 * @param {(request: { url, accepts, signal, saveTo, onPercent }) => Promise<string | { saved: true }>} options.askInWindow shows the page and
 *   answers with the nxm link, or saves the file itself at `saveTo`
 * @param {(id: string, status: object) => void} options.onProgress
 */
function createNexusMods({ filePath, workFolder, safeStorage, version, askInWindow, signOut = async () => {}, onProgress = () => {}, fetch = (...request) => globalThis.fetch(...request),
    openExternal = async () => {}, clientId = CLIENT_ID, port = SIGN_IN_PORT, testing = TESTING, now = Date.now }) {
    const running = new Map(); // id -> AbortController
    const signer = clientId ? createNexusSignIn({ clientId, port, openExternal, fetch, now }) : null;
    const available = testing || !!signer;
    let refused = false, signing = null, renewing = null;
    // Left behind when Sail was closed during a download.
    // What an earlier run left behind. A download waits for this, or its folder would be cleared away too.
    const cleared = fs.promises.rm(workFolder, { recursive: true, force: true }).catch(() => {});

    const canStore = () => { try { return !!safeStorage.isEncryptionAvailable(); } catch (_) { return false; } };
    function saved() {
        try {
            const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            const open = value => safeStorage.decryptString(Buffer.from(value, 'base64'));
            const person = { name: text(data.name, 80), premium: data.premium === true };
            if (!signer) return { key: cleanKey(open(data.key)), ...person };
            const tokens = JSON.parse(open(data.tokens));
            return { key: '', ...person, tokens: { access: String(tokens.access || ''), refresh: String(tokens.refresh || ''), until: Number(tokens.until) || 0 } };
        } catch (_) { return { key: '', name: '', premium: false }; }
    }
    function save({ key, tokens, name, premium }) {
        const secret = tokens ? { tokens: safeStorage.encryptString(JSON.stringify(tokens)).toString('base64') } : { key: safeStorage.encryptString(key).toString('base64') };
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const temporary = `${filePath}.tmp`;
        fs.writeFileSync(temporary, JSON.stringify({ ...secret, name, premium }), { mode: 0o600 });
        fs.renameSync(temporary, filePath);
    }
    // A key from before people could sign in is of no use any more.
    if (signer && !saved().tokens) fs.rm(filePath, { force: true }, () => {});
    const isIn = account => !!(signer ? account.tokens && account.tokens.access : account.key);
    const keep = ({ name, premium, ...tokens }) => save({ tokens, name: text(name, 80), premium });

    const ENDED = 'Nexus Mods ended the sign-in. Sign in again.';
    /** One renewal at a time: each renewal token works once. */
    function renew(tokens) {
        if (!renewing) renewing = (async () => {
            try {
                if (!tokens.refresh) throw Object.assign(new Error(ENDED), { ended: true });
                const fresh = await signer.renew(tokens.refresh);
                // Signed out, or in as someone else, in the meantime.
                const current = saved().tokens;
                if (!current || current.refresh !== tokens.refresh) throw new Error('Connect your Nexus Mods account first.');
                keep({ ...fresh, refresh: fresh.refresh || tokens.refresh });
                return fresh.access;
            } catch (error) {
                if (!error.ended) throw error;
                refused = true;
                throw new Error(ENDED);
            }
        })().finally(() => { renewing = null; });
        return renewing;
    }
    /** What proves who is asking, for the header of a request. `old`: the token that was just turned away. */
    async function proof(typed, old) {
        if (!signer) { const key = typed || saved().key; return key ? { apikey: key } : null; }
        const { tokens } = saved();
        if (!tokens || !tokens.access) return null;
        if (refused) throw new Error(ENDED);
        const good = tokens.access !== old && now() < tokens.until - EARLY_MS;
        return { Authorization: `Bearer ${good ? tokens.access : await renew(tokens)}` };
    }

    async function ask(address, { key: typed, body, signal, old } = {}) {
        if (!available) throw new Error('This is not available in this version of Sail.');
        const who = await proof(typed, old);
        if (!who) throw new Error('Connect your Nexus Mods account first.');
        let answer;
        try {
            const limit = AbortSignal.timeout(25000);
            answer = await fetch(API + address, {
                method: body ? 'POST' : 'GET', signal: signal ? AbortSignal.any([signal, limit]) : limit, redirect: 'error',
                headers: { ...who, 'Application-Name': 'Sail Launcher', 'Application-Version': version, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
                ...(body ? { body: JSON.stringify(body) } : {})
            });
        } catch (_) {
            if (signal && signal.aborted) throw cancelled();
            throw new Error('Sail could not reach Nexus Mods. Check your internet connection and try again.');
        }
        if (answer.status === 401 && signer) {
            if (!old) return ask(address, { body, signal, old: who.Authorization.slice(7) });
            refused = true;
            throw new Error(ENDED);
        }
        if (answer.status === 401) { if (!typed) refused = true; throw new Error('Nexus Mods did not accept the API key. Connect again with a new one.'); }
        if (answer.status === 429) throw new Error('Nexus Mods asks for a break: this account has made too many requests. Try again later.');
        const data = await answer.json().catch(() => null);
        if (!answer.ok || !data) throw Object.assign(new Error(`Nexus Mods did not answer (${answer.status}). Try again in a moment.`), { status: answer.status });
        return data;
    }
    async function query(source, variables) {
        const { data, errors } = await ask('/v2/graphql', { body: { query: source, variables } });
        if (errors && errors.length || !data) throw new Error(errors && errors.some(error => error.extensions && error.extensions.code === 'NOT_FOUND') ? 'Nexus Mods no longer has this mod.' : 'Nexus Mods could not answer this. Try again in a moment.');
        return data;
    }

    /** What the window may know. */
    function status() {
        const account = available ? saved() : {};
        return { available, signIn: !!signer, connected: isIn(account) && !refused, name: account.name || '', premium: !!account.premium, refused };
    }
    /** Opens the browser and waits. Answers with the status; { cancelled: true } when the person changed their mind. */
    async function signIn() {
        if (!signer) throw new Error('This is not available in this version of Sail.');
        if (!canStore()) throw new Error('This PC cannot store the sign-in safely, so Sail does not keep it.');
        if (signing) signing.abort();
        const mine = signing = new AbortController();
        try {
            const tokens = await signer.signIn(mine.signal);
            if (mine.signal.aborted) return { cancelled: true };
            keep(tokens);
            refused = false;
            return status();
        } catch (error) {
            if (error.cancelled) return { cancelled: true };
            throw error;
        } finally { if (signing === mine) signing = null; }
    }
    const cancelSignIn = () => { if (signing) signing.abort(); };
    async function connect(value) {
        if (signer || !testing) throw new Error('This is not available in this version of Sail.');
        const key = cleanKey(value);
        if (!key) throw new Error('That does not look like an API key from Nexus Mods.');
        if (!canStore()) throw new Error('This PC cannot store the key safely, so Sail does not keep it.');
        const person = await ask('/v1/users/validate.json', { key });
        save({ key, name: text(person.name, 80), premium: person.is_premium === true });
        refused = false;
        return status();
    }
    async function disconnect() {
        for (const control of running.values()) control.abort();
        cancelSignIn();
        const { tokens } = saved();
        fs.rmSync(filePath, { force: true });
        refused = false;
        if (signer && tokens) signer.revoke(tokens.refresh || tokens.access);
        await signOut();
        return status();
    }

    // Adult mods are always left out: the API says apps have to.
    const since = days => [{ value: String(Math.floor(Date.now() / 1000) - days * 86400), op: 'GTE' }];
    /** What the person chose besides the category, as parts that all have to fit. Anything unknown is left out. */
    function partsFor(wanted) {
        const chosen = wanted && typeof wanted === 'object' ? wanted : {}, parts = [];
        const days = value => Object.hasOwn(DAYS, value) ? DAYS[value] : 0;
        const number = value => /^\d{1,9}$/.test(value || '') ? Number(value) : 0;
        if (days(chosen.updated)) parts.push({ updatedAt: since(days(chosen.updated)) });
        if (days(chosen.added)) parts.push({ createdAt: since(days(chosen.added)) });
        if (number(chosen.downloads)) parts.push({ downloads: [{ value: number(chosen.downloads), op: 'GTE' }] });
        if (number(chosen.likes)) parts.push({ endorsements: [{ value: number(chosen.likes), op: 'GTE' }] });
        // "-10240" is at most and "102400" at least that many KB.
        const size = /^(-?)(\d{1,9})$/.exec(chosen.size || '');
        if (size) parts.push({ fileSize: [{ value: Number(size[2]), op: size[1] ? 'LTE' : 'GTE' }] });
        if (chosen.language) parts.push({ languageName: [{ value: text(chosen.language, 80), op: 'EQUALS' }] });
        if (chosen.tag) parts.push({ tag: [{ value: text(chosen.tag, 80), op: 'EQUALS' }] });
        for (const tag of chosen.hide === AI ? AI_TAGS : chosen.hide ? [text(chosen.hide, 80)] : []) parts.push({ tag: [{ value: tag, op: 'NOT_EQUALS' }] });
        return parts;
    }
    function filterFor(domain, words, category, parts = []) {
        // The start of a word and its other forms ("price", "pricing").
        const all = [...parts, ...(words ? [{ op: 'OR', name: [{ value: words, op: 'WILDCARD' }], nameStemmed: [{ value: words, op: 'MATCHES' }] }] : [])];
        return {
            op: 'AND', gameDomainName: [{ value: domainOf(domain), op: 'EQUALS' }], adultContent: [{ value: false, op: 'EQUALS' }],
            ...(category ? { categoryName: [{ value: text(category, 80), op: 'EQUALS' }] } : {}),
            ...(all.length ? { filter: all } : {})
        };
    }
    const trending = new Map(); // a search -> how many days back its first page looked, so the next pages match
    let seed = 1;
    async function mods({ domain, search, sort, category, page, filters }) {
        const at = Number.isSafeInteger(page) && page > 0 && page < 400 ? page : 1;
        const words = text(search, 120), parts = partsFor(filters);
        if (sort === 'random' && at === 1) seed = Math.floor(Math.random() * 1e6) + 1;
        const order = sort === 'random' ? { random: { seed } } : { [Object.hasOwn(SORTS, sort || '') ? SORTS[sort] : SORTS.downloads]: { direction: sort === 'name' ? 'ASC' : 'DESC' } };
        const get = async days => (await query(`query ($filter: ModsFilter, $sort: [ModsSort!], $offset: Int, $count: Int) { mods(filter: $filter, sort: $sort, offset: $offset, count: $count) { totalCount nodes { ${MOD} } } }`,
            { filter: filterFor(domain, words, category, days ? [...parts, { createdAt: since(days) }] : parts), sort: [order], offset: (at - 1) * PAGE_SIZE, count: PAGE_SIZE })).mods;
        let found;
        if (sort === 'trending') {
            // The most downloaded of the newest mods. Where little is made, "new" goes back further.
            const key = JSON.stringify([domain, words, category, filters]);
            if (at > 1 && trending.has(key)) found = await get(trending.get(key));
            else for (const days of TRENDING_DAYS) {
                found = await get(days);
                if (trending.size > 50) trending.clear();
                trending.set(key, days);
                if (found.totalCount >= TRENDING_ENOUGH) break;
            }
        } else found = await get(0);
        return { total: found.totalCount, hasMore: at * PAGE_SIZE < found.totalCount, items: found.nodes.filter(mod => !mod.adultContent) };
    }
    /** What the mods of a game can be narrowed down by: { categories, tags, languages }, each { name, count }, most used first. */
    async function facets({ domain }) {
        const { mods: found } = await query('query ($filter: ModsFilter, $facets: ModsFacet) { mods(filter: $filter, facets: $facets, count: 1) { facetsData } }', { filter: filterFor(domain), facets: { categoryName: [], tag: [], languageName: [] } });
        const list = name => Object.entries(found.facetsData && found.facetsData[name] || {}).map(([title, count]) => ({ name: title, count: Number(count) || 0 })).sort((a, b) => b.count - a.count);
        return { categories: list('categoryName'), tags: list('tag'), languages: list('languageName') };
    }
    async function mod({ gameId, modId }) {
        const found = await query(`query ($game: ID!, $mod: ID!) {
            mod(gameId: $game, modId: $mod) { ${MOD} version description modRequirements { nexusRequirements { nodes { modId modName gameId url externalRequirement } } } }
            modFiles(gameId: $game, modId: $mod) { fileId name version category date sizeInBytes primary uri }
        }`, { game: idOf(gameId), mod: idOf(modId) });
        if (found.mod.adultContent) throw new Error('This mod is marked as adult content, which Sail does not show.');
        return { ...found.mod, files: found.modFiles };
    }

    async function fetchFile(link, file, signal, tell) {
        const idle = new AbortController();
        let timer;
        const alive = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(), IDLE_MS); };
        alive();
        let out = null;
        try {
            const answer = await fetch(link, { signal: AbortSignal.any([signal, idle.signal]) });
            if (!answer.ok) throw new Error(`The download did not start (${answer.status}). Try again.`);
            const total = Number(answer.headers.get('content-length')) || 0;
            let done = 0;
            out = await fs.promises.open(file, 'w');
            for await (const part of answer.body) {
                await out.write(part);
                done += part.length;
                alive();
                if (total) tell({ phase: 'downloading', percent: Math.min(100, Math.floor(done / total * 100)) });
            }
            if (!done || total && done !== total) throw new Error('The download was not complete. Try again.');
        } catch (error) {
            if (signal.aborted) throw cancelled();
            throw /^The download/.test(error.message) ? error : new Error('The download stopped. Try again.', { cause: error });
        } finally { clearTimeout(timer); if (out) await out.close(); }
    }

    /** Gets one file of a mod. Answers { file }, or { cancelled: true }; call discard(id) when it is no longer needed. */
    async function download({ id, domain, modId, fileId, fileName }) {
        if (!/^[a-f0-9-]{8,40}$/i.test(String(id)) || running.has(id)) throw new Error('This download already runs.');
        const wanted = { domain: domainOf(domain), modId: idOf(modId), fileId: idOf(fileId) };
        const name = text(fileName, 120).replace(/[<>:"/\\|?*]/g, '_').replace(/[. ]+$/, '') || 'mod';
        const control = new AbortController();
        running.set(id, control);
        const tell = progress => onProgress(id, progress);
        try {
            const account = saved();
            if (!isIn(account)) throw new Error('Connect your Nexus Mods account first.');
            const linkFor = pass => ask(`/v1/games/${wanted.domain}/mods/${wanted.modId}/files/${wanted.fileId}/download_link.json${pass ? `?${new URLSearchParams({ key: pass.key, expires: pass.expires })}` : ''}`, { signal: control.signal });
            // Premium may have ended since the person connected: then the window is asked after all.
            const folder = path.join(workFolder, id), fresh = path.join(folder, 'download');
            await cleared;
            await fs.promises.mkdir(folder, { recursive: true });
            if (control.signal.aborted) throw cancelled();
            let links = account.premium ? await linkFor(null).catch(error => { if (error.status === 403) return null; throw error; }) : null;
            if (!links) {
                tell({ phase: 'waiting' });
                const same = link => { const read = readLink(link); return !!read && ['domain', 'modId', 'fileId'].every(part => read[part] === wanted[part]); };
                const answer = await askInWindow({ url: `https://www.nexusmods.com/${wanted.domain}/mods/${wanted.modId}?tab=files&file_id=${wanted.fileId}&nmm=1`, accepts: same, signal: control.signal,
                    saveTo: fresh, onPercent: percent => tell({ phase: 'downloading', percent }) });
                if (typeof answer === 'string') {
                    tell({ phase: 'downloading', percent: 0 });
                    links = await linkFor(readLink(answer));
                }
            }
            if (links) {
                const from = (Array.isArray(links) ? links : []).map(item => { try { return new URL(item.URI); } catch (_) { return null; } }).find(url => url && url.protocol === 'https:' && FILE_HOST.test(url.hostname));
                if (!from) throw new Error('Nexus Mods gave no address for this download. Try again in a moment.');
                await fetchFile(from.href, fresh, control.signal, tell);
            }
            const start = Buffer.alloc(4), handle = await fs.promises.open(fresh, 'r');
            try { await handle.read(start, 0, 4, 0); } finally { await handle.close(); }
            const ending = ARCHIVES[start.toString('hex')];
            if (!ending) throw new Error('This file is not a .zip, .7z or .rar, so Sail cannot install it. Get it on the mod\'s page.');
            const file = path.join(folder, name + ending);
            await fs.promises.rename(fresh, file);
            return { file };
        } catch (error) {
            await discard(id);
            if (error.cancelled || control.signal.aborted) return { cancelled: true };
            throw error;
        } finally { running.delete(id); }
    }
    const cancel = id => { const control = running.get(id); if (control) control.abort(); };
    async function discard(id) {
        if (/^[a-f0-9-]{8,40}$/i.test(String(id))) await fs.promises.rm(path.join(workFolder, String(id)), { recursive: true, force: true }).catch(() => {});
    }

    return { status, connect, signIn, cancelSignIn, disconnect, mods, facets, mod, download, cancel, discard, newId: () => crypto.randomUUID() };
}

module.exports = { createNexusMods, readLink, cleanKey };
