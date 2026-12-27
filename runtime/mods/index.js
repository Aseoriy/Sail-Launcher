'use strict';

// More places to get mods from on the Workshop page (Thunderstore, Nexus Mods), and a list of what is installed.
// engine.js installs, store.js keeps track, rules.js and games.js know the games, thunderstore.js, nexus.js and downloads.js get the files.

const fs = require('fs');
const path = require('path');
const { shell } = require('electron');

const { Thunderstore } = require('./thunderstore');
const { Engine } = require('./engine');
const { waitForDownloads } = require('./downloads');
const { Nexus } = require('./nexus');

const SORTS = [
    { value: 'most-downloaded', label: 'Most downloaded' }, { value: 'trending', label: 'Trending' }, { value: 'top-rated', label: 'Top rated' },
    { value: 'last-updated', label: 'Last updated' }, { value: 'newest', label: 'Newest' }
];

/** `sail`: what plugins get (registerMods, getGame, getGameFolder, extractArchive) and `nexus`. `folder`: for its lists of games. */
module.exports = ({ sail, folder, settings }) => {
    const listeners = new Set();
    const changed = () => { for (const listener of listeners) { try { listener(); } catch (error) { console.error('[Mods]', error); } } };

    // Left behind when Sail was closed in the middle of something.
    fs.rm(path.join(folder, 'work'), { recursive: true, force: true }, () => {});

    const thunderstore = new Thunderstore({ folder });
    const nexus = new Nexus({ folder, api: sail.nexus });
    const engine = new Engine({ thunderstore, nexus, folder, onChange: changed, getGameFolder: sail.getGameFolder, extractArchive: sail.extractArchive });
    // `isRunning` may be old by the time a queue gets to it.
    const now = game => sail.getGame(game.id) || game;
    const ask = ({ title, text, confirmText }) => window.sailConfirm(text, { title, confirmText });

    const withInstalled = async (game, items) => {
        const mods = new Map((await engine.installed(game)).map(mod => [mod.id, mod]));
        return items.map(item => { const mod = mods.get(item.id); return mod ? { ...item, installed: mod.version } : item; });
    };

    const thunderstoreSource = {
        id: 'thunderstore', name: 'Thunderstore', kind: 'browse', note: 'Mods install with one click, with everything they need.',
        supports: async game => !!await thunderstore.gameFor(game),
        async filters(game) {
            const { categories, sections } = await thunderstore.filters((await thunderstore.gameFor(game)).community);
            return { sorts: SORTS, categories, groups: [...(sections.length > 1 ? [{ id: 'section', label: 'Type', choices: sections }] : []), { id: 'hide', label: 'Hide', any: 'Nothing', choices: categories }] };
        },
        async search({ game, query, sort, category, filters, page, signal }) {
            const { community } = await thunderstore.gameFor(game);
            const { loaders } = await thunderstore.rules();
            const found = await thunderstore.search({ community, query, sort, category, filters, page, deprecated: settings.get('modsShowAbandoned') === true, signal });
            // Other mod managers are listed as mods too, and the loader installs itself.
            const items = found.items.filter(item => item.id !== 'ebkr-r2modman' && item.id !== 'Kesomannen-GaleModManager' && (query || !loaders.some(loader => loader.id === item.id)));
            return { ...found, items: await withInstalled(game, items) };
        },
        async details({ game, id, signal }) {
            const found = await thunderstore.details({ community: (await thunderstore.gameFor(game)).community, id, signal });
            const [item] = await withInstalled(game, [found]);
            return { ...item, update: !!item.installed && !!found.versions.length && found.versions[0].version !== item.installed };
        },
        install: ({ game, id, version, onProgress }) => engine.install(now(game), { id, version }, onProgress)
    };

    // Once the person's account is connected the mods are shown in Sail; without it Sail opens the website.
    const nexusAccount = {
        title: 'See Nexus mods right here',
        async connect(key) { if (key) await sail.nexus.connect(key); else await sail.nexus.signIn(); register(); },
        cancel: () => sail.nexus.cancelSignIn(),
        async disconnect() { await sail.nexus.disconnect(); register(); }
    };
    const BY_SIGN_IN = {
        text: 'Sign in once and Sail shows the mods itself. A free account is enough: only the download button is still pressed on Nexus, in a small window.',
        note: 'You sign in on the Nexus Mods website in your browser. Sail never sees your password.', signIn: 'Sign in with Nexus Mods'
    };
    const BY_KEY = {
        text: 'Paste your own API key once and Sail shows the mods itself. A free account is enough: only the download button is still pressed on Nexus, in a small window.',
        note: 'Testing. The key is stored encrypted on this PC and only sent to Nexus Mods.', placeholder: 'Paste your personal API key', link: 'https://www.nexusmods.com/settings/api-keys', linkLabel: 'Get your key'
    };
    const withNexusInstalled = async (game, items) => {
        const mods = new Map((await engine.list(game).catch(() => [])).filter(mod => mod.page).map(mod => [mod.page, mod]));
        return items.map(item => mods.has(item.id) ? { ...item, installed: mods.get(item.id).version } : item);
    };
    const nexusBrowse = {
        id: 'nexus', name: 'Nexus Mods', kind: 'browse', files: true, pictures: true, account: nexusAccount,
        supports: async game => !!await nexus.gameFor(game),
        filters: async game => nexus.filters(await nexus.gameFor(game)),
        async search({ game, ...request }) { const found = await nexus.search(await nexus.gameFor(game), request); return { ...found, items: await withNexusInstalled(game, found.items) }; },
        async details({ game, id }) {
            const there = await nexus.gameFor(game);
            const { files, needs, ...mod } = await nexus.mod(there, id);
            const [item] = await withNexusInstalled(game, [mod]);
            return { ...item, versions: files.map(({ version, label, date }) => ({ version, label, date })), dependencies: needs, links: [{ label: 'Nexus Mods', url: `https://www.nexusmods.com/${there.domain}/mods/${id}` }] };
        },
        async install({ game, id, version, onProgress, signal }) {
            await engine.open(game); // says so now when the game's files cannot be found
            const there = await nexus.gameFor(game);
            const mod = await nexus.mod(there, id);
            const file = version ? mod.files.find(item => item.version === version) : mod.files[0];
            if (!file) throw new Error('This mod has no file that Sail can install.');
            const got = await sail.nexus.download({ domain: there.domain, modId: id, fileId: file.id, fileName: file.name }, onProgress, signal);
            try {
                const done = await engine.installFile(now(game), got.file, onProgress, { modId: id, name: file.name, version: file.version, author: mod.author, icon: mod.icon }, ask);
                const have = new Set((await engine.list(game)).map(item => item.page));
                const missing = mod.needs.filter(need => !have.has(need.id)).map(need => need.name);
                return { installed: done.installed, note: [done.note, missing.length ? `Its page says it also needs ${missing.join(', ')}.` : ''].filter(Boolean).join(' ') };
            } finally { got.discard(); }
        }
    };

    const nexusSource = {
        id: 'nexus', name: 'Nexus Mods', kind: 'handoff', note: 'You download on their website, Sail does the rest.',
        steps: ['Find a mod on the Nexus page that opens', 'Press “Manual download” there', 'Come back: Sail unpacks and installs it'],
        supports: async game => !!await nexus.gameFor(game),
        async start({ game, query, onStatus = () => {} }) {
            const { domain } = await nexus.gameFor(game);
            // Says so now instead of after the download when the game's files cannot be found.
            await engine.open(game);
            const { downloads } = await sail.getGameFolder(game.id);
            const text = String(query || '').trim().slice(0, 120);
            const stop = await waitForDownloads(downloads, {
                async onArchive(file) {
                    const name = path.basename(file);
                    onStatus({ phase: 'found', name });
                    try {
                        const done = await engine.installFile(now(game), file, onStatus, null, ask);
                        if (settings.get('modsDeleteDownloads') === true) await fs.promises.rm(file, { force: true }).catch(() => {});
                        onStatus({ phase: 'done', name: done.installed.join(', '), text: done.note, done: true });
                    } catch (error) { onStatus({ phase: 'error', name, error: error.message }); }
                },
                onError: error => onStatus({ phase: 'error', error: `Sail could not look in your Downloads folder: ${error.message}` })
            });
            onStatus({ phase: 'waiting' });
            shell.openExternal(`https://www.nexusmods.com/games/${domain}/mods${text ? `?keyword=${encodeURIComponent(text)}` : ''}`);
            return stop;
        }
    };

    const manager = {
        supports: async game => !!await engine.kindOf(game),
        list: game => engine.list(game),
        setEnabled: (game, id, on) => engine.setEnabled(now(game), id, on, { ask }),
        fix: (game, id, onProgress) => engine.setEnabled(now(game), id, true, { ask, onProgress }),
        setAllEnabled: (game, on) => engine.setAllEnabled(now(game), on),
        remove: (game, id) => engine.remove(now(game), id),
        removeAll: game => engine.removeAll(now(game)),
        update: (game, id, onProgress) => engine.update(now(game), id, onProgress),
        installFile: (game, file, onProgress) => engine.installFile(now(game), file, onProgress, null, ask),
        async openFolder(game) { const { root } = await engine.open(game); await shell.openPath(root); },
        onChange(callback) { listeners.add(callback); return () => listeners.delete(callback); }
    };

    let unregister = () => {}, asked = 0;
    async function register() {
        const mine = ++asked;
        const account = sail.nexus ? await sail.nexus.status().catch(() => null) : null;
        if (mine !== asked) return;
        const connected = !!(account && account.available && account.connected);
        nexusAccount.name = connected ? account.name || 'Nexus Mods' : '';
        const bySignIn = !!(account && account.signIn);
        Object.assign(nexusAccount, bySignIn ? BY_SIGN_IN : BY_KEY);
        nexusAccount.problem = !account || !account.refused ? '' : bySignIn ? 'Nexus Mods ended the sign-in. Sign in again.' : 'Nexus Mods no longer accepts this key. Paste a new one.';
        // Until Sail is registered with Nexus Mods nothing of it is shown, the way through their website included.
        const shown = !!(account && account.available);
        engine.nexus = shown ? nexus : null;
        const source = connected ? nexusBrowse : { ...nexusSource, account: nexusAccount };
        unregister();
        unregister = sail.registerMods({ id: 'sail', sources: shown ? [thunderstoreSource, source] : [thunderstoreSource], manager });
    }
    register();
};
