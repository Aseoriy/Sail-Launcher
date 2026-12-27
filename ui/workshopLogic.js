'use strict';

// What the Workshop page works with, without the page itself: the list of found mods, the installs that wait their
// turn, which games have mods, and the Steam Workshop as a source like the ones plugins add (ui/modProviders.js).

const { cleanItem } = require('./modProviders');

const STEAM_SOURCE_ID = 'steam-workshop';
const STEAM_PAGE_SIZE = 30, STEAM_LAST_PAGE = 100;

/** Search results that grow page by page. Only the newest request counts; an answer to an older one is ignored. */
function createListing(onChange = () => {}) {
    let ask = null, stop = null, run = 0;
    const list = {
        items: [], page: 0, total: null, hasMore: false, loading: false, error: '',
        /** Starts over with search({ page, signal }). What was found before stays until the first answer. */
        start(search) { ask = search; list.page = 0; list.hasMore = false; return load(1); },
        more() { return ask && !list.loading && !list.error && list.hasMore ? load(list.page + 1) : Promise.resolve(); },
        retry() { return ask && !list.loading ? load(list.page + 1) : Promise.resolve(); },
        stop() { run++; if (stop) stop.abort(); stop = null; list.loading = false; },
        clear() { list.stop(); ask = null; Object.assign(list, { items: [], page: 0, total: null, hasMore: false, error: '' }); }
    };
    async function load(page) {
        const mine = ++run;
        if (stop) stop.abort();
        const control = stop = new AbortController();
        list.loading = true;
        list.error = '';
        onChange('loading', page);
        try {
            const found = await ask({ page, signal: control.signal });
            if (mine !== run) return;
            const known = new Set(page > 1 ? list.items.map(item => item.id) : []);
            const added = found.items.filter(item => !known.has(item.id) && known.add(item.id));
            list.items = page > 1 ? list.items.concat(added) : added;
            list.page = page;
            list.total = found.total === undefined ? null : found.total;
            // A page without anything new would ask for the next one for ever.
            list.hasMore = !!found.hasMore && added.length > 0;
            list.loading = false;
            onChange('found', page, added);
        } catch (error) {
            if (mine !== run) return;
            list.loading = false;
            list.error = messageOf(error);
            if (page === 1) { list.items = []; list.total = null; }
            onChange('failed', page);
        }
    }
    return list;
}

/** One install after another. add() answers { ok, result }, { error } or { cancelled } and never throws. */
function createInstallQueue({ onChange = () => {}, refuse = () => '' } = {}) {
    const jobs = new Map(); // key -> job, in the order they were asked for
    let current = null;
    function next() {
        if (current) return;
        current = [...jobs.values()].find(job => job.state === 'waiting') || null;
        if (current) work(current);
    }
    async function work(job) {
        let answer;
        try {
            const reason = refuse(job);
            if (reason) throw new Error(reason);
            job.state = 'running';
            onChange(job);
            answer = { ok: true, result: await job.run(progress => {
                if (jobs.get(job.key) !== job || !progress) return;
                const percent = progress.percent === null || progress.percent === undefined || !Number.isFinite(Number(progress.percent)) ? null : Math.max(0, Math.min(100, Math.floor(Number(progress.percent))));
                if (progress.phase === job.phase && percent === job.percent && (progress.text || '') === job.text) return;
                Object.assign(job, { phase: progress.phase || '', percent, text: progress.text || '' });
                onChange(job);
            }, job.control.signal) };
        } catch (error) { answer = job.control.signal.aborted || error && error.cancelled ? { ok: false, cancelled: true } : { ok: false, error: messageOf(error) }; }
        jobs.delete(job.key);
        current = null;
        job.state = 'done';
        job.finish(answer);
        onChange(job);
        next();
    }
    return {
        get: key => jobs.get(key) || null,
        jobs: () => [...jobs.values()],
        add({ key, name, gameId, run }) {
            const known = jobs.get(key);
            if (known) return known.answer;
            const job = { key, name, gameId, run, state: 'waiting', phase: '', percent: null, text: '', control: new AbortController() };
            job.answer = new Promise(resolve => { job.finish = resolve; });
            jobs.set(key, job);
            onChange(job);
            next();
            return job.answer;
        },
        /** What has not begun can be taken back, and what waits for the person while it runs. */
        cancel(key) {
            const job = jobs.get(key);
            if (job && job.state === 'running' && job.phase === 'waiting') { job.control.abort(); return true; }
            if (!job || job.state !== 'waiting') return false;
            jobs.delete(key);
            job.state = 'done';
            job.finish({ ok: false, cancelled: true });
            onChange(job);
            return true;
        }
    };
}

