'use strict';

// Brings a mod from Thunderstore, a Nexus download or a file into a game: finds the game, gets what the mod needs,
// unpacks it, asks rules.js where the files go and lets store.js put them there.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ModStore, listFiles, exists, existsIn, HOME } = require('./store');
const { proxiesOf, overridesFor } = require('./wineDlls');
const rules = require('./rules');
const { splitId, newer, plain } = require('./thunderstore');
const games = require('./games');

// Mod loaders, from the releases of their own makers on GitHub.
const LOADERS = {
    smapi: { repo: 'Pathoschild/SMAPI', name: 'SMAPI', file: /^SMAPI-[\d.]+-installer\.zip$/ },
    bepinex: { repo: 'BepInEx/BepInEx', name: 'BepInEx', file: machine => new RegExp(`^BepInEx_win_${machine}_5[\\d.]+\\.zip$`) },
    melonloader: { repo: 'LavaGang/MelonLoader', name: 'MelonLoader', file: machine => new RegExp(`^MelonLoader\\.${machine}\\.zip$`) },
    // BepInEx has no normal release for IL2CPP games; this one is made for this game (its Steam number).
    2670630: { repo: 'toebeann/BepInEx.SupermarketSimulator', name: 'Tobey\'s BepInEx pack', file: /^Tobey.*Supermarket.*\.zip$/i }
};
const LINUX_VERSION = name => `This is the Linux version of ${name}, and its mods are made for the Windows version. In Steam, open its Properties, Compatibility, choose a Proton version there and let Steam download the game again.`;
const UPDATE_CHECK_AGE = 30 * 60 * 1000;
const slug = value => String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

// Games with rules of their own. `nexus` is the game's name in Nexus Mods' addresses.
const OWN = [
    { kind: 'stardew', name: 'Stardew Valley', steam: '413150', nexus: 'stardewvalley', marks: ['Stardew Valley.exe', 'Stardew Valley.dll'] },
    { kind: 'cyberpunk', name: 'Cyberpunk 2077', steam: '1091500', nexus: 'cyberpunk2077', marks: ['bin/x64/Cyberpunk2077.exe'] }
];

async function each(list, atOnce, action) {
    const waiting = [...list.entries()];
    await Promise.all(Array.from({ length: Math.min(atOnce, waiting.length) }, async () => { for (let next; (next = waiting.shift());) await action(next[1], next[0]); }));
}

const TITLES = { bepinex: 'BepInEx', melonloader: 'MelonLoader' };
// Some files are called "Mod.zip" on Nexus. What is installed keeps its id, so only the name shown is tidied.
const titleOf = mod => mod.name.replace(/(?<=.)\.(zip|7z|rar)$/i, '');

class Engine {
    // getGameFolder and extractArchive are Sail's; folder is where it may keep its own files.
    constructor({ thunderstore, nexus = null, getGameFolder, extractArchive, folder, onChange = () => {} }) {
        Object.assign(this, { thunderstore, nexus, getGameFolder, extractArchive, folder, onChange });
        this.stores = new Map();
        this.checked = new Map();
        this.latest = new Map();
        this.old = new Map();
        this.jobs = Promise.resolve();
    }

    async kindOf(game) {
        const own = OWN.find(item => game.steamAppId ? item.steam === game.steamAppId : plain(item.name) === plain(game.name));
        if (own) return { ...own };
        // Neither list being away stops the other, or a file the person already has.
        const [found, there] = await Promise.all([this.thunderstore.gameFor(game).catch(() => null), this.nexus ? this.nexus.gameFor(game).catch(() => null) : null]);
        const nexus = there ? there.domain : '';
        if (found) return { kind: 'bepinex', name: found.name, nexus, marks: found.exe, thunderstore: found };
        return { kind: 'any', name: game.name, nexus, marks: [] };
    }

    // The folder mods are counted from: the one with the game's own program in it.
    async rootOf(game, kind) {
        const { folder, executable } = await this.getGameFolder(game.id);
        const unknown = `Sail does not know where ${game.name} is on this PC. Open the game's settings and choose its program first.`;
        if (kind.kind === 'any') {
            const layout = await games.inspect({ folder, executable });
            if (!layout) throw new Error(unknown);
            Object.assign(kind, layout, { executable });
            return layout.root;
        }
        const places = [];
        if (kind.kind === 'bepinex' && await games.linuxUnity([folder, executable && path.dirname(executable)].filter(Boolean))) throw new Error(LINUX_VERSION(kind.name));
        if (folder) places.push(folder);
        if (executable) for (let at = path.dirname(executable), i = 0; i < 4 && at !== path.dirname(at); at = path.dirname(at), i++) places.push(at);
        for (const place of places) for (const mark of kind.marks) if (await existsIn(place, mark)) return place;
        if (folder) {
            const inside = await fs.promises.readdir(folder, { withFileTypes: true }).catch(() => []);
            for (const entry of inside) if (entry.isDirectory()) for (const mark of kind.marks) if (await existsIn(path.join(folder, entry.name), mark)) return path.join(folder, entry.name);
        }
        // A program with another name than Thunderstore lists is fine as long as it is a Unity game.
        if (kind.kind === 'bepinex' && executable && await exists(path.join(path.dirname(executable), 'UnityPlayer.dll'))) return path.dirname(executable);
        throw new Error(folder || executable ? `Sail could not find ${kind.name}'s files in ${folder || path.dirname(executable)}.` : unknown);
    }
    async open(game) {
        const kind = await this.kindOf(game);
        const root = await this.rootOf(game, kind);
        const id = process.platform === 'win32' ? root.toLowerCase() : root;
        if (!this.stores.has(id)) this.stores.set(id, new ModStore(root));
        return { kind, root, store: this.stores.get(id), game };
    }

