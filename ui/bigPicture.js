'use strict';

// Big Picture: Sail's own full-screen interface for a TV and a controller.
//
// It is drawn over the desktop launcher and uses the launcher's data and actions through `app`, so there is
// one library, one Play and one set of settings. Everything on a screen sits in rows ([data-bp-row]); moving
// around is stepping through those rows, which stays predictable while things scroll or animate.
// ui/controllerNav.js turns buttons and keys into the calls handled here.

const HOME_ROW_LIMIT = 20;
const PREFERENCES_KEY = 'sailBigPicture';
const DEFAULT_PREFERENCES = Object.freeze({ sounds: true, artwork: true, buttons: 'auto', openAtStart: false });
const BUTTON_STYLES = Object.freeze(['auto', 'xbox', 'playstation', 'nintendo', 'keyboard']);
const GLYPHS = Object.freeze({
    xbox: { a: 'A', b: 'B', x: 'X', y: 'Y', lb: 'LB', rb: 'RB', lt: 'LT', rt: 'RT', menu: '☰' },
    playstation: { a: '✕', b: '○', x: '□', y: '△', lb: 'L1', rb: 'R1', lt: 'L2', rt: 'R2', menu: '☰' },
    nintendo: { a: 'B', b: 'A', x: 'Y', y: 'X', lb: 'L', rb: 'R', lt: 'ZL', rt: 'ZR', menu: '+' },
    keyboard: { a: 'Enter', b: 'Esc', x: 'X', y: 'Y', lb: 'Q', rb: 'E', lt: 'PgUp', rt: 'PgDn', menu: 'M' }
});
const SORTS = Object.freeze([['name', 'Name'], ['recent', 'Last played'], ['playtime', 'Play time'], ['added', 'Date added']]);

// ---- deciding what to show (no page needed) ----

function buttonStyleFor(padId, preference = 'auto') {
    if (preference !== 'auto' && GLYPHS[preference]) return preference;
    const id = String(padId || '').toLowerCase();
    if (!id) return 'keyboard';
    if (/054c|playstation|dualsense|dualshock|ps[345]/.test(id)) return 'playstation';
    if (/057e|nintendo|joy-con|switch/.test(id)) return 'nintendo';
    return 'xbox';
}

function readPreferences(storage) {
    let saved = {};
    try { saved = JSON.parse(storage.getItem(PREFERENCES_KEY) || '{}') || {}; } catch (_) { saved = {}; }
    const result = { ...DEFAULT_PREFERENCES };
    for (const key of ['sounds', 'artwork', 'openAtStart']) if (typeof saved[key] === 'boolean') result[key] = saved[key];
    if (BUTTON_STYLES.includes(saved.buttons)) result.buttons = saved.buttons;
    return result;
}

const byName = (a, b) => String(a.game.name || '').localeCompare(String(b.game.name || ''), undefined, { numeric: true, sensitivity: 'base' });
const byNumber = key => (a, b) => (Number(b.game[key]) || 0) - (Number(a.game[key]) || 0) || byName(a, b);

// The rows of the home screen: what was played last first, then favorites, new games and the user's folders.
function homeRows(games, sections, recentlyPlayed) {
    const all = (Array.isArray(games) ? games : []).map((game, index) => ({ game, index })).filter(item => item.game);
    const rows = [];
    const add = (key, title, list, wide = false) => {
        if (list.length) rows.push({ key, title, wide, items: list.slice(0, HOME_ROW_LIMIT).map(item => item.index), more: Math.max(0, list.length - HOME_ROW_LIMIT) });
    };
    add('continue', 'Continue playing', recentlyPlayed(games, 12), true);
    add('favorites', 'Favorites', all.filter(item => item.game.isFavorite).sort(byNumber('lastPlayed')));
    add('added', 'Recently added', all.filter(item => Number(item.game.addedAt) > 0).sort(byNumber('addedAt')));
    for (const section of Array.isArray(sections) ? sections : []) {
        const name = String(section && section.name || '');
        if (name) add(`folder:${name}`, name, all.filter(item => Array.isArray(item.game.tags) && item.game.tags.includes(name)).sort(byName));
    }
    const recent = new Set(rows.length ? rows[0].items : []);
    add('unplayed', 'Not played yet', all.filter(item => !(Number(item.game.playtime) > 0) && !recent.has(item.index)).sort(byName));
    if (!rows.length || (rows.length === 1 && all.length > rows[0].items.length)) add('all', 'All games', all.slice().sort(byName), !rows.length);
    if (rows.length && !rows.some(row => row.wide)) rows[0].wide = true;
    return rows;
}

function libraryItems(games, { filter = 'all', sort = 'name', query = '' } = {}) {
    let list = (Array.isArray(games) ? games : []).map((game, index) => ({ game, index })).filter(item => item.game);
    if (filter === 'favorites') list = list.filter(item => item.game.isFavorite);
    else if (filter === 'unplayed') list = list.filter(item => !(Number(item.game.playtime) > 0));
    else if (filter.startsWith('folder:')) {
        const name = filter.slice(7);
        list = list.filter(item => Array.isArray(item.game.tags) && item.game.tags.includes(name));
    }
    const wanted = String(query || '').trim().toLowerCase();
    if (wanted) list = list.filter(item => String(item.game.name || '').toLowerCase().includes(wanted));
    const order = { name: byName, recent: byNumber('lastPlayed'), playtime: byNumber('playtime'), added: byNumber('addedAt') }[sort] || byName;
    return list.sort(order).map(item => item.index);
}

// One step through rows. rows: [{ count, columns, last }] where columns > 1 is a grid, columns 1 a list and
// 0 a single line. Returns { row, item }, or null when there is nothing in that direction.
function stepRows(rows, at, direction, amount = 1) {
    const row = rows[at.row];
    if (!row) return null;
    const columns = row.columns || 0;
    if (direction === 'left' || direction === 'right') {
        const next = at.item + (direction === 'right' ? 1 : -1);
        if (next < 0 || next >= row.count || columns === 1) return null;
        if (columns && Math.floor(next / columns) !== Math.floor(at.item / columns)) return null;
        return { row: at.row, item: next };
    }
    const step = direction === 'down' ? 1 : -1;
    if (columns) {
        const line = Math.floor(at.item / columns);
        const lastLine = Math.floor((row.count - 1) / columns);
        const wanted = Math.max(0, Math.min(lastLine, line + step * amount));
        if (wanted !== line) return { row: at.row, item: Math.min(row.count - 1, wanted * columns + at.item % columns) };
    }
    for (let next = at.row + step; next >= 0 && next < rows.length; next += step) {
        if (!rows[next].count) continue;
        const target = rows[next];
        if (target.columns > 1 && columns > 1) {
            const line = step > 0 ? 0 : Math.floor((target.count - 1) / target.columns);
            return { row: next, item: Math.min(target.count - 1, line * target.columns + at.item % columns) };
        }
        if (target.columns && step < 0) return { row: next, item: target.count - 1 };
        return { row: next, item: Math.max(0, Math.min(target.count - 1, target.last || 0)) };
    }
    return null;
}

// Moves a scroll position towards its target; the same feel at 60 and 144 frames per second.
function glideStep(current, target, elapsedMs) {
    const next = target + (current - target) * Math.exp(-elapsedMs / 70);
    return Math.abs(next - target) < 0.6 ? target : next;
}

// ---- the interface ----

