'use strict';

// Per-plugin settings. A plugin lists the options it has in plugin.json ("settings": [...]); Sail draws the dialog,
// keeps the values on this PC and hands the plugin a small object to read them and react when they change.
//
//   { "id": "colors",  "type": "toggle", "label": "Steam colours", "description": "...", "default": true }
//   { "id": "buttons", "type": "select", "label": "Action buttons", "default": "menu",
//     "options": [{ "value": "menu", "label": "In the menu bar" }, { "value": "header", "label": "On the page" }] }
//   { "id": "count",   "type": "number", "label": "Games shown", "default": 5, "min": 1, "max": 10, "step": 1, "slider": true }
//   { "id": "name",    "type": "text",   "label": "Nickname", "default": "", "maxLength": 40 }
//   { "id": "picture", "type": "image",  "label": "Background image", "default": "" }   (6.1.0: a path or https link, with Browse…)
//   { "id": "tint",    "type": "color",  "label": "Tint", "default": "" }   (6.1.0: '' or #rrggbb, with a color wheel;
//     "beside": "<id of a toggle>" puts the wheel in that toggle's row instead of a row of its own)
//   { "type": "heading", "label": "Appearance" }
//
// 6.5.0: a heading starts a card, and "tab": "<name>" puts it on a tab (the headings after it stay on that tab). A heading
// takes a "description" too. Any entry can have "showIf": { "id": "<option>", "is": <value or list of values> }: it is only
// shown while that option has that value. A number takes a "unit" ("%"), a choice of a select a "color" (#rrggbb), and a
// text option with "preview": true shows the picture or video it links to. Older versions of Sail ignore all of these.

const TYPES = new Set(['toggle', 'select', 'number', 'text', 'image', 'color', 'heading']);
const ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const LIMITS = { fields: 64, options: 50, label: 120, tab: 40, unit: 8, description: 400, text: 500, optionValue: 80, image: 2000 };
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp'];
// With "media": "any" an image setting's Browse also offers videos.
const VIDEO_EXTENSIONS = ['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv'];

// An image setting holds a local file path or an https link. Quotes from Windows' "Copy as path" are dropped;
// anything else becomes ''. Whether the file exists is the plugin's business (it may be on a drive that is away).
function imageValue(value) {
    if (typeof value !== 'string') return '';
    const clean = value.trim().replace(/^"(.*)"$/s, '$1').trim();
    if (!clean || clean.length > LIMITS.image || /[\u0000-\u001f]/.test(clean)) return '';
    if (/^https:\/\//i.test(clean)) return clean;
    if (/^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(clean)) return clean;
    return '';
}

// A color setting holds '' (none chosen) or a #rrggbb color, lower case.
function colorValue(value) {
    if (typeof value !== 'string') return '';
    const clean = value.trim().toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(clean)) return clean;
    if (/^#[0-9a-f]{3}$/.test(clean)) return '#' + clean.slice(1).split('').map(c => c + c).join('');
    return '';
}

const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const finite = value => typeof value === 'number' && Number.isFinite(value);

// { "id": "sound", "is": true } or { "id": "fit", "is": ["cover", "contain"] }; anything else means always shown.
function showIfOf(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) return null;
    const is = (Array.isArray(raw.is) ? raw.is : [raw.is]).filter(value => ['string', 'number', 'boolean'].includes(typeof value)).slice(0, LIMITS.options);
    return is.length ? { id: raw.id, is } : null;
}

