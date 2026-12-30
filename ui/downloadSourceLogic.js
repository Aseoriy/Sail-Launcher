'use strict';

const FITGIRL_GAME_CATEGORY_ID = 5;
const STEAMRIP_DOWNLOAD_HOST_RE = /(^|\.)(?:megadb\.net|gofile\.io|datanodes\.(?:to|net)|1fichier\.com|pixeldrain\.(?:com|net|in|nl|biz|tech|dev)|mediafire\.com|rapidgator\.net|nitroflare\.com|turbobit\.net|katfile\.com|hexload\.com|filekeeper\.(?:net|me|org|io)|vikingfile\.com|vik1ngfile\.site|rootz\.so|akirabox\.(?:com|to)|buzzheavier\.com|bzzhr\.(?:to|co)|fileditch(?:files)?\.(?:com|net|me)|fuckingfast\.(?:co|com|net)|multiup\.(?:io|org|eu|to)|mega\.nz|qiwi\.gg|bowfile\.com|1337x\.(?:to|st|gd|is|tw|ws)|(?:d\.)?rutor\.info)$/i;
const DOWNLOAD_SKIP_FILE_RE = /fix[_\s.-]*repair[_\s.-]*steam[_\s.-]*(v\d+[_\s.-]*)?generic|repair[_\s.-]*steam[_\s.-]*generic/i;

function decodeUrlEntities(value) {
    return String(value || '')
        .replace(/&amp;|&#0*38;|&#x0*26;/gi, '&')
        .replace(/&#0*47;|&#x0*2f;/gi, '/');
}

// Decode the HTML codes in text taken from a web page, once: "&amp;lt;" becomes "&lt;". The result is plain text, not safe HTML.
function decodeHtmlEntities(s) {
    if (!s) return '';
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return String(s).replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (match, decimal, hexadecimal, name) => {
        if (name) return Object.prototype.hasOwnProperty.call(named, name.toLowerCase()) ? named[name.toLowerCase()] : match;
        const codePoint = Number.parseInt(decimal || hexadecimal, decimal ? 10 : 16);
        if (!Number.isSafeInteger(codePoint) || codePoint < 0x20 || codePoint > 0x10ffff || codePoint >= 0xd800 && codePoint <= 0xdfff) return '';
        try { return String.fromCodePoint(codePoint); } catch (_) { return ''; }
    });
}

function normalizeRemoteImageUrl(value, baseUrl) {
    const source = decodeUrlEntities(value).trim();
    if (!source || source.includes('\\')) return '';
    let parsed;
    try { parsed = new URL(source, baseUrl); } catch (_) { return ''; }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return '';
    if (parsed.port && !['80', '443'].includes(parsed.port)) return '';
    if (parsed.protocol === 'http:') {
        parsed.protocol = 'https:';
        if (parsed.port === '80') parsed.port = '';
    }
    return parsed.href;
}

function attributeValue(tag, name) {
    const match = new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, 'i').exec(tag);
    return match ? match[2] : '';
}

function firstImageFromHtml(html, baseUrl) {
    const tag = /<img\b[^>]*>/i.exec(String(html || ''));
    if (!tag) return '';
    for (const name of ['data-src', 'data-lazy-src', 'data-orig-file', 'src']) {
        const image = normalizeRemoteImageUrl(attributeValue(tag[0], name), baseUrl);
        if (image) return image;
    }
    return '';
}

function normalizeFitGirlPosts(posts) {
    if (!Array.isArray(posts)) return [];
    const results = [];
    for (const post of posts) {
        if (!post || typeof post !== 'object' || post.type && post.type !== 'post') continue;
        const categories = Array.isArray(post.categories) ? post.categories.map(Number) : [];
        if (!categories.includes(FITGIRL_GAME_CATEGORY_ID)) continue;
        let link;
        try { link = new URL(String(post.link || '')); } catch (_) { continue; }
        if (link.protocol !== 'https:' || link.hostname !== 'fitgirl-repacks.site' || link.pathname === '/') continue;
        const title = post.title && typeof post.title.rendered === 'string' ? post.title.rendered : '';
        if (!title.trim()) continue;
        results.push({
            name: title,
            url: link.href,
            image: firstImageFromHtml(post.content && post.content.rendered, link.href),
            reference: typeof post.sailReference === 'string' ? post.sailReference : ''
        });
    }
    return results;
}

