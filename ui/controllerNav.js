'use strict';

// Controller (and Big Picture arrow key) navigation.
//
// Sail always knows which layer is on top (an open menu, dialog, window, the on-screen keyboard or the
// page itself). The highlight never leaves that layer, and goes back to where it was when the layer closes.
// The highlight is one ring drawn above everything, so it cannot be clipped or break the selected element.

const BUTTON = Object.freeze({ A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, GUIDE: 16 });
// How ui/bigPicture.js calls the buttons and keys.
const VIEW_BUTTONS = Object.freeze({ 0: 'a', 1: 'b', 2: 'x', 3: 'y', 4: 'lb', 5: 'rb', 6: 'lt', 7: 'rt', 9: 'menu' });
const VIEW_KEYS = Object.freeze({ Enter: 'a', ' ': 'a', Escape: 'b', Backspace: 'b', x: 'x', y: 'y', q: 'lb', e: 'rb', PageUp: 'lt', PageDown: 'rt', m: 'menu' });
const DPAD = Object.freeze({ 12: 'up', 13: 'down', 14: 'left', 15: 'right' });
const REPEAT_DELAY_MS = 380;
const REPEAT_EVERY_MS = 110;
const STICK_ON = 0.5;
const STICK_OFF = 0.35;
const SCROLL_DEADZONE = 0.25;

const TEXT_TYPES = new Set(['text', 'search', 'number', 'password', 'email', 'url', 'tel']);
const ITEM_SELECTOR = 'button, input:not([type="hidden"]), select, textarea, a[href], summary, [role="button"], '
    + '[tabindex]:not([tabindex="-1"]), .game-card, .section-item, .sidebar-sub-item, .settings-tab, .gp-expandable-header, .toggle-label';
const WHOLE_ITEMS = '.game-card, .section-item, .continue-card';
const OVERLAYS = '.modal, .sail-dialog-layer, .sail-context-menu, #anchoredSelect, #downloadScreenshotViewer';

const KEY_ROWS = Object.freeze(['1234567890', 'qwertyuiop', "asdfghjkl'", 'zxcvbnm,.-', '_@/:&!?()+']);

function stickDirection(x, y, held) {
    const limit = held ? STICK_OFF : STICK_ON;
    if (Math.max(Math.abs(x), Math.abs(y)) < limit) return '';
    if (Math.abs(x) > Math.abs(y)) return x < 0 ? 'left' : 'right';
    return y < 0 ? 'up' : 'down';
}

// Turns raw controller state into actions. Holding a direction (or X, for deleting) repeats.
// While Sail is not the active window nothing is reported, and a button held at that moment has to be
// let go first, so playing a game never clicks around in Sail behind it.
function createPadReader() {
    const states = new Map();
    function read(pads, now, active = true) {
        const actions = [];
        for (const pad of Array.from(pads || [])) {
            if (!pad) continue;
            let state = states.get(pad.index);
            if (!state) { state = { held: new Map(), direction: '', repeatAt: Infinity }; states.set(pad.index, state); }
            let direction = '';
            pad.buttons.forEach((button, index) => {
                const pressed = typeof button === 'object' ? button.pressed : button === 1;
                if (DPAD[index]) { if (pressed && !direction) direction = DPAD[index]; return; }
                if (!pressed) { state.held.delete(index); return; }
                if (!active) { state.held.set(index, Infinity); return; }
                if (!state.held.has(index)) {
                    state.held.set(index, index === BUTTON.X ? now + REPEAT_DELAY_MS : Infinity);
                    actions.push({ type: 'button', button: index, repeat: false });
                } else if (now >= state.held.get(index)) {
                    state.held.set(index, now + REPEAT_EVERY_MS);
                    actions.push({ type: 'button', button: index, repeat: true });
                }
            });
            const axes = pad.axes || [];
            if (!direction) direction = stickDirection(axes[0] || 0, axes[1] || 0, !!state.direction);
            if (!active) {
                state.direction = direction;
                state.repeatAt = Infinity;
                continue;
            }
            if (direction !== state.direction) {
                state.direction = direction;
                state.repeatAt = direction ? now + REPEAT_DELAY_MS : Infinity;
                if (direction) actions.push({ type: 'move', direction, repeat: false });
            } else if (direction && now >= state.repeatAt) {
                state.repeatAt = now + REPEAT_EVERY_MS;
                actions.push({ type: 'move', direction, repeat: true });
            }
            const scroll = axes[3] || 0;
            if (Math.abs(scroll) > SCROLL_DEADZONE) actions.push({ type: 'scroll', amount: scroll });
        }
        return actions;
    }
    return { read, forget: index => states.delete(index) };
}