// Turns whatever a manifest holds into a list of fields that are safe to draw and to store against.
function normalizeSchema(raw) {
    if (!Array.isArray(raw)) return [];
    const fields = [];
    const seen = new Set();
    for (const entry of raw) {
        if (fields.length >= LIMITS.fields) break;
        if (!entry || typeof entry !== 'object' || !TYPES.has(entry.type)) continue;
        const label = text(entry.label, LIMITS.label);
        const showIf = showIfOf(entry.showIf);
        if (entry.type === 'heading') {
            if (!label) continue;
            const heading = { type: 'heading', label };
            const tab = text(entry.tab, LIMITS.tab);
            const description = text(entry.description, LIMITS.description);
            if (tab) heading.tab = tab;
            if (description) heading.description = description;
            if (showIf) heading.showIf = showIf;
            fields.push(heading);
            continue;
        }
        if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id) || seen.has(entry.id) || !label) continue;
        const field = { id: entry.id, type: entry.type, label, description: text(entry.description, LIMITS.description) };
        // "keepOnReset": true keeps the value when every setting is reset (for what the user picked, like a file).
        if (entry.keepOnReset === true) field.keepOnReset = true;
        if (showIf) field.showIf = showIf;
        if (entry.type === 'toggle') {
            field.default = entry.default === true;
        } else if (entry.type === 'select') {
            field.options = (Array.isArray(entry.options) ? entry.options : [])
                .slice(0, LIMITS.options)
                .map(option => option && typeof option === 'object'
                    ? { value: text(String(option.value ?? ''), LIMITS.optionValue), label: text(String(option.label ?? option.value ?? ''), LIMITS.label), ...(colorValue(option.color) ? { color: colorValue(option.color) } : {}) }
                    : null)
                .filter(option => option && option.value && option.label);
            if (!field.options.length) continue;
            field.default = field.options.some(option => option.value === entry.default) ? entry.default : field.options[0].value;
        } else if (entry.type === 'number') {
            field.min = finite(entry.min) ? entry.min : 0;
            field.max = finite(entry.max) && entry.max >= field.min ? entry.max : Math.max(field.min, 100);
            field.step = finite(entry.step) && entry.step > 0 ? entry.step : 1;
            field.slider = entry.slider === true;
            if (text(entry.unit, LIMITS.unit)) field.unit = text(entry.unit, LIMITS.unit);
            field.default = coerceValue({ type: 'number', min: field.min, max: field.max, step: field.step, default: field.min }, entry.default);
        } else if (entry.type === 'image') {
            field.media = entry.media === 'any' ? 'any' : 'image';
            field.default = imageValue(entry.default);
        } else if (entry.type === 'color') {
            field.default = colorValue(entry.default);
            if (typeof entry.beside === 'string' && ID_PATTERN.test(entry.beside)) field.beside = entry.beside;
        } else {
            if (entry.preview === true) field.preview = true;
            field.maxLength = finite(entry.maxLength) ? Math.max(1, Math.min(LIMITS.text, Math.floor(entry.maxLength))) : 200;
            field.default = text(typeof entry.default === 'string' ? entry.default : '', field.maxLength);
        }
        seen.add(field.id);
        fields.push(field);
    }
    return fields;
}

// Returns a value that is valid for the field. Anything that is not falls back to the field's default.
function coerceValue(field, value) {
    switch (field.type) {
        case 'toggle':
            return typeof value === 'boolean' ? value : field.default === true;
        case 'select':
            return field.options.some(option => option.value === value) ? value : field.default;
        case 'number': {
            const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
            if (!finite(number)) return finite(field.default) ? field.default : field.min;
            const stepped = Math.round((number - field.min) / field.step) * field.step + field.min;
            const places = (String(field.step).split('.')[1] || '').length;
            return Number(Math.min(field.max, Math.max(field.min, stepped)).toFixed(places));
        }
        case 'text':
            return typeof value === 'string' ? value.slice(0, field.maxLength) : field.default;
        case 'image':
            return typeof value === 'string' ? imageValue(value) : field.default;
        case 'color':
            return typeof value === 'string' ? colorValue(value) : field.default;
        default:
            return undefined;
    }
}

// Folder names come from disk; keep the settings file inside the settings folder whatever the name is.
function fileNameFor(folder) {
    const name = String(folder || '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_');
    return name && name.length <= 120 ? `${name}.json` : '';
}