function normalizeFitGirlPostCovers(posts) {
    if (!Array.isArray(posts)) return [];
    const results = [];
    const seen = new Set();
    for (const post of posts) {
        if (!post || typeof post !== 'object') continue;
        let link;
        try { link = new URL(String(post.link || '')); } catch (_) { continue; }
        if (link.protocol !== 'https:' || link.hostname !== 'fitgirl-repacks.site'
            || link.pathname === '/' || seen.has(link.href)) continue;
        const image = firstImageFromHtml(post.content && post.content.rendered, link.href);
        if (!image) continue;
        seen.add(link.href);
        const size = fitGirlRepackSize(post.content && post.content.rendered);
        results.push(size ? { url: link.href, image, size } : { url: link.href, image });
    }
    return results;
}

function normalizeSteamRipResultUrl(value, baseUrl = 'https://steamrip.com/') {
    const source = decodeUrlEntities(value).trim();
    if (!source || source.includes('\\')) return '';
    let parsed;
    try { parsed = new URL(source, baseUrl); } catch (_) { return ''; }
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'steamrip.com'
        || parsed.username || parsed.password || parsed.port || parsed.hash || parsed.pathname === '/') return '';
    return parsed.href;
}

function parseSteamRipResults(doc, options = {}) {
    const grid = doc && typeof doc.querySelector === 'function'
        ? doc.querySelector('.main-content #masonry-grid')
        : null;
    if (!grid) return [];
    const baseUrl = options.baseUrl || 'https://steamrip.com/';
    const cleanText = typeof options.cleanText === 'function'
        ? options.cleanText
        : value => String(value || '').replace(/\s+/g, ' ').trim();
    const imageForCard = typeof options.imageForCard === 'function' ? options.imageForCard : () => '';
    const results = [];
    const seen = new Set();
    Array.from(grid.children || []).filter(card => card.classList && card.classList.contains('post-element')).forEach(card => {
        const link = card.querySelector('h2.thumb-title a[href], a.all-over-thumb-link[href]');
        if (!link) return;
        const href = normalizeSteamRipResultUrl(link.getAttribute('href') || '', baseUrl);
        if (!href || seen.has(href)) return;
        const title = card.querySelector('h2.thumb-title a[href], h2.the-post-title, .screen-reader-text');
        const fullName = title ? String(title.textContent || '').replace(/\s+/g, ' ').trim() : '';
        let name = title ? cleanText(title.textContent) : '';
        if (!name || name.length < 2) return;
        seen.add(href);
        name = name.replace(/\s*free\s*download.*/i, '').trim() || name;
        results.push({ name, fullName, url: href, image: imageForCard(card, baseUrl) });
    });
    return results;
}

function normalizeSteamRipDownloadUrl(value, baseUrl = 'https://steamrip.com/') {
    const source = decodeUrlEntities(value).trim();
    if (!source || source.includes('\\')) return '';
    let parsed;
    try { parsed = new URL(source, baseUrl); } catch (_) { return ''; }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return '';
    if (parsed.port && !['80', '443'].includes(parsed.port)) return '';
    if (!STEAMRIP_DOWNLOAD_HOST_RE.test(parsed.hostname)) return '';
    if (parsed.protocol === 'http:') {
        parsed.protocol = 'https:';
        if (parsed.port === '80') parsed.port = '';
    }
    return parsed.href;
}

function normalizeSteamRipGofileContainerUrl(value, baseUrl = 'https://steamrip.com/') {
    const source = decodeUrlEntities(value).trim();
    if (!source || source.includes('\\')) return '';
    let parsed;
    try { parsed = new URL(source, baseUrl); } catch (_) { return ''; }
    if (parsed.protocol !== 'https:' || !/^(?:www\.)?filecrypt\.cc$/i.test(parsed.hostname)
        || parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash
        || !/^\/Container\/[A-Fa-f0-9]{10,64}(?:\.html)?$/.test(parsed.pathname)) return '';
    if (!parsed.pathname.endsWith('.html')) parsed.pathname += '.html';
    return parsed.href;
}

function steamRipDownloadHostLabel(value) {
    let hostname = '';
    try { hostname = new URL(String(value || '')).hostname.replace(/^www\./, ''); } catch (_) { return 'Download link'; }
    if (/(^|\.)bzzhr\.to$|(^|\.)buzzheavier\./i.test(hostname)) return 'BuzzHeavier';
    if (/(^|\.)fileditch(files)?\./i.test(hostname)) return 'FileDitch';
    return hostname;
}

