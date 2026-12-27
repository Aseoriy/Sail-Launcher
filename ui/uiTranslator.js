'use strict';

// Translates Sail's own interface text into the chosen launcher language.
//
// Sail builds most of its UI in English, much of it in JavaScript after the page loads, so
// translation works on what is on screen: every text node (and placeholder / title /
// aria-label / alt) whose English text is in the language table is swapped for its
// translation, and a MutationObserver does the same for anything added or changed later.
// The English source is remembered per node, so switching languages (or back to English)
// always starts from the original text. Game names, descriptions and other user content
// are never touched (see EXCLUDE), and only whole strings from the table are replaced.
//
// Tables live in ui/i18n/<language>.json as { "English text": "translation" }. Keys with
// {0}, {1}... are patterns: "{0} games selected" matches "12 games selected".

const fs = require('fs');
const path = require('path');

const I18N_DIR = path.join(__dirname, 'i18n');
const LANGUAGES = ['spanish', 'french', 'german', 'japanese', 'koreana', 'schinese'];
const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE', 'NOSCRIPT', 'TITLE']);
// User content and text that must stay as it is.
const EXCLUDE = [
    '[data-no-translate]', '[contenteditable="true"]', '[contenteditable=""]', '[data-uie-orig]',
    '.card-title', '.continue-title', '#gpTitle', '#gpDescContent', '#gpSpecsContent'
].join(',');

function normalizeKey(text) {
    return String(text).replace(/\s+/g, ' ').trim();
}

function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Builds the lookup for one language table. Exported for tests.
function compileTable(raw) {
    const exact = new Map();
    const lower = new Map();
    const patterns = [];
    for (const [source, target] of Object.entries(raw || {})) {
        if (typeof target !== 'string' || !target || target === source) continue;
        const key = normalizeKey(source);
        if (!/\{\d+\}/.test(key)) {
            exact.set(key, target);
            if (!lower.has(key.toLowerCase())) lower.set(key.toLowerCase(), target);
            continue;
        }
        const literals = key.split(/\{\d+\}/);
        const letters = literals.join('').replace(/[^\p{L}]/gu, '');
        // "{0} {1}" and the like would match anything; a unit after one value ("{0} s") is fine.
        if (!letters.length || (letters.length < 3 && literals.length > 2)) continue;
        const order = [];
        // A slot glued to the end of an English word ("game{1}") may be a plural ending: it can be
        // empty, and when it holds "s"/"es" the translation leaves it out (other languages have none).
        const suffixSlots = new Set();
        let body = '';
        let last = 0;
        for (const slot of key.matchAll(/\{(\d+)\}/g)) {
            const index = Number(slot[1]);
            body += escapeRegExp(key.slice(last, slot.index));
            order.push(index);
            if (slot.index > 0 && /\p{L}/u.test(key[slot.index - 1])) { suffixSlots.add(index); body += '(.*?)'; }
            else body += '(.+?)';
            last = slot.index + slot[0].length;
        }
        body += escapeRegExp(key.slice(last));
        const longest = literals.reduce((a, b) => (b.length > a.length ? b : a), '');
        patterns.push({ re: new RegExp('^' + body + '$', 'su'), order, suffixSlots, target, longest, literalLength: literals.join('').length });
    }
    // Longer, more specific patterns first: "Played {0} days ago" before "{0} days ago".
    patterns.sort((a, b) => b.longest.length - a.longest.length || b.literalLength - a.literalLength);
    return { exact, lower, patterns };
}

// Lines Sail glues together from several pieces ("Local setup required • 7.9 hrs").
const SEPARATORS = [' • ', ' · ', ' | '];

// Translates one string with a compiled table; returns null when it has no translation.
function translateText(table, text) {
    if (!table || text == null) return null;
    const value = String(text);
    if (!/\p{L}/u.test(value)) return null;
    let prefix = '';
    let suffix = '';
    const core = value.replace(/^[\s\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\uFE0F\u200D\u20E3]+/u, m => { prefix = m; return ''; })
        .replace(/[\s\p{Extended_Pictographic}\uFE0F\u200D]+$/u, m => { suffix = m; return ''; });
    if (!core) return null;
    const out = translateCore(table, normalizeKey(core), 0);
    return out === null ? null : prefix + out + suffix;
}

function translateCore(table, key, depth) {
    const hit = table.exact.get(key);
    if (hit !== undefined) return hit;
    // Same words in another case ("Last played yesterday", "Never played" vs "Never Played").
    const anyCase = table.lower.get(key.toLowerCase());
    if (anyCase !== undefined) return anyCase;
    const patterned = translatePattern(table, key, depth);
    if (patterned !== null) return patterned;
    if (depth < 3) {
        for (const separator of SEPARATORS) {
            if (!key.includes(separator)) continue;
            let changed = false;
            const pieces = key.split(separator).map(piece => {
                const done = /\p{L}/u.test(piece) ? translateCore(table, piece, depth + 1) : null;
                if (done !== null) changed = true;
                return done !== null ? done : piece;
            });
            if (changed) return pieces.join(separator);
        }
    }
    return null;
}

function translatePattern(table, key, depth) {
    for (const pattern of table.patterns) {
        if (pattern.longest && !key.includes(pattern.longest)) continue;
        const match = pattern.re.exec(key);
        if (!match) continue;
        // A short pattern must not swallow a whole sentence ("{0} required." vs a long message):
        // long values must have a translation of their own, unless the pattern's words are a fair
        // share of the text.
        const values = match.slice(1);
        // Values never run across the separators of a glued line; those pieces are done one by one.
        if (values.some(value => SEPARATORS.some(separator => value.includes(separator)))) continue;
        if (pattern.literalLength < key.length * 0.3
            && values.some(value => value.length > 40 && !table.exact.has(normalizeKey(value)))) continue;
        const parts = pattern.order.map((placeholder, i) => {
            const part = match[i + 1];
            if (pattern.suffixSlots.has(placeholder) && /^(s|es)?$/.test(part)) return { placeholder, text: '' };
            // Values are often pieces of UI text themselves ("1.6 hrs" in "{0} played").
            const inner = depth < 3 && /\p{L}/u.test(part) ? translateCore(table, normalizeKey(part), depth + 1) : null;
            return { placeholder, text: inner !== null ? inner : part };
        });
        return pattern.target.replace(/\{(\d+)\}/g, (m, n) => {
            const found = parts.find(part => part.placeholder === Number(n));
            return found ? found.text : m;
        });
    }
    return null;
}

function loadTable(language) {
    if (!LANGUAGES.includes(language)) return null;
    try {
        return compileTable(JSON.parse(fs.readFileSync(path.join(I18N_DIR, language + '.json'), 'utf8')));
    } catch (error) {
        console.warn('[i18n] could not load', language, error && error.message);
        return null;
    }
}

function createTranslator(doc) {
    const tables = new Map();
    let language = 'english';
    let table = null;
    let observer = null;
    const textSource = new WeakMap(); // Text node -> { source, shown }
    const attrSource = new WeakMap(); // Element -> { [attr]: { source, shown } }

    function excluded(element) {
        if (!element) return true;
        if (SKIP_TAGS.has(element.tagName)) return true;
        return !!(element.closest && element.closest(EXCLUDE));
    }

    function translateNode(node) {
        const record = textSource.get(node);
        const current = node.data;
        const source = record && current === record.shown ? record.source : current;
        const out = table ? (translateText(table, source) ?? source) : source;
        if (out !== current) node.data = out;
        if (out !== source) textSource.set(node, { source, shown: out });
        else if (record) textSource.delete(node);
    }

    function translateAttributes(element) {
        let records = attrSource.get(element);
        for (const attr of ATTRS) {
            if (!element.hasAttribute(attr)) continue;
            const current = element.getAttribute(attr);
            const record = records && records[attr];
            const source = record && current === record.shown ? record.source : current;
            const out = table ? (translateText(table, source) ?? source) : source;
            if (out !== current) element.setAttribute(attr, out);
            if (out !== source) {
                if (!records) { records = {}; attrSource.set(element, records); }
                records[attr] = { source, shown: out };
            } else if (record) delete records[attr];
        }
    }

    function translateTree(root) {
        if (!root) return;
        if (root.nodeType === 3) {
            if (!excluded(root.parentElement)) translateNode(root);
            return;
        }
        if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
        const start = root.nodeType === 9 ? root.documentElement : root;
        if (!start || (start.nodeType === 1 && excluded(start))) return;
        const walker = doc.createTreeWalker(start, 5 /* SHOW_ELEMENT | SHOW_TEXT */, {
            acceptNode(node) {
                if (node.nodeType === 1) {
                    if (SKIP_TAGS.has(node.tagName) || (node.matches && node.matches(EXCLUDE))) return 2; // reject subtree
                    return 1;
                }
                return 1;
            }
        });
        if (start.nodeType === 1) translateAttributes(start);
        let node = walker.nextNode();
        while (node) {
            if (node.nodeType === 3) translateNode(node);
            else translateAttributes(node);
            node = walker.nextNode();
        }
    }

    function onMutations(records) {
        for (const record of records) {
            if (record.type === 'childList') {
                record.addedNodes.forEach(node => {
                    if (node.nodeType === 3) { if (!excluded(node.parentElement)) translateNode(node); }
                    else if (node.nodeType === 1 && !excluded(node.parentElement || node)) translateTree(node);
                });
            } else if (record.type === 'characterData') {
                const node = record.target;
                if (node.isConnected && !excluded(node.parentElement)) translateNode(node);
            } else if (record.type === 'attributes') {
                const element = record.target;
                if (!excluded(element)) translateAttributes(element);
            }
        }
        // Drop the records our own changes just queued.
        if (observer) observer.takeRecords();
    }

    function watch(on) {
        if (on && !observer && doc.body) {
            observer = new doc.defaultView.MutationObserver(onMutations);
            observer.observe(doc.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
        } else if (!on && observer) {
            observer.disconnect();
            observer = null;
        }
    }

    function setLanguage(next) {
        const wanted = LANGUAGES.includes(next) ? next : 'english';
        if (wanted !== 'english' && !tables.has(wanted)) tables.set(wanted, loadTable(wanted));
        const nextTable = wanted === 'english' ? null : tables.get(wanted);
        if (wanted === language && nextTable === table) return;
        language = wanted;
        table = nextTable;
        if (observer) observer.takeRecords();
        // English: put every remembered original back, then stop watching (no cost).
        translateTree(doc.body);
        watch(!!table);
    }

    return {
        setLanguage,
        get language() { return language; },
        // For code that builds text and wants it translated straight away (e.g. native dialogs).
        t(text) { return table ? (translateText(table, text) ?? String(text)) : String(text); },
        refresh(root) { if (table) translateTree(root || doc.body); }
    };
}

module.exports = { createTranslator, compileTable, translateText, normalizeKey, LANGUAGES };
