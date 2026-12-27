// Custom Background for Sail Launcher: any picture, GIF or video (from this PC or a link) behind the launcher,
// with fit, crop, darken, blur, color, accent tint, an optional slow drift, theme colors taken from it, and an
// option to show it behind every panel. Settings live in Plugin Manager -> Settings (or the plugin's own button, if placed).

module.exports = function (SailAPI, context) {
    const fs = require('fs');
    const { pathToFileURL } = require('url');
    delete require.cache[require.resolve('./colors')];    // Sail only reloads this file after an update
    const Colors = require('./colors');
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
    const RETRY_MS = 30000;

    const style = document.createElement('style');
    style.id = 'sail-custom-bg-style';
    style.textContent = `
        #sail-custom-bg { position: fixed; inset: 0; z-index: -3; pointer-events: none; overflow: hidden; opacity: 0; transition: opacity .25s ease; }
        #sail-custom-bg.no-fade { transition: none; }
        #sail-custom-bg.shown { opacity: 1; }
        #sail-custom-bg .scb-frame, #sail-custom-bg .scb-drift { position: absolute; inset: 0; }
        #sail-custom-bg .scb-media { position: absolute; inset: 0; width: 100%; height: 100%; }
        #sail-custom-bg video.scb-media { display: block; }
        #sail-custom-bg .scb-tint { position: absolute; inset: 0; background: var(--accent, #a855f7); mix-blend-mode: color; }
        #sail-custom-bg .scb-dim { position: absolute; inset: 0; background: #000; }
        #sail-custom-bg .scb-tint[hidden], #sail-custom-bg .scb-dim[hidden] { display: none; }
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
    let failedAt = 0;          // when the picture last could not be loaded; it is tried again later
    let playbackTimer = 0;     // only runs while a video is shown

    const kindOf = name => VIDEO.test(name) ? 'video' : IMAGE.test(name) ? 'image' : '';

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
        if (/^https:\/\//i.test(value)) return { key: value, url: value, kind: kindOf(value.split(/[?#]/)[0]) };
        const kind = kindOf(value);     // a file's own name may have a # in it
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
            probe.onload = async () => {
                clearTimeout(timer);
                try { await probe.decode(); } catch (_) { /* It loaded, so it can still be drawn. */ }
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
            // No filter at all when it would change nothing: a filter costs a full-window pass on every redraw.
            const saturation = Math.max(0, Number(all.saturation));
            media.style.filter = [blur ? `blur(${blur}px)` : '', saturation !== 100 ? `saturate(${saturation}%)` : ''].filter(Boolean).join(' ');
        }
        tint.style.opacity = String(Math.min(60, Math.max(0, Number(all.tint) || 0)) / 100);
        dim.style.opacity = String(Math.min(90, Math.max(0, Number(all.dim) || 0)) / 100);
        tint.hidden = Number(tint.style.opacity) === 0;
        dim.hidden = Number(dim.style.opacity) === 0;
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
        clearInterval(playbackTimer);
        playbackTimer = next && next.tagName === 'VIDEO' ? setInterval(updatePlayback, 5000) : 0;
    }

    function apply() {
        if (disposed) return;
        const all = prefs.getAll();
        const source = wantedSource(all);
        const wanted = !!source && (all.gamePages !== false || !onGamePage());
        failedAt = source ? 0 : Date.now();
        if (!source) { loadToken++; showMedia(null, ''); setVisible(false); applyLook(all); adaptColors(all); coverPanels(); return; }
        if (source.key === loadedKey && media) {
            applyLook(all);
            setVisible(wanted);
            updatePlayback();
            adaptColors(all);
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
            adaptColors(now);
            coverPanels();
        }).catch(error => {
            if (token !== loadToken || disposed) return;
            console.warn('[Custom Background] Could not load', source.key, '-', error.message);
            try { if (typeof window.sailToast === 'function') window.sailToast(`Custom Background could not load that ${all.source === 'link' ? 'link' : 'file'}. Your theme's background is shown instead.`, { tone: 'warning', key: 'custom-background-load' }); } catch (_) {}
            failedAt = Date.now();
            showMedia(null, '');
            setVisible(false);
            adaptColors(all);
            coverPanels();
        });
    }

    // --- Adaptive colors: the picture's colors in the theme. ---
    // Ours are set on everything inside <body>, not on <body> itself, so the theme's own colors can always be read
    // there and never have to be put back first.
    const SAMPLE_W = 48, SAMPLE_H = 27, FOLLOW_MS = 1000, FOLLOW_PART = 0.4;
    const GIF_SAMPLES = 40, GIF_MAX_BYTES = 80 * 1024 * 1024;
    const ANIMATED = { gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' };
    const colorSheet = document.createElement('style');
    colorSheet.id = 'sail-custom-bg-colors';
    const probe = document.createElement('i');
    probe.style.cssText = 'display:none!important;transition:none!important';
    let palette = null;         // the colors in use
    let frames = null;          // an animated picture: { palettes, length } of one round
    let framesFrom = 0;
    let colorKey = '';          // which background `palette` was read from
    let colorToken = 0;
    let followTimer = 0;
    let themeColors = null;     // [name, kind, [r, g, b, a]] of the theme as it is now
    let themeSignature = '';
    let themeWatch = null, themeFrame = 0;
    let canvas = null;
    const calm = () => document.body.classList.contains('less-animations') || document.body.classList.contains('reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;

    function paletteOf(picture) {
        canvas = canvas || new OffscreenCanvas(SAMPLE_W, SAMPLE_H).getContext('2d', { willReadFrequently: true });
        canvas.clearRect(0, 0, SAMPLE_W, SAMPLE_H);
        canvas.drawImage(picture, 0, 0, SAMPLE_W, SAMPLE_H);
        return Colors.readPalette(canvas.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data);
    }
    // The colors through one round of an animated picture, read once; null for one that stands still.
    async function readFrames(source, isWanted) {
        const type = ANIMATED[(/\.([a-z]+)(?:[?#].*)?$/i.exec(source.url) || ['', ''])[1].toLowerCase()];
        if (!type || typeof ImageDecoder === 'undefined') return null;
        let data;
        if (source.url.startsWith('file:')) {
            if ((await fs.promises.stat(source.key)).size > GIF_MAX_BYTES) return null;
            data = await fs.promises.readFile(source.key);
        } else {
            const answer = await fetch(source.url);
            if (!answer.ok || Number(answer.headers.get('content-length')) > GIF_MAX_BYTES) return null;
            data = await answer.arrayBuffer();
        }
        const decoder = new ImageDecoder({ data, type });
        try {
            await decoder.tracks.ready;
            await decoder.completed;    // only then is the number of frames final
            const count = decoder.tracks.selectedTrack ? decoder.tracks.selectedTrack.frameCount : 1;
            if (count < 2) return null;
            const samples = Math.min(count, GIF_SAMPLES);
            const palettes = [];
            let time = 0;
            for (let i = 0; i < samples && isWanted(); i++) {
                const { image } = await decoder.decode({ frameIndex: Math.floor(i * count / samples) });
                palettes.push(paletteOf(image));
                time += (image.duration || 100000) / 1000;
                image.close();
            }
            return palettes.length ? { palettes, length: Math.max(200, time / palettes.length * count) } : null;
        } finally { decoder.close(); }
    }

    // The theme's own colors, read again when the theme or layout may have changed.
    function readTheme() {
        const computed = getComputedStyle(document.body);
        const found = [];
        for (const [kind, names] of Object.entries(Colors.TOKENS)) {
            for (const name of names) { const value = computed.getPropertyValue(name).trim(); if (value) found.push([name, kind, value]); }
        }
        const signature = JSON.stringify(found);
        if (signature === themeSignature) return false;
        themeSignature = signature;
        if (!probe.isConnected) document.body.append(probe);
        themeColors = found.map(([name, kind, value]) => {
            probe.style.color = '';
            probe.style.color = value;
            return [name, kind, probe.style.color ? Colors.parseColor(getComputedStyle(probe).color) : null];
        }).filter(entry => entry[2]);
        return true;
    }
    let written = '';
    function writeColors() {
        const all = prefs.getAll();
        const on = !disposed && all.adaptColors === true && palette && (all.adaptLayouts !== false || !document.body.classList.contains('sl-layout'));
        const strength = Math.min(100, Math.max(0, Number(all.adaptStrength) || 0)) / 100;
        const rules = !on ? [] : themeColors.filter(([, kind]) => all.adaptScope !== 'accent' || kind === 'accent')
            .map(([name, kind, color]) => [name, Colors.adapt(color, kind, palette, strength)]).filter(([, value]) => value);
        const css = rules.length ? `body > * { ${rules.map(([name, value]) => `${name}: ${value};`).join(' ')} }` : '';
        if (css === written) return;
        written = css;
        colorSheet.textContent = css;
        if (!colorSheet.isConnected) document.head.appendChild(colorSheet);
        // The see-through panels are made from the theme's colors, so they are worked out again in the same frame.
        if (painted.size && all.cover === true && visible) { rereadPanels(); paintPanels(all, false); }
    }
    function onThemeMaybeChanged() {
        if (themeFrame) return;
        themeFrame = requestAnimationFrame(() => { themeFrame = 0; if (themeWatch && readTheme()) writeColors(); });
    }
    function watchTheme(on) {
        if (on && !themeWatch) {
            themeWatch = new MutationObserver(mutations => {
                if (mutations.some(({ type, target, oldValue, attributeName }) => type !== 'attributes'
                    ? target !== colorSheet && target.parentNode !== colorSheet : (oldValue || '') !== (target.getAttribute(attributeName) || ''))) onThemeMaybeChanged();
            });
            themeWatch.observe(document.body, { attributes: true, attributeOldValue: true, attributeFilter: ['class', 'style'] });
            themeWatch.observe(document.head, { childList: true, subtree: true, characterData: true });
        } else if (!on && themeWatch) {
            themeWatch.disconnect();
            themeWatch = null;
            cancelAnimationFrame(themeFrame);
            themeFrame = 0;
        }
    }
    const hasColor = next => !!(next && (next.accent || next.base));
    // Once a second while a video or animated picture plays: a small step towards what it shows now. A black or
    // grey moment keeps the colors there were.
    function follow() {
        if (document.hidden || !visible || !media) return;
        const isVideo = media.tagName === 'VIDEO';
        if (isVideo && palette && media.paused) return;
        let next;
        try {
            next = isVideo ? paletteOf(media) : frames.palettes[Math.floor(((performance.now() - framesFrom) % frames.length) / frames.length * frames.palettes.length)];
        } catch (error) { console.warn('[Custom Background] Could not read the colors of this video -', error.message); stopFollowing(); return; }
        if (!hasColor(next)) return;
        palette = palette ? Colors.blend(palette, next, FOLLOW_PART) : next;
        writeColors();
        if (prefs.getAll().adaptLive === false || calm()) stopFollowing();
    }
    function stopFollowing() { clearInterval(followTimer); followTimer = 0; }
    function adaptColors(all) {
        const source = media && all.adaptColors === true ? wantedSource(all) : null;
        if (!source || source.key !== loadedKey) {
            colorToken++;
            stopFollowing();
            watchTheme(false);
            palette = null; frames = null; colorKey = '';
            writeColors();
            return;
        }
        watchTheme(true);
        readTheme();
        const live = all.adaptLive !== false && !calm();
        const isVideo = media.tagName === 'VIDEO';
        // A video often starts black, so it is looked at until it shows a color even when it is not followed.
        const start = () => {
            if (!followTimer && (isVideo ? live || !palette : frames && live)) followTimer = setInterval(follow, FOLLOW_MS);
            if (followTimer && !live && palette) stopFollowing();
        };
        if (colorKey === source.key) { writeColors(); start(); return; }
        colorKey = source.key;
        palette = null; frames = null;
        stopFollowing();
        const token = ++colorToken;
        const isWanted = () => token === colorToken && !disposed;
        if (isVideo) { follow(); start(); return; }
        const picture = new Image();
        picture.onload = () => {
            if (!isWanted()) return;
            try { palette = paletteOf(picture); } catch (error) { console.warn('[Custom Background] Could not read the colors of this picture -', error.message); return; }
            writeColors();
            framesFrom = performance.now();
            readFrames(source, isWanted).then(found => {
                if (!found || !isWanted()) return;
                frames = found;
                if (!hasColor(palette)) { palette = found.palettes.find(hasColor) || palette; writeColors(); }
                start();
            }).catch(error => console.warn('[Custom Background] Could not read the frames of this picture -', error.message));
        };
        picture.src = source.url;
    }
    const endColors = () => { colorToken++; stopFollowing(); watchTheme(false); palette = null; writeColors(); colorSheet.remove(); probe.remove(); };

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
    // Forget the panels' saved colours so they are read again, all in one go so nothing is drawn in between.
    // Transitions are switched off while reading, so the real colour is read, not one half way there.
    const stilled = new Map(); // element -> its own inline transition, while ours holds it still
    let stillToken = 0;
    function rereadPanels() {
        for (const element of painted.keys()) {
            if (!stilled.has(element)) stilled.set(element, [element.style.getPropertyValue('transition'), element.style.getPropertyPriority('transition')]);
            element.style.setProperty('transition', 'none', 'important');
        }
        restorePanels();
        const token = ++stillToken;
        requestAnimationFrame(() => requestAnimationFrame(() => { if (token === stillToken) releasePanels(); }));
    }
    function releasePanels() {
        for (const [element, [value, priority]] of stilled) {
            if (value) element.style.setProperty('transition', value, priority); else element.style.removeProperty('transition');
        }
        stilled.clear();
    }
    function alphaOf(color) {
        const text = String(color || '');
        if (text === 'transparent') return 0;
        const slash = /\/\s*([\d.]+%?)\s*\)$/.exec(text);
        if (slash) return slash[1].endsWith('%') ? parseFloat(slash[1]) / 100 : parseFloat(slash[1]);
        const rgba = /^rgba\([^)]*,\s*([\d.]+)\)$/.exec(text);
        return rgba ? parseFloat(rgba[1]) : 1;
    }
    // Remembers a panel's own look; null when it has no background worth changing.
    function panelInfo(element, computed) {
        const known = painted.get(element);
        if (known) return known;
        const gradient = /gradient\(/.test(computed.backgroundImage) && !/url\(/.test(computed.backgroundImage);
        if (alphaOf(computed.backgroundColor) <= 0.15 && !gradient) return null;
        const saved = {};
        for (const prop of PAINT_PROPS) saved[prop] = { value: element.style.getPropertyValue(prop), priority: element.style.getPropertyPriority(prop) };
        return { saved, color: computed.backgroundColor, gradient, look: '' };
    }
    // Writes only what is different, so a page change does not restyle panels that already look right.
    function paint(element, info, keep, frost) {
        painted.set(element, info);
        const look = `${keep}|${frost}`;
        if (info.look === look) return;
        info.look = look;
        element.style.setProperty('background-color', `color-mix(in srgb, ${info.color} ${Math.round(keep * 100)}%, transparent)`, 'important');
        if (info.gradient) element.style.setProperty('background-image', 'none', 'important');
        for (const prop of ['backdrop-filter', '-webkit-backdrop-filter']) {
            if (frost) element.style.setProperty(prop, 'blur(14px)', 'important');
            else if (info.saved[prop].value) element.style.setProperty(prop, info.saved[prop].value, info.saved[prop].priority);
            else element.style.removeProperty(prop);
        }
    }
    // Brings panels and text in line with the settings. `settled` is false for the quick look taken before the next
    // frame is drawn: it only adds. The look taken once the page has come to rest also takes back what no longer fits.
    function coverPanels(settled = true) {
        const all = prefs.getAll();
        const coverOn = !disposed && visible && all.cover === true;
        const textOn = !disposed && visible && (all.textInvert === true || !!all.textColor);
        if (!coverOn && !textOn) { restoreText(); restorePanels(); watchPanels(false); return; }
        watchPanels(true);
        if (coverOn) paintPanels(all, settled); else restorePanels();
        if (textOn) { if (settled) recolorText(all); else recolorNewText(all); } else restoreText();
    }
    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'WEBVIEW', 'IFRAME', 'IMG', 'VIDEO', 'CANVAS', 'SVG']);
    function paintPanels(all, settled) {
        if (rereadSoon) { rereadSoon = false; rereadPanels(); }
        const width = window.innerWidth, height = window.innerHeight;
        const smallest = width * height * 0.01;
        const keep = Math.min(100, Math.max(0, Number(all.panelOpacity))) / 100;
        const found = [];
        const seen = new Set();
        // Only reads here; everything is written afterwards, so the browser works out the page once and not per panel.
        const walk = (parent, depth, moving, page) => {
            for (const element of parent.children) {
                // Pictures, videos and web pages cover whatever is behind them, so there is nothing to see through.
                if (element === layer || SKIP_TAGS.has(element.tagName.toUpperCase())) continue;
                // Dialogs and pop-ups keep their own background so they stay readable.
                if (element.classList.contains('modal') || element.getAttribute('role') === 'dialog') continue;
                const rect = element.getBoundingClientRect();
                if (rect.width * rect.height < smallest) continue;
                // A panel is at least half as wide or as high as the window, and nothing inside something smaller is.
                // Looking into every game card would also make the browser lay out the ones it skips off screen.
                // The panel that holds a whole game or mod page is one however short its text is, or is while it loads.
                const wholePage = element.classList.contains('ddp-page') && rect.width > 0;
                if (rect.width < width * 0.5 && rect.height < height * 0.5 && !wholePage) continue;
                // `page` is the scrolling area this is in. Everything in it is judged by its place in the page, never by where
                // it happens to be on the screen: a panel must not change its look because you scrolled.
                if (rect.right <= 0 || rect.left >= width || !page && (rect.bottom <= 0 || rect.top >= height)) continue;
                const computed = getComputedStyle(element);
                if (computed.display === 'none' || computed.visibility === 'hidden') continue;
                if (computed.position === 'fixed' && rect.width < width * 0.9 && rect.height < height * 0.9) continue;
                // A page that is still sliding in is a little off its place, so its panels count as on the edge already.
                const slides = moving || !settled && element.getAnimations().length > 0;
                const edge = slides ? 16 : 4;
                // A panel runs along most of the window edge it touches (sidebar, header, the main area). A card that
                // only pokes past the bottom while you scroll is not one, so it keeps its own look (no frost).
                const onSide = (rect.left <= edge || rect.right >= width - edge) && rect.height >= height * 0.5;
                const top = page && computed.position !== 'sticky' ? rect.top + page.scrolled : rect.top;
                const atTop = Math.abs(top) <= edge, atBottom = !page && Math.abs(rect.bottom - height) <= edge;
                const across = page ? rect.height >= page.height - edge : rect.top <= edge && rect.bottom >= height - edge;
                const onTopOrBottom = (atTop || atBottom || across) && rect.width >= width * 0.5;
                const info = onSide || onTopOrBottom || wholePage ? panelInfo(element, computed) : null;
                if (info) { found.push([element, info]); seen.add(element); }
                if (depth >= 14) continue;
                let inside = page;
                if (/auto|scroll/.test(computed.overflowY)) {
                    // A small scrolling list in a page is not a page of its own, but how far it is scrolled counts.
                    if (page) inside = { height: page.height, scrolled: page.scrolled + element.scrollTop };
                    else if (rect.height >= height * 0.5) inside = { height: element.clientHeight, scrolled: element.scrollTop };
                }
                walk(element, depth + 1, slides, inside);
            }
        };
        walk(document.body, 0, false, null);
        // Panels that shrank, moved off the edge or left the page get their own look back. One that is only hidden keeps
        // ours, so its page is right from the first frame when you come back to it.
        const gone = settled ? Array.from(painted.keys()).filter(element => !seen.has(element) && !(element.isConnected && !element.getClientRects().length)) : [];
        const frost = all.frost !== false;
        for (const [element, info] of found) paint(element, info, keep, frost);
        gone.forEach(restorePanel);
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
    const chosenColor = all => /^#[0-9a-f]{6}$/.test(all.textColor || '') ? [1, 3, 5].map(i => parseInt(all.textColor.slice(i, i + 2), 16)) : null;
    // The new color for one text color, or '' when it keeps its own.
    function newColor(text, chosen) {
        const color = rgbaOf(text);
        if (!color || color[3] === 0) return '';
        const [r, g, b, a] = color;
        if (Math.max(r, g, b) - Math.min(r, g, b) > 50) return ''; // colored text keeps its color
        const light = (r + g + b) / 765;
        if (chosen) return `rgba(${chosen.join(', ')}, ${+(a * (0.45 + 0.55 * light)).toFixed(3)})`; // dimmer text stays dimmer
        return `rgba(${255 - r}, ${255 - g}, ${255 - b}, ${a})`;
    }
    function setTextColors(changes) {
        for (const [element, next] of changes) {
            recolored.set(element, { value: element.style.getPropertyValue('color'), priority: element.style.getPropertyPriority('color') });
            element.style.setProperty('color', next, 'important');
        }
    }
    // Tells whether an element sits right on the background, with nothing solid between them.
    function backgroundCheck() {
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
        return isOnBackground;
    }
    // The elements with text or an icon of their own that sit on the background. Nothing inside something solid does, so
    // that is not looked into, and neither are cards the browser skips while they are off screen (see onSkipped).
    function textElements(isOnBackground) {
        const targets = new Set();
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, { acceptNode: node => {
            if (node.nodeType === 3) return node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
            if (node.tagName === 'SCRIPT' || node.tagName === 'STYLE' || !isOnBackground(node)) return NodeFilter.FILTER_REJECT;
            if (node.tagName.toLowerCase() === 'svg') { targets.add(node.parentElement); return NodeFilter.FILTER_REJECT; } // icons follow their element's text color
            if (typeof node.checkVisibility === 'function' && getComputedStyle(node).contentVisibility === 'auto') {
                // Any child will do (the first can be a hidden button). Asking without the option would lay the card out.
                if (node.children.length && !Array.from(node.children).some(child => child.checkVisibility({ contentVisibilityAuto: true }))) return NodeFilter.FILTER_REJECT;
            }
            return NodeFilter.FILTER_ACCEPT;
        } });
        for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeType === 3 && node.parentElement) targets.add(node.parentElement);
        targets.delete(document.body);
        return targets;
    }
    // Reads every element's own color again, with ours taken off and transitions off so nothing fades back and forth.
    function recolorText(all) {
        const chosen = chosenColor(all);
        document.documentElement.setAttribute('data-scb-reading', '');
        restoreText();
        const isOnBackground = backgroundCheck();
        const changes = [];
        for (const element of textElements(isOnBackground)) {
            const next = newColor(getComputedStyle(element).color, chosen);
            if (next) changes.push([element, next]);
        }
        setTextColors(changes);
        void document.body.offsetHeight;
        requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.removeAttribute('data-scb-reading')));
    }
    // The quick look: text that was not there before gets its color at once, and the rest is left alone.
    function recolorNewText(all) {
        const chosen = chosenColor(all);
        const isOnBackground = backgroundCheck();
        const changes = [];
        for (const element of textElements(isOnBackground)) {
            if (recolored.has(element)) continue;
            const own = getComputedStyle(element).color;
            let above = element.parentElement;
            while (above && !recolored.has(above)) above = above.parentElement;
            if (above && getComputedStyle(above).color === own) continue; // already has the new color from its parent
            const next = newColor(own, chosen);
            if (next) changes.push([element, next]);
        }
        setTextColors(changes);
    }
    // Layouts, pages and panels come and go. The page is looked at right before the next frame is drawn, so a new panel
    // never shows without its look first, and again once things have come to rest (at the latest a second later).
    const SETTLE_MS = 300, SETTLE_MAX_MS = 1000, QUICK_GAP_MS = 100;
    let observer = null;
    let coverFrame = 0, quickTimer = null, settleTimer = null;
    let settleBy = 0, lastQuick = 0;
    let lastBodyClass = document.body.className;
    let rereadSoon = false;
    function coverSoon() {
        const now = performance.now();
        if (!settleBy) settleBy = now + SETTLE_MAX_MS;
        clearTimeout(settleTimer);
        settleTimer = setTimeout(() => { settleBy = 0; coverPanels(true); }, Math.max(0, Math.min(SETTLE_MS, settleBy - now)));
        if (coverFrame || quickTimer) return;
        const wait = lastQuick + QUICK_GAP_MS - now;
        if (wait > 0) quickTimer = setTimeout(() => { quickTimer = null; quickLook(); }, wait); else quickLook();
    }
    function quickLook() {
        coverFrame = requestAnimationFrame(() => { coverFrame = 0; lastQuick = performance.now(); if (!disposed) coverPanels(false); });
    }
    function stopCovering() {
        cancelAnimationFrame(coverFrame);
        clearTimeout(quickTimer);
        clearTimeout(settleTimer);
        coverFrame = 0; quickTimer = null; settleTimer = null; settleBy = 0;
    }
    // Only a change of "display" in an inline style matters here (Sail shows and hides its pages that way), not the
    // moving bars and our own colors.
    const displayOf = text => (/(?:^|;)\s*display\s*:\s*([\w-]+)/.exec(text || '') || [])[1] || '';
    function changesPanels(mutation) {
        const target = mutation.target;
        if (layer.contains(target)) return false;
        if (mutation.type !== 'attributes') return true;
        if (mutation.attributeName === 'style') return displayOf(mutation.oldValue) !== displayOf(target.getAttribute('style'));
        if (mutation.attributeName === 'class') return (mutation.oldValue || '') !== (target.getAttribute('class') || '');
        return true;
    }
    // A card that scrolls into view is drawn for the first time: its text may need the new color.
    const onSkipped = event => {
        const all = prefs.getAll();
        if (!event.skipped && (all.textInvert === true || all.textColor)) coverSoon();
    };
    function watchPanels(on) {
        if (on && !observer) {
            observer = new MutationObserver(mutations => {
                if (!mutations.some(changesPanels)) return;
                // Sail rewrites <body>'s classes on every click and focus change, usually to the same thing, so only
                // a real change (a new theme or layout) makes the panels' real colours get read again.
                if (document.body.className !== lastBodyClass) { lastBodyClass = document.body.className; rereadSoon = true; }
                coverSoon();
            });
            observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['class', 'style', 'hidden'] });
            window.addEventListener('resize', coverSoon);
            document.addEventListener('contentvisibilityautostatechange', onSkipped);
        } else if (!on && observer) {
            observer.disconnect();
            observer = null;
            stopCovering();
            window.removeEventListener('resize', coverSoon);
            document.removeEventListener('contentvisibilityautostatechange', onSkipped);
        }
    }

    const onVisibility = () => updatePlayback();
    document.addEventListener('visibilitychange', onVisibility);
    // Moving around Sail does not change the picture, only whether this page shows it.
    function onNavigate() {
        if (disposed) return;
        const all = prefs.getAll();
        const wanted = all.gamePages !== false || !onGamePage();
        if (media && wanted !== visible) { setVisible(wanted); updatePlayback(); coverPanels(); return; }
        if (!media && failedAt && Date.now() - failedAt > RETRY_MS) { apply(); return; }
        if (observer) coverSoon();
    }

    apply();
    const stops = [
        prefs.onChange(() => apply()),
        typeof SailAPI.onNavigate === 'function' ? SailAPI.onNavigate(onNavigate) : null,
        typeof SailAPI.onLibraryChange === 'function' ? SailAPI.onLibraryChange(updatePlayback) : null,
        typeof SailAPI.onAddonsChange === 'function' ? SailAPI.onAddonsChange(() => { if (observer) coverSoon(); }) : null
    ].filter(Boolean);

    return {
        dispose() {
            disposed = true;
            stops.forEach(stop => { try { stop(); } catch (_) {} });
            loadToken++;
            clearInterval(playbackTimer);
            document.removeEventListener('visibilitychange', onVisibility);
            endColors();
            watchPanels(false);
            restoreText();
            restorePanels();
            releasePanels();
            document.documentElement.removeAttribute('data-scb-reading');
            showMedia(null, '');
            layer.remove();
            style.remove();
            document.body.classList.remove('sail-custom-bg-on', 'sail-custom-bg-glow');
        }
    };
};