function parseSteamRipDownloadLinks(doc, options = {}) {
    if (!doc || typeof doc.querySelector !== 'function') return [];
    const scope = doc.querySelector('.entry-content, .post-content, .article-content, article, main') || doc;
    if (!scope || typeof scope.querySelectorAll !== 'function') return [];
    const baseUrl = options.baseUrl || 'https://steamrip.com/';
    const cleanText = value => String(value || '').replace(/\s+/g, ' ').trim();
    const markers = Array.from(scope.querySelectorAll('strong, h1, h2, h3, h4, h5, h6'));
    const languageMarker = markers
        .find(node => /^languages?$/i.test(cleanText(node && node.textContent)));
    const elementHostUrl = typeof options.elementHostUrl === 'function'
        ? options.elementHostUrl
        : element => {
            for (const attr of ['href', 'data-url', 'data-href', 'data-link', 'data-download', 'data-target']) {
                const url = normalizeSteamRipDownloadUrl(element && element.getAttribute && element.getAttribute(attr), baseUrl);
                if (url) return url;
            }
            return '';
        };
    const links = [];
    const seen = new Set();
    scope.querySelectorAll('a, button, [data-url], [data-href], [data-link], [data-download], [onclick]').forEach(element => {
        let href = normalizeSteamRipDownloadUrl(elementHostUrl(element, baseUrl, STEAMRIP_DOWNLOAD_HOST_RE), baseUrl);
        let resolverHost = '';
        if (!href) {
            let containerUrl = '';
            for (const attr of ['href', 'data-url', 'data-href', 'data-link', 'data-download', 'data-target']) {
                containerUrl = normalizeSteamRipGofileContainerUrl(
                    element && element.getAttribute && element.getAttribute(attr),
                    baseUrl
                );
                if (containerUrl) break;
            }
            const precedingMarker = markers.filter(marker => marker
                && typeof marker.compareDocumentPosition === 'function'
                && (marker.compareDocumentPosition(element) & 4)).pop();
            if (containerUrl && precedingMarker && /^gofile$/i.test(cleanText(precedingMarker.textContent))) {
                href = containerUrl;
                resolverHost = 'gofile.io';
            }
        }
        if (!href || seen.has(href)) return;
        seen.add(href);
        const followsLanguages = !!(languageMarker
            && typeof languageMarker.compareDocumentPosition === 'function'
            && (languageMarker.compareDocumentPosition(element) & 4));
        const link = {
            label: resolverHost ? 'GoFile' : steamRipDownloadHostLabel(href),
            group: followsLanguages ? 'languages' : 'game',
            type: 'web',
            url: href
        };
        if (resolverHost) link.resolverHost = resolverHost;
        links.push(link);
    });
    return links;
}

function normalizeDownloadSetHost(value) {
    const source = String(value || '').trim();
    if (!source) return '';
    if (/^magnet:/i.test(source)) return 'magnet';
    // Source pages sometimes contain Telegram/support links whose query text names
    // a file host. They must never become downloadable sets or reach the OS shell.
    if (/^[a-z][a-z\d+.-]*:/i.test(source) && !/^https:/i.test(source)) return '';
    let host = '';
    try {
        const parsed = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(source) ? source : `https://${source}`);
        host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    } catch (_) {
        host = source.toLowerCase().replace(/^[a-z][a-z\d+.-]*:\/\//, '').split(/[/?#]/, 1)[0].replace(/^www\./, '');
    }
    // FitGirl links have used several public hostnames for the same FuckingFast
    // provider. Keep other mirrors distinct; only these exact aliases collapse.
    if (/^fuckingfast\.(?:co|com|net)$/i.test(host)) return 'fuckingfast';
    return host;
}

function downloadPartNumber(value) {
    const text = String(value || '');
    const match = text.match(/\bpart\D*0*(\d+)/i) || text.match(/\.(\d{3})(?:\.[a-z0-9]+)?$/i) || text.match(/\.r(\d{2})$/i);
    return match ? Number.parseInt(match[1], 10) : 0;
}