    // Changes run one after another, each with a folder of its own to work in that is thrown away afterwards.
    job(game, action) {
        const next = this.jobs.then(async () => {
            if (game.isRunning) throw new Error(`Close ${game.name} first. Its files cannot be changed while it runs.`);
            const work = path.join(this.folder, 'work', crypto.randomBytes(6).toString('hex'));
            await fs.promises.mkdir(work, { recursive: true });
            try {
                const context = await this.open(game);
                const before = process.platform === 'linux' ? proxiesOf(await context.store.list()) : [];
                const done = await action(context, work);
                const note = process.platform === 'linux' && done && done.installed ? await this.steamNote(context, before) : '';
                return note ? { ...done, note: [done.note, note].filter(Boolean).join(' ') } : done;
            }
            finally { await fs.promises.rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {}); this.onChange(); }
        });
        this.jobs = next.catch(() => {});
        return next;
    }

    /** Sail tells Proton about a mod loader when it starts the game itself. When Steam starts it, only the person can. */
    async steamNote({ store, game }, before) {
        const names = proxiesOf(await store.list());
        if (!game.steamAppId || names.every(name => before.includes(name)) || (await this.getGameFolder(game.id)).executable) return '';
        return `Steam starts this game, so paste this in Steam once, under Properties, Launch Options: WINEDLLOVERRIDES="${overridesFor(names)}" %command%`;
    }

    async unpack(file, folder) {
        await fs.promises.mkdir(folder, { recursive: true });
        // On Linux Sail only unpacks archives in its own folders.
        if (process.platform === 'linux' && path.isAbsolute(file) && path.relative(this.folder, file).startsWith('..') && await exists(file)) {
            const copy = path.join(`${folder}-archive`, path.basename(file));
            await fs.promises.mkdir(path.dirname(copy), { recursive: true });
            await fs.promises.copyFile(file, copy, fs.constants.COPYFILE_FICLONE);
            file = copy;
        }
        try { await this.extractArchive(file, folder); } catch (error) { throw new Error(`Sail could not unpack ${path.basename(file)}. The download may be damaged.`, { cause: error }); }
        const files = await listFiles(folder);
        if (!files.length) throw new Error(`${path.basename(file)} is empty.`);
        return files;
    }
    static sources(folder, plan) { return plan.map(item => ({ source: path.join(folder, item.from), path: item.path, keep: item.keep })); }

    // ---------- Thunderstore ----------
    // What has to be installed for these packages, what others need first.
    async gather(wanted, context, installed) {
        const { loaders } = await this.thunderstore.rules();
        const isLoader = id => loaders.find(item => item.id === id);
        const have = new Map(installed.map(mod => [mod.id, mod]));
        const hasLoader = installed.some(mod => mod.isLoader) || await existsIn(context.root, 'BepInEx/core');
        const found = new Map(), wake = new Set();
        let level = wanted.map(item => ({ ...item, asked: true }));
        let exact = false;
        while (level.length) {
            const next = [];
            await each(level, 6, async ({ id, version, asked }) => {
                if (found.has(id)) return;
                const mine = have.get(id);
                if (!asked && mine && !(version && newer(version, mine.version))) { if (!mine.enabled) wake.add(id); return; }
                if (!asked && isLoader(id) && hasLoader) return;
                found.set(id, null);
                let item;
                try { item = await this.thunderstore.version(id, asked || exact ? version : ''); }
                catch (error) { if (asked) throw error; throw new Error(`${splitId(id).name} is needed for this mod, but could not be found on Thunderstore.`, { cause: error }); }
                // A mod pack lists the versions that were tested together.
                if (asked && item.isPack) exact = true;
                found.set(id, { ...item, asked: !!asked, loader: isLoader(id) || null });
                for (const text of item.dependencies) { const need = splitId(text); next.push({ id: `${need.namespace}-${need.name}`, version: need.version }); }
            });
            level = next;
            if (found.size > 400) throw new Error('This mod needs too many other mods.');
        }
        if (!hasLoader && ![...found.values()].some(item => item.loader)) {
            const id = await this.findLoader(context.kind.thunderstore, loaders);
            found.set(id, { ...await this.thunderstore.version(id), asked: false, loader: isLoader(id) });
        }
        const order = [], done = new Set();
        const visit = item => {
            if (!item || done.has(item.id)) return;
            done.add(item.id);
            for (const text of item.dependencies) { const need = splitId(text); visit(found.get(`${need.namespace}-${need.name}`)); }
            order.push(item);
        };
        for (const item of found.values()) if (item.loader) visit(item);
        for (const item of found.values()) visit(item);
        return { order, wake: [...wake] };
    }
    async findLoader(game, loaders) {
        const { items } = await this.thunderstore.search({ community: game.community, query: 'BepInEx', sort: 'most-downloaded', page: 1, deprecated: true });
        const found = items.find(item => loaders.some(loader => loader.id === item.id));
        if (!found) throw new Error(`Sail could not find the mod loader (BepInEx) for ${game.name}.`);
        return found.id;
    }

    async installPackages(context, work, wanted, onProgress) {
        const { store, kind } = context;
        const before = await store.list();
        onProgress({ phase: 'waiting', text: 'Looking up what this mod needs' });
        const { order, wake } = await this.gather(wanted, context, before);
        const percents = order.map(() => 0);
        const files = order.map((_, index) => path.join(work, `${index}.zip`));
        const label = order.length > 1 ? `${order.length} files` : order[0].name;
        onProgress({ phase: 'downloading', name: label, percent: 0 });
        await each(order, 3, (item, index) => this.thunderstore.download(item, files[index], percent => {
            percents[index] = percent;
            onProgress({ phase: 'downloading', name: label, percent: Math.round(percents.reduce((sum, value) => sum + value, 0) / percents.length) });
        }));
        const fresh = [];
        try {
            for (const [index, item] of order.entries()) {
                onProgress({ phase: 'installing', name: item.name, percent: Math.round(index / order.length * 100) });
                const folder = path.join(work, `${index}`);
                const names = await this.unpack(files[index], folder);
                const plan = item.loader ? rules.loader(names, item.loader.root) : rules.bepinex(names, { rules: kind.thunderstore.rules, exclude: kind.thunderstore.exclude, folder: item.id });
                const { asked, loader, isPack, ...info } = item;
                const old = before.find(mod => mod.id === item.id);
                await store.install({ ...info, dependencies: item.dependencies.map(text => { const need = splitId(text); return `${need.namespace}-${need.name}`; }), source: 'Thunderstore', isLoader: !!loader, auto: old ? old.auto === true && !asked : !asked }, Engine.sources(folder, plan));
                if (!old) fresh.push(item.id);
                await fs.promises.rm(folder, { recursive: true, force: true }).catch(() => {});
            }
            if (wake.length) await store.setEnabled(wake, true);
        } catch (error) {
            // Not half a set: what this click added goes again.
            if (fresh.length) await store.remove(fresh).catch(() => {});
            throw error;
        }
        return order.map(item => item.name);
    }

    install(game, { id, version }, onProgress = () => {}) {
        return this.job(game, async (context, work) => {
            if (!context.kind.thunderstore) throw new Error('This game has no mods on Thunderstore that Sail can install.');
            const installed = await this.installPackages(context, work, [{ id, version }], onProgress);
            onProgress({ phase: 'done', percent: 100 });
            return { installed };
        });
    }

    // ---------- Files: Nexus downloads and archives the person has ----------
    // `from` is what Nexus says about the file, when Sail got it there itself: { modId, name, version, author, icon }.
    installFile(game, file, onProgress = () => {}, from = null, ask = null) {
        return this.job(game, async (context, work) => {
            const { kind } = context;
            const nexus = from || rules.nexusName(file);
            const known = nexus || { name: path.basename(file).replace(/\.(zip|7z|rar)$/i, ''), version: '', modId: '' };
            const about = { ...known, name: titleOf(known) };
            onProgress({ phase: 'unpacking', name: about.name });
            const folder = path.join(work, 'mod');
            const names = await this.unpack(file, folder);
            if (rules.hasInstallerMenu(names)) throw new Error(`“${about.name}” has its own set-up menu, which Sail cannot show yet. Install this one by hand.`);
            onProgress({ phase: 'installing', name: about.name });
            const url = nexus && kind.nexus ? `https://www.nexusmods.com/${kind.nexus}/mods/${nexus.modId}` : '';
            const base = { source: nexus ? 'Nexus Mods' : 'File', url, icon: from ? from.icon : '', author: from ? from.author : '', dependencies: [] };
            const id = nexus ? `nexus-${nexus.modId}-${slug(known.name)}` : `file-${slug(known.name)}`;
            const done = await this[kind.kind](context, { work, folder, names, about, base, id, onProgress, ask });
            onProgress({ phase: 'done', percent: 100, name: about.name, text: done.note });
            return done;
        });
    }

    async stardew({ root, store, game }, { work, folder, names, about, base, onProgress }) {
        if (rules.isSmapi(names)) { await this.installSmapi(store, root, folder, names); return { installed: ['SMAPI'], note: await this.smapiNote(game, root) }; }
        const plan = rules.stardew(names, about.name);
        if (!plan) throw new Error(`“${about.name}” does not look like a Stardew Valley mod: it has no manifest.json.`);
        const mods = [];
        for (const file of plan.manifests) {
            let manifest;
            try { manifest = rules.looseJson(await fs.promises.readFile(path.join(folder, file), 'utf8')); } catch (error) { throw new Error(`“${about.name}” has a manifest.json that cannot be read.`, { cause: error }); }
            const field = name => { const found = Object.keys(manifest).find(entry => entry.toLowerCase() === name.toLowerCase()); return found ? manifest[found] : undefined; };
            const uniqueId = String(field('UniqueID') || '');
            if (!uniqueId) throw new Error(`“${about.name}” has a manifest.json without an ID.`);
            const needs = (Array.isArray(field('Dependencies')) ? field('Dependencies') : []).filter(item => item && item.UniqueID && item.IsRequired !== false).map(item => String(item.UniqueID));
            const pack = field('ContentPackFor');
            if (pack && pack.UniqueID) needs.push(String(pack.UniqueID));
            const prefix = file.slice(0, -'manifest.json'.length);
            mods.push({ uniqueId, needs, name: String(field('Name') || uniqueId), author: String(field('Author') || ''), version: String(field('Version') || about.version), files: plan.files.filter(item => item.from.startsWith(prefix)) });
        }
        const installed = await store.list();
        const others = await this.stardewFolders(root, installed);
        for (const mod of mods) {
            const copy = others.find(item => item.id === mod.uniqueId.toLowerCase());
            if (copy) throw new Error(`${mod.name} is already in Mods/${copy.folder}, but Sail did not put it there. Delete that folder first if you want Sail to look after it.`);
        }
        if (!await exists(path.join(root, await this.smapiProgram(root)))) {
            const file = path.join(work, 'smapi.zip');
            await this.downloadLoader('smapi', file, onProgress);
            const inner = path.join(work, 'smapi');
            await this.installSmapi(store, root, inner, await this.unpack(file, inner));
        }
        const fresh = [];
        try {
            for (const mod of mods) {
                const id = 'stardew-' + mod.uniqueId.toLowerCase();
                await store.install({ ...base, id, name: mod.name, author: mod.author, version: mod.version, dependencies: ['smapi', ...mod.needs.map(need => 'stardew-' + need.toLowerCase())] }, Engine.sources(folder, mod.files));
                if (!installed.some(entry => entry.id === id)) fresh.push(id);
            }
        } catch (error) { if (fresh.length) await store.remove(fresh).catch(() => {}); throw error; }
        const have = new Set([...installed.map(mod => mod.id), ...mods.map(mod => 'stardew-' + mod.uniqueId.toLowerCase()), ...others.map(item => 'stardew-' + item.id)]);
        const missing = [...new Set(mods.flatMap(mod => mod.needs))].filter(need => !have.has('stardew-' + need.toLowerCase()));
        return { installed: mods.map(mod => mod.name), note: [missing.length ? `It also needs ${missing.join(', ')}. Get that too.` : '', await this.smapiNote(game, root)].filter(Boolean).join(' ') };
    }
    // Mods in the Mods folder that Sail did not install.
    async stardewFolders(root, installed) {
        const mine = new Set(installed.flatMap(mod => mod.files.map(file => file.path.toLowerCase())));
        const found = [];
        for (const entry of await fs.promises.readdir(path.join(root, 'Mods'), { withFileTypes: true }).catch(() => [])) {
            if (!entry.isDirectory() || mine.has(`mods/${entry.name}/manifest.json`.toLowerCase())) continue;
            try { const manifest = rules.looseJson(await fs.promises.readFile(path.join(root, 'Mods', entry.name, 'manifest.json'), 'utf8')); found.push({ folder: entry.name, id: String(manifest.UniqueID || '').toLowerCase() }); } catch (_) { /* Not a mod of its own. */ }
        }
        return found.filter(item => item.id);
    }
    /** SMAPI has a program for the Windows and one for the Linux version of the game. */
    async smapiProgram(root) { return process.platform === 'linux' && !await existsIn(root, 'Stardew Valley.exe') ? 'StardewModdingAPI' : 'StardewModdingAPI.exe'; }
    async smapiNote(game, root) {
        const { executable } = await this.getGameFolder(game.id), program = await this.smapiProgram(root);
        return path.basename(executable || '').toLowerCase() === program.toLowerCase() ? '' : `To play with mods, open the game's settings in Sail and choose ${program} as its program.`;
    }
    async release(loader, machine) {
        const { repo, name, file } = LOADERS[loader];
        const pattern = typeof file === 'function' ? file(machine) : file;
        const answer = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { credentials: 'omit', signal: AbortSignal.timeout(20000) });
        if (!answer.ok) throw new Error(`GitHub did not answer, so Sail could not get ${name}. Try again in a moment.`);
        const release = await answer.json();
        const asset = (release.assets || []).find(item => pattern.test(item.name));
        if (!asset || !String(asset.browser_download_url).startsWith(`https://github.com/${repo}/releases/download/`)) throw new Error(`Sail could not find the ${name} download.`);
        return { name, repo, version: String(release.tag_name).replace(/^v/, ''), url: asset.browser_download_url, size: asset.size, digest: String(asset.digest || '') };
    }
    /** Downloads a loader and returns what the release says about it. */
    async downloadLoader(loader, file, onProgress, machine = 'x64') {
        const release = await this.release(loader, machine);
        onProgress({ phase: 'downloading', name: release.name, percent: 0 });
        const answer = await fetch(release.url, { credentials: 'omit', signal: AbortSignal.timeout(15 * 60 * 1000) });
        if (!answer.ok) throw new Error(`${release.name} could not be downloaded. Try again in a moment.`);
        const parts = [];
        let done = 0;
        for (const reader = answer.body.getReader(); ;) {
            const part = await reader.read();
            if (part.done) break;
            parts.push(part.value);
            done += part.value.length;
            onProgress({ phase: 'downloading', name: release.name, percent: Math.min(100, Math.round(done / release.size * 100)) });
        }
        const bytes = Buffer.concat(parts);
        if (bytes.length !== release.size || release.digest.startsWith('sha256:') && release.digest !== 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex')) throw new Error(`The ${release.name} download was damaged. Try again.`);
        await fs.promises.writeFile(file, bytes);
        return release;
    }
    // SMAPI's own manual steps: unpack internal/windows/install.dat or internal/linux/install.dat (a zip) next to the game, and copy one file.
    async installSmapi(store, root, folder, names) {
        const program = await this.smapiProgram(root), system = program.endsWith('.exe') ? 'windows' : 'linux';
        const packed = names.find(name => name.toLowerCase().endsWith(`internal/${system}/install.dat`));
        if (!packed) throw new Error('This SMAPI download has a layout Sail does not know.');
        const zip = path.join(folder, 'sail-smapi.zip'), inner = path.join(folder, 'sail-smapi');
        await fs.promises.copyFile(path.join(folder, packed), zip);
        const files = (await this.unpack(zip, inner)).map(name => ({ source: path.join(inner, name), path: name }));
        const start = files.find(item => item.path === program);
        if (!start) throw new Error('This SMAPI download has a layout Sail does not know.');
        if (system === 'linux') await fs.promises.chmod(start.source, 0o755);
        const deps = path.join(root, 'Stardew Valley.deps.json');
        if (await exists(deps)) files.push({ source: deps, path: 'StardewModdingAPI.deps.json' });
        const version = (/SMAPI[ -]?(\d+\.\d+\.\d+)/i.exec(names[0]) || ['', ''])[1];
        await store.install({ id: 'smapi', name: 'SMAPI', author: 'Pathoschild', version, icon: '', source: 'smapi.io', url: 'https://smapi.io', dependencies: [], isLoader: true }, files);
    }

    async cyberpunk({ root, store }, { folder, names, about, base, id }) {
        const plan = rules.cyberpunk(names, about.name);
        if (!plan) throw new Error(`Sail cannot tell where the files of “${about.name}” belong in Cyberpunk 2077. The mod's page may explain it.`);
        await store.install({ ...base, id, name: about.name, version: about.version }, Engine.sources(folder, plan));
        const uses = pattern => plan.some(item => pattern.test(item.path));
        const missing = [];
        for (const [name, wanted, file] of [
            ['Cyber Engine Tweaks', /^bin\/x64\/plugins\/cyber_engine_tweaks\/mods\//i, 'bin/x64/plugins/cyber_engine_tweaks.asi'],
            ['redscript', /^r6\/scripts\//i, 'engine/tools/scc.exe'],
            ['RED4ext', /^red4ext\/plugins\//i, 'red4ext/RED4ext.dll'],
            ['ArchiveXL', /\.xl$/i, 'red4ext/plugins/ArchiveXL/ArchiveXL.dll'],
            ['TweakXL', /^r6\/tweaks\//i, 'red4ext/plugins/TweakXL/TweakXL.dll']
        ]) if (uses(wanted) && !await existsIn(root, file)) missing.push(name);
        return { installed: [about.name], note: missing.length ? `It also needs ${missing.join(' and ')}. Get that too.` : '' };
    }

    async bepinex(context, { work, folder, names, about, base, id, onProgress }) {
        const { kind, store, root } = context;
        if (rules.isBepInEx(names)) {
            await store.install({ ...base, id: 'bepinex', name: about.name, author: 'BepInEx', version: about.version, isLoader: true }, Engine.sources(folder, rules.looseLoader(names)));
            return { installed: [about.name], note: '' };
        }
        const made = await games.loadersOf(names.map(name => path.join(folder, name)));
        if (made.melon && !made.bepinex) throw new Error(`“${about.name}” is made for MelonLoader, but Sail sets ${kind.name} up with BepInEx. Look for a BepInEx version of it.`);
        const routes = kind.thunderstore.rules.map(rule => rule.route.split('/').pop().toLowerCase());
        if (!names.some(name => /\.dll$/i.test(name) || name.toLowerCase().split('/').slice(0, -1).some(part => routes.includes(part)))) throw new Error(`“${about.name}” does not look like a mod for ${kind.name}.`);
        const installed = await store.list();
        if (!installed.some(mod => mod.isLoader) && !await existsIn(root, 'BepInEx/core')) {
            const { loaders } = await this.thunderstore.rules();
            const inner = path.join(work, 'loader');
            await fs.promises.mkdir(inner, { recursive: true });
            await this.installPackages(context, inner, [{ id: await this.findLoader(kind.thunderstore, loaders) }], onProgress);
        }
        const plan = rules.bepinex(names, { rules: kind.thunderstore.rules, exclude: kind.thunderstore.exclude, folder: rules.folderName(about.name) });
        await store.install({ ...base, id, name: about.name, version: about.version }, Engine.sources(folder, plan));
        return { installed: [about.name], note: '' };
    }

    // A game without rules of its own: its files tell what it is (games.js).
    async any(context, details) {
        const { kind, store, root } = context;
        const { folder, names, about, base, id } = details;
        const guard = await games.antiCheat(root);
        if (guard) throw new Error(`${kind.name} uses ${guard}. Mods can get your account banned there, so Sail does not install any.`);
        if (kind.engine === 'unity') { const done = await this.unity(context, details); if (done) return done; }
        let plan = null;
        if (kind.engine === 'unreal') {
            plan = rules.unreal(names, kind.project, about.name);
            if (!plan.length && names.some(name => /(^|\/)scripts\/main\.lua$/i.test(name))) throw new Error(`“${about.name}” is a script mod for UE4SS, which Sail cannot install yet. Install this one by hand.`);
        }
        if (!plan || !plan.length) {
            const own = new Set((await fs.promises.readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name.toLowerCase()));
            plan = rules.sameLayout(names, name => own.has(name.toLowerCase()));
        }
        if (!plan || !plan.length) throw new Error(`Sail cannot tell where the files of “${about.name}” belong in ${kind.name}. The mod's page may explain it.`);
        await store.install({ ...base, id, name: about.name, version: about.version }, Engine.sources(folder, plan));
        return { installed: [about.name], note: '' };
    }
    async unity(context, { work, folder, names, about, base, id, onProgress, ask }) {
        const { kind, store, root } = context;
        const forWindows = async () => { if (await games.linuxUnity([root])) throw new Error(LINUX_VERSION(kind.name)); };
        if (rules.isBepInEx(names) || rules.isMelonLoader(names)) await forWindows();
        const isLoader = (loader, plan) => this.withLoader(context, work, loader, { ask, onProgress, bring: false }, async () => {
            await store.install({ ...base, id: loader, name: about.name, version: about.version, isLoader: true }, Engine.sources(folder, plan));
            return { installed: [about.name], note: '' };
        });
        if (rules.isBepInEx(names)) return isLoader('bepinex', rules.looseLoader(names));
        if (rules.isMelonLoader(names)) return isLoader('melonloader', rules.loader(names, rules.unwrap(names, name => name.toLowerCase() === 'melonloader').replace(/\/$/, '')));
        const made = await games.loadersOf(names.map(name => path.join(folder, name)));
        const usesBepInEx = made.bepinex || !made.melon && names.some(name => /(^|\/)bepinex\//i.test(name));
        if (!usesBepInEx && !made.melon) return null;
        await forWindows();

        // Games that moved to IL2CPP leave their older mods behind.
        const old = kind.il2cpp && !made.il2cpp;
        // MLLoader is a BepInEx plugin that runs MelonLoader mods.
        const guest = !usesBepInEx && (await this.loadersIn(root)).bepinex && await existsIn(root, 'MLLoader');
        return this.withLoader(context, work, usesBepInEx || guest ? 'bepinex' : 'melonloader', { name: about.name, old, ask, onProgress }, async () => {
            onProgress({ phase: 'installing', name: about.name });
            const plan = usesBepInEx ? rules.bepinex(names, { rules: rules.BEPINEX_ROUTES, folder: rules.folderName(about.name) }) : rules.melon(names, guest ? 'MLLoader' : '');
            await store.install({ ...base, id, name: about.name, version: about.version }, Engine.sources(folder, plan));
            return { installed: [about.name], note: old ? `“${about.name}” looks like it was made for an older version of ${kind.name}, so it will probably not work. Check its page for a newer one.` : '' };
        });
    }

    // ---------- BepInEx and MelonLoader: a game can only use one of them ----------
    /** Which of the two are in the game and on. MelonLoader leaves a folder of its own behind, so its program counts. */
    async loadersIn(root) {
        const has = name => existsIn(root, name);
        return { bepinex: await has('BepInEx/core'), melonloader: await has('MelonLoader/net6/MelonLoader.dll') || await has('MelonLoader/net35/MelonLoader.dll') || await has('MelonLoader/MelonLoader.dll') };
    }
    /** The loader an installed mod belongs to, from where its files are; '' when it needs neither. */
    static loaderOf(kind, mod) {
        if (kind.engine !== 'unity') return '';
        if (mod.isLoader) return TITLES[mod.id] ? mod.id : '';
        if (mod.files.some(file => /^(bepinex|mlloader)\//i.test(file.path))) return 'bepinex';
        return mod.files.some(file => /^(mods|plugins|userlibs)\//i.test(file.path)) ? 'melonloader' : '';
    }
    /** Was this mod made before the game moved to IL2CPP? Read from its files once. */
    async isOld({ kind, root }, mod) {
        if (!kind.il2cpp || mod.isLoader || !Engine.loaderOf(kind, mod)) return false;
        const key = `${root}\n${mod.dir}\n${mod.updatedAt}`;
        if (!this.old.has(key)) {
            const files = mod.files.map(file => path.join(root, mod.enabled ? '' : `${HOME}/off/${mod.dir}`, file.path)).filter(file => /\.dll$/i.test(file));
            this.old.set(key, games.loadersOf(files).then(made => (made.bepinex || made.melon) && !made.il2cpp).catch(() => { this.old.delete(key); return false; }));
        }
        return this.old.get(key);
    }
    /** Where to get a loader for this game. Throws when Sail has no download for it. */
    loaderSource({ kind, game }, wanted) {
        if (wanted === 'melonloader' || !kind.il2cpp) return wanted;
        const pack = Object.keys(LOADERS).find(key => /^\d+$/.test(key) && (game.steamAppId === key || !game.steamAppId && plain(game.name) === 'supermarketsimulator'));
        if (!pack) throw new Error(`This needs the IL2CPP version of BepInEx. Download that for ${kind.name} first and add it with “Install from file”.`);
        return pack;
    }
    async bringLoader({ kind, store, root }, work, wanted, source, onProgress) {
        const file = path.join(work, 'loader.zip'), inner = path.join(work, 'loader');
        const release = await this.downloadLoader(source, file, onProgress, await games.machineOf(root, kind.executable));
        const files = await this.unpack(file, inner);
        const plan = wanted === 'bepinex' ? rules.looseLoader(files) : rules.loader(files, '');
        await store.install({ id: wanted, name: release.name, author: release.repo.split('/')[0], version: release.version, icon: '', source: 'GitHub', url: `https://github.com/${release.repo}`, dependencies: [], isLoader: true, auto: true }, Engine.sources(inner, plan));
    }
    /**
     * Runs `action` with the loader `wanted` in the game. If the other one is there the person is asked first, and it is
     * switched off together with its mods. Nothing is deleted, and when the action fails everything is as it was.
     */
    async withLoader(context, work, wanted, { name = '', old = false, ask = null, onProgress = () => {}, bring = true }, action) {
        const { store, root } = context;
        const there = await this.loadersIn(root), other = wanted === 'bepinex' ? 'melonloader' : 'bepinex';
        const mods = await store.list();
        const own = mods.find(mod => mod.isLoader && mod.id === wanted);
        const source = bring && !there[wanted] && !own ? this.loaderSource(context, wanted) : '';
        let stopped = [];
        if (there[other]) {
            const current = mods.find(mod => mod.isLoader && mod.id === other && mod.enabled);
            if (!current) throw new Error(`${name ? `“${name}” needs ${TITLES[wanted]}` : `${TITLES[wanted]} cannot be added`}, because this game already has a ${TITLES[other]} that Sail did not install. Only one of them can be used, so remove that one by hand first.`);
            const theirs = mods.filter(mod => mod.enabled && !mod.isLoader && Engine.loaderOf(context.kind, mod) === other);
            const text = [name ? `“${name}” only works with ${TITLES[wanted]}. A game can only use one mod loader at a time.` : 'A game can only use one mod loader at a time.',
                old ? `Careful: this mod looks like it was made for an older version of the game, so it will probably not work with ${TITLES[wanted]} either.` : '',
                theirs.length ? `These mods need ${TITLES[other]} and are turned off with it:\n${theirs.slice(0, 8).map(mod => `• ${titleOf(mod)}`).join('\n')}${theirs.length > 8 ? `\n• and ${theirs.length - 8} more` : ''}` : '',
                `Nothing is deleted. Turn ${TITLES[other]} back on whenever you want to switch back.`].filter(Boolean).join('\n\n');
            if (!ask || !await ask({ title: `Replace ${TITLES[other]} with ${TITLES[wanted]}?`, text, confirmText: 'Replace it' })) throw Object.assign(new Error('Nothing was changed.'), { cancelled: true });
            stopped = [current, ...theirs].map(mod => mod.id);
        }
        let woken = false, fresh = false;
        try {
            if (stopped.length) await store.setEnabled(stopped, false, { paused: null });
            if (bring && own && !own.enabled) { await store.setEnabled([wanted], true); woken = true; }
            else if (source) { await this.bringLoader(context, work, wanted, source, onProgress); fresh = true; }
            return await action();
        } catch (error) {
            if (fresh) await store.remove([wanted]).catch(() => {});
            if (woken) await store.setEnabled([wanted], false).catch(() => {});
            if (stopped.length) await store.setEnabled(stopped, true).catch(() => {});
            throw error;
        }
    }

    // ---------- What is installed ----------
    async installed(game) { try { return await (await this.open(game)).store.list(); } catch (_) { return []; } }
    async list(game) {
        const context = await this.open(game);
        const { store, root, kind } = context;
        const mods = await store.list();
        this.checkUpdates(root, mods);
        const there = await this.loadersIn(root), old = new Map();
        for (const mod of mods) old.set(mod, await this.isOld(context, mod));
        const needs = (mod, other) => (mod.dependencies || []).includes(other.id) || other.isLoader && !mod.isLoader && (kind.engine !== 'unity' || Engine.loaderOf(kind, mod) === other.id);
        return mods.map(mod => {
            const loader = Engine.loaderOf(kind, mod), wrong = mod.enabled && !mod.isLoader && loader && !there[loader];
            const using = wrong && Object.keys(TITLES).find(name => there[name]);
            const problem = [wrong ? `Needs ${TITLES[loader]}, but ${using ? `this game uses ${TITLES[using]}` : 'that is off or not installed'}.` : '', old.get(mod) ? 'Made for an older version of the game, so it will probably not work.' : ''].filter(Boolean).join(' ');
            const latest = this.latest.get(mod.id);
            return {
                id: mod.id, name: titleOf(mod), problem, fix: wrong && !old.get(mod) ? `Use ${TITLES[loader]}` : '', author: mod.author, version: mod.version, icon: mod.icon, enabled: mod.enabled, source: mod.source === 'Nexus Mods' && !this.nexus ? 'File' : mod.source, isLoader: mod.isLoader === true,
                page: this.nexus && mod.source === 'Nexus Mods' && (/\/mods\/(\d+)$/.exec(mod.url || '') || [])[1] || '',
                neededBy: mods.filter(other => other !== mod && needs(other, mod)).map(titleOf),
                update: latest && newer(latest, mod.version) ? latest : '', installedAt: mod.updatedAt || mod.installedAt, files: mod.files.length
            };
        }).sort((a, b) => a.name.localeCompare(b.name));
    }
    // In the background, at most every half hour; the list is drawn again when something turned up.
    checkUpdates(root, mods) {
        const stamp = mods.map(mod => mod.id).sort().join();
        const last = this.checked.get(root);
        if (!mods.length || last && last.stamp === stamp && Date.now() - last.at < UPDATE_CHECK_AGE) return;
        this.checked.set(root, { stamp, at: Date.now() });
        let found = false;
        each(mods, 4, async mod => {
            try {
                const latest = mod.source === 'Thunderstore' ? (await this.thunderstore.version(mod.id)).version : mod.id === 'smapi' ? (await this.release('smapi')).version : '';
                if (latest && this.latest.get(mod.id) !== latest) { this.latest.set(mod.id, latest); if (newer(latest, mod.version)) found = true; }
            } catch (_) { /* Offline, or no longer there: no update to offer. */ }
        }).then(() => { if (found) this.onChange(); });
    }
    /** `ask` is for a mod of the other loader: switching it on switches the loader. */
    setEnabled(game, id, on, { ask = null, onProgress = () => {} } = {}) {
        return this.job(game, async (context, work) => {
            const { store, kind } = context;
            const mods = await store.list();
            const one = mods.find(mod => mod.id === id), loader = on && one ? Engine.loaderOf(kind, one) : '';
            const ids = new Set([id]);
            // Switching a mod on also switches on what it needs.
            if (on) for (const wanted of ids) { const mod = mods.find(item => item.id === wanted); if (mod) { for (const need of mod.dependencies || []) ids.add(need); if (!mod.isLoader && kind.engine !== 'unity') for (const item of mods) if (item.isLoader) ids.add(item.id); } }
            const change = () => store.setEnabled([...ids], on, { paused: null });
            if (!loader) return change();
            return this.withLoader(context, work, loader, { name: one.isLoader ? '' : titleOf(one), old: await this.isOld(context, one), ask, onProgress, bring: !one.isLoader }, change);
        });
    }
    // Off remembers which mods were on, so the same ones come back.
    setAllEnabled(game, on) {
        return this.job(game, async ({ store, kind }) => {
            const mods = await store.list();
            if (!on) { await store.setEnabled(mods.map(mod => mod.id), false, { paused: mods.filter(mod => mod.enabled).map(mod => mod.id) }); return; }
            const paused = await store.paused();
            let wake = mods.filter(mod => !paused || !paused.length || paused.includes(mod.id));
            // Both loaders at once would stop the game: the one used last wins, and its mods.
            const loaders = wake.filter(mod => mod.isLoader && Engine.loaderOf(kind, mod)).sort((a, b) => b.updatedAt - a.updatedAt);
            if (loaders.length > 1) wake = wake.filter(mod => [loaders[0].id, ''].includes(Engine.loaderOf(kind, mod)));
            await store.setEnabled(wake.map(mod => mod.id), true, { paused: null });
        });
    }
    remove(game, id) { return this.job(game, ({ store }) => store.remove([id])); }
    removeAll(game) { return this.job(game, async ({ store }) => store.remove((await store.list()).map(mod => mod.id))); }
    update(game, id, onProgress = () => {}) {
        if (id === 'smapi') {
            return this.job(game, async ({ store, root }, work) => {
                const file = path.join(work, 'smapi.zip'), inner = path.join(work, 'smapi');
                await this.downloadLoader('smapi', file, onProgress);
                await this.installSmapi(store, root, inner, await this.unpack(file, inner));
                onProgress({ phase: 'done', percent: 100 });
            });
        }
        return this.install(game, { id }, onProgress);
    }
}

module.exports = { Engine, OWN };