/** The Steam Workshop. It only downloads: what a game does with the files is up to the game. */
function createSteamSource({ invoke, onDownloaded = () => {} }) {
    const folders = new Map(), found = new Map();
    const ask = game => ({ gameId: game.id, steamAppId: String(game.steamAppId) });
    const known = id => found.get(id) || cleanItem({ id, name: `Workshop item ${id}` });
    return {
        id: STEAM_SOURCE_ID, name: 'Steam Workshop', note: '', kind: 'browse', downloadsOnly: true, steps: [],
        supports: async game => !!game.steamAppId,
        filters: async () => ({ sorts: [], categories: [] }),
        async search({ game, query, page }) {
            const id = steamItemId(query);
            if (id) return { items: page === 1 ? [known(id)] : [], total: 1, hasMore: false };
            const answer = await invoke('search-steam-workshop', { ...ask(game), query, page });
            const items = (Array.isArray(answer) ? answer : []).map(item => cleanItem({ id: item.id, name: item.title || `Workshop item ${item.id}`, icon: item.previewUrl })).filter(Boolean);
            items.forEach(item => found.set(item.id, item));
            return { items, total: null, hasMore: items.length >= STEAM_PAGE_SIZE && page < STEAM_LAST_PAGE };
        },
        details: async ({ id }) => ({ ...known(id), html: '', versions: [], dependencies: [], links: [{ label: 'Open on Steam', url: `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}` }] }),
        async install({ game, id }) {
            const answer = await invoke('download-workshop-item', { ...ask(game), itemId: id });
            if (!answer || !answer.success) throw new Error(answer && answer.error || 'The item could not be downloaded.');
            folders.set(`${game.id} ${id}`, answer.location);
            onDownloaded(game, answer, id);
            return { installed: [known(id).name], note: '' };
        },
        hasFolder: (game, id) => folders.has(`${game.id} ${id}`),
        async openFolder(game, id) {
            const location = folders.get(`${game.id} ${id}`);
            if (location) await invoke('open-folder-capability', { gameId: game.id, capabilityId: location.capabilityId, expectedRevision: location.revision });
        }
    };
}
/** The number of a Workshop item, typed alone or as the address of its page. */
function steamItemId(query) {
    const text = String(query || '').trim();
    const match = /^(\d{6,20})$/.exec(text) || /^https?:\/\/steamcommunity\.com\/(?:sharedfiles|workshop)\/filedetails\/\?(?:[^#]*&)?id=(\d{1,20})\b/i.exec(text);
    return match ? match[1] : '';
}

/** Which games have mods from a plugin. Asked a few games at a time, so a large library never holds up the page. */
function createSupportFinder({ sourcesFor, onChange = () => {}, pause = () => new Promise(resolve => setTimeout(resolve, 0)), atOnce = 12 }) {
    const names = new Map(); // game id -> the names of its sources
    const asked = new Map(); // game id -> what was asked, so a renamed game is asked again
    let run = 0;
    return {
        names: id => names.get(String(id)) || [],
        async refresh(games, { again = false } = {}) {
            const mine = ++run;
            if (again) asked.clear();
            const ids = new Set(games.map(game => game.id));
            for (const id of [...names.keys()]) if (!ids.has(id)) names.delete(id);
            const question = game => `${game.name}\n${game.steamAppId}`;
            const left = games.filter(game => asked.get(game.id) !== question(game));
            while (left.length) {
                const batch = left.splice(0, atOnce);
                const answers = await Promise.all(batch.map(game => sourcesFor(game).catch(() => [])));
                if (mine !== run) return;
                let changed = false;
                batch.forEach((game, index) => {
                    const now = answers[index].map(source => source.name);
                    if (now.join('\n') !== (names.get(game.id) || []).join('\n')) changed = true;
                    if (now.length) names.set(game.id, now); else names.delete(game.id);
                    asked.set(game.id, question(game));
                });
                if (changed) onChange();
                await pause();
                if (mine !== run) return;
            }
        }
    };
}

function messageOf(error) {
    // What main throws arrives wrapped in "Error invoking remote method 'name': Error: ...".
    return String(error && error.message || error || 'Something went wrong.').replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^(?:\w*Error:\s*)+/, '').slice(0, 400) || 'Something went wrong.';
}
function countText(value) {
    const number = Number(value) || 0;
    if (number < 1000) return String(number);
    const [size, unit] = number < 999950 ? [1000, 'K'] : number < 999950000 ? [1e6, 'M'] : [1e9, 'B'];
    return (number / size).toFixed(number / size < 100 ? 1 : 0).replace(/\.0$/, '') + unit;
}
function sizeText(bytes) {
    if (!(bytes > 0)) return '';
    const step = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)));
    return `${(bytes / 1024 ** step).toFixed(step > 1 && bytes / 1024 ** step < 100 ? 1 : 0)} ${['B', 'KB', 'MB', 'GB', 'TB'][step]}`;
}
function agoText(time, now = Date.now()) {
    if (!time) return '';
    const hours = Math.max(0, (now - time) / 36e5);
    const say = (count, unit) => `${count} ${unit}${count === 1 ? '' : 's'} ago`;
    if (hours < 1) return 'Just now';
    if (hours < 24) return say(Math.floor(hours), 'hour');
    if (hours < 24 * 30) return say(Math.floor(hours / 24), 'day');
    if (hours < 24 * 365) return say(Math.floor(hours / 24 / 30), 'month');
    return say(Math.floor(hours / 24 / 365), 'year');
}

module.exports = { STEAM_SOURCE_ID, createListing, createInstallQueue, createSteamSource, createSupportFinder, steamItemId, messageOf, countText, sizeText, agoText };