function createPluginSettingsStore({ fs, path, getDirectory, setTimer = setTimeout, clearTimer = clearTimeout, delay = 150 }) {
    const entries = new Map();
    const pending = new Set();
    let timer = null;

    function fileFor(folder) {
        const directory = getDirectory();
        const name = fileNameFor(folder);
        return directory && name ? path.join(directory, name) : '';
    }
    function load(folder) {
        const file = fileFor(folder);
        if (!file) return {};
        try {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
            return parsed && typeof parsed === 'object' && parsed.values && typeof parsed.values === 'object' && !Array.isArray(parsed.values) ? { ...parsed.values } : {};
        } catch (_) { return {}; /* Missing or damaged: start from the defaults. The file is only replaced when something is changed. */ }
    }
    function write(folder) {
        const entry = entries.get(folder);
        const file = fileFor(folder);
        if (!entry || !file) return;
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            const temporary = `${file}.${process.pid}.tmp`;
            fs.writeFileSync(temporary, JSON.stringify({ version: 1, values: entry.values }, null, 2));
            fs.renameSync(temporary, file);
        } catch (error) { console.error('[Plugin settings] Could not save settings for', folder, error); }
    }
    function schedule(folder) {
        pending.add(folder);
        if (timer) return;
        timer = setTimer(flush, delay);
    }
    function flush() {
        if (timer) { clearTimer(timer); timer = null; }
        for (const folder of Array.from(pending)) write(folder);
        pending.clear();
    }
    function entryFor(folder) {
        if (!entries.has(folder)) entries.set(folder, { schema: [], values: load(folder), listeners: new Set(), observers: new Set() });
        return entries.get(folder);
    }
    const fieldOf = (entry, id) => entry.schema.find(field => field.id === id && field.type !== 'heading');

    // Called whenever a plugin is (re)discovered: its manifest decides which options exist.
    function register(folder, rawSchema) {
        const entry = entryFor(folder);
        entry.schema = normalizeSchema(rawSchema);
        return entry.schema;
    }
    const schema = folder => (entries.get(folder) || { schema: [] }).schema;
    const hasSettings = folder => schema(folder).some(field => field.type !== 'heading');

    function announce(entry, id) {
        const field = fieldOf(entry, id);
        if (!field) return;
        const value = valueOf(entry, field);
        const all = allOf(entry);
        for (const listener of Array.from(entry.listeners)) { try { listener(id, value, all); } catch (error) { console.error('[Plugin settings] listener failed', error); } }
        for (const observer of Array.from(entry.observers)) { try { observer(id, value, all); } catch (error) { console.error('[Plugin settings] observer failed', error); } }
    }
    const valueOf = (entry, field) => Object.prototype.hasOwnProperty.call(entry.values, field.id) ? coerceValue(field, entry.values[field.id]) : field.default;
    const allOf = entry => Object.fromEntries(entry.schema.filter(field => field.type !== 'heading').map(field => [field.id, valueOf(entry, field)]));

    function set(folder, id, value) {
        const entry = entryFor(folder);
        const field = fieldOf(entry, id);
        if (!field) return false;
        const next = coerceValue(field, value);
        if (valueOf(entry, field) === next && Object.prototype.hasOwnProperty.call(entry.values, id)) return true;
        entry.values[id] = next;
        schedule(folder);
        announce(entry, id);
        return true;
    }
    function reset(folder, id) {
        const entry = entryFor(folder);
        // Resetting everything leaves options marked keepOnReset alone; naming one resets it whatever it is.
        const ids = id === undefined ? entry.schema.filter(field => field.type !== 'heading' && !field.keepOnReset).map(field => field.id) : [id];
        for (const key of ids) {
            if (!fieldOf(entry, key) || !Object.prototype.hasOwnProperty.call(entry.values, key)) continue;
            delete entry.values[key];
            schedule(folder);
            announce(entry, key);
        }
    }

    // Replaces a dropdown's choices while Sail runs (for example a list of installed layouts). The stored value is
    // kept; while it isn't one of the choices, reading it gives the field's default.
    function setChoices(folder, id, options) {
        const entry = entryFor(folder);
        const index = entry.schema.findIndex(field => field.id === id && field.type === 'select');
        if (index < 0) return false;
        const [field] = normalizeSchema([{ ...entry.schema[index], options }]);
        if (!field) return false;
        entry.schema[index] = { ...field, default: field.options.some(option => option.value === entry.schema[index].default) ? entry.schema[index].default : field.default };
        return true;
    }

    // What a plugin receives. `extras` lets the launcher add things such as open().
    function controller(folder, extras = {}) {
        const entry = entryFor(folder);
        return {
            get: id => { const field = fieldOf(entry, id); return field ? valueOf(entry, field) : undefined; },
            getAll: () => allOf(entry),
            set: (id, value) => set(folder, id, value),
            reset: id => reset(folder, id),
            isSet: id => !!fieldOf(entry, id) && Object.prototype.hasOwnProperty.call(entry.values, id),
            onChange: callback => { if (typeof callback !== 'function') return () => {}; entry.listeners.add(callback); return () => entry.listeners.delete(callback); },
            setChoices: (id, options) => setChoices(folder, id, options),
            ...extras
        };
    }
    // The settings dialog watches a plugin too, so it can redraw when the plugin changes a value itself.
    function observe(folder, callback) { const entry = entryFor(folder); entry.observers.add(callback); return () => entry.observers.delete(callback); }
    // A plugin that is stopped or reloaded must not keep receiving changes.
    function dropListeners(folder) { const entry = entries.get(folder); if (entry) entry.listeners.clear(); }
    function remove(folder) {
        flush();
        entries.delete(folder);
        const file = fileFor(folder);
        try { if (file) fs.rmSync(file, { force: true }); } catch (error) { console.error('[Plugin settings] Could not remove settings for', folder, error); }
    }
    return { register, schema, hasSettings, controller, observe, dropListeners, remove, flush, set, reset, get: (folder, id) => controller(folder).get(id), getAll: folder => allOf(entryFor(folder)) };
}

