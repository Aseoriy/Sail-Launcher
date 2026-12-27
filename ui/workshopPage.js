'use strict';

// The Workshop page: pick a game, find mods for it, and look after the ones it has. Where the mods come from is up to
// the sources: the Steam Workshop (workshopLogic.js) and whatever plugins add (modProviders.js).

const { readmeNodes, webAddress } = require('./modReadme');
const { cleanItem } = require('./modProviders');
const Logic = require('./workshopLogic');

const GAME_KEY = 'sail.modsGame', SOURCES_KEY = 'sail.modsSources'; // both stay on this device
const ARCHIVES = ['zip', '7z', 'rar'];
const TYPING_MS = 280, WAIT_FOR_SOURCES_MS = 2500;
const HANDOFF_BUSY = new Set(['waiting', 'found', 'downloading', 'unpacking', 'installing']);
const PHASES = { waiting: 'Waiting', found: 'Found it', downloading: 'Downloading', unpacking: 'Unpacking', installing: 'Installing' };

/**
 * @param {object} app what the page needs from the launcher: document, window, invoke, openExternal, pathForFile,
 *   games() -> [{ public game, raw game }], cover(raw game, kind), hasWorkshop(game) -> true | false | null (not known), providers, isShown(), log(entry), recordDownload(raw game, result, id)
 */
