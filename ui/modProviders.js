'use strict';

// Mod sources for the Workshop page: Sail's own (runtime/mods) and those of plugins. A plugin calls SailAPI.registerMods(provider); the page
// asks this registry which sources and which mod list a game has, and never talks to a plugin directly.
//
// provider = {
//   id: 'my-mods',
//   sources: [source, ...],
//   manager: { ... }            // optional: the mods that are installed in a game
// }
//
// source = {
//   id, name,                   // 'thunderstore', 'Thunderstore'
//   kind: 'browse' | 'handoff', // browse: listed in Sail. handoff: found on a website, Sail installs the download
//   note,                       // optional, one short line
//   files: true,                // optional: `versions` are different files of a mod, and what it needs is not installed along with it
//   account: { name, title, text, note, problem, placeholder, link, linkLabel, connect(key), disconnect() },   // optional: name is '' while not connected
//       signIn: label of a button that calls connect('') instead of asking for a key; cancel() gives up on it
//   supports(game) -> bool,     // may be async; game is SailAPI.getGame()'s object
//   // kind 'browse'
//   filters(game) -> { sorts: [{ value, label }], categories: [{ value, label }], groups: [{ id, label, any, choices: [{ value, label }] }] }
//       groups: more ways to narrow the list down, behind the Filters button; any: what to call no choice ('Any')
//   search({ game, query, sort, category, filters: { [group id]: value }, page, signal }) -> { items: [item], total, hasMore }
//   details({ game, id, signal }) -> { ...item, html, versions: [{ version, label, date }], dependencies: [{ id, name, icon }], links: [{ label, url }] }
//   install({ game, id, version, onProgress, signal }) -> { installed: [name], note }   // signal: the person took it back while the phase was 'waiting'
//   // kind 'handoff'
//   steps: [text],
//   start({ game, query, onStatus }) -> stop()     // opens the website and waits for the download
// }
//   pictures: true   // its icons are wide pictures, shown large
// item = { id, name, author, summary, icon, downloads, rating, updated, size, categories: [text], installed: '' | version, update: bool, pinned: bool }
// onProgress/onStatus({ phase, text, percent, name, error, done }): phase is waiting | found | downloading | unpacking | installing | done | error
//
// manager = {
//   supports(game) -> bool,
//   list(game) -> [{ id, name, author, version, icon, enabled, source, isLoader, neededBy: [name], update: version | '', problem, fix, installedAt, files }]
//       problem: why it does not work, one line; fix: the label of a button that calls fix()
//       source: the id or the name of the source it came from, or any other text to show; page: the mod's id there, when `id` is not that
//   setEnabled(game, id, enabled), remove(game, id), removeAll(game), update(game, id, onProgress),
//   setAllEnabled(game, enabled),
//   fix(game, id, onProgress),              // optional; an error with `cancelled: true` is not shown
//   installFile(game, file, onProgress),    // a mod archive the person already has
//   openFolder(game),
//   onChange(callback) -> stop()
// }
// Every function may be async and may throw an Error whose message is shown to the person as it is.