function installBigPicture({ document, window, SafeDom, app }) {
    const body = document.body;
    const preferences = readPreferences(window.localStorage);
    const lastFocus = new Map();
    const library = { filter: 'all', sort: 'name', query: '' };
    let shell = null;
    let parts = null;
    let open = false;
    let desktopPage = false;
    let screen = { name: '', key: '' };
    let history = [];
    let layer = null;               // menu, viewer or launch cover, above the current screen
    let padId = '';
    let usingPad = false;
    let pointerMoved = false;
    let heroTimer = null;
    let artTimer = null;
    let artToken = 0;
    let clockTimer = null;
    let downloadTimer = null;
    let launchTimer = null;
    let refreshTimer = null;
    let homeSignature = '';
    let returnElement = null;

    const TABS = [['home', 'Home'], ['library', 'Library'], ['achievements', 'Achievements'], ['downloads', 'Downloads'], ['settings', 'Settings']];
    const visibleTabs = () => TABS.filter(([name]) => (name !== 'achievements' || app.featureAvailable('achievements')) && (name !== 'downloads' || app.featureAvailable('downloads')));

    function h(tag, className, options = {}, children = []) {
        // Themes, plugins and the UI editor restyle every <button>, which would hide what is selected here.
        const pressable = tag === 'button';
        const element = document.createElement(pressable ? 'div' : tag);
        if (pressable) { element.setAttribute('role', 'button'); element.tabIndex = 0; }
        if (className) element.className = className;
        for (const [name, value] of Object.entries(options)) {
            if (value === undefined || value === null || value === false) continue;
            if (name === 'text') element.textContent = String(value);
            else if (name === 'data') Object.assign(element.dataset, value);
            else if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
            else element.setAttribute(name, value === true ? '' : String(value));
        }
        element.append(...[].concat(children).filter(Boolean));
        return element;
    }
    const icon = name => {
        const element = h('span', 'app-ic', { data: { ic: name }, 'aria-hidden': 'true' });
        if (typeof window.paintIcons === 'function') window.paintIcons(element);
        return element;
    };
    const plain = label => String(label || '').replace(/^[^\p{L}\p{N}]+/u, '').trim();
    const gameName = game => String(game && game.name || 'Untitled game').slice(0, 256);
    const image = (source, className, options) => {
        const element = h('img', className, { alt: '', loading: 'lazy', decoding: 'async', draggable: 'false', ...options });
        return source && SafeDom.setImageSource(element, source, { allowFile: true, allowData: true, allowSteam: true, maxDataLength: 2 * 1024 * 1024, hideInvalid: true }) ? element : null;
    };

    // ---- sounds ----
    let audio = null;
    function sound(kind) {
        if (!preferences.sounds || !open || app.muted()) return;
        const notes = { move: [[540, 0, 0.035, 0.022]], select: [[520, 0, 0.06, 0.04], [780, 0.05, 0.09, 0.035]], back: [[460, 0, 0.05, 0.035], [340, 0.045, 0.08, 0.03]], stop: [[210, 0, 0.05, 0.02]] }[kind];
        if (!notes) return;
        try {
            const AudioContext = window.AudioContext;
            if (!audio) audio = new AudioContext();
            if (audio.state === 'suspended') audio.resume();
            for (const [frequency, delay, length, level] of notes) {
                const start = audio.currentTime + delay;
                const oscillator = audio.createOscillator();
                const gain = audio.createGain();
                oscillator.type = 'sine';
                oscillator.frequency.value = frequency;
                gain.gain.setValueAtTime(0, start);
                gain.gain.linearRampToValueAtTime(level, start + 0.006);
                gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
                oscillator.connect(gain).connect(audio.destination);
                oscillator.start(start);
                oscillator.stop(start + length + 0.02);
            }
        } catch (_) { /* no sound device */ }
    }

    // ---- smooth scrolling ----
    const glides = new Map();
    let glideFrame = null;
    let glideAt = 0;
    function glide(element, property, target) {
        const limit = property === 'scrollTop' ? element.scrollHeight - element.clientHeight : element.scrollWidth - element.clientWidth;
        const goal = Math.max(0, Math.min(limit, Math.round(target)));
        const key = `${property}`;
        if (app.reducedMotion()) { element[property] = goal; return; }
        const active = glides.get(element) || {};
        active[key] = { goal, value: active[key] ? active[key].value : element[property] };
        glides.set(element, active);
        if (glideFrame === null) { glideAt = window.performance.now(); glideFrame = window.requestAnimationFrame(runGlides); }
    }
    function runGlides(now) {
        const elapsed = Math.min(50, Math.max(1, now - glideAt));
        glideAt = now;
        for (const [element, active] of glides) {
            for (const key of Object.keys(active)) {
                active[key].value = glideStep(active[key].value, active[key].goal, elapsed);
                element[key] = active[key].value;
                if (active[key].value === active[key].goal) delete active[key];
            }
            if (!Object.keys(active).length || !element.isConnected) glides.delete(element);
        }
        glideFrame = glides.size ? window.requestAnimationFrame(runGlides) : null;
    }

    // ---- frame ----
    function build() {
        const tabs = h('div', 'bp-tabs', { role: 'tablist', 'data-bp-row': 'tabs' });
        parts = {
            art: h('div', 'bp-art', { 'aria-hidden': 'true' }, [h('div', 'bp-art-layer'), h('div', 'bp-art-layer')]),
            tabs,
            top: h('div', 'bp-top', {}, [h('span', 'bp-glyph bp-tab-glyph', { data: { button: 'lb' } }), tabs, h('span', 'bp-glyph bp-tab-glyph', { data: { button: 'rb' } }), h('div', 'bp-top-space')]),
            download: h('div', 'bp-top-download', { hidden: true }),
            clock: h('div', 'bp-clock', { 'data-no-translate': true }),
            main: h('main', 'bp-main'),
            hints: h('div', 'bp-hints'),
            overlay: h('div', 'bp-overlay', { hidden: true })
        };
        parts.top.append(parts.download, parts.clock);
        shell = h('div', 'bp-shell', { id: 'bpShell', hidden: true, 'data-bp-shell': true }, [parts.art, parts.top, parts.main, parts.hints, parts.overlay]);
        body.appendChild(shell);
        shell.addEventListener('focusin', event => onFocus(event.target));
        shell.addEventListener('mousemove', event => {
            if (!event.movementX && !event.movementY) return;
            usingMouse();
            const item = event.target.closest && event.target.closest('.bp-item');
            if (item && item !== document.activeElement && root().contains(item)) { pointerMoved = true; item.focus({ preventScroll: true }); pointerMoved = false; }
        });
        shell.addEventListener('contextmenu', event => {
            const tile = event.target.closest && event.target.closest('[data-game]');
            event.preventDefault();
            if (tile) gameMenu(gameIndex(tile.dataset.game));
        });
    }

    function drawTabs() {
        const active = TABS.some(([name]) => name === screen.name) ? screen.name : history.map(item => item.name).reverse().find(name => TABS.some(tab => tab[0] === name));
        const wanted = visibleTabs();
        if (parts.tabs.children.length !== wanted.length) {
            parts.tabs.replaceChildren(...wanted.map(([name, label]) => h('button', 'bp-tab bp-item', { role: 'tab', text: label, data: { tab: name }, onclick: () => showTab(name) })));
        }
        for (const tab of parts.tabs.children) {
            const on = tab.dataset.tab === active;
            tab.classList.toggle('is-active', on);
            tab.setAttribute('aria-selected', String(on));
        }
    }

    const glyphStyle = () => buttonStyleFor(usingPad ? padId || 'pad' : '', preferences.buttons);
    function drawGlyphs(scope = shell) {
        const style = glyphStyle();
        shell.dataset.buttons = style;
        for (const element of scope.querySelectorAll('.bp-glyph')) {
            const label = GLYPHS[style][element.dataset.button] || '';
            if (element.textContent !== label) element.textContent = label;
            element.classList.toggle('is-wide', label.length > 1);
        }
    }
    function drawHints() {
        const list = layer ? layer.hints : hintsFor(screen, currentItem());
        const key = JSON.stringify(list);
        if (parts.hints.dataset.key !== key) {
            parts.hints.dataset.key = key;
            parts.hints.replaceChildren(...list.map(([button, label]) => h('div', 'bp-hint', { onclick: () => press(button) },
                [h('span', 'bp-glyph', { data: { button } }), h('span', 'bp-hint-label', { text: label })])));
        }
        drawGlyphs();
    }
    function hintsFor(current, item) {
        const onGame = item && item.dataset.game;
        const gameHints = onGame ? [['a', 'Open'], ...(app.isRunning(gameIndex(onGame)) ? [] : [['x', 'Play']])] : [['a', 'Select']];
        const menu = ['menu', 'Menu'];
        if (current.name === 'home') return [...gameHints, ...(onGame ? [['y', 'Options']] : []), menu];
        if (current.name === 'library') return [...gameHints, ['y', 'Search'], ['b', 'Back'], menu];
        if (current.name === 'game') return [['a', 'Select'], ['y', 'Options'], ['b', 'Back'], menu];
        return [['a', 'Select'], ['b', 'Back'], menu];
    }

    function drawClock() {
        parts.clock.textContent = new Date().toLocaleTimeString(app.locale(), { hour: 'numeric', minute: '2-digit' });
        const summary = app.downloadSummary();
        parts.download.hidden = !summary.active || screen.name === 'downloads';
        if (summary.active) {
            const text = summary.percent === null ? String(summary.active) : `${summary.percent}%`;
            if (parts.download.dataset.text !== text) { parts.download.dataset.text = text; parts.download.replaceChildren(icon('download'), h('span', '', { text })); }
        }
    }

    // ---- background ----
    function showArt(source, { calm = false } = {}) {
        shell.classList.toggle('is-calm', calm);
        clearTimeout(artTimer);
        const wanted = preferences.artwork && source ? source : '';
        if (parts.art.dataset.source === wanted) return;
        const token = ++artToken;
        artTimer = setTimeout(async () => {
            const layers = parts.art.children;
            const next = layers[0].classList.contains('is-on') ? layers[1] : layers[0];
            const previous = next === layers[0] ? layers[1] : layers[0];
            let picture = null;
            if (wanted) {
                picture = image(wanted, '');
                if (picture) { picture.loading = 'eager'; try { await picture.decode(); } catch (_) { picture = null; } }
            }
            if (token !== artToken || !open) return;
            parts.art.dataset.source = wanted;
            next.replaceChildren(...(picture ? [picture] : []));
            next.classList.toggle('is-on', !!picture);
            previous.classList.remove('is-on');
        }, parts.art.dataset.source === undefined ? 0 : 130);
    }

    // ---- tiles ----
    const games = () => app.games();
    const gameIndex = id => games().findIndex(game => String(game.id) === String(id));
    function fillTile(tile, game, wide) {
        const cover = wide ? app.cover(game, 'hero') : app.cover(game, 'portrait');
        const label = () => { tile.classList.add('has-label'); };
        const second = () => {
            const other = image(app.cover(game, wide ? 'header' : 'hero'), 'bp-tile-image');
            label();
            if (other) { other.addEventListener('error', () => other.remove()); tile.prepend(other); }
        };
        const picture = image(cover, 'bp-tile-image');
        if (picture) { picture.addEventListener('error', () => { picture.remove(); second(); }, { once: true }); tile.prepend(picture); } else second();
        if (wide) label();
    }
    function tile(index, { wide = false, key = 'game' } = {}) {
        const game = games()[index];
        const element = h('button', `bp-tile bp-item${wide ? ' is-wide' : ''}`, { 'aria-label': gameName(game), data: { game: game.id, navKey: `${key}:${game.id}` }, onclick: () => showGame(game.id) },
            [h('span', 'bp-tile-name', { text: gameName(game), 'data-no-translate': true })]);
        if (app.isRunning(index)) element.append(h('span', 'bp-tile-state', { text: 'Playing now' }));
        fillTile(element, game, wide);
        return element;
    }

    function metaLine(index) {
        const game = games()[index];
        const items = [];
        if (app.isRunning(index)) items.push(['gamepad', 'Playing now']);
        else if (!app.isReady(game)) items.push(['wrench', 'Local setup required']);
        items.push(['clock', Number(game.playtime) > 0 ? app.playtimeText(game) : 'Not played yet']);
        const last = app.lastPlayedText(game);
        if (last && !app.isRunning(index)) items.push(['', `Played ${/^(Today|Yesterday|Last week)$/.test(last) ? last.toLowerCase() : last}`]);
        const progress = app.achievementSummary(game);
        if (progress.total) items.push(['trophy', `${progress.unlocked} / ${progress.total}`]);
        return items.map(([name, text]) => h('span', 'bp-meta-item', {}, [name ? icon(name) : null, h('span', '', { text })]));
    }
    // Some logos are black, which cannot be read on dark art; those are drawn in white.
    function isDarkLogo(logo) {
        try {
            const canvas = document.createElement('canvas');
            canvas.width = 64;
            canvas.height = Math.max(1, Math.min(64, Math.round(64 * logo.naturalHeight / logo.naturalWidth)));
            const context = canvas.getContext('2d', { willReadFrequently: true });
            context.drawImage(logo, 0, 0, canvas.width, canvas.height);
            const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
            let seen = 0, dark = 0;
            for (let at = 0; at < pixels.length; at += 4) {
                if (pixels[at + 3] < 128) continue;
                seen++;
                if (Math.max(pixels[at], pixels[at + 1], pixels[at + 2]) < 80) dark++;
            }
            return seen > 0 && dark / seen > 0.55;
        } catch (_) { return false; }
    }
    // The game's own logo when Steam has one, its name otherwise.
    function titleElement(game, tag = 'h1') {
        const title = h(tag, 'bp-title', { text: gameName(game), 'data-no-translate': true });
        const holder = h('div', 'bp-title-holder', {}, [title]);
        const source = app.logo(game);
        const logo = source && image(source, 'bp-logo', { crossorigin: 'anonymous' });
        if (logo) {
            logo.loading = 'eager';
            logo.alt = gameName(game);
            const show = () => {
                if (logo.naturalWidth <= 1) return;
                logo.classList.toggle('is-dark', isDarkLogo(logo));
                holder.classList.add('has-logo');
            };
            logo.addEventListener('load', show);
            logo.addEventListener('error', () => logo.remove());
            holder.prepend(logo);
        }
        return holder;
    }
    function drawHero(index) {
        const hero = screen.element && screen.element.querySelector('.bp-hero');
        const game = games()[index];
        if (!hero || !game || hero.dataset.game === String(game.id)) return;
        hero.dataset.game = String(game.id);
        clearTimeout(heroTimer);
        const draw = () => {
            hero.replaceChildren(titleElement(game), h('div', 'bp-meta', {}, metaLine(index)));
            hero.classList.remove('is-in');
            void hero.offsetWidth;
            hero.classList.add('is-in');
        };
        if (hero.childElementCount) heroTimer = setTimeout(draw, 60); else draw();
        showArt(app.cover(game, 'hero'));
    }

    // ---- screens ----
    const screens = {
        home() {
            const rows = homeRows(games(), app.sections(), app.recentlyPlayed);
            if (!rows.length) {
                return h('div', 'bp-screen bp-empty', {}, [
                    h('h1', 'bp-title', { text: 'Your library is empty' }),
                    h('p', 'bp-text', { text: 'Add a game or import the ones you already have. They show up here right away.' }),
                    h('div', 'bp-actions', { 'data-bp-row': 'actions' }, [button('Add a game', 'gamepad', () => app.addGame(), 'is-primary'), button('All settings', 'settings', () => app.openSettings())])
                ]);
            }
            const list = h('div', 'bp-rows', { 'data-bp-scroll': 'rows' }, rows.map(row => {
                const tiles = row.items.map(index => tile(index, { wide: row.wide, key: row.key }));
                if (row.more) {
                    tiles.push(h('button', `bp-tile bp-item bp-more${row.wide ? ' is-wide' : ''}`, { data: { navKey: `${row.key}:more` }, onclick: () => openLibrary(row.key) },
                        [h('span', '', { text: `+${row.more}` })]));
                }
                return h('section', 'bp-row', {}, [h('h2', 'bp-row-title', { text: row.title, 'data-no-translate': row.key.startsWith('folder:') }), h('div', 'bp-track', { 'data-bp-row': row.key }, tiles)]);
            }));
            list.append(h('div', 'bp-rows-end'));
            return h('div', 'bp-screen bp-home', {}, [h('div', 'bp-hero'), list]);
        },
        library() {
            const chips = [['all', 'All games'], ['favorites', 'Favorites'], ['unplayed', 'Not played yet'], ...app.sections().map(section => [`folder:${section.name}`, section.name])];
            if (!chips.some(chip => chip[0] === library.filter)) library.filter = 'all';
            const element = h('div', 'bp-screen bp-library', {}, [
                h('div', 'bp-library-head', {}, [h('div', 'bp-library-title'), h('div', 'bp-count')]),
                h('div', 'bp-chips', { 'data-bp-row': 'chips' }, [
                    h('button', 'bp-chip bp-item', { data: { role: 'search', navKey: 'search' }, onclick: search }, [icon('search'), h('span', '', { text: library.query || 'Search', 'data-no-translate': !!library.query })]),
                    h('button', 'bp-chip bp-item', { data: { role: 'sort', navKey: 'sort' }, onclick: nextSort }, [icon('sliders'), h('span', '', { text: SORTS.find(item => item[0] === library.sort)[1] })]),
                    ...chips.map(([key, label]) => h('button', `bp-chip bp-item${key === library.filter ? ' is-active' : ''}`, { 'aria-pressed': String(key === library.filter), text: label, 'data-no-translate': key.startsWith('folder:'),
                        data: { navKey: `chip:${key}` }, onclick: () => { library.filter = key; redraw(); } }))
                ]),
                h('div', 'bp-scroll bp-grid-scroll', { 'data-bp-scroll': 'page' }, [h('div', 'bp-grid', { 'data-bp-row': 'grid', 'data-bp-grid': 'auto' })])
            ]);
            const items = libraryItems(games(), library);
            const grid = element.querySelector('.bp-grid');
            grid.append(...items.map(index => tile(index, { key: 'library' })));
            element.querySelector('.bp-count').append(h('span', '', { text: `${items.length} ` }), h('span', '', { text: items.length === 1 ? 'game' : 'games' }));
            if (!items.length) grid.replaceWith(h('p', 'bp-text bp-none', { text: library.query ? 'No game has that in its name.' : 'Nothing here yet.' }));
            return element;
        },
        game() {
            const index = gameIndex(screen.id);
            const game = games()[index];
            if (!game) return h('div', 'bp-screen');
            const details = h('div', 'bp-details');
            const element = h('div', 'bp-screen bp-game', {}, [h('div', 'bp-scroll', { 'data-bp-scroll': 'page' }, [
                h('div', 'bp-game-head', {}, [titleElement(game), h('div', 'bp-meta'), h('div', 'bp-actions', { 'data-bp-row': 'actions' })]),
                details
            ])]);
            drawGameState(element, index);
            drawAchievementStrip(details, game);
            loadDetails(details, game);
            return element;
        },
        gameAchievements() {
            const game = games()[gameIndex(screen.id)];
            if (!game) return h('div', 'bp-screen');
            const summary = app.achievementSummary(game);
            const items = app.achievementItems(game);
            return h('div', 'bp-screen bp-list-screen', {}, [
                h('div', 'bp-page-head', {}, [h('h1', 'bp-title is-small', { text: gameName(game), 'data-no-translate': true }), h('div', 'bp-meta', {}, [h('span', 'bp-meta-item', {}, [icon('trophy'), h('span', '', { text: `${summary.unlocked} of ${summary.total} achievements unlocked` })])]), bar(summary.percent)]),
                h('div', 'bp-scroll', { 'data-bp-scroll': 'page' }, [h('div', 'bp-achievements', { 'data-bp-row': 'achievements', 'data-bp-grid': '1' }, items.map(item => achievementRow(item, game)))])
            ]);
        },
        achievements() {
            const all = games().map((game, index) => ({ game, index, summary: app.achievementSummary(game) })).filter(item => item.summary.total);
            all.sort((a, b) => b.summary.percent - a.summary.percent || byName(a, b));
            const total = key => all.reduce((sum, item) => sum + item.summary[key], 0);
            const recent = app.recentUnlocks(12);
            const scroll = h('div', 'bp-scroll', { 'data-bp-scroll': 'page' });
            if (!all.length) scroll.append(h('p', 'bp-text bp-none', { text: 'No achievements yet. They show up here once Sail finds them for a game.' }));
            if (recent.length) {
                scroll.append(h('h2', 'bp-row-title', { text: 'Latest unlocks' }), h('div', 'bp-unlocks', { 'data-bp-row': 'recent' }, recent.map(({ game, item }) => h('button', 'bp-unlock bp-item', { data: { navKey: `recent:${game.id}:${item.id}` }, onclick: () => go('gameAchievements', game.id) },
                    [app.achievementIcon(item, game), h('span', 'bp-unlock-copy', {}, [h('strong', '', { text: app.achievementName(item), 'data-no-translate': true }), h('span', '', { text: gameName(game), 'data-no-translate': true })])]))));
            }
            if (all.length) {
                scroll.append(h('h2', 'bp-row-title', { text: 'Games' }), h('div', 'bp-progress-grid', { 'data-bp-row': 'games', 'data-bp-grid': 'auto' }, all.map(({ game, summary }) => {
                    const element = h('button', 'bp-progress bp-item', { data: { navKey: `progress:${game.id}` }, onclick: () => go('gameAchievements', game.id) }, [
                        h('span', 'bp-progress-art', {}, [image(app.cover(game, 'hero'), '')]),
                        h('span', 'bp-progress-copy', {}, [h('strong', '', { text: gameName(game), 'data-no-translate': true }), bar(summary.percent), h('span', '', { text: `${summary.unlocked} / ${summary.total}` })])
                    ]);
                    return element;
                })));
            }
            return h('div', 'bp-screen bp-list-screen', {}, [h('div', 'bp-page-head', {}, [h('h1', 'bp-title is-small', { text: 'Achievements' }), all.length ? h('div', 'bp-meta', {}, [h('span', 'bp-meta-item', { text: `${total('unlocked')} of ${total('total')} achievements unlocked` })]) : null]), scroll]);
        },
        downloads() {
            return h('div', 'bp-screen bp-list-screen', {}, [h('div', 'bp-page-head', {}, [h('h1', 'bp-title is-small', { text: 'Downloads' })]), h('div', 'bp-scroll', { 'data-bp-scroll': 'page' }, [h('div', 'bp-downloads', { 'data-bp-row': 'downloads', 'data-bp-grid': '1' })])]);
        },
        settings() {
            const toggle = (key, label, note) => setting(label, note, () => (preferences[key] ? 'On' : 'Off'), () => { savePreference(key, !preferences[key]); if (key === 'artwork') { delete parts.art.dataset.source; parts.art.dataset.source = preferences.artwork ? 'none' : 'on'; showArt(''); } });
            const styleNames = { auto: 'Automatic', xbox: 'Xbox', playstation: 'PlayStation', nintendo: 'Nintendo', keyboard: 'Keyboard' };
            const group = (key, title, rows) => (rows.length ? [h('h2', 'bp-row-title', { text: title }), h('div', 'bp-settings', { 'data-bp-row': key, 'data-bp-grid': '1' }, rows)] : []);
            return h('div', 'bp-screen bp-list-screen', {}, [h('div', 'bp-page-head', {}, [h('h1', 'bp-title is-small', { text: 'Settings' })]), h('div', 'bp-scroll', { 'data-bp-scroll': 'page' }, [
                ...group('bp', 'Big Picture', [
                    toggle('sounds', 'Menu sounds', 'Soft sounds when you move and select.'),
                    toggle('artwork', 'Game art in the background', 'Turn this off on a slower PC.'),
                    setting('Button names', 'Which controller the on-screen buttons look like.', () => styleNames[preferences.buttons], () => { savePreference('buttons', BUTTON_STYLES[(BUTTON_STYLES.indexOf(preferences.buttons) + 1) % BUTTON_STYLES.length]); drawGlyphs(); }),
                    toggle('openAtStart', 'Open Big Picture when Sail starts', 'For a PC that is connected to a TV.')
                ]),
                ...group('sail', 'Sail', [
                    setting('All settings', 'Everything from the desktop launcher.', null, () => app.openSettings()),
                    setting('Add a game', '', null, () => app.addGame()),
                    ...(app.featureAvailable('plugins') ? [setting('Plugins', '', null, () => app.openPlugins())] : []),
                    ...app.desktopPages().map(page => setting(page.label, page.id === 'store' ? 'A web page, easier with a mouse.' : '', null, () => openDesktopPage(page.open)))
                ]),
                ...group('leave', 'Leave', [setting('Exit Big Picture', 'Back to the desktop launcher.', null, () => app.exit()), setting('Close Sail', '', null, () => app.quit())])
            ])]);
        }
    };

    function button(label, iconName, run, className = '') {
        return h('button', `bp-button bp-item ${className}`, { data: { navKey: `button:${label}` }, onclick: run }, [iconName ? icon(iconName) : null, h('span', '', { text: label })]);
    }
    function bar(percent) {
        const fill = h('span');
        fill.style.width = `${Math.max(0, Math.min(100, Number(percent) || 0))}%`;
        return h('span', 'bp-bar', { 'aria-hidden': 'true' }, [fill]);
    }
    function setting(label, note, value, run) {
        const state = value ? h('span', 'bp-setting-value', { text: value() }) : icon('chevron-right');
        return h('button', 'bp-setting bp-item', { data: { navKey: `setting:${label}` }, onclick: () => { run(); if (value) state.textContent = value(); } },
            [h('span', 'bp-setting-copy', {}, [h('strong', '', { text: label }), note ? h('span', '', { text: note }) : null]), state]);
    }
    function savePreference(key, value) {
        preferences[key] = value;
        try { window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences)); } catch (_) { /* kept for this session */ }
    }

    // ---- game page ----
    function drawGameState(element, index) {
        const game = games()[index];
        const running = app.isRunning(index);
        const actions = element.querySelector('.bp-actions');
        const focused = actions.contains(document.activeElement) ? document.activeElement.dataset.navKey : '';
        element.querySelector('.bp-game-head .bp-meta').replaceChildren(...metaLine(index));
        actions.replaceChildren(...[
            running ? null : button('Play', 'play', () => play(index), 'is-primary'),
            running ? button('Stop game', 'stop', () => stopGame(index), 'is-primary') : null,
            button(game.isFavorite ? 'Remove from Favorites' : 'Add to Favorites', 'star', () => app.toggleFavorite(index), game.isFavorite ? 'is-on' : ''),
            button('Options', 'sliders', () => gameMenu(index))
        ].filter(Boolean));
        if (focused) (([...actions.children].find(item => item.dataset.navKey === focused)) || actions.children[/Favorites/.test(focused) ? 1 : 0]).focus({ preventScroll: true });
    }
    function achievementRow(item, game) {
        const hidden = item.hidden && !item.unlocked;
        return h('div', `bp-achievement bp-item${item.unlocked ? ' is-unlocked' : ''}`, { tabindex: '0', data: { navKey: `achievement:${item.id}` } }, [
            app.achievementIcon(item, game),
            h('span', 'bp-setting-copy', {}, [h('strong', '', { text: app.achievementName(item), 'data-no-translate': !hidden }), h('span', '', { text: hidden ? 'Unlock this achievement to reveal its details.' : String(item.description || '').slice(0, 300), 'data-no-translate': !hidden })]),
            h('span', 'bp-setting-value', { text: item.unlocked ? (item.unlockTime ? new Date(item.unlockTime).toLocaleDateString(app.locale()) : 'Unlocked') : 'Locked' })
        ]);
    }
    function drawAchievementStrip(details, game) {
        const summary = app.achievementSummary(game);
        if (!summary.total) return;
        const unlocked = app.achievementItems(game).filter(item => item.unlocked).slice(0, 6);
        details.append(h('div', 'bp-strip-row', { 'data-bp-row': 'achievements' }, [
            h('button', 'bp-strip bp-item', { data: { navKey: 'achievements' }, onclick: () => go('gameAchievements', game.id) }, [
                h('span', 'bp-strip-copy', {}, [h('strong', '', { text: 'Achievements' }), h('span', '', { text: `${summary.unlocked} of ${summary.total} unlocked · ${summary.percent}% complete` }), bar(summary.percent)]),
                h('span', 'bp-strip-icons', { 'aria-hidden': 'true' }, unlocked.map(item => app.achievementIcon(item, game)))
            ])
        ]));
    }
    async function loadDetails(details, game) {
        if (!game.steamAppId || !app.steamAvailable()) return;
        const waiting = h('div', 'bp-about is-waiting', { 'aria-hidden': 'true' }, [h('span'), h('span'), h('span')]);
        details.append(waiting);
        let data = null;
        try { data = await app.details(game); } catch (_) { data = null; }
        waiting.remove();
        if (!data || !details.isConnected) return;
        const facts = [['Developer', (data.developers || []).join(', ')], ['Publisher', (data.publishers || []).join(', ')], ['Released', data.release_date && data.release_date.date], ['Genres', (data.genres || []).map(genre => genre && genre.description).filter(Boolean).join(', ')]]
            .filter(fact => fact[1]);
        const about = decodeText(data.short_description);
        const shots = (Array.isArray(data.screenshots) ? data.screenshots : []).slice(0, 12).filter(shot => shot && shot.path_full);
        if (shots.length) {
            details.append(h('h2', 'bp-row-title', { text: 'Screenshots' }), h('div', 'bp-shots', { 'data-bp-row': 'shots' }, shots.map((shot, at) =>
                h('button', 'bp-shot bp-item', { 'aria-label': 'Screenshot', data: { navKey: `shot:${at}` }, onclick: () => openViewer(shots.map(item => item.path_full), at) }, [image(shot.path_thumbnail || shot.path_full, '')]))));
        }
        if (about || facts.length) {
            details.append(h('div', 'bp-about-row', { 'data-bp-row': 'about' }, [h('div', 'bp-about bp-item', { tabindex: '0', data: { navKey: 'about' } }, [
                h('p', 'bp-text', { text: about, 'data-no-translate': true }),
                h('dl', 'bp-facts', {}, facts.map(([label, value]) => h('div', '', {}, [h('dt', '', { text: label }), h('dd', '', { text: String(value).slice(0, 200), 'data-no-translate': true })])))
            ])]));
        }
    }
    function decodeText(value) {
        return new window.DOMParser().parseFromString(String(value || ''), 'text/html').body.textContent.trim().slice(0, 900);
    }

    async function play(index) {
        const game = games()[index];
        if (!game || app.isRunning(index)) return;
        if (!app.isReady(game)) {
            const setUp = await window.sailConfirm('Sail does not know where this game is on this PC yet. Choose its program once and it starts from here.', { title: gameName(game), confirmText: 'Set it up' });
            if (setUp) app.edit(gameIndex(game.id));
            return;
        }
        openLayer({
            name: 'launch', className: 'bp-launch', hints: [['b', 'Hide']],
            element: h('div', 'bp-launch-inner', { tabindex: '-1' }, [titleElement(game, 'h2'), h('div', 'bp-launch-text', {}, [h('span', 'bp-spinner', { 'aria-hidden': 'true' }), h('span', '', { text: 'Starting the game…' })])])
        });
        showArt(app.cover(game, 'hero'));
        clearTimeout(launchTimer);
        launchTimer = setTimeout(endLaunch, 20000);
        try { await app.play(index); } finally { if (!app.isRunning(gameIndex(game.id))) endLaunch(); }
    }
    function endLaunch() {
        clearTimeout(launchTimer);
        if (layer && layer.name === 'launch') closeLayer();
    }
    async function stopGame(index) {
        const game = games()[index];
        const sure = await window.sailConfirm(`Stop ${gameName(game)}? Anything you have not saved in the game is lost.`, { title: 'Stop game', confirmText: 'Stop game', tone: 'danger' });
        if (sure) app.stop(gameIndex(game.id));
    }
    function gameMenu(index) {
        const game = games()[index];
        if (!game) return;
        const at = run => () => { const current = gameIndex(game.id); if (current >= 0) run(current); };
        const running = app.isRunning(index);
        openPanel({ title: gameName(game), side: 'right', items: [
            running ? ['stop', 'Stop game', at(stopGame)] : ['play', 'Play', at(play)],
            screen.name === 'game' || screen.name === 'gameAchievements' ? null : ['gamepad', 'Open game page', () => showGame(game.id)],
            ['star', game.isFavorite ? 'Remove from Favorites' : 'Add to Favorites', at(app.toggleFavorite)],
            ['settings', 'Manage Game', at(app.manage)],
            ['pencil', 'Edit Game', at(app.edit)],
            app.canSyncSaves(game) ? ['sync', 'Sync Saves', at(app.syncSaves)] : null,
            app.hasWorkshop(game) ? ['wrench', 'Mods', at(current => openDesktopPage(() => app.openWorkshop(current)))] : null,
            ['trash', 'Remove from Library', at(app.remove), true]
        ] });
    }

    // ---- downloads ----
    function drawDownloads() {
        const list = screen.element.querySelector('.bp-downloads');
        if (!list) return;
        const items = app.downloads();
        const wanted = new Map(items.map(item => [String(item.id), item]));
        for (const row of [...list.children]) if (!wanted.has(row.dataset.download || '')) row.remove();
        for (const item of items) {
            let row = [...list.children].find(element => element.dataset.download === String(item.id));
            if (!row) {
                row = h('button', 'bp-download bp-item', { data: { download: item.id, navKey: `download:${item.id}` }, onclick: () => downloadMenu(item.id) },
                    [h('span', 'bp-progress-copy', {}, [h('strong', '', { text: item.name, 'data-no-translate': true }), bar(0), h('span', 'bp-download-state')])]);
                list.append(row);
            }
            row.querySelector('.bp-bar').classList.toggle('is-waiting', item.indeterminate);
            row.querySelector('.bp-bar span').style.width = `${item.indeterminate ? 30 : item.percent}%`;
            const state = row.querySelector('.bp-download-state');
            if (state.dataset.text !== item.text) { state.dataset.text = item.text; state.textContent = item.text; }
        }
        if (!items.length && !list.children.length) {
            list.append(h('p', 'bp-text bp-none', { text: 'Nothing is downloading.' }));
            const find = app.desktopPages().find(page => page.id === 'downloads');
            if (find) list.append(h('div', 'bp-actions', {}, [button('Find games', 'search', () => openDesktopPage(find.open), 'is-primary')]));
        }
    }
    function downloadMenu(id) {
        const item = app.downloads().find(download => String(download.id) === String(id));
        if (item && item.actions.length) openPanel({ title: item.name, side: 'right', items: item.actions.map(action => [downloadIcon(plain(action.label)), plain(action.label), action.run]) });
    }
    const downloadIcon = label => ({ Pause: 'pause', Resume: 'play', Retry: 'refresh', Cancel: 'x-circle', Clear: 'x-circle', 'Open Folder': 'folder-open', 'Open in Browser': 'globe', 'Move to top': 'arrow-down' }[label] || 'chevron-right');

    // ---- moving between screens ----
    function enter(next) {
        rememberFocus();
        const cached = next.element && next.element.isConnected ? next.element : null;
        screen = next;
        app.setViewing(screen.name === 'game' || screen.name === 'gameAchievements' ? gameIndex(screen.id) : null);
        closeLayer(true);
        if (!cached) {
            screen.element = screens[screen.name]();
            if (screen.name === 'home') homeSignature = signature();
        }
        parts.main.replaceChildren(screen.element);
        shell.dataset.screen = screen.name;
        if (screen.name === 'downloads') drawDownloads();
        clearInterval(downloadTimer);
        downloadTimer = screen.name === 'downloads' ? setInterval(() => { if (open && !desktopPage && document.hasFocus()) drawDownloads(); }, 1000) : null;
        drawTabs();
        drawClock();
        const shown = games()[gameIndex(screen.id)];
        if (screen.name === 'game') showArt(app.cover(shown, 'hero'));
        else if (screen.name === 'gameAchievements') showArt(app.cover(shown, 'hero'), { calm: true });
        else if (screen.name !== 'home' && screen.name !== 'library') shell.classList.add('is-calm');
        else shell.classList.toggle('is-calm', screen.name === 'library');
        restoreFocus();
        drawHints();
    }
    function showTab(name) { history = []; enter({ name, key: name }); }
    function go(name, id) { history.push(screen); enter({ name, id: String(id), key: `${name}:${id}` }); }
    const showGame = id => { if (gameIndex(id) >= 0) go('game', id); };
    function openLibrary(rowKey) {
        library.filter = rowKey === 'favorites' || rowKey === 'unplayed' || rowKey.startsWith('folder:') ? rowKey : 'all';
        library.sort = rowKey === 'added' ? 'added' : rowKey === 'continue' ? 'recent' : 'name';
        library.query = '';
        lastFocus.delete('library');
        showTab('library');
    }
    function redraw() { const { name, id, key } = screen; rememberFocus(); const state = scrollState(); enter({ name, id, key }); applyScroll(state); }
    const scrollState = () => [...screen.element.querySelectorAll('[data-bp-scroll], .bp-track')].map(element => [element.scrollTop, element.scrollLeft]);
    function applyScroll(state) { [...screen.element.querySelectorAll('[data-bp-scroll], .bp-track')].forEach((element, index) => { if (state[index]) { element.scrollTop = state[index][0]; element.scrollLeft = state[index][1]; } }); }

    function search() { app.keyboard({ value: library.query, title: 'Search games', done: value => { library.query = value.trim(); lastFocus.delete('library'); if (screen.name === 'library') redraw(); else showTab('library'); } }); }
    function nextSort() { library.sort = SORTS[(SORTS.findIndex(item => item[0] === library.sort) + 1) % SORTS.length][0]; redraw(); }

    // ---- layers above a screen ----
    function openLayer(next) {
        returnElement = shell.contains(document.activeElement) ? document.activeElement : returnElement;
        layer = next;
        parts.overlay.className = `bp-overlay ${next.className}`;
        parts.overlay.hidden = false;
        parts.overlay.replaceChildren(next.element);
        const first = next.element.querySelector('.bp-item') || next.element;
        first.focus({ preventScroll: true });
        drawHints();
    }
    function closeLayer(silent = false) {
        if (!layer) return;
        layer = null;
        parts.overlay.hidden = true;
        parts.overlay.replaceChildren();
        if (!silent) { restoreFocus(); drawHints(); }
    }
    // A panel with choices, from either side. items: [icon, label, action, dangerous]; empty ones are left out.
    function openPanel({ title = '', note = '', side = 'left', items }) {
        const choose = run => () => { closeLayer(true); restoreFocus(); drawHints(); run(); };
        openLayer({
            name: 'menu', className: `bp-menu is-${side}`, hints: [['a', 'Select'], ['b', 'Close']],
            element: h('div', 'bp-menu-panel', {}, [
                title ? h('div', 'bp-menu-title', {}, [note ? h('span', '', { text: note }) : null, h('strong', '', { text: title, 'data-no-translate': true })]) : null,
                h('div', 'bp-menu-list', { role: 'menu', 'data-bp-row': 'menu', 'data-bp-grid': '1' }, items.filter(Boolean).map(([iconName, label, run, danger]) =>
                    h('button', `bp-menu-item bp-item${danger ? ' is-danger' : ''}`, { role: 'menuitem', onclick: choose(run) }, [icon(iconName), h('span', '', { text: label })])))
            ])
        });
    }
    function openMenu() {
        const active = games().findIndex((_, index) => app.isRunning(index));
        const playing = active >= 0 ? games()[active] : null;
        openPanel({ title: playing ? gameName(playing) : '', note: 'Playing now', items: [
            playing ? ['gamepad', 'Open game page', () => showGame(playing.id)] : null,
            screen.name === 'home' ? null : ['sailboat', 'Home', () => showTab('home')],
            ['search', 'Search', search],
            games().length ? ['dice', 'Surprise me', surprise] : null,
            ['settings', 'All settings', () => app.openSettings()],
            ['monitor', 'Exit Big Picture', () => app.exit()],
            ['x-circle', 'Close Sail', () => app.quit()]
        ] });
    }
    function surprise() {
        const ready = libraryItems(games()).filter(index => app.isReady(games()[index]));
        const list = ready.length ? ready : libraryItems(games());
        if (list.length) showGame(games()[list[Math.floor(Math.random() * list.length)]].id);
    }
    function openViewer(sources, start) {
        let at = start;
        const frame = h('div', 'bp-viewer-frame', { tabindex: '-1' });
        const count = h('div', 'bp-viewer-count', { 'data-no-translate': true });
        const draw = () => { const picture = image(sources[at], ''); if (picture) picture.loading = 'eager'; frame.replaceChildren(...(picture ? [picture] : [])); count.textContent = `${at + 1} / ${sources.length}`; };
        draw();
        openLayer({ name: 'viewer', className: 'bp-viewer', hints: [['lb', 'Previous'], ['rb', 'Next'], ['b', 'Close']], element: h('div', 'bp-viewer-inner', { tabindex: '-1' }, [frame, count]),
            step(direction) { const next = at + direction; if (next < 0 || next >= sources.length) { sound('stop'); return; } at = next; sound('move'); draw(); } });
    }

    // ---- the desktop launcher's own pages, for what Big Picture has no screen for ----
    function openDesktopPage(run) {
        rememberFocus();
        desktopPage = true;
        shell.hidden = true;
        body.classList.remove('bp-shell-open');
        app.showContent(true);
        app.setViewing(null);
        app.desktopHint(true);
        run();
    }
    async function closeDesktopPage() {
        desktopPage = false;
        app.desktopHint(false);
        await app.leaveDesktopPage();
        app.showContent(false);
        shell.hidden = false;
        body.classList.add('bp-shell-open');
        refresh(true);
        app.setViewing(screen.name === 'game' || screen.name === 'gameAchievements' ? gameIndex(screen.id) : null);
        restoreFocus();
        drawHints();
    }

    // ---- focus ----
    const root = () => (layer ? parts.overlay : shell);
    const currentItem = () => { const element = document.activeElement; return element && shell.contains(element) ? element.closest('.bp-item') : null; };
    function rows() {
        const containers = layer ? [...parts.overlay.querySelectorAll('[data-bp-row]')] : [parts.tabs, ...screen.element.querySelectorAll('[data-bp-row]')];
        return containers.map(container => {
            const items = [...container.querySelectorAll('.bp-item')].filter(item => !item.disabled);
            const grid = container.dataset.bpGrid;
            const columns = grid === 'auto' ? columnsOf(items) : Number(grid) || 0;
            const last = container === parts.tabs ? items.findIndex(item => item.classList.contains('is-active')) : items.findIndex(item => item.dataset.navKey === container.dataset.last);
            return { container, items, count: items.length, columns, last };
        });
    }
    function columnsOf(items) {
        if (!items.length) return 1;
        const top = items[0].offsetTop;
        const wrapped = items.findIndex(item => item.offsetTop > top + 2);
        return wrapped < 0 ? items.length : wrapped;
    }
    function step(element, direction, amount = 1) {
        const list = rows();
        const at = { row: list.findIndex(row => row.items.includes(element)), item: 0 };
        if (at.row < 0) return restoreTarget();
        at.item = list[at.row].items.indexOf(element);
        const next = stepRows(list, at, direction, amount);
        return next ? list[next.row].items[next.item] : null;
    }
    function rememberFocus() {
        const item = currentItem();
        if (item && screen.key && !layer && screen.element && screen.element.contains(item)) lastFocus.set(screen.key, item.dataset.navKey || '');
    }
    function restoreTarget() {
        if (layer) return layer.element.querySelector('.bp-item') || layer.element;
        if (returnElement && returnElement.isConnected && screen.element.contains(returnElement)) { const element = returnElement; returnElement = null; return element; }
        returnElement = null;
        const wanted = lastFocus.get(screen.key);
        const items = [...screen.element.querySelectorAll('.bp-item')];
        const same = wanted && items.find(item => item.dataset.navKey === wanted);
        if (same) return same;
        if (screen.name === 'library') return screen.element.querySelector('.bp-grid .bp-item') || screen.element.querySelector('.bp-chip.is-active');
        return items[0] || parts.tabs.querySelector('.is-active') || parts.tabs.firstElementChild;
    }
    function restoreFocus() {
        const target = restoreTarget();
        if (!target) return;
        target.focus({ preventScroll: true });
        // While another window is the active one there is no focus event, and the top of the screen would stay empty.
        if (!document.hasFocus()) onFocus(target);
    }

    function onFocus(target) {
        const item = target.closest('.bp-item');
        if (!item) return;
        const container = item.closest('[data-bp-row]');
        if (container && item.dataset.navKey) container.dataset.last = item.dataset.navKey;
        if (!layer) {
            if (item.dataset.game) {
                const index = gameIndex(item.dataset.game);
                if (screen.name === 'home') drawHero(index);
                else if (screen.name === 'library') drawLibraryTitle(index);
            }
            rememberFocus();
        }
        if (!pointerMoved) reveal(item, container);
        drawHints();
    }
    function drawLibraryTitle(index) {
        const holder = screen.element.querySelector('.bp-library-title');
        const game = games()[index];
        if (!holder || !game) return;
        holder.replaceChildren(h('strong', '', { text: gameName(game), 'data-no-translate': true }), h('div', 'bp-meta', {}, metaLine(index)));
        showArt(app.cover(game, 'hero'), { calm: true });
    }
    function reveal(item, container) {
        if (container && container.scrollWidth > container.clientWidth + 2) {
            const left = item.offsetLeft - container.offsetLeft;
            const edge = Math.min(container.clientWidth * 0.18, item.offsetWidth * 0.9);
            const goal = glides.get(container)?.scrollLeft?.goal ?? container.scrollLeft;
            if (left - edge < goal) glide(container, 'scrollLeft', left - edge);
            else if (left + item.offsetWidth + edge > goal + container.clientWidth) glide(container, 'scrollLeft', left + item.offsetWidth + edge - container.clientWidth);
        }
        const scroller = item.closest('[data-bp-scroll]');
        if (!scroller) return;
        if (scroller.dataset.bpScroll === 'rows') { glide(scroller, 'scrollTop', item.closest('.bp-row').offsetTop); return; }
        const box = item.getBoundingClientRect();
        const frame = scroller.getBoundingClientRect();
        const goal = glides.get(scroller)?.scrollTop?.goal ?? scroller.scrollTop;
        const top = box.top - frame.top + scroller.scrollTop;
        const margin = Math.min(frame.height * 0.28, Math.max(0, (frame.height - box.height) / 2));
        // The first row of a page belongs to its heading, so show that too.
        if (container === scroller.querySelector('[data-bp-row]') && top - box.height < frame.height * 0.7) glide(scroller, 'scrollTop', 0);
        else if (top - margin < goal) glide(scroller, 'scrollTop', top - margin);
        else if (top + box.height + margin > goal + frame.height) glide(scroller, 'scrollTop', top + box.height + margin - frame.height);
    }

    // ---- buttons ----
    function press(name) {
        const item = currentItem();
        if (layer) {
            if (name === 'b' || name === 'menu') { sound('back'); if (layer.name === 'launch') endLaunch(); else closeLayer(); }
            else if (layer.step && (name === 'lb' || name === 'rb')) layer.step(name === 'rb' ? 1 : -1);
            else if (name === 'a' && item) { sound('select'); item.click(); }
            return;
        }
        if (name === 'a') { if (item) { sound('select'); item.click(); } else restoreFocus(); }
        else if (name === 'b') back();
        else if (name === 'x') { if (item && item.dataset.game) { sound('select'); play(gameIndex(item.dataset.game)); } }
        else if (name === 'y') {
            if (screen.name === 'library') { sound('select'); search(); }
            else if (screen.name === 'game') { sound('select'); gameMenu(gameIndex(screen.id)); }
            else if (item && item.dataset.game) { sound('select'); gameMenu(gameIndex(item.dataset.game)); }
        } else if (name === 'lb' || name === 'rb') {
            const list = visibleTabs().map(tab => tab[0]);
            const active = parts.tabs.querySelector('.is-active');
            const at = list.indexOf(active ? active.dataset.tab : 'home') + (name === 'rb' ? 1 : -1);
            if (at < 0 || at >= list.length) sound('stop'); else { sound('select'); showTab(list[at]); }
        } else if (name === 'lt' || name === 'rt') {
            const target = item && step(item, name === 'rt' ? 'down' : 'up', 3);
            if (target && target.closest('[data-bp-row]') === item.closest('[data-bp-row]')) { sound('move'); target.focus({ preventScroll: true }); }
        } else if (name === 'menu') { sound('select'); openMenu(); }
    }
    function back() {
        if (desktopPage) { sound('back'); closeDesktopPage(); return; }
        if (layer) { press('b'); return; }
        if (history.length) { sound('back'); enter(history.pop()); return; }
        if (screen.name === 'home') { sound('select'); openMenu(); return; }
        sound('back');
        showTab('home');
    }

    // ---- keeping up with the launcher ----
    function signature() {
        return homeRows(games(), app.sections(), app.recentlyPlayed).map(row => `${row.key}:${row.more}:${row.items.map(index => `${games()[index].id}${app.isRunning(index) ? '*' : ''}`).join()}`).join('|');
    }
    function refresh(force = false) {
        if (!open || (desktopPage && !force)) return;
        for (const item of history) if (item.element && item.name !== 'gameAchievements') item.element = null;
        if (screen.name === 'home') { if (signature() !== homeSignature) redraw(); return; }
        if (screen.name === 'game') {
            const index = gameIndex(screen.id);
            if (index < 0) { history = history.filter(item => item.id !== screen.id); enter(history.pop() || { name: 'home', key: 'home' }); }
            else { app.setViewing(index); drawGameState(screen.element, index); }
            return;
        }
        if (screen.name === 'library') redraw();
    }
    function changed() {
        if (!open) return;
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => {
            if (layer && layer.name === 'launch' && !games().some((_, index) => app.isRunning(index))) endLaunch();
            refresh();
        }, 80);
    }

    function usingMouse() { if (body.classList.contains('hide-cursor')) return; if (usingPad) { usingPad = false; drawGlyphs(); } }
    function usingController(id) { if (!usingPad || id !== padId) { usingPad = true; padId = id || ''; if (open) drawGlyphs(); } }

    function start() {
        if (!shell) build();
        open = true;
        desktopPage = false;
        history = [];
        lastFocus.clear();
        library.query = '';
        delete parts.art.dataset.source;
        shell.hidden = false;
        body.classList.add('bp-shell-open');
        app.showContent(false);
        enter({ name: 'home', key: 'home' });
        clearInterval(clockTimer);
        clockTimer = setInterval(drawClock, 2000);
    }
    function stop() {
        if (!open) return;
        open = false;
        if (desktopPage) app.desktopHint(false);
        desktopPage = false;
        clearInterval(clockTimer); clearInterval(downloadTimer); clearTimeout(launchTimer); clearTimeout(refreshTimer); clearTimeout(artTimer); clearTimeout(heroTimer);
        closeLayer(true);
        shell.hidden = true;
        parts.main.replaceChildren();
        for (const element of parts.art.children) { element.replaceChildren(); element.classList.remove('is-on'); }
        screen = { name: '', key: '' };
        body.classList.remove('bp-shell-open');
        app.setViewing(null);
        app.showContent(true);
        if (audio) { audio.close().catch(() => {}); audio = null; }
    }

    return {
        start, stop, back, press, changed, sound, usingController,
        isOpen: () => open,
        opensAtStart: () => preferences.openAtStart,
        // What ui/controllerNav.js moves through while Big Picture is showing.
        view() {
            if (!open || desktopPage) return null;
            return {
                key: `bp:${screen.key}${layer ? `:${layer.name}` : ''}`,
                root: root(),
                restore: restoreTarget,
                next: (element, direction) => {
                    if (layer && layer.step) { if (direction === 'left' || direction === 'right') layer.step(direction === 'right' ? 1 : -1); return null; }
                    const target = step(element.closest('.bp-item') || element, direction);
                    sound(target ? 'move' : 'stop');
                    return target;
                },
                focus: element => element.focus({ preventScroll: true }),
                scroller: () => screen.element && screen.element.querySelector('[data-bp-scroll="page"]'),
                press
            };
        }
    };
}

module.exports = { GLYPHS, BUTTON_STYLES, DEFAULT_PREFERENCES, buttonStyleFor, readPreferences, homeRows, libraryItems, stepRows, glideStep, installBigPicture };