// The best item in a direction, by the space between edges rather than between centres, so a wide button
// below a narrow one is still "below". `penalty` keeps floating buttons for when nothing else is left.
function pickNext(from, items, direction) {
    const vertical = direction === 'up' || direction === 'down';
    const forward = direction === 'down' || direction === 'right' ? 1 : -1;
    const [start, end, crossStart, crossEnd] = vertical ? ['top', 'bottom', 'left', 'right'] : ['left', 'right', 'top', 'bottom'];
    const middle = (rect, a, b) => (rect[a] + rect[b]) / 2;
    let best = -1;
    let bestScore = Infinity;
    items.forEach((item, index) => {
        const rect = item.rect;
        if ((middle(rect, start, end) - middle(from, start, end)) * forward <= 4) return;
        const gap = forward > 0 ? rect[start] - from[end] : from[start] - rect[end];
        if (gap < -Math.min(rect[end] - rect[start], from[end] - from[start]) / 2) return;
        const aside = Math.max(0, rect[crossStart] - from[crossEnd], from[crossStart] - rect[crossEnd]);
        const offset = Math.abs(middle(rect, crossStart, crossEnd) - middle(from, crossStart, crossEnd));
        const score = Math.max(0, gap) + aside * (vertical ? 2 : 3) + (aside > 0 ? 60 : 0) + offset * 0.2 + (item.penalty || 0);
        if (score < bestScore) { best = index; bestScore = score; }
    });
    return best;
}

function nearestTo(rect, items) {
    let best = -1;
    let bestDistance = Infinity;
    items.forEach((item, index) => {
        const distance = Math.hypot((item.rect.left + item.rect.right - rect.left - rect.right) / 2,
            (item.rect.top + item.rect.bottom - rect.top - rect.bottom) / 2) + (item.penalty || 0);
        if (distance < bestDistance) { best = index; bestDistance = distance; }
    });
    return best;
}

function isTextField(element) {
    if (!element) return false;
    return element.tagName === 'TEXTAREA' || element.tagName === 'INPUT' && TEXT_TYPES.has(element.type);
}