function isTorrentDownloadSet(set) {
    if (!set || !Array.isArray(set.parts) || set.parts.length !== 1) return false;
    if (set.kind === 'magnet' || set.kind === 'torrent') return true;
    try {
        const url = new URL(set.parts[0].url);
        return url.protocol === 'https:' && !url.username && !url.password
            && (/\.torrent$/i.test(url.pathname)
                || /(^|\.)(?:1337x\.(?:to|st|gd|is|tw|ws)|rutor\.info)$/i.test(url.hostname)
                    && /^\/(?:torrent|download)\//i.test(url.pathname));
    } catch (_) { return false; }
}

/**
 * Group links into host/file sets for the download modal.
 * Restricted multipart hosts can be split for the browser-only fallback; FitGirl's
 * FuckingFast parts stay together so the modal can offer Download all.
 */
function groupDownloadSets(links, sourceId, options = {}) {
    const scoreHost = typeof options.scoreHost === 'function' ? options.scoreHost : () => 0;
    const shouldSplitRestrictedMultipart = typeof options.shouldSplitRestrictedMultipart === 'function'
        ? options.shouldSplitRestrictedMultipart
        : () => false;
    const source = String(sourceId || '').trim().toLowerCase();
    const magnets = [];
    const torrents = [];
    const bySet = new Map();

    (links || []).forEach(link => {
        if (!link || link.type === 'page') return;
        const group = link.group === 'languages' ? 'languages' : 'game';
        if (link.type === 'magnet') {
            if (/^magnet:\?xt=urn:btih:[A-Za-z0-9]{32,64}(?:&|$)/i.test(String(link.url || ''))) {
                magnets.push({ ...link, group });
            }
            return;
        }
        let parsed;
        try { parsed = new URL(String(link.url || '')); } catch (_) { return; }
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password
            || parsed.port && parsed.port !== '443') return;
        const resolverHost = normalizeDownloadSetHost(link.resolverHost);
        const approvedContainer = /^(?:www\.)?filecrypt\.cc$/i.test(parsed.hostname)
            && resolverHost === 'gofile.io';
        const fitGirlTorrent = source === 'fitgirl' && group === 'game' && isTorrentDownloadSet({ parts: [link] });
        if (!STEAMRIP_DOWNLOAD_HOST_RE.test(parsed.hostname) && !approvedContainer && !fitGirlTorrent) return;
        if (DOWNLOAD_SKIP_FILE_RE.test(`${link.label || ''} ${link.url || ''}`)) return;
        if (fitGirlTorrent) {
            torrents.push(link);
            return;
        }
        const host = resolverHost || normalizeDownloadSetHost(link.url);
        if (!host) return;
        const key = `${group}\n${host}`;
        if (!bySet.has(key)) bySet.set(key, { host, group, links: [] });
        bySet.get(key).links.push(link);
    });

    const sets = [];
    bySet.forEach(entry => {
        const seen = new Set();
        const parts = entry.links
            .filter(part => {
                const url = String(part.url || '');
                if (!url || seen.has(url)) return false;
                seen.add(url);
                return true;
            })
            .sort((a, b) => downloadPartNumber(a.label || a.url) - downloadPartNumber(b.label || b.url));
        const preserveFitGirlFuckingFast = source === 'fitgirl' && entry.host === 'fuckingfast';
        if (shouldSplitRestrictedMultipart(entry.host) && !preserveFitGirlFuckingFast && parts.length > 1) {
            parts.forEach((part, index) => sets.push({
                host: entry.host,
                group: entry.group,
                kind: 'http',
                parts: [part],
                score: scoreHost(entry.host),
                partLabel: `Part ${downloadPartNumber(part.label || part.url) || index + 1}`
            }));
        } else {
            sets.push({
                host: entry.host,
                group: entry.group,
                kind: 'http',
                parts,
                score: scoreHost(entry.host)
            });
        }
    });
    if (magnets.length) {
        sets.push({
            host: 'Magnet / Torrent',
            group: magnets[0].group,
            kind: 'magnet',
            parts: [magnets[0]],
            score: scoreHost('magnet')
        });
    } else if (torrents.length) {
        // Torrent mirrors are alternatives for the same payload, never parts.
        sets.push({ host: 'Magnet / Torrent', group: 'game', kind: 'torrent', parts: [torrents[0]], score: scoreHost('magnet') });
    }

    const repack = source === 'fitgirl';
    const rank = set => set.score + (set.parts.length > 1 ? 8 : 0)
        + (repack && isTorrentDownloadSet(set) ? 1000 : 0)
        - (set.group === 'languages' ? 500 : 0);
    sets.sort((a, b) => rank(b) - rank(a));
    return sets;
}

function downloadSetAvailability(set, getHealth) {
    if (!set || set.kind === 'magnet' || !Array.isArray(set.parts) || !set.parts.length) return 'unknown';
    const values = set.parts.map(part => getHealth(part.url));
    if (values.some(value => value && value.status === 'down')) return 'down';
    if (values.some(value => !value)) return 'checking';
    if (values.every(value => value.status === 'available')) return 'available';
    if (values.some(value => value.status === 'verification-required')) return 'verification-required';
    return 'unknown';
}

function preferredDownloadSet(sets, getAvailability, currentSet, canAutoStart = () => true, options = {}) {
    if (String(options.sourceId || '').toLowerCase() === 'fitgirl') {
        const torrents = (sets || []).filter(set => set && set.group !== 'languages' && isTorrentDownloadSet(set));
        const torrent = torrents.find(set => set.kind === 'magnet') || torrents[0];
        return torrent ? { set: torrent, status: 'unconfirmed' } : { set: null, status: 'no-torrent' };
    }
    // AkiraBox stays a manual option, even when it is the only available mirror.
    const gameSets = (sets || []).filter(set => set && set.group !== 'languages' && !set.partLabel
        && !/(^|\.)akirabox\.(?:com|to)$/i.test(normalizeDownloadSetHost(set.host)));
    const automatic = gameSets.filter(canAutoStart);
    const candidates = automatic.length ? automatic : gameSets;
    const directAvailable = automatic.filter(set => getAvailability(set) === 'available');
    const available = directAvailable.length ? directAvailable : gameSets.filter(set => getAvailability(set) === 'available');
    // Keep a working choice stable while slower checks finish. Never promote a
    // partially checked multipart mirror or a separate language/patch download.
    if (available.length) return { set: available.includes(currentSet) ? currentSet : available[0], status: 'available' };
    if (candidates.some(set => getAvailability(set) === 'checking')) return { set: null, status: 'checking' };
    const fallback = candidates.find(set => getAvailability(set) !== 'down');
    if (fallback) return { set: fallback, status: 'unconfirmed' };
    return { set: null, status: candidates.length ? 'down' : 'none' };
}

