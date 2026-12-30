'use strict';

// "Find online" next to the cover fields of Add / Edit Game: search SteamGridDB, filter the covers and pick one.
// The picked cover is downloaded and its file goes into the field, exactly like a file chosen with Browse.

const { SHAPES } = require('../runtime/steamGridDb');

const KEY_PAGE = 'https://www.steamgriddb.com/profile/preferences';
const SITE = 'https://www.steamgriddb.com/';
const TYPING_MS = 350;
const SHAPE_NAMES = { wide: 'Wide', tall: 'Tall', square: 'Square' };
const STYLE_NAMES = { '': 'Any style', alternate: 'Alternate', blurred: 'Blurred', white_logo: 'White logo', material: 'Material', no_logo: 'No logo' };
const TYPE_NAMES = { '': 'Any file type', png: 'PNG', jpeg: 'JPEG', webp: 'WebP' };
// Square covers fill the normal cover too.
const FIELDS = { wide: 'customBannerPath', square: 'customBannerPath', tall: 'customPortraitPath' };

/**
 * It moves like the other pages (motion.js), which keeps still with reduced motion.
 *
 * @param {object} app document, window, invoke(channel, request), openExternal(url), openModal(id), setField(input id, file)
 */
function createCoverBrowser(app) {
    const { document, window } = app;
    const motion = window.SailMotion;
    const modal = document.getElementById('coverBrowserModal');
    const root = document.getElementById('coverBrowserBody');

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
        element.append(...children.flat().filter(Boolean));
        return element;
    }
    const rise = (element, up = 8) => motion.animate(element, [{ opacity: 0, transform: `translateY(${up}px)` }, { opacity: 1, transform: 'none' }], 240);
    /** One after another, like the cards of the other pages. */
    const cascade = elements => elements.slice(0, 24).forEach((element, at) => motion.animate(element, [{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }], 300, { delay: Math.min(at * 16, 160), fill: 'backwards' }));
    /** Marks one button of a group; the highlight slides over from the one before. */
    function mark(buttons, active) {
        const before = buttons.map(button => button.querySelector('.cover-mark')).find(Boolean);
        const from = before && before.getClientRects().length ? before.getBoundingClientRect() : null;
        const moved = before && before.parentElement !== active;
        if (before) before.remove();
        for (const button of buttons) button.setAttribute('aria-pressed', String(button === active));
        if (!active) return;
        const highlight = make('span', { class: 'cover-mark', 'aria-hidden': 'true' });
        active.prepend(highlight);
        if (!moved || !from) return;
        const to = highlight.getBoundingClientRect();
        motion.animate(highlight, [{ left: `${from.left - to.left}px`, top: `${from.top - to.top}px`, width: `${from.width}px`, height: `${from.height}px` },
            { left: '0px', top: '0px', width: `${to.width}px`, height: `${to.height}px` }], 300);
    }
    const icon = name => make('span', { class: 'app-ic', 'data-ic': name, 'aria-hidden': 'true' });
    const select = (label, names, run) => make('select', { 'aria-label': label, onchange: run }, Object.entries(names).map(([value, name]) => make('option', { value, text: name })));

    let visit = 0, searching = 0, loading = 0; // each new one makes the answers of the last one stale
    let shape = 'wide', game = null, page = 0, typing = 0, downloading = false;
    const picked = {}; // field -> address of the cover in it
    const cells = new Map(); // address -> the cover on screen

    // ---- No key yet ----
    const keyInput = make('input', { type: 'password', id: 'coverKeyInput', placeholder: 'Paste your key here', autocomplete: 'off', spellcheck: false });
    const keyProblem = make('p', { class: 'cover-problem', role: 'alert', hidden: true });
    const keyButton = make('button', { type: 'submit', text: 'Connect' });
    const keyPage = make('form', { class: 'cover-key', hidden: true, onsubmit: event => { event.preventDefault(); connect(); } },
        make('h3', { text: 'Connect SteamGridDB' }),
        make('p', { text: 'The covers come from SteamGridDB, which gives everyone their own free key. You only do this once.' }),
        make('ol', {},
            make('li', { text: 'Open your SteamGridDB preferences and sign in.' }),
            make('li', { text: 'Generate an API key there and copy it.' }),
            make('li', { text: 'Paste it below.' })),
        make('button', { type: 'button', class: 'outline', onclick: () => app.openExternal(KEY_PAGE) }, icon('arrow-up-right'), make('span', { text: 'Open SteamGridDB' })),
        make('label', { class: 'addf-label', for: 'coverKeyInput', text: 'Your API key' }),
        make('div', { class: 'input-row' }, keyInput, keyButton),
        keyProblem,
        make('p', { class: 'addf-hint', text: 'The key stays on this PC and is only sent to SteamGridDB.' }));

    // ---- Search, filters and covers ----
    const searchInput = make('input', { type: 'text', placeholder: 'Search for a game...', 'aria-label': 'Search for a game', spellcheck: false, maxLength: 100,
        oninput: () => { clearTimeout(typing); typing = setTimeout(search, TYPING_MS); },
        onkeydown: event => { if (event.key === 'Enter') { event.preventDefault(); clearTimeout(typing); search(); } } });
    const shapeButtons = Object.fromEntries(Object.entries(SHAPE_NAMES).map(([key, name]) => [key, make('button', { type: 'button', class: 'outline', text: name, onclick: () => { setShape(key); loadCovers(); } })]));
    const sizeSelect = select('Resolution', {}, () => loadCovers());
    const styleSelect = select('Style', STYLE_NAMES, () => loadCovers());
    const typeSelect = select('File type', TYPE_NAMES, () => loadCovers());
    const jokes = make('input', { type: 'checkbox', onchange: () => loadCovers() });
    const gameList = make('div', { class: 'cover-games', role: 'group', 'aria-label': 'Games' });
    const grid = make('div', { class: 'cover-grid', role: 'group', 'aria-label': 'Covers' });
    const note = make('p', { class: 'cover-note', role: 'status' });
    const moreButton = make('button', { type: 'button', class: 'outline cover-more', text: 'Show more', hidden: true, onclick: () => loadCovers(page + 1) });
    const browsePage = make('div', { class: 'cover-browse', hidden: true },
        make('div', { class: 'cover-bar' },
            searchInput,
            make('div', { class: 'cover-shapes', role: 'group', 'aria-label': 'Shape' }, Object.values(shapeButtons)),
            sizeSelect, styleSelect, typeSelect,
            make('label', { class: 'toggle-label cover-jokes' }, jokes, make('div', { class: 'toggle-switch' }), make('span', { text: 'Joke covers' }))),
        make('div', { class: 'cover-columns' }, gameList, make('div', { class: 'cover-results' }, grid, note, moreButton)),
        make('div', { class: 'cover-foot' },
            make('span', { text: 'Covers made by the SteamGridDB community' }),
            make('button', { type: 'button', class: 'outline', text: 'Open SteamGridDB', onclick: () => app.openExternal(game ? `${SITE}game/${game.id}` : SITE) }),
            make('button', { type: 'button', class: 'outline', text: 'Remove key', onclick: disconnect })));
    root.append(keyPage, browsePage);

    const say = message => { note.textContent = message; note.hidden = !message; };
    async function ask(action, request = {}) {
        try { return await app.invoke('cover-search', { action, request }); }
        catch (_) { return { ok: false, message: 'The covers could not be loaded.' }; }
    }

    function showKeyPage(message = '') {
        const arriving = keyPage.hidden;
        browsePage.hidden = true;
        keyPage.hidden = false;
        if (arriving) rise(keyPage);
        keyProblem.textContent = message;
        keyProblem.hidden = !message;
        if (message) rise(keyProblem, -4);
    }
    function showBrowsePage() {
        keyPage.hidden = true;
        browsePage.hidden = false;
        rise(browsePage);
        search();
    }
    /** True when the answer can be used. */
    function usable(answer) {
        if (answer.ok) return true;
        if (answer.needsKey) showKeyPage(answer.message); else say(answer.message);
        return false;
    }

    async function connect() {
        if (keyButton.disabled) return;
        const current = visit;
        keyButton.disabled = true;
        keyButton.textContent = 'Checking...';
        const answer = await ask('connect', { key: keyInput.value });
        keyButton.disabled = false;
        keyButton.textContent = 'Connect';
        if (answer.ok) keyInput.value = '';
        if (current !== visit) return;
        if (answer.ok) showBrowsePage(); else showKeyPage(answer.message);
    }
    async function disconnect() {
        const answer = await ask('disconnect');
        if (usable(answer)) { searching++; loading++; showKeyPage(); }
    }

    function setShape(next) {
        shape = next;
        mark(Object.values(shapeButtons), shapeButtons[shape]);
        sizeSelect.replaceChildren(make('option', { value: '', text: 'Any size' }), ...SHAPES[shape].map(size => make('option', { value: size, text: size.replace('x', ' × '), 'data-no-translate': true })));
    }

    async function search() {
        const current = ++searching;
        loading++;
        const term = searchInput.value.trim();
        game = null;
        moreButton.hidden = true;
        if (!term) { gameList.replaceChildren(); clear(); say('Type the name of a game.'); return; }
        say('');
        skeletons();
        const answer = await ask('search', { term });
        if (current !== searching) return;
        if (!answer.ok || !answer.games.length) { gameList.replaceChildren(); clear(); }
        if (!usable(answer)) return;
        if (!answer.games.length) { say('No game with that name on SteamGridDB. Try fewer words.'); return; }
        gameList.replaceChildren(...answer.games.map(item => make('button', { type: 'button', class: 'outline cover-game', 'data-id': item.id, 'data-no-translate': true, onclick: () => chooseGame(item) },
            make('span', { text: item.name }), item.year ? make('small', { text: String(item.year) }) : null)));
        cascade([...gameList.children]);
        const plain = name => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
        chooseGame(answer.games.find(item => plain(item.name) === plain(term)) || answer.games[0]);
    }
    function chooseGame(item) {
        game = item;
        const buttons = [...gameList.children];
        mark(buttons, buttons.find(element => element.dataset.id === String(item.id)));
        loadCovers();
    }

    function clear() {
        cells.clear();
        grid.replaceChildren();
        delete grid.dataset.game;
    }
    /** Placeholders in the shape of what is coming. */
    function skeletons() {
        clear();
        grid.dataset.shape = shape;
        grid.classList.remove('is-changing');
        grid.append(...Array.from({ length: 12 }, () => make('div', { class: 'cover-cell cover-skeleton', 'aria-hidden': 'true' }, make('span', { class: 'cover-art dl-skeleton-fill' }))));
    }

    async function loadCovers(nextPage = 0) {
        if (!game) return;
        const current = ++loading;
        page = nextPage;
        moreButton.hidden = true;
        say('');
        // Another filter keeps the covers until the answer is there, so the ones that stay can glide.
        const same = !page && cells.size > 0 && grid.dataset.shape === shape && grid.dataset.game === String(game.id);
        if (same) grid.classList.add('is-changing');
        else if (!page) skeletons();
        else say('Loading covers...');
        const answer = await ask('covers', { gameId: game.id, shape, size: sizeSelect.value, style: styleSelect.value, type: typeSelect.value, jokes: jokes.checked, page });
        if (current !== loading) return;
        grid.classList.remove('is-changing');
        if (!usable(answer)) {
            if (!page) clear();
            // "Show more" tries the same page again.
            if (page) { page--; moreButton.hidden = false; }
            return;
        }
        if (!page) grid.dataset.game = String(game.id);
        const wanted = new Map(page ? cells : []), fresh = [];
        for (const cover of answer.covers) {
            if (wanted.has(cover.url)) continue;
            const known = cells.get(cover.url);
            wanted.set(cover.url, known || card(cover));
            if (!known) fresh.push(wanted.get(cover.url));
        }
        cells.clear();
        for (const [url, cell] of wanted) cells.set(url, cell);
        if (same) motion.glide(grid, cell => cell.dataset.url, () => grid.replaceChildren(...cells.values()));
        else {
            if (page) grid.append(...fresh); else grid.replaceChildren(...fresh);
            cascade(fresh);
        }
        markPicked();
        moreButton.hidden = !answer.more;
        say(cells.size ? '' : 'No covers match these filters. Try another shape, size or style.');
    }

    function card(cover) {
        const size = cover.width && cover.height ? `${cover.width} × ${cover.height}` : '';
        const image = make('img', { alt: '', loading: 'lazy', decoding: 'async', draggable: false, referrerPolicy: 'no-referrer',
            onload: () => motion.animate(image, [{ opacity: 0 }, { opacity: 1 }], 260, { easing: 'ease' }) });
        image.src = cover.thumb;
        const element = make('button', { type: 'button', class: 'outline cover-card', 'data-no-translate': true, 'aria-label': [game.name, size, cover.author].filter(Boolean).join(', '), onclick: () => pick(cover, element) },
            make('span', { class: 'cover-art' }, image, make('span', { class: 'cover-check' }, icon('check-circle'))),
            make('span', { class: 'cover-info' }, make('span', { text: size }), make('span', { text: cover.author })));
        return make('div', { class: 'cover-cell', 'data-url': cover.url }, element);
    }
    function markPicked() {
        for (const [url, cell] of cells) cell.firstElementChild.setAttribute('aria-pressed', String(picked[FIELDS[shape]] === url));
    }

    async function pick(cover, element) {
        if (downloading) return;
        const current = visit, field = FIELDS[shape], tall = shape === 'tall';
        downloading = true;
        element.setAttribute('aria-busy', 'true');
        try {
            const file = await app.invoke('image-from-link', { url: cover.url });
            // The window was closed meanwhile: the form may belong to another game now.
            if (current !== visit || !modal.classList.contains('show') || modal.classList.contains('closing')) return;
            app.setField(field, file.path);
            picked[field] = cover.url;
            markPicked();
            motion.animate(element.querySelector('.cover-check'), [{ opacity: 0, transform: 'scale(0.4)' }, { opacity: 1, transform: 'none' }], 320);
            window.sailToast(tall ? 'Tall cover picked. Save the game to keep it.' : 'Cover picked. Save the game to keep it.', { tone: 'success', key: 'cover-picked' });
        } catch (error) {
            if (current === visit) window.sailToast('That cover could not be downloaded. Try again or pick another one.', { tone: 'error' });
            console.warn('Cover download failed:', error && error.message);
        } finally {
            downloading = false;
            element.removeAttribute('aria-busy');
        }
    }

    return {
        /** @param {{ name: string, tall: boolean }} start the name in the form, and which field the button belongs to */
        async open({ name = '', tall = false } = {}) {
            const current = ++visit;
            clearTimeout(typing);
            searching++; loading++;
            game = null;
            for (const key of Object.keys(picked)) delete picked[key];
            searchInput.value = String(name).trim().slice(0, 100);
            setShape(tall ? 'tall' : 'wide');
            keyPage.hidden = browsePage.hidden = true;
            gameList.replaceChildren();
            clear();
            app.openModal('coverBrowserModal');
            const answer = await ask('status');
            if (current !== visit) return;
            if (answer.ok && answer.connected) showBrowsePage(); else showKeyPage(answer.ok ? '' : answer.message);
        }
    };
}

module.exports = { createCoverBrowser };