const MAX_ITEMS = 200;
const text = (value, max) => String(value === undefined || value === null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const count = value => Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
const httpsUrl = value => { try { const url = new URL(String(value)); return url.protocol === 'https:' && !url.username && !url.password ? url.href : ''; } catch (_) { return ''; } };
const choices = list => (Array.isArray(list) ? list : []).slice(0, 80).map(entry => ({ value: text(entry && entry.value, 80), label: text(entry && (entry.label || entry.value), 80) }));
const names = list => (Array.isArray(list) ? list : []).slice(0, 40).map(entry => text(entry, 120)).filter(Boolean);

function cleanItem(item) {
    const id = text(item && item.id, 200);
    if (!id) return null;
    const updated = new Date(item.updated || '').getTime();
    return {
        id, name: text(item.name || id, 160), author: text(item.author, 120), summary: text(item.summary, 400), icon: httpsUrl(item.icon),
        downloads: count(item.downloads), rating: count(item.rating), size: count(item.size), updated: Number.isFinite(updated) ? updated : 0,
        categories: names(item.categories), installed: text(item.installed, 40), update: item.update === true, pinned: item.pinned === true
    };
}
const cleanItems = list => (Array.isArray(list) ? list : []).slice(0, MAX_ITEMS).map(cleanItem).filter(Boolean);

function createModProviders({ onChange = () => {}, log = console } = {}) {
    const providers = new Map();

    async function ask(target, name, game) {
        if (typeof target[name] !== 'function') return true;
        try { return await target[name](game) === true; } catch (error) { log.error('[Mods]', target.id || '', error); return false; }
    }

    function wrapSource(source) {
        const call = name => {
            if (typeof source[name] !== 'function') throw new Error('This source cannot do that.');
            return source[name].bind(source);
        };
        const { account } = source;
        return Object.freeze({
            files: source.files === true,
            pictures: source.pictures === true,
            account: account ? Object.freeze({
                name: text(account.name, 80), title: text(account.title, 80), text: text(account.text, 300), note: text(account.note, 200), problem: text(account.problem, 200), placeholder: text(account.placeholder, 80),
                link: httpsUrl(account.link), linkLabel: text(account.linkLabel, 40), signIn: text(account.signIn, 40), cancel: async () => { if (typeof account.cancel === 'function') await account.cancel(); }, connect: async key => { await account.connect(String(key)); }, disconnect: async () => { await account.disconnect(); }
            }) : null,
            id: text(source.id, 60), name: text(source.name, 60), note: text(source.note, 200), kind: source.kind === 'handoff' ? 'handoff' : 'browse', steps: names(source.steps),
            supports: game => ask(source, 'supports', game),
            async filters(game) {
                const found = typeof source.filters === 'function' ? await source.filters(game) : null;
                return { sorts: choices(found && found.sorts), categories: choices(found && found.categories),
                    groups: (Array.isArray(found && found.groups) ? found.groups : []).slice(0, 12).map(group => ({ id: text(group && group.id, 40), label: text(group && group.label, 40), any: text(group && group.any, 40) || 'Any', choices: choices(group && group.choices).filter(choice => choice.value) })).filter(group => group.id && group.label && group.choices.length) };
            },
            async search(request) {
                const found = await call('search')(request) || {};
                return { items: cleanItems(found.items), total: count(found.total), hasMore: found.hasMore === true };
            },
            async details(request) {
                const found = await call('details')(request) || {};
                const item = cleanItem({ ...found, id: found.id || request.id });
                return {
                    ...item, html: typeof found.html === 'string' ? found.html.slice(0, 1024 * 1024) : '',
                    versions: (Array.isArray(found.versions) ? found.versions : []).slice(0, 200).map(entry => ({ version: text(entry.version, 40), label: text(entry.label, 120), date: new Date(entry.date || '').getTime() || 0 })).filter(entry => entry.version),
                    dependencies: (Array.isArray(found.dependencies) ? found.dependencies : []).slice(0, 200).map(entry => ({ id: text(entry.id, 200), name: text(entry.name || entry.id, 160), icon: httpsUrl(entry.icon) })).filter(entry => entry.id),
                    links: (Array.isArray(found.links) ? found.links : []).slice(0, 8).map(entry => ({ label: text(entry.label, 60), url: httpsUrl(entry.url) })).filter(entry => entry.url && entry.label)
                };
            },
            install: async request => { const done = await call('install')(request) || {}; return { installed: names(done.installed), note: text(done.note, 400) }; },
            start: async request => { const stop = await call('start')(request); return typeof stop === 'function' ? stop : () => {}; }
        });
    }

    return {
        // Returns a function that takes the provider away again.
        register(owner, provider) {
            if (!provider || !text(provider.id, 60)) throw new Error('A mod provider needs an id.');
            const entry = { owner, manager: provider.manager || null, sources: (Array.isArray(provider.sources) ? provider.sources : []).filter(source => source && text(source.id, 60)).map(wrapSource) };
            const id = text(provider.id, 60);
            providers.set(id, entry);
            onChange();
            return () => { if (providers.get(id) === entry) { providers.delete(id); onChange(); } };
        },
        dropOwner(owner) {
            let dropped = false;
            for (const [id, entry] of providers) if (entry.owner === owner && owner !== null && owner !== undefined) { providers.delete(id); dropped = true; }
            if (dropped) onChange();
        },
        any: () => providers.size > 0,
        // The sources that have something for this game, in the order they were added.
        async sourcesFor(game) {
            const all = [...providers.values()].flatMap(entry => entry.sources);
            const fits = await Promise.all(all.map(source => source.supports(game)));
            return all.filter((_, index) => fits[index]);
        },
        // The plugin that keeps this game's installed mods, or null.
        async managerFor(game) {
            for (const { manager } of providers.values()) if (manager && await ask(manager, 'supports', game)) return manager;
            return null;
        }
    };
}

module.exports = { createModProviders, cleanItem };