// Search results are kept for a few minutes so paging back and forth, or repeating a
// search, costs nothing. The limit stays well inside the 15 minute lifetime of the main
// process' result references; one dropped sooner is renewed when its card is opened.
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const SEARCH_CACHE_MAX_ENTRIES = 60;

// What the main process answers for a reference it no longer knows (publicError in security/remoteData.js).
const REFERENCE_REFUSED_MESSAGE = 'This remote-data request is not allowed.';

function downloadSearchCacheKey(source, query, page) {
    const normalizedQuery = String(query || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const normalizedPage = Math.max(1, Math.min(1000, Math.trunc(Number(page) || 1)));
    return `${String(source || '')}\n${normalizedQuery}\n${normalizedPage}`;
}

/** Small time- and size-bounded store, newest use last, for search and detail results. */
function createDownloadSearchCache(options = {}) {
    const ttlMs = Number(options.ttlMs) > 0 ? Number(options.ttlMs) : SEARCH_CACHE_TTL_MS;
    const maxEntries = Number(options.maxEntries) > 0
        ? Math.trunc(Number(options.maxEntries))
        : SEARCH_CACHE_MAX_ENTRIES;
    const clock = typeof options.now === 'function' ? options.now : Date.now;
    const entries = new Map();

    const expired = entry => clock() - entry.storedAt >= ttlMs;

    return {
        get(key) {
            const entry = entries.get(key);
            if (!entry) return null;
            if (expired(entry)) { entries.delete(key); return null; }
            // Re-insert so the least recently used entry stays first.
            entries.delete(key);
            entries.set(key, entry);
            return entry.value;
        },
        set(key, value) {
            if (value === undefined) return;
            entries.delete(key);
            entries.set(key, { value, storedAt: clock() });
            for (const [storedKey, entry] of entries) {
                if (!expired(entry)) break;
                entries.delete(storedKey);
            }
            while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
        },
        delete(key) { return entries.delete(key); },
        clear() { entries.clear(); },
        get size() { return entries.size; }
    };
}

/**
 * Split the active sources for a results page into the ones worth asking and the ones
 * already known to have run out. An exhausted source is reported rather than dropped,
 * so a thin page says why instead of looking broken.
 */
function sourcesForSearchPage(sourcePages, active, page) {
    const wanted = Math.max(1, Math.trunc(Number(page) || 1));
    const fetch = [];
    const exhausted = [];
    (Array.isArray(active) ? active : []).forEach(id => {
        const known = sourcePages && Number.isInteger(sourcePages[id]) ? sourcePages[id] : null;
        if (known !== null && wanted > known) exhausted.push(id);
        else fetch.push(id);
    });
    return { fetch, exhausted };
}

function searchWords(value) {
    return String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
}

/** True when one title has every searched word, or a word that starts with it ("witch" finds "Witcher"). */
function anyTitleMatchesQuery(titles, query) {
    const wanted = searchWords(query);
    return titles.some(title => {
        const words = searchWords(title);
        return wanted.every(part => words.some(word => word.startsWith(part)));
    });
}

const TITLE_VERSION = String.raw`(?:v(?:er(?:sion)?)?\.?\s?\d|build(?:\s*id)?[\s.\-_:]*\d)`;
const TITLE_VERSION_START = new RegExp(String.raw`\s*(?:[,–—]|\s-)\s*(?=${TITLE_VERSION})`, 'i');
const TITLE_EDITION = /\b(?:edition|remaster(?:ed)?|remake|redux|demo|playtest|prologue|vr|mod|hd|collection|bundle|director['’]?s cut)\b/i;
const TITLE_BARE_VERSION = new RegExp(String.raw`\s+(?=(?:v\d+(?:\.\d+)+|build[\s.\-_]*\d{4,})\b)`, 'i');

function titleVersion(text) {
    const version = /(?:^|[^\p{L}\p{N}])v(?:er(?:sion)?)?\.?\s?(\d+(?:[._]\d+)*[a-z]?)(?![\p{L}])/iu.exec(text);
    if (version) return `v${version[1].replace(/_/g, '.')}`;
    const build = /\bbuild(?:\s*id)?[\s.\-_:]*(\d+)/i.exec(text);
    return build ? `Build ${build[1]}` : '';
}

/**
 * Split a source's post title ("Hades Free Download (v1.38)", "Hades – v1.38 + 2 DLCs") into the
 * game's own title and its version. `key` is the same for the same game on every source; editions
 * and remakes keep their own key, because they are different downloads.
 */
function describeDownloadTitle(name) {
    const full = String(name || '').replace(/\s+/g, ' ').trim();
    let title = full;
    let extra = '';
    const cut = (index, length = 0) => {
        extra = `${title.slice(index + length)} ${extra}`;
        title = title.slice(0, index);
    };
    const free = /\s*\bfree\s+download\b/i.exec(title);
    if (free && free.index > 0) cut(free.index, free[0].length);
    const version = TITLE_VERSION_START.exec(title) || TITLE_BARE_VERSION.exec(title);
    if (version && version.index > 0) cut(version.index, version[0].length);
    const additions = /\s+\+\s+(?=(?:all\s+|\d+\s+)?(?:dlcs?|bonus|online|multiplayer|update)\b|\d+\s+(?!(?:digital|deluxe|gold|ultimate|complete|definitive|remaster(?:ed)?|edition|bundle|collection)\b))/i.exec(title);
    if (additions && additions.index > 0) cut(additions.index, additions[0].length);
    // A bracket at the end belongs to the title only when it is a year or names another edition:
    // "Resident Evil 4 (2023)", "Dark Souls (Remastered)".
    let bracket;
    while ((bracket = /\s*[([]([^()[\]]*)[)\]]\s*$/.exec(title)) && bracket.index > 0
        && !/^(?:19|20)\d\d$/.test(bracket[1].trim())
        && !(TITLE_EDITION.test(bracket[1]) && !titleVersion(bracket[1]))) cut(bracket.index);
    title = title.replace(/[\s,:–—-]+$/, '').trim() || full;
    const key = title.replace(/[™®©]/g, '').replace(/['’`]/g, '').replace(/&/g, ' and ')
        .normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return { title, version: titleVersion(extra), key };
}

/** "Hades: Deluxe Edition" -> "Hades", to find the game itself in the Steam store. */
function withoutEditionName(title) {
    return String(title || '')
        .replace(/\s*[:,–—-]?\s*(?:(?:digital|super|deluxe|gold|ultimate|complete|definitive|premium|standard|supporter|collectors?|collector's|legend(?:ary)?|goty|game of the year|enhanced|special|starter|platinum|royal)\s+)+(?:edition|bundle|collection|pack)\s*$/i, '')
        .trim() || String(title || '').trim();
}

/** Lower is closer to what was typed. */
function downloadTitleDistance(title, query) {
    const wanted = describeDownloadTitle(query).key;
    const { key } = describeDownloadTitle(title);
    if (!wanted) return 0;
    if (key === wanted) return 0;
    if (key.startsWith(`${wanted} `)) return 1;
    if (key.startsWith(wanted)) return 2;
    if (anyTitleMatchesQuery([title], query)) return 3;
    return 4;
}

/** Order entries ({ id, item }) for one results page. Equal ones keep the order they came in. */
function sortDownloadEntries(entries, order, query, sourceOrder = []) {
    const rows = entries.map((entry, index) => ({
        entry, index,
        title: describeDownloadTitle(entry.item.name).key,
        distance: order === 'match' ? downloadTitleDistance(entry.item.name, query) : 0,
        source: sourceOrder.indexOf(entry.id)
    }));
    rows.sort((a, b) => {
        const difference = order === 'name' ? a.title.localeCompare(b.title, 'en', { numeric: true })
            : order === 'source' ? a.source - b.source
                : a.distance - b.distance;
        return difference || a.index - b.index;
    });
    return rows.map(row => row.entry);
}

/** Recent searches, newest first, each one once. */
function rememberDownloadSearch(list, query, limit = 8) {
    const text = String(query || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const earlier = (Array.isArray(list) ? list : []).filter(item => typeof item === 'string' && item.trim());
    if (!text) return earlier.slice(0, limit);
    return [text, ...earlier.filter(item => item.toLowerCase() !== text.toLowerCase())].slice(0, limit);
}

/** The newest posts of a WordPress source (SteamGG, SteamRIP), with their cover from the embedded media. */
function normalizeLatestPosts(posts) {
    return (Array.isArray(posts) ? posts : []).map(post => {
        const media = post && post._embedded && Array.isArray(post._embedded['wp:featuredmedia'])
            ? post._embedded['wp:featuredmedia'][0] : null;
        return {
            name: decodeHtmlEntities((post && post.title && post.title.rendered) || ''),
            url: (post && post.link) || '',
            image: (media && typeof media.source_url === 'string' && media.source_url) || '',
            reference: (post && post.sailReference) || ''
        };
    }).filter(item => item.name && item.url && item.reference);
}

/** "Repack Size: from 115.2/117.6 GB" in a FitGirl post -> "115.2 GB". */
function fitGirlRepackSize(html) {
    const text = decodeHtmlEntities(String(html || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ');
    const match = /repack size:\s*(?:from\s*)?([\d.,]+)(?:\s*[/~–-]\s*[\d.,]+)*\s*(TB|GB|MB)/i.exec(text);
    return match ? `${match[1].replace(',', '.')} ${match[2].toUpperCase()}` : '';
}

function paginationWindow(currentPage, totalPages) {
    const total = Math.max(1, Math.min(1000, Math.trunc(Number(totalPages) || 1)));
    const current = Math.max(1, Math.min(total, Math.trunc(Number(currentPage) || 1)));
    if (total <= 7) return Array.from({ length: total }, (_item, index) => index + 1);
    if (current <= 4) return [1, 2, 3, 4, 5, null, total];
    if (current >= total - 3) return [1, null, total - 4, total - 3, total - 2, total - 1, total];
    return [1, null, current - 1, current, current + 1, null, total];
}

function fullScreenshotImageUrl(value, baseUrl) {
    const normalized = normalizeRemoteImageUrl(value, baseUrl);
    if (!normalized) return '';
    const parsed = new URL(normalized);
    if (/(^|\.)riotpixels\.net$/i.test(parsed.hostname)) {
        parsed.pathname = parsed.pathname.replace(
            /(\.(?:jpe?g|png|webp))\.(?:\d{2,4}p)\.(?:jpe?g|png|webp)$/i,
            '$1'
        );
    }
    return parsed.href;
}

function cleanDownloadedGameName(name) {
    let result = String(name || '').trim();
    result = result.replace(/\s*[-–—]\s*v\.?\s*\d[\d.]*.*$/i, '');
    result = result.replace(/\s*[-–—]\s*\d+(\.\d+)+.*$/i, '');
    result = result.replace(/\s*[-–—]\s*(version|build|update|hotfix|patch|repack|gog|fitgirl)\b.*$/i, '');
    result = result.replace(/\s*[\(\[]\s*(v\.?\s*)?\d[\d.]*[^)\]]*[\)\]]\s*$/i, '');
    return result.trim() || String(name || '').trim();
}

function normalizedSteamTitle(value) {
    return cleanDownloadedGameName(value)
        .replace(/[™®©]/g, '')
        .normalize('NFKD')
        .toLocaleLowerCase('en-US')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

function isSteamCatalogDownloadSource(sourceId) {
    return /^(steamrip|steamgg|fitgirl)$/i.test(String(sourceId || '').trim());
}

function steamStoreMetadataForDownloadedGame(name, payload) {
    const items = payload && Array.isArray(payload.items)
        ? payload.items.filter(item => item && /^[1-9]\d{0,9}$/.test(String(item.id || '')))
        : [];
    if (!items.length) return null;
    const normalizedName = normalizedSteamTitle(name);
    const selected = items.find(item => normalizedSteamTitle(item.name) === normalizedName) || items[0];
    const steamAppId = String(selected.id);
    return {
        steamAppId,
        steamImageUrl: `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${steamAppId}/header.jpg`,
        steamHeroUrl: `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${steamAppId}/library_hero.jpg`
    };
}

/**
 * Finds a downloaded game in the Steam store. Steam finds nothing for "Riders Republic: Premium Edition",
 * so the name without its edition is tried too. `exactOnly` never takes a merely similar game.
 */
async function findDownloadedGameOnSteam(name, search, { exactOnly = false } = {}) {
    const title = cleanDownloadedGameName(name);
    if (!title) return null;
    let similar = null;
    for (const wanted of new Set([title, withoutEditionName(title)])) {
        const payload = await search(wanted.slice(0, 120));
        const items = payload && Array.isArray(payload.items) ? payload.items : [];
        const exact = items.filter(item => item && normalizedSteamTitle(item.name) === normalizedSteamTitle(wanted));
        const found = normalizedSteamTitle(wanted) && steamStoreMetadataForDownloadedGame(wanted, { items: exact });
        if (found) return found;
        if (wanted === title) similar = steamStoreMetadataForDownloadedGame(wanted, payload);
    }
    return exactOnly ? null : similar;
}

/** A finished download that was added without its Steam game, for example because Steam did not answer. */
function downloadedGameMissesSteam(game) {
    return !!game && game.source === 'sail-download' && game.platform === 'custom' && !game.steamAppId
        && isSteamCatalogDownloadSource(game.sourceIdentifier);
}

// A download keeps the small upright cover of its page as _cover.jpg. Stretched across the game page it is
// blurry, and as a custom banner it would hide Steam's wide picture.
function dropDownloadCoverBanner(game) {
    if (!game || !game.steamAppId || !/[\\/]_cover\.[a-z0-9]+$/i.test(String(game.customBannerPath || ''))) return false;
    delete game.customBannerPath;
    delete game.customBanner;
    return true;
}

function applySteamMetadataToDownloadedGame(game, metadata) {
    if (!game || typeof game !== 'object' || !metadata || typeof metadata !== 'object') return false;
    const steamAppId = String(metadata.steamAppId || '').trim();
    if (!/^[1-9]\d{0,9}$/.test(steamAppId)) return false;
    game.platform = 'steam';
    game.steamAppId = steamAppId;
    game.sourceIdentifier = steamAppId;
    game.steamImageUrl = String(metadata.steamImageUrl || `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${steamAppId}/header.jpg`);
    game.steamHeroUrl = String(metadata.steamHeroUrl || `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${steamAppId}/library_hero.jpg`);
    dropDownloadCoverBanner(game);
    return true;
}

function repairDownloadedSteamGameMetadata(game) {
    if (!game || game.source !== 'sail-download') return false;
    if (game.platform !== 'custom') return dropDownloadCoverBanner(game);
    return applySteamMetadataToDownloadedGame(game, game);
}

/**
 * Whether a download fits: 'short' when it can't, 'tight' when there may be no room left to
 * unpack it (the archive and the game are on the drive together), otherwise 'ok'.
 */
function downloadRoom(freeBytes, neededBytes) {
    if (!(freeBytes >= 0) || !(neededBytes > 0)) return 'ok';
    if (freeBytes < neededBytes) return 'short';
    return freeBytes < neededBytes * 2 ? 'tight' : 'ok';
}

/**
 * Steam's requirement lists (minimum, recommended) side by side.
 * @param {{text: string, label: string}[][]} lists one list of lines per column
 * @returns {{rows: {label: string, values: string[]}[], notes: string[]}} notes are lines without a label
 */
function requirementRows(lists) {
    const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
    const rows = [];
    const notes = [];
    lists.forEach((lines, column) => lines.forEach(line => {
        const text = clean(line.text);
        const heading = clean(line.label);
        const label = heading.replace(/[\s:\uff1a]+$/, '');
        if (!label || !text.startsWith(heading)) {
            if (text && !notes.includes(text)) notes.push(text);
            return;
        }
        const value = text.slice(heading.length).replace(/^[\s:\uff1a]+/, '');
        if (!value) return;
        let row = rows.find(other => other.label === label);
        if (!row) rows.push(row = { label, values: lists.map(() => '') });
        row.values[column] = row.values[column] ? `${row.values[column]}, ${value}` : value;
    }));
    return { rows, notes };
}

module.exports = {
    downloadRoom,
    requirementRows,
    DOWNLOAD_SKIP_FILE_RE,
    FITGIRL_GAME_CATEGORY_ID,
    REFERENCE_REFUSED_MESSAGE,
    SEARCH_CACHE_MAX_ENTRIES,
    SEARCH_CACHE_TTL_MS,
    STEAMRIP_DOWNLOAD_HOST_RE,
    anyTitleMatchesQuery,
    applySteamMetadataToDownloadedGame,
    cleanDownloadedGameName,
    downloadedGameMissesSteam,
    findDownloadedGameOnSteam,
    createDownloadSearchCache,
    describeDownloadTitle,
    downloadTitleDistance,
    fitGirlRepackSize,
    normalizeLatestPosts,
    rememberDownloadSearch,
    sortDownloadEntries,
    withoutEditionName,
    downloadSearchCacheKey,
    sourcesForSearchPage,
    decodeHtmlEntities,
    firstImageFromHtml,
    fullScreenshotImageUrl,
    normalizeFitGirlPostCovers,
    normalizeFitGirlPosts,
    normalizeRemoteImageUrl,
    normalizeSteamRipGofileContainerUrl,
    normalizeSteamRipDownloadUrl,
    normalizeSteamRipResultUrl,
    normalizeDownloadSetHost,
    downloadPartNumber,
    groupDownloadSets,
    downloadSetAvailability,
    preferredDownloadSet,
    isTorrentDownloadSet,
    parseSteamRipDownloadLinks,
    parseSteamRipResults,
    paginationWindow,
    isSteamCatalogDownloadSource,
    repairDownloadedSteamGameMetadata,
    steamStoreMetadataForDownloadedGame,
    steamRipDownloadHostLabel
};
