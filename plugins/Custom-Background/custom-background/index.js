// Custom Background for Sail Launcher: any picture, GIF or video (from this PC or a link) behind the launcher,
// with fit, crop, darken, blur, color, accent tint, an optional slow drift, and an option to show it behind
// every panel. Settings live in Plugin Manager -> Settings (or the plugin's own button, if placed).

module.exports = function (SailAPI, context) {
    const fs = require('fs');
    const { pathToFileURL } = require('url');
    const prefs = context && context.settings;
    if (!prefs || prefs.get('image') === undefined) {
        // This Sail cannot show the picture setting, so say so instead of doing nothing.
        const message = 'Custom Background needs a newer Sail Launcher (6.1.0 or later) for its picture setting.';
        console.warn('[Custom Background]', message);
        try { if (typeof window.sailToast === 'function') window.sailToast(message, { tone: 'warning', key: 'custom-background-old-sail' }); } catch (_) {}
        return { dispose() {} };
    }

    const IMAGE = /\.(png|jpe?g|webp|gif|avif|bmp)$/i;
    const VIDEO = /\.(mp4|webm|mov|m4v|ogv|mkv)$/i;
    const FIT = {
        cover: { size: 'cover', repeat: 'no-repeat', object: 'cover' },
        contain: { size: 'contain', repeat: 'no-repeat', object: 'contain' },
        stretch: { size: '100% 100%', repeat: 'no-repeat', object: 'fill' },
        center: { size: 'auto', repeat: 'no-repeat', object: 'none' },
        tile: { size: 'auto', repeat: 'repeat', object: 'cover' }
    };
    const POSITION = { center: 'center', top: 'center top', bottom: 'center bottom', left: 'left center', right: 'right center' };
    const LOAD_TIMEOUT_MS = 20000;

    const style = document.createElement('style');
    style.id = 'sail-custom-bg-style';
    style.textContent = `
        #sail-custom-bg { position: fixed; inset: 0; z-index: -3; pointer-events: none; overflow: hidden; opacity: 0; transition: opacity .45s ease; }
        #sail-custom-bg.no-fade { transition: none; }
        #sail-custom-bg.shown { opacity: 1; }
        #sail-custom-bg .scb-frame, #sail-custom-bg .scb-drift { position: absolute; inset: 0; }
        #sail-custom-bg .scb-media { position: absolute; inset: 0; width: 100%; height: 100%; }
        #sail-custom-bg video.scb-media { display: block; }
        #sail-custom-bg .scb-tint { position: absolute; inset: 0; background: var(--accent, #a855f7); mix-blend-mode: color; }
        #sail-custom-bg .scb-dim { position: absolute; inset: 0; background: #000; }
        #sail-custom-bg.drift .scb-drift { animation: scb-drift var(--scb-drift-time, 24s) ease-in-out infinite; }
        /* Pans around the picture while zooming in and out. Always zoomed in enough that no edge shows. */
        @keyframes scb-drift {
            0%, 100% { transform: scale(1.08) translate(-2%, -1.5%); }
            25% { transform: scale(1.15) translate(2.2%, -2%); }
            50% { transform: scale(1.1) translate(2.4%, 2%); }
            75% { transform: scale(1.17) translate(-2.2%, 2.2%); }
        }
        body.reduce-motion #sail-custom-bg .scb-drift { animation: none !important; }
        @media (prefers-reduced-motion: reduce) { #sail-custom-bg .scb-drift { animation: none !important; } }
        body.sail-custom-bg-on:not(.sail-custom-bg-glow) .glass-blob { display: none; }
        body.sail-custom-bg-on { background-image: none !important; }
        html[data-scb-reading] body, html[data-scb-reading] body * { transition: none !important; }
    `;
    const layer = document.createElement('div');
    layer.id = 'sail-custom-bg';
    layer.setAttribute('aria-hidden', 'true');
    const frame = document.createElement('div');
    frame.className = 'scb-frame';
    const drift = document.createElement('div');
    drift.className = 'scb-drift';
    frame.append(drift);
    const tint = document.createElement('div');
    tint.className = 'scb-tint';
    const dim = document.createElement('div');
    dim.className = 'scb-dim';
    layer.append(frame, tint, dim);
    document.head.appendChild(style);
    document.body.prepend(layer);

    let media = null;          // the <div> (picture) or <video> being shown
    let loadedKey = '';        // what `media` shows
    let loadToken = 0;
    let visible = false;
    let disposed = false;

    const kindOf = name => { const clean = String(name).split(/[?#]/)[0]; return VIDEO.test(clean) ? 'video' : IMAGE.test(clean) ? 'image' : ''; };

    // What to show: { key, url, kind ('image' | 'video' | '' when a link does not say) }, or null.
    function wantedSource(all) {
        if (all.source === 'link') {
            const link = String(all.link || '').trim();
            if (!link) return null;
            let parsed;
            try { parsed = new URL(link); } catch (_) { console.warn('[Custom Background] Not a link:', link); return null; }
            if (parsed.protocol !== 'https:') { console.warn('[Custom Background] Only https links are used:', link); return null; }
            return { key: parsed.href, url: parsed.href, kind: kindOf(parsed.pathname) };
        }
        const value = String(all.image || '').trim();
        if (!value) return null;
        if (/^https:\/\//i.test(value)) return { key: value, url: value, kind: kindOf(value) };
        const kind = kindOf(value);
        if (!kind) { console.warn('[Custom Background] Not a picture or video file:', value); return null; }
        try {
            if (!fs.statSync(value).isFile()) return null;
        } catch (_) {
            console.warn('[Custom Background] File not found:', value);
            return null;
        }
        return { key: value, url: pathToFileURL(value).href, kind };
    }

    function loadImage(url) {
        return new Promise((resolve, reject) => {
            const probe = new Image();
            const timer = setTimeout(() => reject(new Error('timed out')), LOAD_TIMEOUT_MS);
            probe.onload = () => {
                clearTimeout(timer);
                const element = document.createElement('div');
                element.className = 'scb-media scb-picture';
                element.style.backgroundImage = `url("${url.replace(/"/g, '%22')}")`;
                resolve(element);
            };
            probe.onerror = () => { clearTimeout(timer); reject(new Error('not a picture')); };
            probe.src = url;
        });
    }
    function loadVideo(url) {
        return new Promise((resolve, reject) => {
            const video = document.createElement('video');
            video.className = 'scb-media scb-video';
            video.muted = true;
            video.loop = true;
            video.playsInline = true;
            video.autoplay = false;
            video.preload = 'auto';
            video.disablePictureInPicture = true;
            const timer = setTimeout(() => { cleanup(); reject(new Error('timed out')); }, LOAD_TIMEOUT_MS);
            const cleanup = () => { clearTimeout(timer); video.onloadeddata = null; video.onerror = null; };
            video.onloadeddata = () => { cleanup(); resolve(video); };
            video.onerror = () => { cleanup(); video.removeAttribute('src'); video.load(); reject(new Error('not a playable video')); };
            video.src = url;
        });
    }
    async function loadMedia(source) {
        if (source.kind === 'image') return loadImage(source.url);
        if (source.kind === 'video') return loadVideo(source.url);
        // A link that does not say what it is: try it as a picture, then as a video.
        try { return await loadImage(source.url); } catch (_) { return loadVideo(source.url); }
    }

    function onGamePage() {
        try { return !!SailAPI.getActiveGameId(); } catch (_) { return false; }
    }
    function gameRunning() {
        try { return SailAPI.getGames().some(game => game.isRunning); } catch (_) { return false; }
    }

    function setVisible(next) {
        visible = next;
        layer.classList.toggle('shown', next);
        document.body.classList.toggle('sail-custom-bg-on', next);
    }

    function applyLook(all) {
        const fit = FIT[all.fit] || FIT.cover;
        const position = POSITION[all.position] || 'center';
        const blur = Math.max(0, Number(all.blur) || 0);
        const zoom = Math.min(3, Math.max(1, (Number(all.zoom) || 100) / 100));
        // Moving picks which part of a zoomed-in picture shows; it never goes past the picture's edge.
        const span = zoom > 1 ? ((zoom - 1) / (2 * zoom)) * 100 : 0;
        const moveX = Math.max(-50, Math.min(50, Number(all.moveX) || 0)) / 50 * span;
        const moveY = Math.max(-50, Math.min(50, Number(all.moveY) || 0)) / 50 * span;
        frame.style.transform = `scale(${zoom}) translate(${-moveX}%, ${-moveY}%)`;
        if (media) {
            if (media.tagName === 'VIDEO') {
                media.style.objectFit = fit.object;
                media.style.objectPosition = position;
            } else {
                media.style.backgroundSize = fit.size;
                media.style.backgroundRepeat = fit.repeat;
                media.style.backgroundPosition = position;
            }
            // Blurred edges would show the theme behind them, so a blurred picture is drawn a little larger.
            media.style.inset = blur ? `-${blur * 2}px` : '0';
            media.style.width = blur ? `calc(100% + ${blur * 4}px)` : '100%';
            media.style.height = blur ? `calc(100% + ${blur * 4}px)` : '100%';
            media.style.filter = `blur(${blur}px) saturate(${Math.max(0, Number(all.saturation))}%)`;
        }
        tint.style.opacity = String(Math.min(60, Math.max(0, Number(all.tint) || 0)) / 100);
        dim.style.opacity = String(Math.min(90, Math.max(0, Number(all.dim) || 0)) / 100);
        layer.classList.toggle('drift', all.drift === true);
        layer.style.setProperty('--scb-drift-time', ({ gentle: '45s', normal: '24s', lively: '12s' })[all.driftSpeed] || '24s');
        layer.classList.toggle('no-fade', all.fade === false);
        document.body.classList.toggle('sail-custom-bg-glow', all.glow === true);
    }

    // Videos play only while they can be seen, and stop for games or a minimized Sail if asked to.
    function updatePlayback() {
        if (!media || media.tagName !== 'VIDEO') return;
        const all = prefs.getAll();
        media.muted = all.sound !== true;
        media.volume = Math.min(100, Math.max(0, Number(all.volume) || 0)) / 100;
        const pause = !visible || (all.pauseHidden !== false && document.hidden) || (all.pauseInGame !== false && gameRunning());
        if (pause) { if (!media.paused) media.pause(); return; }
        if (media.paused) {
            media.play().catch(() => {
                // Sound can be blocked until the window is clicked; play muted rather than not at all.
                if (!media.muted) { media.muted = true; media.play().catch(() => {}); }
            });
        }
    }

    function showMedia(next, key) {
        if (media && media !== next) {
            if (media.tagName === 'VIDEO') { media.pause(); media.removeAttribute('src'); media.load(); }
            media.remove();
        }
        media = next;
        loadedKey = key;
        if (next && !next.isConnected) drift.append(next);
    }

    function apply() {
        if (disposed) return;
        const all = prefs.getAll();
        const source = wantedSource(all);
        const wanted = !!source && (all.gamePages !== false || !onGamePage());
        if (!source) { loadToken++; showMedia(null, ''); setVisible(false); applyLook(all); coverPanels(); return; }
        if (source.key === loadedKey && media) {
            applyLook(all);
            setVisible(wanted);
            updatePlayback();
            coverPanels();
            return;
        }
        // Load it first, so a broken file or link leaves the theme's background instead of a blank window.
        const token = ++loadToken;
        setVisible(false);
        coverPanels();
        loadMedia(source).then(element => {
            if (token !== loadToken || disposed) { if (element.tagName === 'VIDEO') { element.removeAttribute('src'); element.load(); } return; }
            showMedia(element, source.key);
            const now = prefs.getAll();
            applyLook(now);
            setVisible(now.gamePages !== false || !onGamePage());
            updatePlayback();
            coverPanels();
        }).catch(error => {
            if (token !== loadToken || disposed) return;
            console.warn('[Custom Background] Could not load', source.key, '-', error.message);
            try { if (typeof window.sailToast === 'function') window.sailToast(`Custom Background could not load that ${all.source === 'link' ? 'link' : 'file'}. Your theme's background is shown instead.`, { tone: 'warning', key: 'custom-background-load' }); } catch (_) {}
            showMedia(null, '');
            setVisible(false);
            coverPanels();
        });
    }

    // --- Cover the whole window: make large panels along the window's edges see-through, whatever the layout. ---
    // element -> { saved: its own inline values before we changed them, color: its real background, gradient }.
    // The real colour is read once, before painting: reading it again after putting it back can catch a layout's
    // colour transition half way and wrongly see a see-through panel.
    const painted = new Map();
    const PAINT_PROPS = ['background-color', 'background-image', 'backdrop-filter', '-webkit-backdrop-filter'];
    function restorePanel(element) {
        const info = painted.get(element);
        if (!info) return;
        for (const prop of PAINT_PROPS) {
            if (info.saved[prop].value) element.style.setProperty(prop, info.saved[prop].value, info.saved[prop].priority);
            else element.style.removeProperty(prop);
        }
        painted.delete(element);
    }
    function restorePanels() {
        for (const element of Array.from(painted.keys())) restorePanel(element);
    }
    // Forget the panels' saved colours and read them again, all in one go so nothing is drawn in between.
    // Transitions are switched off while reading, so the real colour is read, not one half way there.
    function rereadPanels() {
        const panels = Array.from(painted.keys());
        const transitions = panels.map(element => [element.style.getPropertyValue('transition'), element.style.getPropertyPriority('transition')]);
        panels.forEach(element => element.style.setProperty('transition', 'none', 'important'));
        restorePanels();
        void document.body.offsetHeight;
        requestAnimationFrame(() => requestAnimationFrame(() => panels.forEach((element, index) => {
            const [value, priority] = transitions[index];
            if (value) element.style.setProperty('transition', value, priority); else element.style.removeProperty('transition');
        })));
    }
    function alphaOf(color) {
        const text = String(color || '');
        if (text === 'transparent') return 0;
        const slash = /\/\s*([\d.]+%?)\s*\)$/.exec(text);
        if (slash) return slash[1].endsWith('%') ? parseFloat(slash[1]) / 100 : parseFloat(slash[1]);
        const rgba = /^rgba\([^)]*,\s*([\d.]+)\)$/.exec(text);
        return rgba ? parseFloat(rgba[1]) : 1;
    }
    // Returns true when the element is (now) painted.
    function paint(element, computed, keep, frost) {
        let info = painted.get(element);
        if (!info) {
            const gradient = /gradient\(/.test(computed.backgroundImage) && !/url\(/.test(computed.backgroundImage);
            if (alphaOf(computed.backgroundColor) <= 0.15 && !gradient) return false;
            const saved = {};
            for (const prop of PAINT_PROPS) saved[prop] = { value: element.style.getPropertyValue(prop), priority: element.style.getPropertyPriority(prop) };
            info = { saved, color: computed.backgroundColor, gradient };
            painted.set(element, info);
        }
        element.style.setProperty('background-color', `color-mix(in srgb, ${info.color} ${Math.round(keep * 100)}%, transparent)`, 'important');
        if (info.gradient) element.style.setProperty('background-image', 'none', 'important');
        for (const prop of ['backdrop-filter', '-webkit-backdrop-filter']) {
            if (frost) element.style.setProperty(prop, 'blur(14px)', 'important');
            else if (info.saved[prop].value) element.style.setProperty(prop, info.saved[prop].value, info.saved[prop].priority);
            else element.style.removeProperty(prop);
        }
        return true;
    }
    // Brings panels and text in line with the settings. Called on every change, and (a little later) when the page changes.
    function coverPanels() {
        const all = prefs.getAll();
        const coverOn = !disposed && visible && all.cover === true;
        const textOn = !disposed && visible && (all.textInvert === true || !!all.textColor);
        if (!coverOn && !textOn) { restoreText(); restorePanels(); watchPanels(false); return; }
        watchPanels(true);
        if (coverOn) paintPanels(all); else restorePanels();
        if (textOn) recolorText(all); else restoreText();
    }
    function paintPanels(all) {
        if (rereadSoon) { rereadSoon = false; rereadPanels(); }
        const stillPanels = new Set();
        const width = window.innerWidth, height = window.innerHeight, edge = 4;
        const smallest = width * height * 0.01;
        const keep = Math.min(100, Math.max(0, Number(all.panelOpacity))) / 100;
        const walk = (parent, depth) => {
            for (const element of parent.children) {
                if (element === layer || element.tagName === 'SCRIPT' || element.tagName === 'STYLE') continue;
                // Dialogs and pop-ups keep their own background so they stay readable.
                if (element.classList.contains('modal') || element.getAttribute('role') === 'dialog') continue;
                const rect = element.getBoundingClientRect();
                if (rect.width * rect.height < smallest) continue;
                const computed = getComputedStyle(element);
                if (computed.display === 'none' || computed.visibility === 'hidden') continue;
                if (computed.position === 'fixed' && rect.width < width * 0.9 && rect.height < height * 0.9) continue;
                // A panel runs along most of the window edge it touches (sidebar, header, the main area). A card that
                // only pokes past the bottom while you scroll is not one, so it keeps its own look (no frost).
                const onSide = (rect.left <= edge || rect.right >= width - edge) && rect.height >= height * 0.5;
                const onTopOrBottom = (rect.top <= edge || rect.bottom >= height - edge) && rect.width >= width * 0.5;
                const onEdge = onSide || onTopOrBottom;
                if (onEdge && paint(element, computed, keep, all.frost !== false)) stillPanels.add(element);
                if (depth < 14) walk(element, depth + 1);
            }
        };
        walk(document.body, 0);
        // Panels that went away, shrank or moved off the edge get their own look back.
        for (const element of Array.from(painted.keys())) if (!stillPanels.has(element)) restorePanel(element);
    }

    // --- Text: invert, or use one chosen color, for text that sits right on the background. ---
    // Only grey and white text changes (colored text such as an active tab or a link keeps its color), and only text
    // with nothing solid behind it: buttons, covers, inputs, dialogs and panels with their own color keep their text.
    const recolored = new Map(); // element -> its own inline color before we changed it
    function restoreText() {
        for (const [element, saved] of recolored) {
            if (saved.value) element.style.setProperty('color', saved.value, saved.priority);
            else element.style.removeProperty('color');
        }
        recolored.clear();
    }
    const rgbaOf = color => {
        const match = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(String(color || ''));
        if (!match) return null;
        const alpha = match[4] === undefined ? 1 : match[4].endsWith('%') ? parseFloat(match[4]) / 100 : parseFloat(match[4]);
        return [Number(match[1]), Number(match[2]), Number(match[3]), alpha];
    };
    function recolorText(all) {
        const chosen = /^#[0-9a-f]{6}$/.test(all.textColor || '') ? [1, 3, 5].map(i => parseInt(all.textColor.slice(i, i + 2), 16)) : null;
        // Read every element's own color with ours taken off, and with transitions off so nothing fades back and forth.
        document.documentElement.setAttribute('data-scb-reading', '');
        restoreText();
        const onBackground = new Map(); // element -> true when nothing solid is behind it (up to <body>)
        const isOnBackground = element => {
            if (!element || element === document.body || element === document.documentElement) return true;
            if (onBackground.has(element)) return onBackground.get(element);
            let result;
            if (element === layer || element.matches('.modal, [role="dialog"], input, textarea, select, svg *')) result = false;
            else {
                const computed = getComputedStyle(element);
                const solidColor = !painted.has(element) && alphaOf(computed.backgroundColor) > 0.35;
                const picture = computed.backgroundImage !== 'none' && !painted.has(element);
                result = solidColor || picture ? false : isOnBackground(element.parentElement);
            }
            onBackground.set(element, result);
            return result;
        };
        const targets = new Set();
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, { acceptNode: node => node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT });
        for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.parentElement) targets.add(node.parentElement);
        // Icons follow their element's text color.
        for (const svg of document.body.querySelectorAll('svg')) if (svg.parentElement && !svg.parentElement.closest('svg')) targets.add(svg.parentElement);
        const changes = [];
        for (const element of targets) {
            if (layer.contains(element) || element.closest('script, style, .modal, [role="dialog"]')) continue;
            if (!isOnBackground(element)) continue;
            const color = rgbaOf(getComputedStyle(element).color);
            if (!color || color[3] === 0) continue;
            const [r, g, b, a] = color;
            if (Math.max(r, g, b) - Math.min(r, g, b) > 50) continue; // colored text keeps its color
            const light = (r + g + b) / 765;
            let next;
            if (chosen) next = `rgba(${chosen.join(', ')}, ${+(a * (0.45 + 0.55 * light)).toFixed(3)})`; // dimmer text stays dimmer
            else next = `rgba(${255 - r}, ${255 - g}, ${255 - b}, ${a})`;
            changes.push([element, next]);
        }
        for (const [element, next] of changes) {
            recolored.set(element, { value: element.style.getPropertyValue('color'), priority: element.style.getPropertyPriority('color') });
            element.style.setProperty('color', next, 'important');
        }
        void document.body.offsetHeight;
        requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.removeAttribute('data-scb-reading')));
    }
    // Layouts, pages and panels come and go, so look again (a little later) when the page changes.
    let observer = null;
    let coverTimer = null;
    let lastBodyClass = document.body.className;
    let rereadSoon = false;
    const coverSoon = () => { clearTimeout(coverTimer); coverTimer = setTimeout(coverPanels, 400); };
    function watchPanels(on) {
        if (on && !observer) {
            observer = new MutationObserver(mutations => {
                if (mutations.every(mutation => layer.contains(mutation.target))) return;
                // Sail rewrites <body>'s classes on every click and focus change, usually to the same thing, so only
                // a real change (a new theme or layout) makes the panels' real colours get read again.
                if (document.body.className !== lastBodyClass) { lastBodyClass = document.body.className; rereadSoon = true; }
                coverSoon();
            });
            observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
            window.addEventListener('resize', coverSoon);
        } else if (!on && observer) {
            observer.disconnect();
            observer = null;
            window.removeEventListener('resize', coverSoon);
        }
    }

    const onVisibility = () => updatePlayback();
    document.addEventListener('visibilitychange', onVisibility);
    const playbackTimer = setInterval(updatePlayback, 5000);

    apply();
    const stops = [
        prefs.onChange(() => apply()),
        typeof SailAPI.onNavigate === 'function' ? SailAPI.onNavigate(() => apply()) : null,
        typeof SailAPI.onLibraryChange === 'function' ? SailAPI.onLibraryChange(() => apply()) : null,
        typeof SailAPI.onAddonsChange === 'function' ? SailAPI.onAddonsChange(() => coverSoon()) : null
    ].filter(Boolean);

    return {
        dispose() {
            disposed = true;
            stops.forEach(stop => { try { stop(); } catch (_) {} });
            loadToken++;
            clearInterval(playbackTimer);
            clearTimeout(coverTimer);
            document.removeEventListener('visibilitychange', onVisibility);
            watchPanels(false);
            restoreText();
            restorePanels();
            document.documentElement.removeAttribute('data-scb-reading');
            showMedia(null, '');
            layer.remove();
            style.remove();
            document.body.classList.remove('sail-custom-bg-on', 'sail-custom-bg-glow');
        }
    };
};