function installControllerNav({ document, window, navigator = window.navigator, actions }) {
    const body = document.body;
    const reader = createPadReader();
    const remembered = new Map();
    let layerStack = [];
    let outsideSince = 0;
    let frameId = null;
    let announced = false;
    let ring = null;
    let lastMouse = null;
    let mouseHideTimer = null;
    let keyboardTarget = null;
    let typedByHand = false;

    const inBigPicture = () => body.classList.contains('big-picture-mode');
    // The opening animation covers the page, so nothing may be pressed behind it.
    const opening = () => inBigPicture() && document.getElementById('bpIntro').style.display === 'flex';
    const navigating = () => body.classList.contains('gamepad-nav-active');
    const startNavigating = () => body.classList.add('gamepad-nav-active');
    const isShown = element => {
        const rect = element.getBoundingClientRect();
        // Covers fade in one after another when the library is drawn; they can be selected from the start.
        return rect.width > 1 && rect.height > 1
            && element.checkVisibility({ opacityProperty: !element.classList.contains('game-card'), visibilityProperty: true });
    };
    const fire = (element, type) => element.dispatchEvent(new window.Event(type, { bubbles: true }));

    // ---- layers ----
    function topLayer() {
        const select = document.getElementById('anchoredSelect');
        if (select) return { key: 'select', root: select };
        const menu = document.querySelector('.sail-context-menu');
        if (menu) return { key: 'menu', root: menu };
        const dialogs = document.querySelectorAll('.sail-dialog-layer');
        if (dialogs.length) return { key: 'dialog', root: dialogs[dialogs.length - 1] };
        let modal = null;
        for (const candidate of document.querySelectorAll('.modal.show:not(.closing):not([data-prewarm])')) {
            if (!modal || (Number(candidate.style.zIndex) || 0) >= (Number(modal.style.zIndex) || 0)) modal = candidate;
        }
        if (modal) return { key: `modal:${modal.id}`, root: modal };
        const viewer = document.getElementById('downloadScreenshotViewer');
        if (viewer && !viewer.hidden) return { key: 'viewer', root: viewer };
        // Big Picture has its own screens, and moves through them itself.
        const view = actions.bigPictureView();
        if (view) return { key: `view:${view.key}`, root: view.root, view };
        return { key: `view:${actions.currentView()}`, root: body };
    }

    const belongsTo = (layer, element) => !!element && element !== body && element !== layer.root && layer.root.contains(element)
        && (layer.root !== body || !element.closest(OVERLAYS));

    function itemsIn(layer) {
        const found = new Set();
        for (let element of layer.root.querySelectorAll(ITEM_SELECTOR)) {
            if (element.disabled || element.id === 'oskInput' || !belongsTo(layer, element)) continue;
            const whole = element.closest(WHOLE_ITEMS);
            if (whole && whole !== element) continue;
            if (element.tagName === 'INPUT' && (element.type === 'checkbox' || element.type === 'radio')) {
                // Sail draws its own switches; the real checkbox behind one is invisible, so select its label.
                const label = element.closest('label');
                if (label && (label.classList.contains('toggle-label') || !isShown(element))) element = label;
            }
            if (isShown(element)) found.add(element);
        }
        return [...found].map(element => ({ element, rect: element.getBoundingClientRect(),
            penalty: element.classList.contains('bp-desktop-hint') ? 100000 : 0 }));
    }

    // Settings has its tabs beside the page: up and down stay in the column, left and right change column.
    function settingsNeighbours(items, current, direction) {
        const isTab = element => element.classList.contains('settings-tab');
        const inHeader = element => element.id === 'settingsSearchInput' || element.classList.contains('close-x');
        if (isTab(current)) {
            if (direction === 'right') return items.filter(item => !isTab(item.element) && !inHeader(item.element));
            return items.filter(item => isTab(item.element) || direction === 'up' && inHeader(item.element));
        }
        const page = items.filter(item => !isTab(item.element));
        if (direction !== 'left') return page;
        const from = current.getBoundingClientRect();
        const sameRow = page.filter(item => item.rect.bottom > from.top && item.rect.top < from.bottom);
        return pickNext(from, sameRow, 'left') >= 0 ? sameRow : items.filter(item => item.element.matches('.settings-tab.active'));
    }

    function defaultItem(layer, items) {
        const pick = selector => items.find(item => item.element.matches(selector));
        const preferred = {
            select: '.as-opt.selected', dialog: '.sail-dialog-choice, .sail-pick-row, .sail-dialog-primary', 'modal:oskModal': '[data-key="q"]',
            'modal:settingsModal': '.settings-tab.active', 'view:game': '#gpPlayBtn, #gpStopBtn', 'view:library': '.game-card'
        }[layer.key];
        return preferred && pick(preferred)
            || items.find(item => !item.penalty && !item.element.classList.contains('close-x') && !isTextField(item.element)) || items[0];
    }

    function focusItem(element) {
        if (element.tabIndex < 0 && !element.hasAttribute('tabindex')) element.tabIndex = -1;
        element.focus({ preventScroll: true });
        element.scrollIntoView({ block: 'nearest', inline: 'nearest',
            behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }

    // Put the highlight back where it was in this layer: the same element, the same game after the library
    // was redrawn, or whatever is now closest to that spot.
    function restoreFocus(layer) {
        const items = itemsIn(layer);
        if (!items.length) return false;
        const memory = remembered.get(layer.key);
        let target = null;
        if (memory) {
            target = items.find(item => item.element === memory.element)
                || memory.game && items.find(item => item.element.getAttribute('data-master-index') === memory.game)
                || items[nearestTo(memory.rect, items)];
        }
        focusItem((target || defaultItem(layer, items)).element);
        return true;
    }

    function syncLayer(now, immediately = false) {
        const layer = topLayer();
        const known = layerStack.indexOf(layer.key);
        if (known >= 0) layerStack.length = known + 1;
        else {
            layerStack.push(layer.key);
            remembered.delete(layer.key);   // a window opened again starts from its first choice
        }
        const element = document.activeElement;
        if (layer.view) {
            if (!belongsTo(layer, element)) { const target = layer.view.restore(); if (target) layer.view.focus(target); }
            return layer;
        }
        if (belongsTo(layer, element) && isShown(element)) {
            outsideSince = 0;
            remembered.set(layer.key, { element, game: element.getAttribute('data-master-index'), rect: element.getBoundingClientRect() });
            return layer;
        }
        if (!outsideSince) outsideSince = now;
        // Windows fade in, so give a new one a moment before choosing in it.
        if (immediately || now - outsideSince > 60) { if (restoreFocus(layer)) outsideSince = 0; }
        return layer;
    }

    // For code that opens or closes a window: true when the controller decides what gets selected.
    function takeFocus() {
        if (!navigating()) return false;
        syncLayer(window.performance.now(), true);
        return true;
    }

    // ---- the highlight ----
    function drawRing() {
        const element = document.activeElement;
        const show = navigating() && element && element !== body && element.id !== 'oskInput'
            && !element.closest('[data-bp-shell]') && isShown(element);
        if (!ring) {
            if (!show) return;
            ring = document.createElement('div');
            ring.id = 'controllerFocusRing';
            ring.setAttribute('aria-hidden', 'true');
            body.appendChild(ring);
        }
        ring.hidden = !show;
        if (!show) return;
        const rect = element.getBoundingClientRect();
        const radius = Math.min(parseFloat(window.getComputedStyle(element).borderTopLeftRadius) || 6, rect.height / 2);
        const space = element.classList.contains('gp-expandable-header') ? 12 : 4;
        const place = [rect.left - space, rect.top - space, rect.width + space * 2, rect.height + space * 2, radius + space].map(value => Math.round(value * 10) / 10);
        const key = place.join();
        if (ring.dataset.place === key) return;
        ring.dataset.place = key;
        ring.style.transform = `translate(${place[0]}px, ${place[1]}px)`;
        ring.style.width = `${place[2]}px`;
        ring.style.height = `${place[3]}px`;
        ring.style.borderRadius = `${place[4]}px`;
    }

    // ---- what the buttons do ----
    function stepRange(input, direction) {
        const before = input.value;
        if (direction === 'left') input.stepDown(); else input.stepUp();
        const span = (Number(input.max) || 100) - (Number(input.min) || 0);
        const step = Number(input.step) || 1;
        for (let extra = Math.round(span / step / 40) - 1; extra > 0; extra--) { if (direction === 'left') input.stepDown(); else input.stepUp(); }
        if (input.value !== before) { fire(input, 'input'); fire(input, 'change'); }
    }

    function move(direction) {
        const wasNavigating = navigating();
        startNavigating();
        const layer = topLayer();
        const current = document.activeElement;
        if (layer.view) {
            const target = belongsTo(layer, current) ? layer.view.next(current, direction) : layer.view.restore();
            if (target) layer.view.focus(target);
            return;
        }
        if (layer.key === 'viewer' && (direction === 'left' || direction === 'right')) {
            layer.root.querySelector(direction === 'left' ? '.previous' : '.next')?.click();
            return;
        }
        if (!belongsTo(layer, current) || !isShown(current)) { syncLayer(window.performance.now(), true); return; }
        // The first press after using the mouse only shows where the highlight is, unless it is already visible.
        if (!wasNavigating && !(inBigPicture() && current.classList.contains('game-card'))) return;
        if (current.tagName === 'INPUT' && current.type === 'range' && (direction === 'left' || direction === 'right')) { stepRange(current, direction); return; }
        let items = itemsIn(layer).filter(item => item.element !== current);
        if (layer.key === 'modal:settingsModal') items = settingsNeighbours(items, current, direction);
        const next = pickNext(current.getBoundingClientRect(), items, direction);
        // The floating exit button can sit beside the last row instead of below it.
        const target = next >= 0 ? items[next] : direction === 'down' && items.find(item => item.penalty);
        if (target) focusItem(target.element);
    }

    function activate() {
        const layer = topLayer();
        const element = document.activeElement;
        if (!belongsTo(layer, element) || !isShown(element)) { takeFocus(); return; }
        if (isTextField(element)) { if (!element.readOnly && element.id !== 'oskInput') openKeyboard(element); return; }
        if (element.tagName === 'SELECT') { actions.openSelect(element); takeFocus(); return; }
        if (element.tagName === 'INPUT' && element.type === 'range') return;
        element.click();
    }

    function back() {
        const layer = topLayer();
        if (layer.key === 'select') { actions.closeSelect(); takeFocus(); return; }
        if (layer.key === 'menu' || layer.key === 'dialog') {
            document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            return;
        }
        if (layer.key === 'viewer') { layer.root.querySelector('.dl-screenshot-viewer-close').click(); return; }
        if (layer.key.startsWith('modal:')) {
            const close = layer.root.querySelector('.close-x');
            if (close) close.click(); else actions.closeModal(layer.root.id);
            return;
        }
        actions.back();
    }

    function switchSettingsTab(step) {
        const layer = topLayer();
        if (layer.key !== 'modal:settingsModal' && layer.key !== 'modal:pluginSettingsModal') return;
        const tabs = [...layer.root.querySelectorAll('.settings-tab, .plugin-settings-tab')].filter(isShown);
        const current = tabs.findIndex(tab => tab.classList.contains('active') || tab.getAttribute('aria-selected') === 'true');
        if (!tabs.length) return;
        const tab = tabs[(current + step + tabs.length) % tabs.length];
        tab.click();
        focusItem(tab);
    }

    function scroll(amount) {
        const layer = topLayer();
        if (layer.view) { const page = layer.view.scroller(); if (page) page.scrollBy({ top: amount * 22, behavior: 'instant' }); return; }
        let element = belongsTo(layer, document.activeElement) ? document.activeElement : layer.root;
        while (element && element !== document.documentElement) {
            if (element.scrollHeight > element.clientHeight + 4 && /auto|scroll/.test(window.getComputedStyle(element).overflowY)) break;
            element = element.parentElement;
        }
        (element || document.scrollingElement).scrollBy({ top: amount * 22, behavior: 'instant' });
    }

    function press(button, repeat) {
        const layer = topLayer();
        const keyboardOpen = layer.key === 'modal:oskModal';
        if (repeat && !keyboardOpen) return;
        const wasNavigating = navigating();
        startNavigating();
        if (layer.view && VIEW_BUTTONS[button]) { layer.view.press(VIEW_BUTTONS[button]); return; }
        if (button === BUTTON.A) {
            const current = document.activeElement;
            // Never press something that was not highlighted yet.
            if (!wasNavigating && !(inBigPicture() && current && current.classList.contains('game-card'))) { takeFocus(); return; }
            activate();
        } else if (button === BUTTON.B) back();
        else if (button === BUTTON.X) { if (keyboardOpen) erase(); else if (isTextField(document.activeElement)) setField(document.activeElement, document.activeElement.value.slice(0, -1)); }
        else if (button === BUTTON.Y) { if (keyboardOpen) type(' '); }
        else if (button === BUTTON.LB) { if (keyboardOpen) toggleShift(); else switchSettingsTab(-1); }
        else if (button === BUTTON.RB) { if (keyboardOpen) toggleShift(); else switchSettingsTab(1); }
        else if (button === BUTTON.START) { if (keyboardOpen) submitKeyboard(); }
        else if (button === BUTTON.BACK || button === BUTTON.GUIDE) { if (topLayer().key !== 'modal:exitBpModal') actions.toggleBigPicture(); }
    }

    // ---- on-screen keyboard ----
    const field = document.getElementById('oskInput');
    const keys = document.getElementById('oskKeys');
    const shiftButton = document.getElementById('oskShiftBtn');

    function setField(input, value) {
        input.value = value;
        fire(input, 'input');
    }
    function type(text) {
        const limit = field.maxLength > 0 ? field.maxLength : Infinity;
        if (field.value.length + text.length <= limit) field.value += text;
        field.scrollLeft = field.scrollWidth;
    }
    const erase = () => { field.value = field.value.slice(0, -1); };
    function setShift(on) {
        shiftButton.setAttribute('aria-pressed', String(on));
        for (const key of keys.children) key.textContent = on ? key.dataset.key.toUpperCase() : key.dataset.key;
    }
    const toggleShift = () => setShift(shiftButton.getAttribute('aria-pressed') !== 'true');

    function openKeyboard(target) {
        // Either a text box, or { value, title, done } for text that has no box on the page.
        keyboardTarget = target;
        field.type = target.type === 'password' ? 'password' : 'text';
        field.removeAttribute('maxlength');
        if (target.maxLength > 0) field.maxLength = target.maxLength;
        field.value = target.value;
        document.getElementById('oskTitle').textContent = target.title && target.done ? target.title : target.placeholder || target.getAttribute('aria-label') || 'Enter Text';
        if (!keys.children.length) {
            for (const letter of KEY_ROWS.join('')) {
                const key = document.createElement('button');
                key.type = 'button';
                key.className = 'outline osk-key';
                key.dataset.key = letter;
                key.addEventListener('click', () => type(key.textContent));
                keys.appendChild(key);
            }
        }
        setShift(false);
        typedByHand = false;
        actions.openModal('oskModal');
        if (!takeFocus()) field.focus();
    }
    function submitKeyboard() {
        const target = keyboardTarget;
        if (target && target.done) target.done(field.value);
        else if (target && target.isConnected) {
            setField(target, field.value);
            fire(target, 'change');
        }
        closeKeyboard();
    }
    function closeKeyboard() {
        actions.closeModal('oskModal');
        if (keyboardTarget && keyboardTarget.isConnected) keyboardTarget.focus({ preventScroll: true });
        keyboardTarget = null;
        field.value = '';
    }
    shiftButton.addEventListener('click', toggleShift);
    document.getElementById('oskSpaceBtn').addEventListener('click', () => type(' '));
    document.getElementById('oskBkspBtn').addEventListener('click', erase);
    document.getElementById('oskSubmitBtn').addEventListener('click', submitKeyboard);
    field.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); submitKeyboard(); } });

    // A real keyboard types straight into it, whichever key is highlighted; Enter then finishes.
    document.addEventListener('keydown', event => {
        if (!keyboardTarget || document.activeElement === field || event.ctrlKey || event.altKey || event.metaKey || topLayer().key !== 'modal:oskModal') return;
        if (event.key.length === 1) type(event.key);
        else if (event.key === 'Backspace') erase();
        else if (event.key === 'Enter' && typedByHand) submitKeyboard();
        else return;
        typedByHand = true;
        event.preventDefault();
        event.stopPropagation();
    }, true);

    // ---- input ----
    function frame(now) {
        frameId = null;
        try {
            const pads = Array.from(navigator.getGamepads()).filter(Boolean);
            const active = document.hasFocus() && !document.hidden && !opening();
            for (const action of reader.read(pads, now, active)) {
                actions.controllerUsed(pads[0].id);
                if (action.type !== 'scroll' || navigating()) body.classList.add('hide-cursor');
                if (action.type === 'move') move(action.direction);
                else if (action.type === 'scroll') scroll(action.amount);
                else press(action.button, action.repeat);
            }
            if (pads.length && !announced) { announced = true; if (inBigPicture()) actions.controllerConnected(); }
            if (navigating() && active) syncLayer(now);
            drawRing();
            if (!pads.length && !navigating()) return;
        } catch (error) { console.error('Controller navigation failed:', error); }
        run();
    }
    function run() { if (frameId === null) frameId = window.requestAnimationFrame(frame); }

    window.addEventListener('gamepadconnected', run);
    window.addEventListener('gamepaddisconnected', event => {
        if (event.gamepad) reader.forget(event.gamepad.index);
        if (!Array.from(navigator.getGamepads()).some(Boolean)) { announced = false; actions.controllerDisconnected(); }
    });

    function useMouse() {
        body.classList.remove('gamepad-nav-active', 'hide-cursor');
        drawRing();
        clearTimeout(mouseHideTimer);
        if (inBigPicture()) mouseHideTimer = setTimeout(() => { if (inBigPicture()) body.classList.add('hide-cursor'); }, 5000);
    }
    window.addEventListener('mousedown', useMouse);
    window.addEventListener('mousemove', event => {
        // Chromium also reports a "move" when the page scrolls or animates under a mouse nobody touched.
        const moved = !lastMouse || lastMouse.x !== event.screenX || lastMouse.y !== event.screenY;
        const first = !lastMouse;
        lastMouse = { x: event.screenX, y: event.screenY };
        if (moved && !(first && navigating())) useMouse();
    });

    // Arrow keys do the same in Big Picture, for a keyboard or a remote.
    const ARROWS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
    document.addEventListener('keydown', event => {
        if (!inBigPicture() || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
        const element = document.activeElement;
        const direction = ARROWS[event.key];
        if (direction) {
            const sideways = direction === 'left' || direction === 'right';
            if (sideways && element && element.type === 'range') return;
            // In a text box the arrow moves the cursor first, and leaves the box from its start or end.
            if (sideways && isTextField(element) && element.selectionStart !== null) {
                if (element.selectionStart !== element.selectionEnd) return;
                if (element.selectionEnd !== (direction === 'left' ? 0 : element.value.length)) return;
            }
            if (element && element.id === 'oskInput' && sideways) return;
            event.preventDefault();
            if (opening()) return;
            body.classList.add('hide-cursor');
            move(direction);
            run();
            return;
        }
        const name = VIEW_KEYS[event.key.length === 1 ? event.key.toLowerCase() : event.key];
        const layer = name && topLayer();
        if (!layer || opening()) return;
        if (layer.view) {
            event.preventDefault();
            body.classList.add('hide-cursor');
            startNavigating();
            if (!event.repeat) layer.view.press(name);
            run();
        } else if (event.key === 'Escape' && (layer.key.startsWith('modal:') || layer.root === body)) {
            event.preventDefault();
            back();
        }
    });

    if (Array.from(navigator.getGamepads()).some(Boolean)) run();
    return { takeFocus, openKeyboard, closeKeyboard };
}

module.exports = { KEY_ROWS, createPadReader, pickNext, nearestTo, isTextField, installControllerNav };