// Draws the controls for one plugin into a container: a card for each heading, a row for each option. Every change is
// saved straight away. All in `options` is optional:
//   pickImage(field)   opens a file picker and resolves to a path, or null when cancelled
//   tabs               an element for the tab buttons, used when the headings name more than one tab
//   previewUrl(value)  the address to show a chosen picture or video from
//   animate            SailMotion.animate, for changing tabs
function renderPluginSettingsForm(doc, container, store, folder, options = {}) {
    const make = (tag, props = {}, children = []) => {
        const node = doc.createElement(tag);
        for (const [key, value] of Object.entries(props)) {
            if (value === undefined || value === null || value === false) continue;
            if (key === 'text') node.textContent = value;
            else if (key === 'class') node.className = value;
            else node.setAttribute(key, value === true ? '' : String(value));
        }
        for (const child of [].concat(children)) if (child) node.append(child);
        return node;
    };
    const schema = store.schema(folder);
    const known = new Set(schema.map(field => field.id).filter(Boolean));
    const controls = new Map();     // id -> { input, show(value) }
    const rowsById = new Map();
    const undos = new Map();
    const previews = [];
    const values = store.getAll(folder);

    // The color wheel: a round swatch (a rainbow wheel while no color is chosen) and a button to go back to none.
    const colorPicker = field => {
        const input = make('input', { type: 'color', id: `pluginSetting-${field.id}`, title: `${field.label}: choose a color`, 'aria-label': field.label });
        const reset = make('button', { type: 'button', class: 'plugin-setting-color-reset', title: `${field.label}: none`, 'aria-label': `${field.label}: none`, text: '×' });
        const box = make('span', { class: 'plugin-setting-color' }, [input, reset]);
        const show = value => { input.value = value || '#ffffff'; box.classList.toggle('unset', !value); reset.hidden = !value; };
        show(values[field.id]);
        let timer = null;
        input.addEventListener('input', () => { clearTimeout(timer); box.classList.remove('unset'); reset.hidden = false; timer = setTimeout(() => store.set(folder, field.id, input.value), 120); });
        input.addEventListener('change', () => { clearTimeout(timer); store.set(folder, field.id, input.value); });
        reset.addEventListener('click', event => { event.preventDefault(); clearTimeout(timer); store.set(folder, field.id, ''); show(''); });
        input.addEventListener('click', event => event.stopPropagation());
        return { input, box, show };
    };
    // Few, short choices are buttons beside each other; the rest is a dropdown.
    const choiceButtons = field => {
        const buttons = field.options.map(option => {
            const button = make('button', { type: 'button', class: 'outline plugin-setting-choice' }, [
                option.color ? make('span', { class: 'plugin-setting-dot', style: `background:${option.color}`, 'aria-hidden': 'true' }) : null,
                make('span', { text: option.label })]);
            button.addEventListener('click', () => { store.set(folder, field.id, option.value); show(option.value); });
            return button;
        });
        const show = value => buttons.forEach((button, index) => button.setAttribute('aria-pressed', String(field.options[index].value === value)));
        const input = make('div', { class: 'plugin-setting-choices', role: 'group', id: `pluginSetting-${field.id}`, 'aria-label': field.label }, buttons);
        show(values[field.id]);
        return { input, show };
    };
    const fewChoices = field => field.options.length > 1 && field.options.length <= 5
        && field.options.every(option => option.label.length <= 18) && field.options.reduce((sum, option) => sum + option.label.length + 4, 0) <= 52;
    const preview = field => {
        if (typeof options.previewUrl !== 'function') return null;
        const box = make('div', { class: 'plugin-setting-preview' });
        let shown = null;
        const stop = () => { if (shown && shown.tagName === 'VIDEO') { shown.removeAttribute('src'); shown.load(); } shown = null; };
        const show = value => {
            stop();
            const address = value ? options.previewUrl(value) : '';
            const empty = message => box.replaceChildren(make('span', { text: message }));
            if (!address) { empty('Nothing chosen yet'); return; }
            const video = VIDEO_EXTENSIONS.includes((/\.([a-z0-9]+)(?:[?#].*)?$/i.exec(value) || ['', ''])[1].toLowerCase());
            const media = shown = video ? make('video', { preload: 'metadata' }) : make('img', { alt: '', decoding: 'async' });
            if (video) media.muted = true;
            media.addEventListener('error', () => { if (shown === media) empty('No preview for this one'); });
            media.setAttribute('src', address);
            box.replaceChildren(media);
        };
        show(values[field.id]);
        previews.push(stop);
        return { box, show };
    };

    function rowFor(field) {
        const id = `pluginSetting-${field.id}`;
        if (field.type === 'color') {
            const picker = colorPicker(field);
            controls.set(field.id, picker);
            const host = field.beside && rowsById.get(field.beside);
            if (host) { host.append(picker.box); return null; }
            return line(field, picker.box, picker.input.id);
        }
        let input;
        let show = value => { input.value = value; };
        if (field.type === 'toggle') {
            input = make('input', { type: 'checkbox', id });
            input.checked = values[field.id] === true;
            input.addEventListener('change', () => store.set(folder, field.id, input.checked));
            controls.set(field.id, { input, show: value => { input.checked = value === true; } });
            // The switch comes after its checkbox; the styles put the text first.
            return make('label', { class: 'toggle-label plugin-setting', for: id }, [input, make('div', { class: 'toggle-switch' }), textOf(field)]);
        }
        if (field.type === 'select') {
            if (fewChoices(field)) {
                const choices = choiceButtons(field);
                controls.set(field.id, choices);
                return line(field, choices.input);
            }
            input = make('select', { id }, field.options.map(option => make('option', { value: option.value, text: option.label })));
            input.value = values[field.id];
            input.addEventListener('change', () => store.set(folder, field.id, input.value));
            controls.set(field.id, { input, show });
            return line(field, input, id);
        }
        if (field.type === 'number') {
            input = make('input', { type: field.slider ? 'range' : 'number', id, min: field.min, max: field.max, step: field.step });
            const unit = field.unit ? make('span', { class: 'plugin-setting-readout', text: field.unit }) : null;
            const readout = field.slider ? make('span', { class: 'plugin-setting-readout' }) : unit;
            const read = value => { if (field.slider) readout.textContent = `${value}${!field.unit || field.unit === '%' ? '' : ' '}${field.unit || ''}`; };
            show = value => { input.value = value; read(value); };
            show(values[field.id]);
            input.addEventListener('input', () => read(input.value));
            input.addEventListener('change', () => { store.set(folder, field.id, Number(input.value)); show(store.get(folder, field.id)); });
            controls.set(field.id, { input, show });
            return line(field, make('div', { class: 'plugin-setting-number' }, [input, readout]), id);
        }
        const picture = field.type === 'image' || field.preview ? preview(field) : null;
        input = make('input', { type: 'text', id, maxlength: field.type === 'image' ? LIMITS.image : field.maxLength, spellcheck: 'false',
            placeholder: field.type !== 'image' ? null : field.media === 'any' ? 'Choose a picture or video, or paste a file path or https link' : 'Choose a picture, or paste a file path or https link' });
        input.value = values[field.id];
        const commit = value => { store.set(folder, field.id, value); input.value = store.get(folder, field.id); };
        input.addEventListener('change', () => commit(input.value));
        controls.set(field.id, { input, show, always: picture ? picture.show : null });
        let control = input;
        if (field.type === 'image') {
            const browse = make('button', { type: 'button', class: 'outline', text: 'Browse…' });
            browse.disabled = typeof options.pickImage !== 'function';
            browse.addEventListener('click', async () => {
                try { const picked = await options.pickImage(field); if (picked) commit(picked); } catch (error) { console.error('[Plugin settings] picker failed', error); }
            });
            const clear = make('button', { type: 'button', class: 'outline', text: 'Clear' });
            clear.addEventListener('click', () => commit(''));
            control = make('div', { class: 'plugin-setting-image' }, [input, browse, clear]);
        }
        return make('div', { class: 'plugin-setting wide' }, [picture && picture.box, textOf(field, id), control]);
    }
    // The name of an option with its explanation, and a button back to the default while it is something else.
    function textOf(field, forId) {
        const undo = make('button', { type: 'button', class: 'outline plugin-setting-undo', title: 'Back to the default', 'aria-label': `${field.label}: back to the default`, text: '↺' });
        undo.addEventListener('click', event => {
            event.preventDefault();
            store.reset(folder, field.id);
            const { input } = controls.get(field.id);
            const next = input.tagName === 'DIV' ? input.children[0] : input;
            if (next && typeof next.focus === 'function') next.focus({ preventScroll: true });
        });
        if (field.type !== 'image') undos.set(field.id, { undo, standard: field.default });
        undo.hidden = field.type === 'image' || values[field.id] === field.default;
        return make('span', { class: 'plugin-setting-text' }, [
            make('span', { class: 'plugin-setting-name' }, [make(forId ? 'label' : 'span', { class: 'plugin-setting-label', for: forId, text: field.label }), undo]),
            field.description ? make('small', { class: 'plugin-setting-hint', text: field.description }) : null]);
    }
    const line = (field, control, forId) => make('div', { class: 'plugin-setting' }, [textOf(field, forId), control]);

    // Cards, and the tab each one is on. A heading without a tab stays on the one before it.
    const cards = [];
    let tab = '';
    for (const field of schema) {
        if (field.type === 'heading') {
            tab = field.tab || tab;
            cards.push({ tab, heading: field, rows: [] });
            continue;
        }
        if (!cards.length) cards.push({ tab, heading: null, rows: [] });
        const row = rowFor(field);
        if (!row) continue;
        rowsById.set(field.id, row);
        cards[cards.length - 1].rows.push({ field, row });
    }
    const filled = cards.filter(card => card.rows.length);
    for (const card of filled) {
        card.node = make('section', { class: 'plugin-setting-card' }, [
            card.heading ? make('h4', { class: 'plugin-setting-heading', text: card.heading.label }) : null,
            card.heading && card.heading.description ? make('p', { class: 'plugin-setting-hint', text: card.heading.description }) : null,
            ...card.rows.map(({ row }) => row)]);
    }
    const names = [...new Set(filled.map(card => card.tab || 'General'))];
    const tabbed = !!options.tabs && names.length > 1;
    const pages = (tabbed ? names : ['']).map((name, index) => {
        const mine = tabbed ? filled.filter(card => (card.tab || 'General') === name) : filled;
        const node = make('div', { class: 'plugin-setting-page', role: tabbed ? 'tabpanel' : null, id: `pluginSettingPage${index}`, 'aria-labelledby': tabbed ? `pluginSettingTab${index}` : null }, mine.map(card => card.node));
        const button = tabbed ? make('button', { type: 'button', class: 'outline plugin-settings-tab', role: 'tab', id: `pluginSettingTab${index}`, 'aria-controls': `pluginSettingPage${index}`, text: name }) : null;
        const page = { cards: mine, node, button };
        if (button) button.addEventListener('click', () => open(page, true));
        return page;
    });
    let current = null;
    function open(page, moving) {
        if (page === current) return;
        current = page;
        for (const other of pages) {
            other.node.hidden = other !== page;
            if (!other.button) continue;
            other.button.setAttribute('aria-selected', String(other === page));
            other.button.setAttribute('tabindex', other === page ? '0' : '-1');
        }
        container.scrollTop = 0;
        if (moving && typeof options.animate === 'function') options.animate(page.node, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], 180);
    }
    const onKey = event => {
        const usable = pages.filter(page => !page.button.hidden);
        const at = usable.indexOf(current);
        const to = { ArrowRight: (at + 1) % usable.length, ArrowLeft: (at - 1 + usable.length) % usable.length, Home: 0, End: usable.length - 1 }[event.key];
        if (to === undefined) return;
        event.preventDefault();
        open(usable[to], true);
        usable[to].button.focus();
    };
    if (options.tabs) {
        options.tabs.replaceChildren(...pages.map(page => page.button).filter(Boolean));
        options.tabs.hidden = !tabbed;
        if (tabbed) options.tabs.addEventListener('keydown', onKey);
    }
    // "showIf": what does not apply right now is not shown, nor is a card or tab with nothing left on it.
    const applies = entry => {
        const rule = entry && entry.showIf;
        return !rule || !known.has(rule.id) || rule.is.includes(store.get(folder, rule.id));
    };
    function arrange() {
        for (const page of pages) {
            for (const card of page.cards) {
                let any = false;
                for (const { field, row } of card.rows) { row.hidden = !applies(field); any = any || !row.hidden; }
                card.node.hidden = !any || !applies(card.heading);
            }
            if (page.button) page.button.hidden = page.cards.every(card => card.node.hidden);
        }
        if (!current || (current.button && current.button.hidden)) { const first = pages.find(page => !page.button || !page.button.hidden) || pages[0]; if (first) open(first, false); }
    }
    arrange();
    container.replaceChildren(...pages.map(page => page.node));

    // Keep the controls in step when the plugin (or a reset) changes a value.
    const stop = store.observe(folder, (id, value) => {
        const control = controls.get(id);
        if (control) {
            if (doc.activeElement !== control.input) control.show(value);
            if (control.always) control.always(value);
        }
        const undo = undos.get(id);
        if (undo) undo.undo.hidden = value === undo.standard;
        arrange();
    });
    return {
        tabbed,
        destroy() {
            stop();
            for (const end of previews) end();
            if (options.tabs) options.tabs.removeEventListener('keydown', onKey);
        }
    };
}

module.exports = { normalizeSchema, coerceValue, imageValue, colorValue, fileNameFor, createPluginSettingsStore, renderPluginSettingsForm, LIMITS, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS };
