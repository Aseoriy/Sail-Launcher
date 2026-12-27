'use strict';

// The page a mod's author wrote, made safe to show. This window can use Node, so a stranger's HTML never enters the
// document: it is parsed into a document of its own, where nothing runs or loads, and built again here from the few
// tags and attributes below. Everything else is left out.

const COPIED = new Set(['P', 'BR', 'HR', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'DEL', 'INS', 'MARK', 'SMALL', 'SUB', 'SUP', 'CODE', 'PRE', 'KBD', 'BLOCKQUOTE',
    'UL', 'OL', 'LI', 'DL', 'DT', 'DD', 'DETAILS', 'SUMMARY', 'TABLE', 'CAPTION', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TH', 'TD', 'DIV', 'SPAN']);
// The page already has its own h1 to h3.
const HEADINGS = { H1: 'h3', H2: 'h3', H3: 'h4', H4: 'h4', H5: 'h5', H6: 'h5' };
// Left out together with what is in them. Any other tag is left out, but its contents stay.
const DROPPED = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'FRAME', 'FRAMESET', 'NOFRAMES', 'OBJECT', 'EMBED', 'APPLET', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'MATH', 'CANVAS', 'VIDEO', 'AUDIO',
    'SOURCE', 'TRACK', 'FORM', 'INPUT', 'BUTTON', 'SELECT', 'OPTION', 'TEXTAREA', 'DIALOG', 'PORTAL', 'WEBVIEW', 'LINK', 'META', 'BASE', 'TITLE', 'HEAD', 'XMP', 'PLAINTEXT', 'SLOT']);
const MAX_NODES = 6000, MAX_DEPTH = 40, MAX_IMAGES = 80, MAX_TEXT = 400000;

/** An https address, or ''. An http one is asked for over https instead. */
function webAddress(value) {
    const text = String(value || '').trim();
    if (!/^https?:\/\//i.test(text) || text.length > 4096) return '';
    try {
        const url = new URL(text);
        if (url.protocol === 'http:') url.protocol = 'https:';
        return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
    } catch (_) { return ''; }
}

const whole = (value, max) => { const text = String(value || '').trim(); return /^\d{1,5}(?:px)?$/.test(text) && parseInt(text, 10) > 0 ? Math.min(max, parseInt(text, 10)) : 0; };

/**
 * @param {Document} document where the result is shown
 * @param {string} html
 * @param {(html: string) => Node} parse gives the body of a document that is not shown
 * @param {(url: string) => void} open opens a link outside of Sail
 * @returns {DocumentFragment}
 */
function readmeNodes(document, html, { parse, open }) {
    const result = document.createDocumentFragment();
    let nodes = 0, images = 0, text = 0;

    function link(source) {
        const url = webAddress(source.getAttribute('href'));
        const element = document.createElement(url ? 'a' : 'span');
        if (!url) return element;
        // Without an address of its own: a click can only ever go through open().
        element.tabIndex = 0;
        element.setAttribute('role', 'link');
        element.title = url;
        const go = event => { event.preventDefault(); event.stopPropagation(); open(url); };
        element.addEventListener('click', go);
        element.addEventListener('keydown', event => { if (event.key === 'Enter') go(event); });
        return element;
    }
    function image(source) {
        const url = webAddress(source.getAttribute('src'));
        if (!url || ++images > MAX_IMAGES) return null;
        const element = document.createElement('img');
        element.loading = 'lazy';
        element.decoding = 'async';
        element.referrerPolicy = 'no-referrer';
        element.alt = String(source.getAttribute('alt') || '').slice(0, 300);
        const width = whole(source.getAttribute('width'), 1200), height = whole(source.getAttribute('height'), 1200);
        if (width) element.width = width;
        if (height && width) element.height = height;
        element.addEventListener('error', () => element.remove());
        element.src = url;
        return element;
    }
    function copy(source) {
        const tag = String(source.nodeName).toUpperCase();
        if (tag === 'A') return link(source);
        if (HEADINGS[tag]) return document.createElement(HEADINGS[tag]);
        if (tag === 'CENTER') return document.createElement('div');
        if (!COPIED.has(tag)) return null;
        const element = document.createElement(tag.toLowerCase());
        if (tag === 'TH' || tag === 'TD') {
            for (const name of ['colspan', 'rowspan']) { const size = whole(source.getAttribute(name), 50); if (size > 1) element.setAttribute(name, String(size)); }
        }
        if (tag === 'OL') { const start = whole(source.getAttribute('start'), 99999); if (start > 1) element.setAttribute('start', String(start)); }
        return element;
    }
    function add(source, target, depth) {
        for (const child of Array.from(source.childNodes || [])) {
            if (nodes >= MAX_NODES || text >= MAX_TEXT) return;
            if (child.nodeType === 3) {
                const value = String(child.nodeValue || '').slice(0, MAX_TEXT - text);
                text += value.length;
                nodes++;
                target.append(document.createTextNode(value));
                continue;
            }
            if (child.nodeType !== 1) continue;
            const tag = String(child.nodeName).toUpperCase();
            // Anything of a foreign kind (svg:a, x:script) has a name of its own here and is not known either.
            if (DROPPED.has(tag)) continue;
            nodes++;
            if (tag === 'IMG') { const picture = image(child); if (picture) target.append(picture); continue; }
            const element = copy(child);
            if (element && depth < MAX_DEPTH) {
                add(child, element, depth + 1);
                target.append(element);
            } else if (depth < MAX_DEPTH * 2) add(child, target, depth + 1);
        }
    }
    const body = html ? parse(String(html)) : null;
    if (body) add(body, result, 0);
    return result;
}

module.exports = { readmeNodes, webAddress };