function createWorkshopPage(app) {
    const { document, window } = app;
    const motion = window.SailMotion;
    const scroller = document.getElementById('mainScroller');
    const root = document.getElementById('workshopView');

    // ---- Small pieces ----
    /** Text is only ever set as text. Names starting with "on" are listeners, data-* and aria-* are attributes. */
    function make(tag, props = {}, ...children) {
        const element = document.createElement(tag);
        for (const [name, value] of Object.entries(props)) {
            if (value === undefined || value === null || value === false) continue;
            if (name === 'class') element.className = value;
            else if (name === 'text') element.textContent = value;
            else if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
            else if (/^(?:data-|aria-|role$|for$)/.test(name)) element.setAttribute(name, value === true ? '' : String(value));
            else element[name] = value;
        }
        element.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false && child !== ''));
        return element;
    }
    const icon = name => make('span', { class: 'app-ic', 'data-ic': name, 'aria-hidden': 'true' });
    const button = (label, run, { look = 'outline', ic = '', ...props } = {}) => make('button', { type: 'button', class: look, onclick: run, ...props }, ic && icon(ic), label && make('span', { text: label }));
    const own = { 'data-no-translate': true }; // names and texts of games and mods are never translated
    const toast = (message, options) => window.sailToast(message, options);
    const fade = (element, up = 8) => motion.animate(element, [{ opacity: 0, transform: `translateY(${up}px)` }, { opacity: 1, transform: 'none' }], 240);
    const read = (key, fallback) => { try { return JSON.parse(window.localStorage.getItem(key)) || fallback; } catch (_) { return fallback; } };
    const write = (key, value) => { try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* Not remembered. */ } };
    const initial = name => (String(name).match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase();
    function emptyLine(ic, title, text, ...actions) {
        return make('div', { class: 'empty-line' }, icon(ic), make('div', { class: 'empty-line-copy' }, make('h3', { text: title }), make('p', { text })), make('div', { class: 'empty-line-actions' }, actions));
    }
    const wholePictures = new Set(); // addresses of the pictures that are shown whole; a mod's page has the same one as its card
    /** A square picture, with the first letter of the name where there is none. */
    function picture(url, name, className) {
        const box = make('div', { class: `${className} mods-icon`, 'data-initial': initial(name) });
        const src = webAddress(url);
        box.classList.toggle('is-missing', !src);
        if (src) {
            // Known from the card, so the page does not start with the picture cut off and then correct itself.
            box.classList.toggle('is-whole', wholePictures.has(src));
            const image = make('img', { alt: '', loading: 'lazy', decoding: 'async', draggable: false, onerror: () => { image.remove(); box.classList.add('is-missing'); },
                // Logos are often much wider than the frame, or square: those are shown whole.
                onload: () => {
                    const shape = image.naturalWidth / image.naturalHeight, whole = shape > 2.1 || shape < 1.25;
                    if (whole) wholePictures.add(src);
                    box.classList.toggle('is-whole', whole);
                } });
            image.src = src;
            box.append(image);
        }
        return box;
    }
    function setChoices(select, choices, value) {
        select.hidden = choices.length < 2;
        select.replaceChildren(...choices.map(choice => make('option', { value: choice.value, text: choice.label })));
        select.value = choices.some(choice => choice.value === value) ? value : choices.length ? choices[0].value : '';
        return select.value;
    }
    function searchBox(label, onInput, onEnter = () => {}) {
        const input = make('input', { type: 'text', placeholder: label, 'aria-label': label, maxLength: 120, autocomplete: 'off', spellcheck: false });
        const clear = make('button', { type: 'button', class: 'outline', title: 'Clear search', 'aria-label': 'Clear search', hidden: true }, icon('close'));
        const changed = () => { clear.hidden = !input.value; onInput(input.value.trim()); };
        input.addEventListener('input', changed);
        input.addEventListener('keydown', event => {
            if (event.key === 'Enter') onEnter();
            if (event.key === 'Escape' && input.value) { event.preventDefault(); event.stopPropagation(); input.value = ''; changed(); }
        });
        clear.addEventListener('click', () => { input.value = ''; changed(); input.focus(); });
        return { box: make('div', { class: 'dlp-search mods-search' }, icon('search'), input, clear), input, set(value) { input.value = value; clear.hidden = !value; }, name(text) { input.placeholder = text; input.setAttribute('aria-label', text); } };
    }

    // ---- What is being shown ----
    let gameId = '', sources = [], source = null, manager = null, tab = 'browse', opening = 0;
    let filters = { sorts: [], categories: [], groups: [] }, sort = '', category = '', query = '', chosen = {}, filtersOpen = false;
    let installed = null, listError = ''; // the manager's list; null until it has answered, or when it could not be read
    let warmed = false;
    const games = () => app.games();
    const current = () => games().find(entry => entry.game.id === gameId) || null;
    const steam = Logic.createSteamSource({
        invoke: app.invoke,
        onDownloaded: (game, answer, id) => { const entry = games().find(item => item.game.id === game.id); if (entry) app.recordDownload(entry.raw, answer, id); }
    });
    const support = Logic.createSupportFinder({ sourcesFor: game => app.providers.sourcesFor(game), onChange: () => { drawPicker(); app.onSupport(); } });
    /** Steam itself says which games have a Workshop. Until it has, the game is given the benefit of the doubt. */
    const steamHas = game => !!game.steamAppId && app.hasWorkshop(game) !== false;
    const runningNote = game => `${game.name} is running. Close it to change its mods.`;
    const queue = Logic.createInstallQueue({
        refuse: job => { const entry = games().find(item => item.game.id === job.gameId); return !entry ? 'This game is no longer in your library.' : entry.game.isRunning && !job.whileRunning ? runningNote(entry.game) : ''; },
        onChange: job => { paintJob(job); paintStatus(); }
    });

    // ---- 1. Choosing a game ----
    const pickerSearch = searchBox('Search your games', () => drawPicker(), () => { const first = pickerGrid.querySelector('.mods-game'); if (first) first.click(); });
    const pickerBack = button('', () => showGame(gameId), { ic: 'arrow-left', hidden: true });
    pickerBack.append(make('span', { ...own }));
    const pickerGrid = make('div', { class: 'mods-games' });
    const pickerEmpty = make('div', { hidden: true });
    const picker = make('div', { id: 'workshopPicker', class: 'mods-panel' },
        make('div', { class: 'dlp-head' }, make('h1', {}, icon('wrench'), ' ', make('span', { text: 'Workshop' })), pickerBack),
        make('div', { class: 'mods-bar' }, pickerSearch.box, make('span', { class: 'mods-bar-note', text: 'Pick a game to find mods for it.' })), pickerEmpty, pickerGrid);
    const gameCards = new Map(); // game id -> card; kept, so its picture never loads again

    function gameCard(entry) {
        const { game } = entry;
        const known = gameCards.get(game.id);
        const cover = app.cover(entry.raw, 'portrait') || app.cover(entry.raw, 'header') || app.cover(entry.raw, 'hero');
        const names = [...support.names(game.id), ...(steamHas(game) ? [steam.name] : [])].join(' · ');
        const look = `${game.name}\n${cover}`;
        if (known && known.look === look) { known.meta.textContent = names; return known.card; }
        const art = make('div', { class: 'dl-cover-wrap', 'data-initial': initial(game.name) });
        const options = [...new Set([cover, app.cover(entry.raw, 'header'), app.cover(entry.raw, 'hero')])].filter(Boolean);
        const draw = () => {
            const next = options.shift();
            art.replaceChildren();
            art.classList.remove('is-wide');
            art.classList.toggle('dl-cover-missing', !next);
            if (!next) return;
            const image = make('img', { class: 'dl-cover', alt: '', loading: 'lazy', decoding: 'async', onerror: draw });
            image.addEventListener('load', () => {
                if (image.naturalWidth <= image.naturalHeight * 1.15 || art.childElementCount > 1) return;
                const back = image.cloneNode();
                back.classList.add('dl-cover-back');
                art.prepend(back);
                art.classList.add('is-wide');
            });
            image.src = next;
            art.append(image);
        };
        draw();
        const meta = make('div', { class: 'dl-card-meta', text: names });
        const card = make('button', { type: 'button', class: 'outline dl-card dl-card-placed mods-game', 'data-game': game.id, title: game.name, onclick: () => showGame(game.id, card) },
            art, make('span', { class: 'dl-card-body' }, make('span', { class: 'dl-title', text: game.name, ...own }), meta));
        gameCards.set(game.id, { card, meta, look });
        return card;
    }
    function drawPicker() {
        if (!picker.getClientRects().length && !warming) return;
        const words = pickerSearch.input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
        const all = games().filter(({ game }) => steamHas(game) || support.names(game.id).length)
            .sort((a, b) => b.game.lastPlayed - a.game.lastPlayed || a.game.name.localeCompare(b.game.name));
        const shown = all.filter(({ game }) => words.every(word => game.name.toLowerCase().includes(word)));
        const cards = shown.map(gameCard);
        const same = cards.length === pickerGrid.childElementCount && cards.every((card, at) => pickerGrid.children[at] === card);
        if (!same) motion.glide(pickerGrid, card => card.dataset.game, () => pickerGrid.replaceChildren(...cards));
        pickerEmpty.hidden = shown.length > 0;
        if (!shown.length) {
            pickerEmpty.replaceChildren(all.length ? emptyLine('search', 'No game with that name', 'Check the spelling, or try fewer words.')
                : emptyLine('gamepad', 'No games with mods yet', 'Games from your library with a Steam Workshop show up here. Plugins can add mods for other games too.'));
        }
        const entry = current();
        pickerBack.hidden = !entry;
        if (entry) pickerBack.lastElementChild.textContent = entry.game.name;
    }
    function showPicker() {
        leaveHandoff();
        motion.transition(() => { panel(picker); drawPicker(); scroller.scrollTop = 0; focusSoon(() => pickerSearch.input); },
            motion.visible(heroCover), () => motion.visible(gameCards.get(gameId)?.card.querySelector('.dl-cover-wrap')), 'game');
    }

    // ---- 2. One game ----
    const heroArt = make('img', { class: 'mods-hero-art', alt: '', 'aria-hidden': 'true', onerror: () => { heroArt.hidden = true; } });
    const heroCover = make('div', { class: 'mods-cover' });
    const heroName = make('h1', { ...own });
    const heroStatus = make('div', { class: 'mods-status', role: 'status' });
    const tabButtons = { browse: make('button', { type: 'button', class: 'outline', onclick: () => showTab('browse') }, make('span', { text: 'Browse' })) };
    const installedCount = make('span', { class: 'mods-count' });
    tabButtons.installed = make('button', { type: 'button', class: 'outline', onclick: () => showTab('installed') }, make('span', { text: 'Installed' }), installedCount);
    const tabs = make('div', { class: 'mods-tabs', role: 'group', 'aria-label': 'Mods of this game' }, tabButtons.browse, tabButtons.installed);
    const hero = make('header', { class: 'mods-hero' }, heroArt, heroCover, make('div', { class: 'mods-hero-copy' }, heroName, heroStatus),
        make('div', { class: 'mods-hero-actions' }, tabs, make('div', { class: 'mods-hero-links' },
            button('Game page', () => app.openGame(gameId, hero), { ic: 'book-open', class: 'outline mods-change', title: 'Open this game in your library' }), button('Change game', showPicker, { ic: 'gamepad', class: 'outline mods-change' }))));

    const search = searchBox('Search mods', value => {
        clearTimeout(typing);
        if (value === query) return;
        typing = setTimeout(() => { query = value; if (source && source.kind === 'browse') startSearch(); }, value ? TYPING_MS : 0);
    }, () => {
        if (source && source.kind === 'handoff') { startHandoff(); return; }
        clearTimeout(typing);
        const value = search.input.value.trim();
        if (value !== query) { query = value; startSearch(); }
    });
    let typing = 0;
    const sourceSwitch = make('div', { class: 'mods-sources', role: 'group', 'aria-label': 'Where to look' });
    const categorySelect = make('select', { 'aria-label': 'Category', hidden: true, onchange: () => { category = categorySelect.value; startSearch(); } });
    const sortSelect = make('select', { 'aria-label': 'Sort mods', hidden: true, onchange: () => { sort = sortSelect.value; startSearch(); } });
    const filterCount = make('span', { class: 'mods-count' });
    const filterButton = button('Filters', () => { filtersOpen = !filtersOpen; drawFilterPanel(); if (filtersOpen) fade(filterPanel, -6); }, { ic: 'sliders', class: 'outline mods-filter-button', hidden: true, 'aria-controls': 'modsFilterPanel' });
    filterButton.append(filterCount);
    const filterPanel = make('div', { id: 'modsFilterPanel', class: 'mods-filter-panel', role: 'group', 'aria-label': 'Filters', hidden: true });
    const accountButton = button('', () => leaveAccount(), { ic: 'user', class: 'outline mods-account', hidden: true });
    accountButton.append(make('span', { ...own }));
    const handoffStart = button('Find mods', () => startHandoff(), { look: 'mods-main-button' });
    const bar = make('div', { class: 'mods-bar' }, search.box, handoffStart, sourceSwitch, make('div', { class: 'mods-filters' }, categorySelect, sortSelect, filterButton, accountButton), filterPanel);
    const runningLine = make('div', { class: 'mods-running', hidden: true }, icon('lock'), make('span'));
    const results = make('div', { class: 'mods-results' });
    const resultsEmpty = make('div', { hidden: true });
    const resultsEnd = make('div', { class: 'mods-end', 'aria-hidden': 'true' });
    const handoffPanel = make('section', { class: 'mods-handoff', hidden: true });
    const browse = make('div', { class: 'mods-tab-page' }, bar, resultsEmpty, results, resultsEnd, handoffPanel);
    const installedPage = make('div', { class: 'mods-tab-page', hidden: true });
    const gamePanel = make('div', { id: 'workshopGame', class: 'mods-panel', hidden: true }, hero, runningLine, browse, installedPage);

    const hints = new Map(); // game id -> what its mods asked for after they were installed
    const hintLines = make('div', { hidden: true, role: 'status' });
    function addHint(id, name, text) {
        const list = hints.get(id) || [], same = list.find(hint => hint.text === text);
        const names = [...new Set([...(same ? same.names : []), name])];
        hints.set(id, [...list.filter(hint => hint !== same), { names, text }].slice(-4));
        drawHints();
    }
    function drawHints() {
        const list = hints.get(gameId) || [];
        hintLines.hidden = !list.length;
        hintLines.replaceChildren(...list.map(hint => make('div', { class: 'mods-hint' }, icon('info'), make('div', { ...own }, make('strong', { text: hint.names.join(', ') }), make('span', { text: hint.text })),
            make('button', { type: 'button', class: 'outline', title: 'Close', 'aria-label': 'Close', onclick: () => { hints.set(gameId, hints.get(gameId).filter(entry => entry !== hint)); drawHints(); } }, icon('close')))));
    }
    function panel(shown) {
        endRehearsal();
        if (shown === detailPanel) detailBar.after(hintLines); else runningLine.after(hintLines);
        for (const element of [picker, gamePanel, detailPanel]) element.hidden = element !== shown;
        app.onPanel();
        if (shown !== detailPanel) closeDetailData();
    }
    const focusSoon = find => window.requestAnimationFrame(() => { const element = find(); if (element && element.isConnected && app.isShown()) element.focus({ preventScroll: true }); });

    /** Opens a game's mods. A card it was opened from sends its picture along. */
    function showGame(id, card = null) {
        const from = card && motion.visible(card.querySelector('.dl-cover-wrap'));
        motion.transition(() => {
            const changed = id !== gameId;
            choose(id);
            panel(gamePanel);
            scroller.scrollTop = 0;
            if (!changed) refreshRunning();
            focusSoon(() => search.input);
        }, from, () => heroCover, 'game');
    }
    /** Switches to a game without a movement of its own. */
    function choose(id) {
        const entry = games().find(item => item.game.id === id);
        if (!entry) return false;
        panel(gamePanel);
        if (id === gameId && source) return true;
        leaveHandoff();
        gameId = id;
        write(GAME_KEY, id);
        Object.assign(filters, { sorts: [], categories: [], groups: [] });
        useManager(null);
        sources = []; source = null; query = ''; category = ''; sort = ''; chosen = {};
        clearTimeout(typing);
        search.set('');
        drawHero(entry);
        listing.clear();
        showTab('browse', false);
        skeletons();
        loadSources(entry.game);
        return true;
    }
    function drawHero({ game, raw }) {
        const art = app.cover(raw, 'hero');
        heroArt.hidden = !art;
        heroArt.classList.toggle('is-icon', art.startsWith('data:'));
        if (art) heroArt.src = art; else heroArt.removeAttribute('src');
        const covers = [app.cover(raw, 'portrait'), app.cover(raw, 'header'), art].filter(Boolean);
        const draw = () => {
            const next = covers.shift();
            heroCover.replaceChildren();
            heroCover.classList.toggle('is-missing', !next);
            if (next) { const image = make('img', { alt: '', onerror: draw }); image.src = next; heroCover.append(image); }
        };
        heroCover.dataset.initial = initial(game.name);
        hero.dataset.game = game.id;
        draw();
        heroName.textContent = game.name;
        drawHints();
        refreshRunning();
        paintStatus();
    }
    const noWorkshop = new Set(); // games the Steam Workshop had nothing for
    async function loadSources(game) {
        const mine = ++opening;
        const builtin = steamHas(game) ? [steam] : [];
        const plugin = app.providers.sourcesFor(game).catch(() => []);
        const settle = found => {
            if (mine !== opening) return;
            sources = [...found, ...builtin.filter(() => !found.length || !noWorkshop.has(game.id))];
            drawSources();
            const wanted = read(SOURCES_KEY, {})[game.id];
            const kept = source && sources.find(item => item.id === source.id);
            // A plugin that was updated brings new objects for the same source.
            if (kept) { if (kept !== source) { source = kept; if (kept.kind === 'browse' && !handoffPanel.hidden || kept.kind !== 'browse') useSource(kept, false); else { drawAccount(); loadFilters().then(startSearch); } } }
            else if (sources.length) useSource(sources.find(item => item.id === wanted) || sources.find(item => item.kind === 'browse') || sources[0], false);
            else { source = null; listing.clear(); results.replaceChildren(); showEmpty(emptyLine('puzzle', 'No mods for this game', 'None of your mod sources know this game.', button('Change game', showPicker))); }
        };
        // Slow answers don't hold up the Steam Workshop; what comes later is added to the switch.
        const early = await Promise.race([plugin, new Promise(resolve => setTimeout(() => resolve(null), WAIT_FOR_SOURCES_MS))]);
        if (early || builtin.length) settle(early || []);
        if (!early) settle(await plugin);
        const found = await app.providers.managerFor(game);
        if (mine === opening) useManager(found);
    }
    function drawSources() {
        sourceSwitch.hidden = sources.length < 2;
        sourceSwitch.replaceChildren(...sources.map(item => make('button', { type: 'button', class: 'outline dl-source', 'data-source': item.id, title: item.note, 'aria-pressed': String(item === source), onclick: () => { if (item !== source) { rememberSource(item); useSource(item); } } }, make('span', { text: item.name }))));
    }
    function rememberSource(item) {
        const { [gameId]: _, ...others } = read(SOURCES_KEY, {});
        write(SOURCES_KEY, Object.fromEntries([...Object.entries(others).slice(-99), [gameId, item.id]]));
    }
    async function useSource(item, moved = true) {
        leaveHandoff();
        source = item;
        query = search.input.value.trim();
        sourceSwitch.querySelectorAll('button').forEach(element => element.setAttribute('aria-pressed', String(element.dataset.source === item.id)));
        const handoff = item.kind === 'handoff';
        search.name(handoff ? 'What are you looking for?' : item.downloadsOnly ? 'Search, or paste an item\'s link or ID' : `Search ${item.name}`);
        handoffStart.hidden = !handoff;
        handoffPanel.hidden = !handoff;
        results.hidden = resultsEnd.hidden = handoff;
        resultsEmpty.hidden = true;
        category = ''; sort = ''; chosen = {};
        filters = { sorts: [], categories: [], groups: [] };
        for (const select of [categorySelect, sortSelect]) select.hidden = true;
        drawFilterPanel();
        drawAccount();
        results.classList.toggle('is-pictures', !!item.downloadsOnly);
        results.classList.toggle('is-wide', !!item.pictures);
        listing.clear();
        if (handoff) { handoffStart.lastElementChild.textContent = `Find on ${item.name}`; drawHandoff(); if (moved) fade(handoffPanel); refreshRunning(); paintStatus(); return; }
        skeletons();
        await loadFilters();
        if (source === item) startSearch();
    }
    function drawFilterPanel() {
        const groups = filters.groups || [], open = filtersOpen && groups.length > 0;
        filterButton.hidden = !groups.length;
        filterButton.setAttribute('aria-expanded', String(open));
        filterPanel.hidden = !open;
        const clear = button('Clear filters', () => { clearFilters(); filterButton.focus(); }, { ic: 'close', class: 'outline mods-filter-clear' });
        const count = () => { const many = Object.keys(chosen).length; filterCount.textContent = many ? String(many) : ''; clear.hidden = !many; };
        filterPanel.replaceChildren(...groups.map(group => {
            const select = make('select', { 'aria-label': group.label, onchange: () => { if (select.value) chosen[group.id] = select.value; else delete chosen[group.id]; field.classList.toggle('is-set', !!select.value); count(); startSearch(); } });
            setChoices(select, [{ value: '', label: group.any }, ...group.choices], chosen[group.id] || '');
            const field = make('label', { class: `mods-filter${chosen[group.id] ? ' is-set' : ''}` }, make('span', { text: group.label }), select);
            return field;
        }), clear);
        count();
    }
    function clearFilters() { chosen = {}; drawFilterPanel(); startSearch(); }
    async function loadFilters() {
        const item = source, game = current()?.game;
        if (!game) return;
        const search = item.filters(game).catch(error => { console.warn('[Mods]', error); return { sorts: [], categories: [], groups: [] }; });
        // The list itself does not wait long for its filters.
        const found = await Promise.race([search, new Promise(resolve => setTimeout(() => resolve(null), 1500))]);
        const show = answer => {
            if (source !== item || current()?.game.id !== game.id) return;
            filters = answer;
            sort = setChoices(sortSelect, answer.sorts, sort);
            category = setChoices(categorySelect, answer.categories.length ? [{ value: '', label: 'All categories' }, ...answer.categories] : [], category);
            drawFilterPanel();
        };
        if (found) show(found); else search.then(show);
    }

    // ---- 3. The list ----
    const listing = Logic.createListing((what, page, added) => {
        results.setAttribute('aria-busy', String(listing.loading));
        if (what === 'loading') { if (page > 1) results.append(...skeletonCards(3)); else results.classList.toggle('is-stale', cards.size > 0); return; }
        results.classList.remove('is-stale');
        results.querySelectorAll('.mod-skeleton').forEach(element => element.remove());
        if (what === 'failed') {
            if (page === 1) { cards.clear(); results.replaceChildren(); }
            showEmpty(emptyLine('warning', page === 1 ? 'The mods could not be loaded' : 'No more could be loaded', listing.error, button('Try again', () => { if (page === 1) skeletons(); resultsEmpty.hidden = true; listing.retry(); })), page > 1);
            return;
        }
        // A Steam game without a Workshop: straight to a source that may have something.
        if (page === 1 && source.downloadsOnly && !listing.items.length && !query && !category && sources.length > 1) {
            noWorkshop.add(gameId);
            sources = sources.filter(item => item !== source);
            drawSources();
            useSource(sources[0], false);
            return;
        }
        if (page === 1) { cards.clear(); results.replaceChildren(); if (scrollBack) { scrollBack = false; toListTop(); } }
        const fresh = added.map(modCard);
        results.append(...fresh);
        fresh.slice(0, 24).forEach((card, at) => motion.animate(card, [{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }], 300, { delay: Math.min(at * 16, 160), fill: 'backwards' }));
        if (listing.items.length) resultsEmpty.hidden = true;
        else if (Object.keys(chosen).length) showEmpty(emptyLine('search', 'No mods found', 'No mod fits all of these filters.', button('Clear filters', clearFilters)));
        else showEmpty(query || category ? emptyLine('search', 'No mods found', 'Check the spelling, or try fewer words.', button(query ? 'Clear search' : 'Show all categories', () => { search.set(''); query = ''; category = categorySelect.value = ''; startSearch(); }))
            : emptyLine('puzzle', 'Nothing here yet', source.downloadsOnly ? 'The Steam Workshop has nothing for this game.' : `${source.name} has no mods for this game.`, button('Try again', () => { skeletons(); startSearch(); })));
        paintStatus();
        watchEnd();
        if (page === 1 && listing.items.length) window.requestIdleCallback(() => rehearseDetail(listing.items[0]), { timeout: 3000 });
    });
    const cards = new Map(); // mod id -> { card, item, paint }
    let scrollBack = false;
    const nearEnd = new window.IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) listing.more(); }, { root: scroller, rootMargin: '0px 0px 1100px' });
    /** Asks again whether the end is in view: a page that did not fill the screen moves nothing. */
    function watchEnd() { nearEnd.unobserve(resultsEnd); if (listing.hasMore) nearEnd.observe(resultsEnd); }
    function showEmpty(line, below = false) {
        resultsEmpty.replaceChildren(line);
        resultsEmpty.hidden = false;
        if (below) results.after(resultsEmpty); else results.before(resultsEmpty);
    }
    const skeletonCards = count => Array.from({ length: count }, () => make('div', { class: 'mod-card mod-skeleton', 'aria-hidden': 'true' },
        make('div', { class: 'mod-card-icon dl-skeleton-fill' }), make('div', { class: 'mod-card-body' }, ...[0, 1, 2].map(() => make('span', { class: 'dl-skeleton-line' })))));
    function skeletons() {
        cards.clear();
        resultsEmpty.hidden = true;
        results.classList.remove('is-stale');
        results.replaceChildren(...skeletonCards(12));
    }
    function toListTop() {
        const top = browse.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        if (top < -2) scroller.scrollTop += top;
    }
    function startSearch() {
        const entry = current(), item = source;
        if (!entry || !item || item.kind !== 'browse') return;
        resultsEmpty.hidden = true;
        scrollBack = true;
        if (!cards.size) skeletons();
        const request = { game: entry.game, query, sort, category, filters: { ...chosen } };
        listing.start(({ page, signal }) => item.search({ ...request, page, signal }));
    }

    const facts = item => [
        item.downloads !== null && ['download', Logic.countText(item.downloads), 'Downloads'], item.rating > 0 && ['heart', Logic.countText(item.rating), 'Likes'],
        item.updated > 0 && ['clock', Logic.agoText(item.updated), `Updated ${new Date(item.updated).toLocaleDateString()}`]
    ].filter(Boolean).map(([ic, text, title]) => make('span', { title }, icon(ic), make('span', { text })));
    function modCard(item) {
        const art = picture(item.icon, item.name, 'mod-card-icon');
        const act = installButton(() => source, () => item);
        const open = event => { if (!event.target.closest('button')) showDetail(item, card); };
        const card = make('article', { class: 'mod-card', tabIndex: 0, role: 'button', 'data-mod': item.id, 'aria-label': item.name, onclick: open,
            onkeydown: event => { if (event.target === card && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); showDetail(item, card); } },
            onpointerenter: () => { clearTimeout(hovering); hovering = setTimeout(() => askAhead(item), 120); }, onpointerleave: () => clearTimeout(hovering), onpointerdown: event => { if (event.button === 0 && !event.target.closest('button')) askAhead(item); } },
            art, make('div', { class: 'mod-card-body' },
                make('div', { class: 'mod-card-title' }, make('h3', { text: item.name, title: item.name, ...own }), item.pinned && make('span', { class: 'mod-tag', text: 'Pinned' })),
                item.author && make('div', { class: 'mod-card-author', text: item.author, ...own }),
                item.summary && make('p', { text: item.summary, title: item.summary, ...own }),
                make('div', { class: 'mod-card-foot' }, make('div', { class: 'mod-facts' }, facts(item)), act.element)));
        cards.set(item.id, { card, item, paint: act.paint });
        return card;
    }
    let hovering = 0;
    const askAhead = item => { detailsOf(source, item.id).catch(() => { /* Its page says so when it is opened. */ }); };

    // ---- 4. Installing ----
    const jobKey = (id, from, mod) => `${id}\n${from.id}\n${mod}`;
    const buttons = new Set(); // every install button that may have to change
    const jobText = job => job.state === 'waiting' ? 'Waiting' : job.percent !== null && (!job.phase || job.phase === 'downloading') ? `${job.percent}%` : PHASES[job.phase] || 'Working';
    /** The button that installs a mod and shows how that is going. */
    function installButton(from, mod, version = () => '', newest = () => '') {
        const label = make('span');
        const mark = make('span', { class: 'mods-button-mark' });
        const element = make('button', { type: 'button', class: 'outline mod-install' }, mark, label);
        const state = { element, key: () => jobKey(gameId, from(), mod().id), paint };
        let look = '';
        function paint() {
            const where = from(), item = mod(), entry = current();
            if (!where || !entry) return;
            const job = queue.get(jobKey(gameId, where, item.id));
            const chosen = version();
            const has = item.installed, other = has && has !== 'yes' && chosen && chosen !== has && !(item.update && chosen === newest());
            const folder = where.downloadsOnly && where.hasFolder(entry.game, item.id);
            const next = job ? job.state : folder ? 'folder' : other ? 'other' : has && item.update ? 'update' : has ? 'installed' : 'install';
            const running = entry.game.isRunning && next !== 'folder' && next !== 'installed' && !where.downloadsOnly;
            if (look !== next) {
                look = next;
                element.dataset.state = next;
                mark.replaceChildren(...(next === 'running' ? [make('span', { class: 'dl-spinner' })] : [icon({ waiting: 'clock', folder: 'folder-open', installed: 'check-circle', update: 'refresh', other: 'refresh' }[next] || 'download')]));
            }
            label.textContent = job ? jobText(job) : { folder: 'Open folder', other: where.files ? 'Install this file' : `Switch to ${chosen}`, update: 'Update', installed: 'Installed' }[next] || (where.downloadsOnly ? 'Download' : 'Install');
            element.disabled = next === 'installed' || running;
            element.setAttribute('aria-busy', String(next === 'running'));
            element.title = running ? runningNote(entry.game) : next === 'waiting' ? 'Click to take it back' : job ? job.text || (job.phase === 'waiting' ? 'Press “Slow download” in the small window. Click here to cancel.' : '') : '';
            element.style.setProperty('--done', String((job && job.percent || 0) / 100));
        }
        element.addEventListener('click', event => {
            event.stopPropagation();
            const where = from(), item = mod(), entry = current();
            const job = queue.get(jobKey(gameId, where, item.id));
            if (job) { queue.cancel(job.key); return; }
            if (element.dataset.state === 'folder') where.openFolder(entry.game, item.id).catch(error => toast(Logic.messageOf(error), { tone: 'error' }));
            else install(where, item, version());
        });
        buttons.add(state);
        paint();
        return state;
    }
    function paintJob(job) {
        for (const state of buttons) {
            if (!state.element.isConnected && !state.kept) { buttons.delete(state); continue; }
            if (state.key() === job.key) state.paint();
        }
        paintRowJobs(job);
    }
    function repaintButtons() { for (const state of buttons) if (state.element.isConnected || state.kept) state.paint(); else buttons.delete(state); }

    async function install(where, item, version = '') {
        const entry = current();
        if (!entry) return;
        const { game, raw } = entry;
        const key = jobKey(game.id, where, item.id);
        const answer = await queue.add({ key, name: item.name, gameId: game.id, run: (onProgress, signal) => where.install({ game, id: item.id, version: version || undefined, onProgress, signal }) });
        if (answer.cancelled) return;
        if (!answer.ok) { toast(`${item.name}: ${answer.error}`, { tone: 'error', key }); return; }
        app.log({ name: `${item.name} (${game.name})`, category: 'mod', image: app.cover(raw, 'header') || '', sourceId: where.downloadsOnly ? 'workshop' : where.id });
        if (!where.downloadsOnly) { item.installed = version || item.installed || 'yes'; item.update = false; }
        const more = answer.result.installed.filter(name => name !== item.name).length;
        const text = where.downloadsOnly ? `${item.name} was downloaded.` : more ? `${item.name} is installed, with ${more} ${more === 1 ? 'mod' : 'mods'} it needs.` : `${item.name} is installed.`;
        if (answer.result.note) addHint(game.id, item.name, answer.result.note);
        // On its own card the button already says so.
        if (!app.isShown() || game.id !== gameId || more) toast(text, { tone: 'success', key });
        if (game.id === gameId) { repaintButtons(); await readInstalled(); }
    }

    /** One quiet line below the game's name: what is being installed, or how much there is. */
    function paintStatus() {
        const jobs = queue.jobs(), job = jobs.find(item => item.state === 'running');
        heroStatus.classList.toggle('is-busy', !!job);
        if (job) {
            const waiting = jobs.length - 1;
            heroStatus.replaceChildren(make('span', { class: 'dl-spinner' }), make('span', { class: 'mods-status-name', text: job.name, ...own }), make('span', { text: jobText(job) }), waiting ? make('span', { text: `${waiting} waiting` }) : '');
            return;
        }
        const count = tab === 'browse' && source && source.kind === 'browse' && listing.total ? `${listing.total.toLocaleString()} mods` : '';
        const updates = installed ? installed.filter(mod => mod.update).length : 0;
        heroStatus.replaceChildren(...[count, updates && (updates === 1 ? '1 update' : `${updates} updates`)].filter(Boolean).map(text => make('span', { text })));
    }
    function refreshRunning() {
        const entry = current();
        const running = !!entry && entry.game.isRunning && (!!manager || sources.some(item => !item.downloadsOnly));
        runningLine.hidden = !running;
        if (running) runningLine.lastElementChild.textContent = runningNote(entry.game);
        handoffStart.disabled = running || HANDOFF_BUSY.has(stage.dataset.phase);
        handoffStart.title = running ? runningNote(entry.game) : '';
        repaintButtons();
        installedPage.classList.toggle('is-running', running);
        installedPage.querySelectorAll('[data-changes]').forEach(element => { element.disabled = running || element.dataset.changes === 'busy'; });
    }

    // ---- 5. One mod ----
    const detailBack = button('', () => goBack(), { ic: 'arrow-left' });
    detailBack.append(make('span'));
    const barInstall = make('span', { class: 'mods-bar-install' });
    const barName = make('span', { class: 'mods-bar-name', ...own });
    const detailBar = make('div', { class: 'ddp-bar' }, detailBack, make('div', { class: 'ddp-bar-more' }, barName, barInstall));
    const detailPage = make('article', { class: 'ddp-page' });
    const detailPanel = make('div', { id: 'workshopDetail', class: 'mods-panel', tabIndex: -1, hidden: true }, detailBar, detailPage);
    const detailCache = new Map(); // what is known of a mod, by source and id; asked for once
    let detail = null; // { item, from, card, scroll, before }
    let detailWait = null, detailButtons = [];
    const dropDetailButtons = () => { detailButtons.forEach(state => buttons.delete(state)); detailButtons = []; };
    const past = new window.IntersectionObserver(([entry]) => detailBar.classList.toggle('is-past', !entry.isIntersecting && entry.boundingClientRect.top < entry.rootBounds.top), { root: scroller, rootMargin: '-60px 0px 0px' });

    function detailsOf(from, id) {
        const game = current()?.game;
        if (!game || !from) return Promise.reject(new Error('This game is no longer in your library.'));
        const key = jobKey(game.id, from, id);
        const known = detailCache.get(key);
        if (known) return known;
        const asked = from.details({ game, id, signal: new AbortController().signal });
        detailCache.set(key, asked);
        asked.catch(() => { if (detailCache.get(key) === asked) detailCache.delete(key); });
        if (detailCache.size > 40) detailCache.delete(detailCache.keys().next().value);
        return asked;
    }
    function closeDetailData() {
        detail = null;
        detailWait = null;
        dropDetailButtons();
        past.disconnect();
    }
    // The first page of a mod is drawn once, unseen, while nothing else is going on. Without that its first click stutters.
    let rehearsed = false, endRehearsal = () => {};
    function rehearseDetail(item) {
        if (rehearsed || detail || gamePanel.hidden || !app.isShown() || document.hidden || !source || source.kind !== 'browse') return;
        if (motion.moving()) { setTimeout(() => rehearseDetail(item), 400); return; }
        rehearsed = true;
        const end = () => {
            endRehearsal = () => {};
            clearTimeout(timer);
            stopMoving();
            for (const kind of ['pointerdown', 'keydown']) document.removeEventListener(kind, end, true);
            detailPanel.hidden = true;
            detailPanel.inert = false;
            detailPanel.classList.remove('is-rehearsing');
            detailPanel.style.width = '';
            closeDetailData();
        };
        let stopMoving = () => {}, timer = 0;
        endRehearsal = end;
        for (const kind of ['pointerdown', 'keydown']) document.addEventListener(kind, end, true);
        detailPanel.inert = true;
        detailPanel.style.width = `${gamePanel.clientWidth}px`;
        detailPanel.classList.add('is-rehearsing');
        detailPanel.hidden = false;
        detail = { item, from: source, card: null, scroll: 0, before: null, tab };
        drawDetail();
        stopMoving = motion.rehearse(detailPanel);
        timer = setTimeout(end, 900);
    }
    function showDetail(item, card = null, from = source) {
        clearTimeout(hovering);
        const before = detail;
        const next = { item, from, card, scroll: detail ? detail.scroll : scroller.scrollTop, before, tab };
        const start = card && motion.visible(card.querySelector('.mods-icon'));
        motion.transition(() => {
            panel(detailPanel);
            detail = next;
            drawDetail();
            scroller.scrollTop = 0;
            focusSoon(() => detailPanel);
        }, start, () => detailPage.querySelector('.mod-hero-icon'), 'game');
    }
    function goBack() {
        if (!detail) return;
        const { before, card, scroll } = detail;
        const heroIcon = motion.visible(detailPage.querySelector('.mod-hero-icon'));
        if (before) { motion.transition(() => { detail = before; drawDetail(); scroller.scrollTop = 0; focusSoon(() => detailPanel); }, null, null, 'page-fade'); return; }
        motion.transition(() => {
            panel(gamePanel);
            scroller.scrollTop = scroll;
            repaintButtons();
            focusSoon(() => card && card.isConnected ? card : search.input);
        }, heroIcon, () => card && card.isConnected ? motion.visible(card.querySelector('.mods-icon')) : null, 'game');
    }
    /** A tiny copy of the picture, stretched: soft like a blur, without the work of one. */
    function softBackdrop(src) {
        const canvas = make('canvas', { class: 'mod-backdrop', width: 48, height: 24, 'aria-hidden': 'true' });
        if (!src) return canvas;
        const image = new window.Image();
        image.src = src;
        image.decode().then(() => {
            const across = Math.min(image.naturalWidth, image.naturalHeight * 2), down = across / 2;
            const paint = canvas.getContext('2d');
            paint.filter = 'blur(6px)';
            paint.drawImage(image, (image.naturalWidth - across) / 2, (image.naturalHeight - down) / 2, across, down, -12, -12, 72, 48);
            canvas.classList.add('is-drawn');
        }).catch(() => { /* No picture: the plain colour stays. */ });
        return canvas;
    }
    function drawDetail() {
        const { item, from, before } = detail;
        dropDetailButtons();
        detailBack.lastElementChild.textContent = before ? 'Back' : 'Back to mods';
        barName.textContent = item.name;
        detailBar.classList.remove('is-past');
        const title = make('h1', { text: item.name, ...own });
        const versions = make('select', { 'aria-label': from.files ? 'File' : 'Version', disabled: true, onchange: () => { repaint(); drawAbout(); } }, make('option', { value: '', text: 'Loading' }));
        const versionBox = make('div', { class: 'mod-version', hidden: !!from.downloadsOnly }, versions);
        detailButtons = [0, 1].map(() => installButton(() => from, () => item, () => versions.value, () => versions.options[0]?.value));
        detailButtons.forEach(state => { state.kept = true; });
        const repaint = () => detailButtons.forEach(state => state.paint());
        barInstall.replaceChildren(detailButtons[1].element);
        const removeButton = button('Remove', () => { const mod = managed(from, item); if (mod) removeMod(mod); }, { ic: 'trash', 'data-changes': 'ok' });
        const links = make('span', { class: 'mod-links' });
        const factRow = make('div', { class: 'mod-hero-facts' });
        const readme = make('div', { class: 'mod-readme', ...own });
        const needs = make('section', { hidden: true }), about = make('section', { hidden: true });
        const side = make('aside', { class: 'mod-side', hidden: true }, needs, about);
        const summary = make('p', { class: 'mod-hero-summary', text: item.summary, title: item.summary, hidden: !item.summary, ...own });
        const author = make('div', { class: 'mod-hero-author', text: item.author, hidden: !item.author, ...own });
        const drawAbout = () => {
            const chosen = versions.selectedOptions[0];
            const lines = [['Version', versions.value], ['Updated', chosen && Number(chosen.dataset.date) ? new Date(Number(chosen.dataset.date)).toLocaleDateString() : ''], ['Size', item.size ? Logic.sizeText(item.size) : ''], ['Category', item.categories.slice(0, 5).join(', ')]].filter(([, value]) => value);
            about.replaceChildren(make('h3', { text: 'Details' }), make('dl', {}, lines.map(([name, value]) => make('div', {}, make('dt', { text: name }), make('dd', { text: value, ...own })))));
            about.hidden = !lines.length || !!from.downloadsOnly;
            side.hidden = needs.hidden && about.hidden;
        };
        factRow.replaceChildren(...facts(item));
        drawAbout();
        const wide = from.downloadsOnly || from.pictures;
        detailPage.classList.toggle('is-picture', !!wide);
        detailPage.replaceChildren(
            make('header', { class: 'mod-hero' }, softBackdrop(webAddress(item.icon)), picture(item.icon, item.name, 'mod-hero-icon'),
                make('div', { class: 'mod-heading' }, title, author, summary, factRow, make('div', { class: 'mod-actions' }, detailButtons[0].element, versionBox, removeButton, links))),
            make('div', { class: 'mod-columns' }, readme, side));
        detail.refresh = () => { removeButton.hidden = !managed(from, item); removeButton.disabled = !!current()?.game.isRunning; repaint(); };
        detail.refresh();
        past.disconnect();
        past.observe(detailButtons[0].element);
        if (!from.downloadsOnly) readme.replaceChildren(window.sailSkeleton('Loading details', 6));
        const mine = detailWait = {};
        const fill = found => {
            if (mine !== detailWait) return;
            // Not in the middle of the movement: laying out a long text would make it stutter.
            if (readme.isConnected && motion.moving()) { setTimeout(() => fill(found), 30); return; }
            for (const name of ['downloads', 'rating', 'size', 'updated', 'author', 'summary', 'icon']) if (!item[name] && found[name]) item[name] = found[name];
            if (!item.categories.length) item.categories = found.categories || [];
            author.textContent = item.author; author.hidden = !item.author;
            summary.textContent = summary.title = item.summary; summary.hidden = !item.summary;
            factRow.replaceChildren(...facts(item));
            versionBox.hidden = !found.versions.length;
            if (found.versions.length) {
                // The mod's name is above it already; without it there is room for the version.
                const shortly = label => label.startsWith(`${item.name} `) ? label.slice(item.name.length + 1) : label;
                versions.replaceChildren(...found.versions.map(({ version, label, date }) => make('option', { value: version, 'data-date': date || '0', text: date ? `${shortly(label || version)} · ${new Date(date).toLocaleDateString()}` : shortly(label || version) })));
                const have = found.versions.some(entry => entry.version === item.installed) && !item.update;
                versions.value = have ? item.installed : found.versions[0].version;
                versions.disabled = false;
            }
            needs.hidden = !found.dependencies.length;
            needs.replaceChildren(make('h3', { text: from.files ? 'It also needs' : 'Installed along with it' }), make('div', { class: 'mod-needs' }, found.dependencies.map(need => {
                const row = make('button', { type: 'button', class: 'outline', title: need.name, onclick: () => showDetail(cleanItem({ ...need, installed: installedVersion(from, need.id) }), row, from) }, picture(need.icon, need.name, 'mod-need-icon'), make('span', { text: need.name, ...own }));
                return row;
            })));
            links.replaceChildren(...found.links.map(link => button(link.label, () => openLink(link.url), { ic: 'arrow-up-right', title: link.url })));
            const late = side.hidden;
            drawAbout();
            const page = readmeNodes(document, found.html, { parse: html => new window.DOMParser().parseFromString(html, 'text/html').body, open: openLink });
            readme.replaceChildren(page.childNodes.length ? page : make('p', { class: 'mod-readme-none', text: from.downloadsOnly ? 'The full description is on Steam. Sail downloads the files of this item; the game decides where they belong.' : 'The author did not write a page for this mod.' }));
            if (!motion.moving()) { fade(readme); if (late && !side.hidden) fade(side); }
            repaint();
        };
        const load = () => detailsOf(from, item.id).then(fill).catch(error => {
            if (mine !== detailWait) return;
            versionBox.hidden = !versions.value;
            readme.replaceChildren(emptyLine('warning', 'The page of this mod could not be loaded', Logic.messageOf(error), button('Try again', () => { readme.replaceChildren(window.sailSkeleton('Loading details', 6)); load(); })));
        });
        load();
    }
    function openLink(url) {
        const address = webAddress(url);
        if (address) app.openExternal(address);
    }

    // ---- 6. A source that works by hand ----
    let handoff = null; // { stop, token }
    const ring = make('div', { class: 'mods-ring', 'aria-hidden': 'true' });
    const handoffTitle = make('h2'), handoffText = make('p'), handoffActions = make('div', { class: 'mods-handoff-actions' });
    const stage = make('div', { class: 'mods-stage', role: 'status' }, ring, handoffTitle, handoffText, handoffActions);
    function drawHandoff() {
        handoffPanel.replaceChildren(make('div', { class: 'mods-steps' }, make('h2', { text: 'How it works' }), source.note && make('p', { text: source.note }),
            make('ol', {}, source.steps.map(text => make('li', {}, make('span', { text }))))), stage, source.account && accountCard(source.account) || '');
        handoffStatus({ phase: 'idle' });
    }
    /** Signing in happens in the browser. The button waits for it, and gives up when it is pressed again. */
    function signInButton(account, problem) {
        let waiting = false;
        const press = button(account.signIn, async () => {
            if (waiting) { account.cancel().catch(() => {}); return; }
            waiting = true;
            problem.hidden = true;
            press.lastElementChild.textContent = 'Waiting for your browser. Click to cancel.';
            try { await account.connect(''); } catch (error) { problem.textContent = Logic.messageOf(error); problem.hidden = false; }
            waiting = false;
            press.lastElementChild.textContent = account.signIn;
        }, { look: 'mods-main-button' });
        return press;
    }
    /** A source that can show its mods in Sail once the person's own account is connected. A key goes to the source and is not kept here. */
    function accountCard(account) {
        const input = make('input', { type: 'password', placeholder: account.placeholder, 'aria-label': account.placeholder, maxLength: 600, autocomplete: 'off', spellcheck: false });
        const problem = make('p', { class: 'mods-connect-problem', role: 'alert', text: account.problem, hidden: !account.problem });
        const connect = button('Connect', () => {}, { look: 'mods-main-button', type: 'submit' });
        const form = account.signIn ? signInButton(account, problem) : make('form', { onsubmit: async event => {
            event.preventDefault();
            const key = input.value.trim();
            if (!key || connect.disabled) { input.focus(); return; }
            connect.disabled = true;
            connect.lastElementChild.textContent = 'Connecting';
            problem.hidden = true;
            try { await account.connect(key); input.value = ''; } catch (error) { problem.textContent = Logic.messageOf(error); problem.hidden = false; }
            connect.disabled = false;
            connect.lastElementChild.textContent = 'Connect';
        } }, input, connect, account.link && button(account.linkLabel, () => openLink(account.link), { ic: 'arrow-up-right' }));
        return make('section', { class: 'mods-connect' }, make('div', {}, make('h2', { text: account.title }), make('p', { text: account.text })), make('div', {}, form, problem, account.note && make('p', { class: 'mods-connect-note', text: account.note })));
    }
    function drawAccount() {
        const account = source && source.kind === 'browse' && source.account;
        accountButton.hidden = !account || !account.name;
        if (account) { accountButton.lastElementChild.textContent = account.name; accountButton.title = `${source.name}: ${account.name}`; }
    }
    async function leaveAccount() {
        const { account, name } = source;
        if (!await window.sailConfirm('Sail forgets this account on this PC and signs its small window out. Your mods stay installed.', { title: `Disconnect ${name}?`, confirmText: 'Disconnect', tone: 'danger' })) return;
        try { await account.disconnect(); } catch (error) { toast(Logic.messageOf(error), { tone: 'error' }); }
    }
    function handoffStatus({ phase = '', text = '', percent = null, name = '', error = '', done = false }) {
        const shown = error ? 'error' : done ? 'done' : phase;
        const known = { idle: ['search', 'Ready when you are', `Search above, and Sail opens ${source.name} for you.`], waiting: ['download', 'Waiting for your download', 'Pick a mod on the website and download it. Sail takes it from there.'],
            found: ['package', 'Found your download', ''], downloading: ['download', 'Downloading', ''], unpacking: ['package', 'Unpacking', ''], installing: ['puzzle', 'Installing', ''],
            done: ['check-circle', 'Installed', 'Download another mod there if you like: Sail is still waiting for it.'], error: ['warning', 'That did not work', ''] }[shown] || ['puzzle', 'Working', ''];
        if (stage.dataset.phase !== shown) {
            stage.dataset.phase = shown;
            ring.replaceChildren(make('i'), make('i'), icon(known[0]));
            const act = [];
            if (['waiting', 'found', 'downloading'].includes(shown)) act.push(button('Cancel', () => { leaveHandoff(); handoffStatus({ phase: 'idle' }); focusSoon(() => search.input); }));
            if (shown === 'done') act.push(button('Find another', () => { leaveHandoff(); search.set(''); handoffStatus({ phase: 'idle' }); focusSoon(() => search.input); }, { look: 'mods-main-button', ic: 'search' }), manager && button('Show installed mods', () => showTab('installed')));
            if (shown === 'error') act.push(button('Try again', () => startHandoff(), { look: 'mods-main-button', ic: 'refresh' }), button('Cancel', () => { leaveHandoff(); handoffStatus({ phase: 'idle' }); }));
            handoffActions.replaceChildren(...act.filter(Boolean));
            motion.animate(ring, [{ transform: 'scale(0.86)', opacity: 0.3 }, { transform: 'none', opacity: 1 }], 320);
        }
        ring.style.setProperty('--done', String(Math.max(0, Math.min(100, Number(percent) || 0)) / 100));
        ring.classList.toggle('has-percent', percent !== null && percent !== undefined && !['done', 'error'].includes(shown));
        handoffTitle.textContent = known[1];
        handoffText.replaceChildren(...[name && make('strong', { text: name, ...own }), make('span', { text: error || text || known[2] })].filter(Boolean));
        handoffStart.disabled = HANDOFF_BUSY.has(shown) || !!current()?.game.isRunning;
    }
    async function startHandoff() {
        const entry = current(), item = source;
        if (!entry || entry.game.isRunning || handoffStart.disabled) return;
        leaveHandoff();
        const mine = handoff = { stop: null, logged: false };
        const active = () => handoff === mine;
        handoffStatus({ phase: 'waiting' });
        const onStatus = status => {
            if (!active() || !status) return;
            handoffStatus(status);
            const done = status.done || status.phase === 'done';
            if (done && !mine.logged) {
                app.log({ name: `${status.name || item.name} (${entry.game.name})`, category: 'mod', image: app.cover(entry.raw, 'header') || '', sourceId: item.id });
                if (status.text) addHint(entry.game.id, status.name || item.name, status.text);
                readInstalled();
            }
            mine.logged = done; // another download may follow
        };
        try {
            const stop = await item.start({ game: entry.game, query: search.input.value.trim(), onStatus });
            // Left while it was starting.
            if (active()) mine.stop = stop; else stopSafely(stop);
        } catch (error) { if (active()) { handoff = null; handoffStatus({ phase: 'error', error: Logic.messageOf(error) }); } }
    }
    const stopSafely = stop => { try { Promise.resolve(stop()).catch(error => console.warn('[Mods]', error)); } catch (error) { console.warn('[Mods]', error); } };
    function leaveHandoff() {
        const left = handoff;
        handoff = null;
        if (left && left.stop) stopSafely(left.stop);
        if (left && source && source.kind === 'handoff') handoffStatus({ phase: 'idle' });
    }

    // ---- 7. Installed mods ----
    const rowsSearch = searchBox('Search installed mods', () => drawInstalled());
    const updateAll = button('Update all', () => { for (const mod of installed || []) if (mod.update) updateMod(mod); }, { look: 'mods-main-button', ic: 'refresh', 'data-changes': 'ok' });
    const allOnOff = button('Turn all off', () => { const on = !(installed || []).some(mod => mod.enabled && !mod.isLoader); change('all', () => manager.setAllEnabled(current().game, on)); }, { ic: 'power', 'data-changes': 'ok' });
    const fromFile = button('Install from file', () => pickFile(), { ic: 'upload', 'data-changes': 'ok' });
    const openFolder = button('Open folder', () => Promise.resolve(manager.openFolder(current().game)).catch(error => toast(Logic.messageOf(error), { tone: 'error' })), { ic: 'folder-open', class: 'outline mods-quiet', title: 'Open folder', 'aria-label': 'Open folder' });
    const removeAll = button('Remove all', () => removeAllMods(), { ic: 'trash', class: 'outline mods-quiet', title: 'Remove all', 'aria-label': 'Remove all', 'data-changes': 'ok' });
    const installedBar = make('div', { class: 'mods-bar' }, rowsSearch.box, make('div', { class: 'mods-bar-actions' }, updateAll, allOnOff, fromFile, openFolder, removeAll));
    const rows = make('div', { class: 'mods-rows' });
    const rowsEmpty = make('div', { hidden: true });
    installedPage.append(installedBar, rowsEmpty, rows);
    const busyRows = new Set(); // mods whose change is on its way
    let stopWatching = null, reading = 0;

    function useManager(found) {
        if (found === manager) return;
        if (stopWatching) stopSafely(stopWatching);
        stopWatching = null;
        manager = found;
        installed = null;
        listError = '';
        tabs.hidden = !manager;
        installedCount.textContent = '';
        if (!manager) { if (tab === 'installed') showTab('browse', false); return; }
        fade(tabs, 0);
        if (typeof manager.onChange === 'function') {
            const mine = manager;
            Promise.resolve(manager.onChange(() => { if (manager === mine) readInstalled(); })).then(stop => { if (typeof stop !== 'function') return; if (manager === mine) stopWatching = stop; else stopSafely(stop); }).catch(error => console.warn('[Mods]', error));
        }
        readInstalled();
        refreshRunning();
    }
    async function readInstalled() {
        const mine = ++reading, from = manager, game = current()?.game;
        if (!from || !game) return;
        let list, failed = '';
        try { list = await from.list(game); } catch (error) { failed = Logic.messageOf(error); }
        if (mine !== reading || from !== manager) return;
        listError = failed;
        installed = failed ? null : (Array.isArray(list) ? list : []).filter(mod => mod && mod.id).map(mod => ({
            id: String(mod.id), name: String(mod.name || mod.id), author: String(mod.author || ''), version: String(mod.version || ''), icon: webAddress(mod.icon), enabled: mod.enabled !== false, page: String(mod.page || ''),
            source: String(mod.source || ''), isLoader: mod.isLoader === true, neededBy: (Array.isArray(mod.neededBy) ? mod.neededBy : []).map(String), update: String(mod.update || ''),
            problem: String(mod.problem || '').slice(0, 300), fix: typeof from.fix === 'function' ? String(mod.fix || '').slice(0, 40) : ''
        }));
        const count = installed ? installed.filter(mod => !mod.isLoader).length : 0;
        installedCount.textContent = count ? String(count) : '';
        drawInstalled();
        matchInstalled();
        paintStatus();
    }
    /** A manager may give a source's id or its name. */
    const cameFrom = (mod, from) => mod.source === from.id || mod.source === from.name;
    const managed = (from, item) => from && !from.downloadsOnly && installed ? installed.find(mod => (mod.page || mod.id) === item.id && (!mod.source || cameFrom(mod, from))) || null : null;
    const installedVersion = (from, id) => { const mod = managed(from, { id }); return mod ? mod.version || 'yes' : ''; };
    /** The found mods say what the list of installed ones says: something may have been removed or added meanwhile. */
    function matchInstalled() {
        if (!installed) return;
        const match = (item, from) => { const mod = managed(from, item); item.installed = mod ? mod.version || 'yes' : ''; item.update = !!(mod && mod.update); };
        if (source && source.kind === 'browse' && !source.downloadsOnly) for (const { item, paint } of cards.values()) { match(item, source); paint(); }
        for (let at = detail; at; at = at.before) if (!at.from.downloadsOnly) match(at.item, at.from);
        if (detail && detail.refresh) detail.refresh();
    }

    function modRow(mod) {
        const busy = busyRows.has(mod.id);
        const job = queue.get(rowKey(mod));
        const from = sources.find(item => item.kind === 'browse' && cameFrom(mod, item));
        const art = picture(mod.icon, mod.name, 'mod-row-icon');
        const name = from ? make('button', { type: 'button', class: 'outline mod-row-name', text: mod.name, title: mod.name, onclick: () => showDetail(cleanItem({ ...mod, id: mod.page || mod.id, installed: mod.version || 'yes', update: !!mod.update }), row, from), ...own })
            : make('strong', { class: 'mod-row-name', text: mod.name, title: mod.name, ...own });
        const needed = mod.neededBy.length ? `Needed by ${mod.neededBy.slice(0, 2).join(', ')}${mod.neededBy.length > 2 ? ` and ${mod.neededBy.length - 2} more` : ''}` : '';
        const meta = make('div', { class: 'mod-row-meta' }, [mod.version, mod.author].filter(Boolean).map(text => make('span', { text, ...own })), needed && make('span', { text: needed, title: mod.neededBy.join(', ') }));
        const update = mod.fix ? button(job ? jobText(job) : mod.fix, () => { if (!queue.get(rowKey(mod))) fixMod(mod); }, { look: 'mods-main-button', 'data-changes': job ? 'busy' : 'ok', 'data-act': 'update' }) : mod.update && button(job ? jobText(job) : 'Update', () => { if (!queue.get(rowKey(mod))) updateMod(mod); }, { look: 'mods-main-button', ic: job ? '' : 'refresh', title: `${mod.version} → ${mod.update}`, 'data-changes': job ? 'busy' : 'ok', 'data-act': 'update' });
        const toggle = make('button', { type: 'button', class: 'outline mods-switch', role: 'switch', 'aria-checked': String(mod.enabled), 'aria-label': `Use ${mod.name}`, title: mod.enabled ? 'Turn off' : 'Turn on', 'data-changes': busy ? 'busy' : 'ok', 'data-act': 'toggle',
            onclick: () => { mod.enabled = !mod.enabled; toggle.setAttribute('aria-checked', String(mod.enabled)); row.classList.toggle('is-off', !mod.enabled); change(mod.id, () => manager.setEnabled(current().game, mod.id, mod.enabled)); } }, make('span'));
        const remove = make('button', { type: 'button', class: 'outline mods-round', title: 'Remove', 'aria-label': `Remove ${mod.name}`, 'data-changes': busy ? 'busy' : 'ok', 'data-act': 'remove', onclick: () => removeMod(mod) }, icon('trash'));
        const row = make('div', { class: `mod-row${mod.enabled ? '' : ' is-off'}${mod.problem ? ' has-problem' : ''}`, 'data-mod': mod.id }, art, make('div', { class: 'mod-row-copy' }, name, meta), make('div', { class: 'mod-row-actions' }, update, toggle, remove),
            mod.problem && make('div', { class: 'mod-row-problem' }, icon('warning'), make('span', { text: mod.problem })));
        return row;
    }
    const rowKey = mod => `${gameId}\nmanager\n${mod.id}`;
    function drawInstalled() {
        if (!manager) return;
        const failed = listError;
        const list = installed || [];
        const words = rowsSearch.input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
        const shown = list.filter(mod => words.every(word => `${mod.name} ${mod.author}`.toLowerCase().includes(word))).sort((a, b) => Number(!!b.update) - Number(!!a.update) || a.name.localeCompare(b.name));
        const part = (title, mods) => mods.length ? make('section', {}, make('h2', { text: title }), make('div', { class: 'mods-row-grid' }, mods.map(modRow))) : null;
        const focused = rows.contains(document.activeElement) ? [document.activeElement.closest('.mod-row')?.dataset.mod, document.activeElement.dataset.act] : null;
        const parts = [part('Mods', shown.filter(mod => !mod.isLoader)), part('Mod loader', shown.filter(mod => mod.isLoader))].filter(Boolean);
        motion.glide(rows, row => row.dataset.mod, () => rows.replaceChildren(...parts), '.mod-row');
        if (focused && focused[0]) {
            const row = [...rows.querySelectorAll('.mod-row')].find(element => element.dataset.mod === focused[0]);
            const target = row && focused[1] && row.querySelector(`[data-act="${focused[1]}"]`) || rows.querySelector('[data-act="toggle"]') || rowsSearch.input;
            target.focus({ preventScroll: true });
        }
        const mods = list.filter(mod => !mod.isLoader), updates = list.filter(mod => mod.update).length;
        updateAll.hidden = updates < 2;
        updateAll.lastElementChild.textContent = `Update all (${updates})`;
        allOnOff.hidden = !mods.length;
        allOnOff.lastElementChild.textContent = mods.some(mod => mod.enabled) ? 'Turn all off' : 'Turn all on';
        removeAll.hidden = !list.length;
        openFolder.hidden = fromFile.hidden = !!failed;
        rowsSearch.box.hidden = !list.length;
        rowsEmpty.hidden = !failed && shown.length > 0;
        if (failed) rowsEmpty.replaceChildren(emptyLine('warning', 'The installed mods could not be read', failed, button('Try again', () => readInstalled())));
        else if (!installed) rowsEmpty.replaceChildren(window.sailSkeleton('Loading installed mods', 4, { rows: true }));
        else if (!list.length) rowsEmpty.replaceChildren(emptyLine('puzzle', 'No mods installed yet', 'Install one from Browse, or drop a mod you already have as a .zip, .7z or .rar here.', button('Browse mods', () => showTab('browse'))));
        else if (!shown.length) rowsEmpty.replaceChildren(emptyLine('search', 'No installed mod with that name', 'Check the spelling, or try fewer words.'));
        refreshRunning();
    }
    function paintRowJobs(job) {
        if (!installed || !job.key.startsWith(`${gameId}\nmanager\n`)) return;
        const row = [...rows.querySelectorAll('.mod-row')].find(element => rowKey({ id: element.dataset.mod }) === job.key);
        const act = row && row.querySelector('[data-act="update"]');
        if (!act || job.state === 'done') return;
        act.disabled = true;
        act.dataset.changes = 'busy';
        act.replaceChildren(make('span', { text: jobText(job) }));
    }
    /** Does something with the installed mods, then shows what is really there. */
    async function change(id, run) {
        busyRows.add(id);
        const lock = element => { element.dataset.changes = 'busy'; element.disabled = true; };
        installedPage.querySelectorAll('[data-changes]').forEach(element => { if (id === 'all' || element.closest('.mod-row')?.dataset.mod === id && element.dataset.act !== 'toggle') lock(element); });
        try { await run(); return true; } catch (error) { if (!error.cancelled) toast(Logic.messageOf(error), { tone: 'error', key: 'mods-change' }); return false; } finally {
            busyRows.delete(id);
            if (id === 'all') installedBar.querySelectorAll('[data-changes]').forEach(element => { element.dataset.changes = 'ok'; });
            await readInstalled();
        }
    }
    async function updateMod(mod) {
        const { game } = current(), from = manager;
        const answer = await queue.add({ key: rowKey(mod), name: mod.name, gameId: game.id, run: onProgress => from.update(game, mod.id, onProgress) });
        if (!answer.ok && !answer.cancelled) toast(`${mod.name}: ${answer.error}`, { tone: 'error', key: rowKey(mod) });
        if (answer.ok) app.log({ name: `${mod.name} (${game.name})`, category: 'mod', image: app.cover(games().find(entry => entry.game.id === game.id)?.raw, 'header') || '', sourceId: mod.source || 'mods' });
        if (game.id === gameId) await readInstalled();
    }
    async function fixMod(mod) {
        const { game } = current(), from = manager;
        const answer = await queue.add({ key: rowKey(mod), name: mod.name, gameId: game.id, run: onProgress => from.fix(game, mod.id, onProgress) });
        if (!answer.ok && !answer.cancelled) toast(`${mod.name}: ${answer.error}`, { tone: 'error', key: rowKey(mod) });
        if (game.id === gameId) await readInstalled();
    }
    async function removeMod(mod) {
        const names = mod.neededBy.slice(0, 6).join(', ') + (mod.neededBy.length > 6 ? ` and ${mod.neededBy.length - 6} more` : '');
        if (mod.neededBy.length && !await window.sailConfirm(`These mods need it and may stop working:\n\n${names}`, { title: `Remove ${mod.name}?`, confirmText: 'Remove it', tone: 'danger' })) return;
        const game = current()?.game;
        if (!game || !manager) return;
        if (await change(mod.id, () => manager.remove(game, mod.id))) toast(`${mod.name} was removed.`, { tone: 'success', key: 'mods-removed' });
    }
    async function removeAllMods() {
        const { game } = current(), from = manager;
        if (!await window.sailConfirm(`Every mod Sail installed in ${game.name} is removed, and the game's own files come back.`, { title: 'Remove all mods?', confirmText: 'Remove all', tone: 'danger' })) return;
        if (from === manager) await change('all', () => from.removeAll(game));
    }
    async function pickFile() {
        const file = await app.invoke('open-file-dialog', { title: 'Choose a mod', filters: [{ name: 'Mods', extensions: ARCHIVES }] });
        if (file) installFiles([file]);
    }
    function installFiles(files) {
        const entry = current(), from = manager;
        if (!entry || !from) return;
        const { game, raw } = entry;
        const good = files.filter(file => ARCHIVES.includes(String(file).split('.').pop().toLowerCase()));
        if (good.length < files.length) toast('Sail can install .zip, .7z and .rar files.', { tone: 'warning', key: 'mods-file' });
        for (const file of good) {
            const name = String(file).split(/[\\/]/).pop();
            const key = `${game.id}\nfile\n${file}`;
            queue.add({ key, name, gameId: game.id, run: onProgress => from.installFile(game, file, onProgress) }).then(answer => {
                if (answer.cancelled) return;
                if (answer.ok && answer.result && answer.result.note) addHint(game.id, name, String(answer.result.note));
                toast(answer.ok ? `${name} is installed.` : `${name}: ${answer.error}`, { tone: answer.ok ? 'success' : 'error', key });
                if (answer.ok) app.log({ name: `${name} (${game.name})`, category: 'mod', image: app.cover(raw, 'header') || '', sourceId: 'file' });
                if (game.id === gameId) readInstalled();
            });
        }
    }

    function showTab(name, moved = true) {
        const changed = tab !== name;
        tab = name;
        for (const [key, element] of Object.entries(tabButtons)) element.setAttribute('aria-pressed', String(key === name));
        browse.hidden = name !== 'browse';
        installedPage.hidden = name !== 'installed';
        if (name === 'installed') { leaveHandoff(); drawInstalled(); if (changed) readInstalled(); } else watchEnd();
        if (changed && moved) fade(name === 'installed' ? installedPage : browse);
        paintStatus();
    }

    // ---- Dropping a file ----
    const drop = make('div', { class: 'mods-drop', hidden: true, 'aria-hidden': 'true' }, icon('download'), make('strong', { text: 'Drop to install' }));
    const canDrop = event => !!manager && !gamePanel.hidden && !current()?.game.isRunning && [...event.dataTransfer.types].includes('Files');
    root.addEventListener('dragover', event => {
        if (![...event.dataTransfer.types].includes('Files')) return;
        event.preventDefault(); // or the window would open the file
        event.dataTransfer.dropEffect = canDrop(event) ? 'copy' : 'none';
        if (!canDrop(event) || !drop.hidden) return;
        const box = scroller.getBoundingClientRect();
        Object.assign(drop.style, { left: `${box.left + 12}px`, top: `${box.top + 12}px`, width: `${box.width - 24}px`, height: `${box.height - 24}px` });
        drop.hidden = false;
        motion.animate(drop, [{ opacity: 0 }, { opacity: 1 }], 140);
    });
    root.addEventListener('dragleave', event => { if (!event.relatedTarget || !root.contains(event.relatedTarget)) drop.hidden = true; });
    root.addEventListener('drop', event => {
        drop.hidden = true;
        if (![...event.dataTransfer.types].includes('Files')) return;
        event.preventDefault();
        if (canDrop(event)) installFiles([...event.dataTransfer.files].map(file => app.pathForFile(file)).filter(Boolean));
    });

    root.replaceChildren(picker, gamePanel, detailPanel, drop);
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || !app.isShown() || document.querySelector('.modal.show, .sail-dialog-layer, #anchoredSelect')) return;
        if (!detailPanel.hidden) { event.preventDefault(); goBack(); } else if (!picker.hidden && current()) { event.preventDefault(); showGame(gameId); }
    });
    for (const [key, element] of Object.entries(tabButtons)) element.setAttribute('aria-pressed', String(key === tab));
    tabs.hidden = true;

    const refreshSupport = options => support.refresh(app.providers.any() ? games().map(entry => entry.game) : [], options);
    let warming = false;
    return {
        /** The page is being shown: what was on it is still there, else the game that was open last. */
        open() {
            if (current() || choose(read(GAME_KEY, ''))) { if (picker.hidden) refreshRunning(); else drawPicker(); }
            else { gameId = ''; panel(picker); drawPicker(); }
            if (!warmed) { warmed = true; this.libraryChanged(); }
        },
        /** Draws the page before it is opened (see prewarmPages). Nothing is asked for yet. */
        warm() {
            const entry = games().find(item => item.game.id === read(GAME_KEY, ''));
            if (gameId) return;
            if (entry) { panel(gamePanel); drawHero(entry); heroName.textContent = entry.game.name; skeletons(); return; }
            panel(picker);
            warming = true;
            try { drawPicker(); } finally { warming = false; }
        },
        choose: id => choose(String(id)),
        /** One step back inside the page: a mod's page, then the game, then the choice of games. false: there is nothing further back here. */
        canGoBack: () => app.isShown() && picker.hidden,
        back() {
            if (!this.canGoBack()) return false;
            if (!detailPanel.hidden) goBack(); else showPicker();
            return true;
        },
        leave() { clearTimeout(hovering); endRehearsal(); leaveHandoff(); },
        /** Steam games have the Workshop; for others a plugin must know the game. */
        offersMods: game => !!game && (steamHas(game) || support.names(game.id).length > 0),
        hero: () => hero,
        libraryChanged() {
            refreshSupport();
            if (!app.isShown()) return;
            if (gameId && !current()) { leaveHandoff(); gameId = ''; useManager(null); panel(picker); }
            drawPicker();
            refreshRunning();
            if (detail && detail.refresh) detail.refresh();
        },
        /** A plugin with mods came or went. */
        sourcesChanged() {
            detailCache.clear();
            refreshSupport({ again: true });
            const entry = current();
            if (!entry) return;
            if (source && source.kind === 'handoff') leaveHandoff();
            loadSources(entry.game);
        }
    };
}

module.exports = { createWorkshopPage };
