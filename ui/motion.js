/* The launcher's movement: page changes, covers travelling between places, and lists that glide.
   Everything here is decoration. With reduced motion, less animations, or a hidden window the change happens at once. */
(function () {
    'use strict';

    const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
    const GHOST = 'sailGhost';
    const LEAVE_MS = 130, ARRIVE_MS = 340, TRAVEL_MS = 380;
    const CLEAR_MS = 30; // the old page is on its way out before the new one shows
    const CASCADE_MS = 110; // how much later the bottom of a page comes in than its top
    const ARRIVE_EASE = 'cubic-bezier(0.3, 0.6, 0.3, 1)'; // softer than EASE, with which a fade is over at once
    // How far a page moves as it leaves and arrives, by the kind of move.
    const SHIFTS = { 'page-down': [-10, 22], 'page-up': [10, -22], 'page-fade': [0, 0], game: [0, 14] };
    let current = null;
    let waiting = null; // what to tell once the pages are in place, while a page change is being made
    const resizing = new Map(); // element -> ends its movement

    const reduced = () => document.body.classList.contains('less-animations') || document.body.classList.contains('reduce-motion');
    const still = () => reduced() || document.hidden;
    const speed = () => Number(document.documentElement.style.getPropertyValue('--sail-motion-speed')) || 1;

    function animate(element, keyframes, duration, options = {}) {
        if (!element || reduced()) return null;
        const animation = element.animate(keyframes, { duration, easing: EASE, ...options });
        animation.playbackRate = speed();
        return animation;
    }

    const scroller = () => document.getElementById('mainScroller');

    /** The element, if any part of it can be seen on the page right now, also inside a strip that scrolls sideways. */
    function visible(element) {
        if (!element || !element.getClientRects().length) return null;
        let { left, top, right, bottom } = element.getBoundingClientRect();
        const page = scroller();
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
            if (parent !== page && getComputedStyle(parent).overflowX === 'visible') continue;
            const box = parent.getBoundingClientRect();
            left = Math.max(left, box.left); right = Math.min(right, box.right);
            top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom);
            if (right - left < 8 || bottom - top < 8) return null;
            if (parent === page) break;
        }
        return element;
    }

    // ---- Moving between pages ----
    // The real pages move, never a picture of them: a picture (a view transition) can't hold the blur of see-through
    // panels, which then appears late, and it could show its first frame once more at the end.

    /** Everything that takes turns on screen: the pages, the two halves of Game Downloads, the picture viewer. */
    const surfaces = () => [...scroller().children, ...['downloadSearchPanel', 'downloadDetailPanel', 'downloadScreenshotViewer', 'workshopPicker', 'workshopGame', 'workshopDetail']
        .map(id => document.getElementById(id)).filter(Boolean)];
    const outermost = list => list.filter(element => !list.some(other => other !== element && other.contains(element)));
    function switchedOff(element) {
        for (let at = element; at && at !== scroller() && at !== document.body; at = at.parentElement) {
            if (at.hidden || at.style.display === 'none') return true;
        }
        return false;
    }

    /** Whether an element draws something itself, apart from what is in it. */
    function draws(element, style) {
        return style.backgroundColor !== 'rgba(0, 0, 0, 0)' || style.backgroundImage !== 'none' || style.boxShadow !== 'none'
            || ['Top', 'Bottom'].some(side => parseFloat(style[`border${side}Width`]) > 0 && style[`border${side}Style`] !== 'none')
            || [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.nodeValue.trim())
            || ['::before', '::after'].some(name => !['none', 'normal'].includes(getComputedStyle(element, name).content));
    }

    /**
     * The parts of a page that move by themselves. An element with a blurred background always does: inside a parent
     * that is fading it would lose the blur until the fade is over. With blocks, large areas come in piece by piece.
     */
    function fadingParts(root, view, blocks = false) {
        const large = (view.bottom - view.top) * 0.3;
        const visit = element => {
            const style = getComputedStyle(element);
            const box = element.getBoundingClientRect();
            if (style.display !== 'contents' && (!box.width || !box.height || box.bottom < view.top || box.top > view.bottom)) return { parts: [], blurred: false };
            if (style.backdropFilter !== 'none') return { parts: [element], blurred: true };
            if (element instanceof SVGElement || draws(element, style)) return { parts: [element], blurred: false };
            const inside = [...element.children].map(visit);
            const blurred = inside.some(part => part.blurred);
            const split = blurred || style.display === 'contents' || (blocks && inside.length && (element === root || box.height > large));
            return { parts: split ? inside.flatMap(part => part.parts) : [element], blurred };
        };
        return visit(root).parts;
    }

    // ---- What lies on a picture (its title, badges, shade) goes along with it ----
    const LOOK = ['display', 'position', 'inset', 'z-index', 'box-sizing', 'width', 'height', 'min-width', 'min-height', 'margin', 'padding', 'border', 'border-radius',
        'flex', 'flex-direction', 'flex-wrap', 'align-items', 'align-self', 'justify-content', 'gap', 'grid-template-columns', 'grid-template-rows', 'order',
        'background', 'color', 'opacity', 'overflow', 'font', 'letter-spacing', 'text-align', 'text-transform', 'text-overflow', 'text-shadow', 'white-space',
        'text-wrap', 'overflow-wrap', '-webkit-line-clamp', '-webkit-box-orient', 'vertical-align', 'transform', 'transform-origin', 'translate', 'filter', 'mask', 'box-shadow', 'isolation', 'fill', 'stroke'];
    function likeness(source, style, copy) {
        for (const name of LOOK) copy.style.setProperty(name, style.getPropertyValue(name), 'important');
        copy.style.setProperty('transition', 'none', 'important');
        copy.style.setProperty('animation', 'none', 'important');
        return copy;
    }
    function copyOf(element, alone = false) {
        const style = getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return null;
        if (element instanceof SVGElement) return likeness(element, style, element.cloneNode(true));
        if (element.tagName === 'IMG') {
            const image = document.createElement('img');
            image.src = element.currentSrc || element.src;
            image.style.objectFit = style.objectFit;
            return likeness(element, style, image);
        }
        const copy = likeness(element, style, document.createElement('span'));
        const drawn = name => { const part = drawnPart(element, name); if (part) copy.append(part); };
        drawn('::before');
        for (const node of alone ? [] : element.childNodes) {
            if (node.nodeType === Node.TEXT_NODE) copy.append(node.nodeValue);
            else if (node.nodeType === Node.ELEMENT_NODE) { const inner = copyOf(node); if (inner) copy.append(inner); }
        }
        drawn('::after');
        return copy;
    }
    /** A copy of an element's ::before or ::after. */
    function drawnPart(element, name) {
            const own = getComputedStyle(element, name);
            if (['none', 'normal'].includes(own.content) || own.display === 'none') return null;
            const part = likeness(element, own, document.createElement('span'));
            if (own.position === 'absolute') {
                for (const name of ['width', 'height']) part.style.setProperty(name, 'auto', 'important'); // its insets stretch it
                // A shade that ends with the picture goes a little past it: on the way, edges fall between pixels.
                const shaped = !own.aspectRatio.startsWith('auto');
                if (shaped) { part.style.setProperty('aspect-ratio', own.aspectRatio, 'important'); part.style.setProperty(parseFloat(own.left) < parseFloat(own.right) ? 'right' : 'left', 'auto', 'important'); }
                for (const side of shaped ? [] : ['top', 'right', 'bottom', 'left']) if (Math.abs(parseFloat(own[side])) < 1) part.style.setProperty(side, '-1px', 'important');
            }
            part.textContent = /^".*"$/.test(own.content) ? own.content.slice(1, -1) : '';
            return part;
    }
    function joined(element, box) {
        const own = element.getBoundingClientRect();
        return Math.abs(own.top - box.bottom) < 1.5 && Math.abs(own.left - box.left) < 1.5 && Math.abs(own.right - box.right) < 1.5;
    }
    /** The frame a picture fills: the largest element around it that is as big as the picture. */
    function frameOf(element, box) {
        let frame = element;
        for (let parent = element.parentElement; parent && parent !== scroller(); parent = parent.parentElement) {
            const own = parent.getBoundingClientRect();
            if (Math.abs(own.width - box.width) > 6 || Math.abs(own.height - box.height) > 6) break;
            frame = parent;
        }
        return frame;
    }
    /** A layer with copies of everything on the picture. They keep their distance to the nearest edges as it grows. */
    function captionOf(frame, picture, box) {
        const above = [];
        const collect = parent => {
            for (const child of parent.children) {
                if (child === picture) continue;
                if (picture && child.contains(picture)) collect(child); else above.push(child);
            }
        };
        if (frame.tagName !== 'IMG') collect(frame);
        const layer = document.createElement('div');
        // The frame's own shade over the picture.
        for (const name of picture && frame !== picture ? ['::before', '::after'] : []) {
            const shade = getComputedStyle(frame, name).position === 'absolute' && drawnPart(frame, name);
            if (shade) { shade.style.setProperty('z-index', '0', 'important'); layer.append(shade); }
        }
        for (const element of above) {
            const own = element.getBoundingClientRect();
            if (!own.width || !own.height || own.right <= box.left || own.left >= box.right || own.bottom <= box.top || own.top >= box.bottom) continue;
            const copy = copyOf(element);
            if (!copy) continue;
            const gap = { left: own.left - box.left, right: box.right - own.right, top: own.top - box.top, bottom: box.bottom - own.bottom };
            const wide = own.width > box.width * 0.9, tall = own.height > box.height * 0.9;
            const set = (name, value) => copy.style.setProperty(name, value, 'important');
            set('position', 'absolute'); set('inset', 'auto'); set('margin', '0'); set('transform', 'none'); set('translate', 'none');
            if (wide) { set('width', 'auto'); set('left', `${gap.left}px`); set('right', `${gap.right}px`); }
            else { set('width', `${own.width}px`); set('box-sizing', 'border-box'); if (gap.left <= gap.right) set('left', `${gap.left}px`); else set('right', `${gap.right}px`); }
            if (tall) { set('height', 'auto'); set('top', `${gap.top}px`); set('bottom', `${gap.bottom}px`); }
            else { set('height', `${own.height}px`); set('box-sizing', 'border-box'); if (gap.top < gap.bottom) set('top', `${gap.top}px`); else set('bottom', `${gap.bottom}px`); }
            layer.append(copy);
        }
        return layer.childElementCount ? layer : null;
    }

    /** What a travelling picture looks like at one end of its way. */
    function pictureAt(element) {
        if (!element || !element.getClientRects().length) return null;
        const image = element.tagName === 'IMG' ? element : [...element.querySelectorAll('img:not(.dl-cover-back)')].find(img => img.getClientRects().length);
        let box = element.getBoundingClientRect();
        let owner = element;
        if (image && image !== element) {
            const own = image.getBoundingClientRect();
            // An icon in the middle of a large area travels as the icon.
            if (own.width * own.height < box.width * box.height * 0.5) { box = own; owner = image; }
        }
        let layer = null;
        if (image && image.complete && image.naturalWidth) {
            const style = getComputedStyle(image);
            layer = document.createElement('img');
            layer.decoding = 'sync';
            layer.src = image.currentSrc || image.src;
            layer.style.objectFit = style.objectFit;
            layer.style.objectPosition = style.objectPosition;
            layer.style.filter = style.filter;
            // A picture shown whole keeps the colour of the bars beside it.
            if (style.objectFit === 'contain' && !image.parentElement.querySelector('.dl-cover-back')) layer.style.backgroundColor = getComputedStyle(image.parentElement).backgroundColor;
            if (style.filter.includes('blur(')) layer.style.transform = style.transform; // a soft backdrop is larger than its frame
        } else if (!image) {
            const cover = element.style.getPropertyValue('--continue-cover') || getComputedStyle(element).backgroundImage;
            // A game without a picture: the plain area it has instead travels the same way.
            if ((cover && cover.includes('url(')) || element.matches('.no-image, .gp-header.is-icon')) {
                const look = copyOf(element, true);
                if (look) {
                    // The flight rounds it. With corners of its own, the other picture would show around them; its outline comes back with the real one.
                    for (const [name, value] of Object.entries({ position: 'absolute', inset: '0', width: 'auto', height: 'auto', margin: '0', transform: 'none', 'box-shadow': 'none', 'border-radius': '0', 'border-color': 'transparent' })) look.style.setProperty(name, value, 'important');
                    layer = document.createElement('div');
                    layer.append(look);
                }
            }
        }
        const inViewer = !!element.closest('.dl-screenshot-viewer');
        const frame = inViewer ? owner : frameOf(owner, box);
        const radius = getComputedStyle(frame).borderRadius;
        return { element, image, layer, box, frame, inViewer, caption: inViewer ? null : captionOf(frame, image, box), radius: radius === '0px' ? '12px' : radius };
    }

    /**
     * How long a picture takes and how softly it sets off. One that only grows in place moves with EASE. One that crosses
     * the page (from a card at the bottom) would leap over 100 pixels from one frame to the next with that, which looks
     * like missing frames, so it gets more time and a softer start.
     */
    function pace(from, to) {
        const corners = [['left', 'top'], ['right', 'top'], ['left', 'bottom'], ['right', 'bottom']];
        const crossed = Math.min(...corners.map(([x, y]) => Math.hypot(to[x] - from[x], to[y] - from[y])));
        const far = Math.min(1, crossed / 400);
        const blend = (near, distant) => near + (distant - near) * far;
        return { time: Math.round(blend(TRAVEL_MS, 420)), curve: [blend(0.22, 0.25), blend(1, 0.45), blend(0.36, 0.35)] };
    }
    // How far a curve (x1, y1, x2; y2 is 1) has come at a moment (both 0 to 1).
    function eased(moment, [x1, y1, x2]) {
        const curve = (t, a, b) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
        let low = 0, high = 1;
        for (let i = 0; i < 20; i++) { const middle = (low + high) / 2; if (curve(middle, x1, x2) < moment) low = middle; else high = middle; }
        return curve(low, y1, 1);
    }
    const pixel = value => Math.round(value * devicePixelRatio) / devicePixelRatio;
    /**
     * The way from one box to another in small steps on whole pixels. Between pixels the edges of the picture and of
     * the shade on it are smoothed one by one, which leaves a bright line that comes and goes.
     */
    function way(from, to, frameAt) {
        const { time, curve } = pace(from, to);
        const steps = Math.round(time / 4); // enough for a screen with 240 pictures a second
        return Array.from({ length: steps + 1 }, (_, step) => {
            const done = step === steps ? 1 : eased(step / steps, curve);
            const [left, top, right, bottom] = ['left', 'top', 'right', 'bottom'].map(side => pixel(from[side] + (to[side] - from[side]) * done));
            return { ...frameAt({ left, top, right, bottom }, done), offset: step / steps, easing: 'steps(1, end)' };
        });
    }
    /**
     * How a picture that covers its frame looks while the frame changes size: drawn once at its largest, then only
     * scaled. Given a new size at every step, it would be drawn again each time, which a processor can't keep up with.
     */
    function coverWay(layer, from, to) {
        if (!layer || layer.tagName !== 'IMG' || !layer.naturalWidth || layer.style.objectFit !== 'cover' || layer.style.filter.includes('blur(')) return null;
        const place = /^([\d.]+)% ([\d.]+)%$/.exec(layer.style.objectPosition || '50% 50%');
        if (!place) return null;
        const [x, y] = [Number(place[1]) / 100, Number(place[2]) / 100];
        // One pixel larger than the frame, so its smoothed edges stay outside.
        const scaleFor = (width, height) => Math.max((width + 1) / layer.naturalWidth, (height + 1) / layer.naturalHeight);
        const largest = Math.max(scaleFor(from.width, from.height), scaleFor(to.width, to.height));
        const [width, height] = [layer.naturalWidth * largest, layer.naturalHeight * largest];
        return { width, height, frames: way(from, to, ({ left, top, right, bottom }) => {
            const scale = scaleFor(right - left, bottom - top) / largest;
            return { transform: `translate(${(right - left - width * scale) * x}px, ${(bottom - top - height * scale) * y}px) scale(${scale})` };
        }) };
    }
    /**
     * Movement on top of the transform an element has of its own. Not with composite: 'add', which the graphics card
     * can't do by itself: the element would be drawn again for every step, and going back to the library stuttered.
     */
    function onTopOf(element) {
        const own = getComputedStyle(element).transform;
        return movement => own === 'none' ? movement : `${own} ${movement}`;
    }
    /** What is joined to the bottom of the picture (the Play bar) goes along with it. */
    const follow = (run, part, from, to, home) => {
        const moved = onTopOf(part);
        return run.play(part, way(from, to, ({ bottom }) => ({ transform: moved(`translateY(${bottom - pixel(home.bottom)}px)`) })), pace(from, to).time, { easing: 'linear', fill: 'forwards' });
    };

    /** Lets the picture travel over the page, then hands over to the real one at its new place. */
    function travel(run, start, end) {
        if (!start || !end || !(start.layer || end.layer)) return;
        const viewer = end.element.closest('.dl-screenshot-viewer');
        const { time } = pace(start.box, end.box);
        const fromViewer = !!start.inViewer;
        const area = viewer || fromViewer ? { left: 0, top: 0, width: innerWidth, height: innerHeight } : (({ left, top, width, height }) => ({ left, top, width, height }))(scroller().getBoundingClientRect());
        area.left = pixel(area.left); area.top = pixel(area.top);
        const stage = document.createElement('div');
        stage.className = 'sail-travel';
        stage.setAttribute('aria-hidden', 'true');
        Object.assign(stage.style, { left: `${area.left}px`, top: `${area.top}px`, width: `${area.width}px`, height: `${area.height}px`,
            zIndex: viewer ? '3' : fromViewer ? '12001' : '50' });
        const flight = document.createElement('div');
        if (start.layer) flight.append(start.layer);
        if (end.layer) flight.append(end.layer);
        const captions = !viewer && !fromViewer;
        if (captions && start.caption) flight.append(start.caption);
        if (captions && end.caption) flight.append(end.caption);
        stage.append(flight);
        // In the viewer it stays below the buttons. Elsewhere it is no child of <body>, whose panels plugins repaint.
        (viewer || document.documentElement).append(stage);
        run.extras.push(stage);
        run.play(flight, way(start.box, end.box, ({ left, top, right, bottom }) => ({ transform: `translate(${left - area.left}px, ${top - area.top}px)`, width: `${right - left}px`, height: `${bottom - top}px` })),
            time, { easing: 'linear', fill: 'forwards' });
        // Not a border radius: that cuts every layer by itself, and the picture shines through at the corners of its shade.
        run.play(flight, [{ clipPath: `inset(0 round ${start.radius})` }, { clipPath: `inset(0 round ${end.radius})` }], time, { fill: 'forwards' });
        for (const layer of [start.layer, end.layer]) {
            const cover = coverWay(layer, start.box, end.box);
            if (!cover) continue;
            Object.assign(layer.style, { inset: '0 auto auto 0', width: `${cover.width}px`, height: `${cover.height}px`, maxWidth: 'none', maxHeight: 'none',
                objectFit: 'fill', transformOrigin: '0 0', willChange: 'transform' });
            run.play(layer, cover.frames, time, { easing: 'linear', fill: 'forwards' });
        }
        // What has faded out or is covered is not drawn any more. By itself, because the fade would leave the graphics card with it.
        const hideAfter = (layer, wait) => run.play(layer, [{ visibility: 'hidden' }, { visibility: 'hidden' }], time, { delay: wait, fill: 'forwards' });
        if (start.layer && end.layer) {
            run.play(end.layer, [{ opacity: 0 }, { opacity: 1 }], 200, { easing: 'ease', fill: 'both' });
            if (end.layer.tagName === 'IMG' && end.layer.style.objectFit === 'fill') hideAfter(start.layer, 200);
        }
        if (captions && start.caption) {
            run.play(start.caption, [{ opacity: 1 }, { opacity: 0 }], 130, { easing: 'ease', fill: 'both' });
            hideAfter(start.caption, 130);
        }
        if (captions && end.caption) run.play(end.caption, [{ opacity: 0 }, { opacity: 1 }], 220, { easing: 'ease', delay: 60, fill: 'both' });
        // The real picture waits until this one has arrived (a few pixels off, its title would show twice), and a large one until it has loaded.
        // For an icon that is the icon alone: the area around it comes in with the page.
        const waiting = animate(end.frame, [{ opacity: 0 }, { opacity: 0 }], time * 0.92, { fill: 'forwards' });
        run.animations.push(waiting);
        const loaded = () => !viewer || !end.image || Promise.race([end.image.decode().catch(() => {}), new Promise(resolve => setTimeout(resolve, 4000))]);
        run.ends.push(waiting.finished.then(loaded).then(() => {
            if (run !== current) return null;
            waiting.cancel();
            return run.play(stage, [{ opacity: 1 }, { opacity: 0 }], 80, { easing: 'ease', fill: 'forwards' }).finished;
        }).catch(() => {}));
        // Scrolling moves the place it is heading for. Positions are compared, because the event for the scrolling
        // that belongs to the change itself still arrives after it.
        const positions = new Map();
        for (let parent = end.element.parentElement; parent; parent = parent.parentElement) positions.set(parent, [parent.scrollLeft, parent.scrollTop]);
        run.onScroll = ({ target }) => {
            const old = positions.get(target);
            if (old && (Math.abs(target.scrollLeft - old[0]) > 3 || Math.abs(target.scrollTop - old[1]) > 3)) finish(run);
        };
        document.addEventListener('scroll', run.onScroll, { capture: true, passive: true });
    }

    /** The mark in the sidebar slides from the old page's button to the new one. */
    function slideMark(run, old, oldBox) {
        const now = document.querySelector('#mainSidebar .sidebar-page-link.active-tab');
        if (!old || !now || old === now || !now.getClientRects().length || !oldBox.height) return;
        const box = now.getBoundingClientRect();
        const style = getComputedStyle(now);
        const mark = document.createElement('span');
        mark.className = 'sail-tab-mark';
        mark.setAttribute('aria-hidden', 'true');
        Object.assign(mark.style, { background: style.background, boxShadow: style.boxShadow, borderRadius: style.borderRadius });
        now.classList.add('sail-mark-moving');
        now.append(mark);
        run.extras.push(mark);
        run.marked = now;
        run.play(mark, [{ transform: `translate(${oldBox.left - box.left}px, ${oldBox.top - box.top}px)` }, { transform: 'none' }], 300);
    }

    function finish(run) {
        if (!run || run.done) return;
        run.done = true;
        if (current === run) current = null;
        if (run.onScroll) document.removeEventListener('scroll', run.onScroll, { capture: true });
        run.animations.forEach(animation => animation && animation.cancel());
        run.extras.forEach(element => element.remove());
        if (run.held) run.held.style.removeProperty('transform');
        if (run.marked) run.marked.classList.remove('sail-mark-moving');
        run.old.forEach(({ element, inert }) => {
            element.classList.remove('sail-leaving', 'sail-left');
            for (const name of ['display', 'top', 'left', 'width', 'height']) element.style.removeProperty(`--sail-old-${name}`);
            element.inert = inert;
        });
        scroller().style.overflowAnchor = '';
    }

    /** Runs tell() when the new page is where it belongs. While pages change, the old one still pushes it down. */
    function whenPlaced(tell) {
        if (waiting) waiting.push(tell); else tell();
    }
    function inPlace() {
        const list = waiting || [];
        waiting = null;
        list.forEach(tell => tell());
    }

    /**
     * Moves from what is shown now to what update() leaves on screen: the old page fades out over the new one.
     * @param {() => void} update makes the change at once; anything it still loads goes on afterwards
     * @param {Element|null} from a picture that travels, and to() where it ends up
     * @param {string} kind how the page itself moves (SHIFTS)
     */
    function transition(update, from = null, to = null, kind = '') {
        finish(current);
        [...resizing.values()].forEach(end => end());
        if (still()) {
            update();
            return Promise.resolve();
        }
        const run = current = { animations: [], extras: [], ends: [], old: [], done: false };
        run.play = (element, frames, duration, options) => {
            const animation = animate(element, frames, duration, options);
            run.animations.push(animation);
            run.ends.push(animation.finished.catch(() => {}));
            return animation;
        };
        const page = scroller();
        const edge = page.getBoundingClientRect();
        const before = surfaces().filter(element => element.getClientRects().length);
        const start = from && to ? pictureAt(from) : null;
        // Scrolled out of view: it comes in from just past the edge.
        if (start && !start.inViewer && start.box.bottom < edge.top + 8) start.box = new DOMRect(start.box.left, edge.top - start.box.height, start.box.width, start.box.height);
        const tab = document.querySelector('#mainSidebar .sidebar-page-link.active-tab');
        const tabBox = tab && tab.getBoundingClientRect();
        run.old = before.map(element => ({ element, inert: element.inert, box: element.getBoundingClientRect(), fixed: getComputedStyle(element).position === 'fixed' }));
        // Kept on screen from before the change, so nothing inside it (a scrolled strip, for example) starts over.
        run.old.forEach(({ element }) => {
            element.style.setProperty('--sail-old-display', getComputedStyle(element).display);
            element.classList.add('sail-leaving');
        });
        page.style.overflowAnchor = 'none';
        waiting ||= [];
        try {
            update();
        } catch (error) {
            finish(run);
            inPlace();
            throw error;
        }
        if (run !== current) { inPlace(); return Promise.resolve(); } // the change itself went on to another page
        const scrolled = page.scrollTop;
        const gone = outermost(before.filter(switchedOff));
        run.old = run.old.filter(({ element }) => {
            if (gone.includes(element)) return true;
            element.classList.remove('sail-leaving');
            element.style.removeProperty('--sail-old-display');
            return false;
        });
        const view = page.getBoundingClientRect();
        run.old.forEach(({ element, fixed }) => {
            element.inert = true;
            if (!fixed) element.classList.add('sail-left');
        });
        run.old.filter(old => !old.fixed).map(old => [old, old.element.getBoundingClientRect()]).forEach(([{ element, box }, now]) => {
            const place = { top: box.top - now.top, left: box.left - now.left, width: box.width, height: Math.max(0, Math.min(box.height, view.bottom - box.top)) };
            for (const [name, value] of Object.entries(place)) element.style.setProperty(`--sail-old-${name}`, `${value}px`);
        });
        if (page.scrollTop !== scrolled) page.scrollTop = scrolled;
        inPlace();

        const shown = surfaces().filter(element => !gone.includes(element) && element.getClientRects().length);
        let arriving = outermost(shown.filter(element => !before.includes(element)));
        // The same page with something else on it.
        if (!arriving.length && !gone.length) arriving = shown.filter(element => page.contains(element) && !shown.some(other => other !== element && element.contains(other)));
        const [leave, arrive] = SHIFTS[kind] || [0, 14];
        const move = (element, shift) => element.matches('.dl-screenshot-viewer') ? 0 : shift;
        const whole = { top: 0, bottom: innerHeight };
        const parts = [...gone.map(element => [element, true]), ...arriving.map(element => [element, false])]
            .map(([element, leaving]) => ({ element, leaving, faded: fadingParts(element, page.contains(element) ? view : whole, !leaving) }));
        const goal = start ? to() : null;
        // A card that is pointed at or gets the focus back lifts a little. It waits with that until the picture is there.
        run.held = goal && goal.closest('[data-master-index], [data-achievement-open], #continuePlayingCard, .dl-card, .mod-card');
        if (run.held) run.held.style.setProperty('transform', 'none', 'important');
        const end = goal ? pictureAt(goal) : null;
        const away = []; // the movements of the old page
        for (const { element, leaving, faded } of parts) {
            const shift = move(element, leaving ? leave : arrive);
            if (leaving) {
                if (shift) away.push(run.play(element, [{ transform: 'none' }, { transform: `translateY(${shift}px)` }], LEAVE_MS, { easing: 'ease-in', fill: 'forwards' }));
                faded.forEach(part => away.push(run.play(part, [{ opacity: 0 }], LEAVE_MS, { easing: 'ease-in', fill: 'forwards' })));
                if (start && end) faded.filter(part => joined(part, start.box)).forEach(part => follow(run, part, start.box, end.box, start.box));
                // It is on its way already.
                if (start && end && element.contains(start.element)) away.push(run.play(start.frame, [{ opacity: 0 }, { opacity: 0 }], LEAVE_MS, { fill: 'forwards' }));
            } else {
                const tall = Math.max(1, view.bottom - view.top);
                faded.map(part => [part, part.getBoundingClientRect().top]).forEach(([part, top]) => {
                    if (end && end.frame.contains(part)) return;
                    const delay = Math.min(1, Math.max(0, (top - view.top) / tall)) * CASCADE_MS + (gone.length ? CLEAR_MS : 0);
                    const options = { easing: ARRIVE_EASE, delay, fill: 'backwards' };
                    // What is joined to the picture (the Play bar) stays joined to it on the way.
                    if (end && joined(part, end.box)) {
                        // On a long way the picture is narrow for longer; the bar waits until it nearly fits.
                        run.play(part, [{ opacity: 0, offset: 0 }], 200, { ...options, delay: CLEAR_MS + pace(start.box, end.box).time - TRAVEL_MS });
                        follow(run, part, start.box, end.box, end.box);
                        return;
                    }
                    run.play(part, [{ opacity: 0, offset: 0 }], ARRIVE_MS, options);
                    // Where a picture is about to land, nothing moves.
                    if (shift && !(end && part.contains(end.frame))) {
                        const moved = onTopOf(part);
                        run.play(part, [{ transform: moved(`translateY(${shift}px)`) }, { transform: moved('translateY(0)') }], ARRIVE_MS, { ...options, easing: EASE });
                    }
                });
            }
        }
        travel(run, start, end);
        slideMark(run, tab, tabBox);
        // The old page is done long before the rest.
        Promise.all(away.map(animation => animation.finished)).then(() => {
            if (run.done) return;
            run.old.forEach(({ element, inert }) => {
                element.classList.remove('sail-leaving', 'sail-left');
                element.inert = inert;
            });
            away.forEach(animation => animation.cancel());
        }).catch(() => {});
        run.settled = Promise.all(run.ends).then(() => finish(run));
        return Promise.resolve();
    }
    const moving = () => !!current;
    /** Resolves once no page is moving any more. */
    const settled = async () => { while (current && current.settled) await current.settled; };

    /**
     * Plays only a page's arrival, for a page that is drawn before it is opened (prewarmPages). With from and to, a
     * picture travels as well, just as unseen. The page on screen is drawn the way it is while it fades out, which
     * cannot be told from how it looks. Returns what ends it.
     */
    function rehearse(page, from = null, to = null) {
        if (still()) return () => {};
        const view = scroller().getBoundingClientRect();
        const options = { easing: ARRIVE_EASE, fill: 'backwards' };
        const animations = fadingParts(page, view, true).flatMap(part => [
            animate(part, [{ opacity: 0, offset: 0 }], ARRIVE_MS, options),
            animate(part, [{ transform: `translateY(${SHIFTS['page-down'][1]}px)` }, { transform: 'translateY(0)' }], ARRIVE_MS, options)
        ]);
        // Not the current run: travel() then leaves the end of the way out, which would show the picture.
        const run = { animations, extras: [], ends: [], old: [] };
        run.play = (element, frames, duration, more) => {
            const animation = animate(element, frames, duration, more);
            animations.push(animation);
            return animation;
        };
        const shown = outermost(surfaces().filter(element => !page.contains(element) && !element.contains(page) && scroller().contains(element) && element.getClientRects().length));
        shown.flatMap(element => fadingParts(element, view)).map(part => [part, Number(getComputedStyle(part).opacity) * 0.999])
            .forEach(([part, opacity]) => run.play(part, [{ opacity }, { opacity }], ARRIVE_MS));
        if (from && to) {
            travel(run, pictureAt(from), pictureAt(to));
            run.extras.forEach(stage => { stage.style.opacity = '0.001'; stage.style.willChange = 'opacity'; });
        }
        animations.forEach(animation => animation.finished.catch(() => {}));
        return () => {
            animations.forEach(animation => animation.cancel());
            run.extras.forEach(element => element.remove());
            if (run.onScroll) document.removeEventListener('scroll', run.onScroll, { capture: true });
        };
    }
    document.addEventListener('visibilitychange', () => { if (document.hidden) finish(current); });

    function placed(container, keyOf, items) {
        const view = document.getElementById('mainScroller').getBoundingClientRect();
        const found = new Map();
        for (const element of items ? container.querySelectorAll(items) : container.children) {
            if (GHOST in element.dataset) continue;
            const key = keyOf(element);
            if (key === null || key === undefined || key === '') continue;
            const box = element.getBoundingClientRect();
            found.set(String(key), { element, box, shown: box.height > 0 && box.bottom > view.top && box.top < view.bottom });
        }
        return found;
    }

    /**
     * Redraws a list whose elements are built again each time: what stays glides to its new place, what is new
     * fades in, and what left fades out where it was. Only what is on screen moves.
     * @param {string} items selects the elements when they are not direct children
     */
    function glide(container, keyOf, change, items = '') {
        if (still() || moving() || !container || !container.getClientRects().length) { change(); return; }
        const before = placed(container, keyOf, items);
        change();
        if (!container.getClientRects().length) return;
        const after = placed(container, keyOf, items);
        const moves = [];
        after.forEach((now, key) => {
            const old = before.get(key);
            if (!now.shown && !(old && old.shown)) return;
            if (!old || !old.shown) {
                if (now.shown) moves.push([now.element, [{ opacity: 0, transform: 'scale(0.97)' }, { opacity: 1, transform: 'none' }], 240]);
                return;
            }
            const x = old.box.left - now.box.left;
            const y = old.box.top - now.box.top;
            if (Math.abs(x) > 1 || Math.abs(y) > 1) moves.push([now.element, [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }], 320]);
        });
        const ghosts = [...before].filter(([key, old]) => old.shown && !after.has(key)).map(([, old]) => old);
        ghosts.forEach(({ element, box }) => {
            element.dataset[GHOST] = '';
            for (const name of ['id', 'tabindex', 'data-master-index']) element.removeAttribute(name);
            element.querySelectorAll('[id]').forEach(child => child.removeAttribute('id'));
            element.setAttribute('aria-hidden', 'true');
            element.inert = true;
            Object.assign(element.style, { position: 'fixed', left: '0', top: '0', margin: '0', width: `${box.width}px`, height: `${box.height}px`, zIndex: '0', pointerEvents: 'none', animation: 'none', transition: 'none' });
            container.append(element);
        });
        // A container can be the origin for fixed elements inside it, so measure where they landed.
        const landed = ghosts.map(({ element }) => element.getBoundingClientRect());
        ghosts.forEach(({ element, box }, at) => {
            element.style.left = `${box.left - landed[at].left}px`;
            element.style.top = `${box.top - landed[at].top}px`;
            const fade = animate(element, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.96)' }], 170, { easing: 'ease-in', fill: 'forwards' });
            fade.finished.catch(() => {}).then(() => element.remove());
        });
        moves.forEach(([element, frames, duration]) => animate(element, frames, duration));
    }

    /**
     * Opens or closes a block between two heights without a jump. When its start is above the screen (a long list
     * closed from further down), the page scrolls back up to it in the same movement.
     * @param {Element|null} keep a part that change() hides, shown until the block has closed over it
     */
    function resize(element, change, { keep = null } = {}) {
        if (still() || !element.getClientRects().length) { change(); return; }
        const page = scroller();
        const from = element.getBoundingClientRect().height;
        const scrolled = page.scrollTop;
        const earlier = resizing.get(element);
        if (earlier) earlier();
        page.style.overflowAnchor = 'none';
        change();
        const box = element.getBoundingClientRect();
        const above = box.top - page.getBoundingClientRect().top - 84; // clear of the bar with the way back
        const goal = page.contains(element) && box.height < from && above < 0 ? Math.max(0, page.scrollTop + above) : page.scrollTop;
        const hideAgain = keep && keep.hidden;
        if (hideAgain) keep.hidden = false;
        if (Math.abs(from - box.height) <= 1) { if (hideAgain) keep.hidden = true; if (!resizing.size) page.style.overflowAnchor = ''; return; }
        const animation = animate(element, [{ height: `${from}px`, maxHeight: 'none', overflow: 'clip' }, { height: `${box.height}px`, maxHeight: 'none', overflow: 'clip' }], 320);
        page.scrollTop = scrolled;
        let ended = false;
        const end = () => {
            if (ended) return;
            ended = true;
            resizing.delete(element);
            page.removeEventListener('wheel', letGo);
            if (hideAgain) keep.hidden = true;
            animation.cancel();
            if (!resizing.size) page.style.overflowAnchor = '';
        };
        let following = Math.abs(goal - scrolled) > 1;
        const letGo = () => { following = false; };
        page.addEventListener('wheel', letGo, { passive: true });
        const follow = () => {
            if (ended || !following) return;
            page.scrollTop = scrolled + (goal - scrolled) * (animation.effect.getComputedTiming().progress ?? 1);
            requestAnimationFrame(follow);
        };
        if (following) requestAnimationFrame(follow);
        resizing.set(element, end);
        animation.finished.then(() => { if (following) page.scrollTop = goal; end(); }).catch(() => {});
    }

    /** Fades a menu or list out, then removes it. */
    function dismiss(element, duration = 110) {
        if (!element) return;
        if (still()) { element.remove(); return; }
        // Its look may hang on the id, which the next one needs. So it keeps the look it has now.
        const kept = [element, ...element.querySelectorAll('*')].slice(0, 300).map(part => [part, getComputedStyle(part)]);
        const looks = kept.map(([part, style]) => [part, [...LOOK, 'backdrop-filter', 'list-style'].map(name => [name, style.getPropertyValue(name)])]);
        looks.forEach(([part, look]) => {
            for (const [name, value] of look) if (part !== element || !['opacity', 'transform'].includes(name)) part.style.setProperty(name, value, 'important');
            part.style.setProperty('transition', 'none', 'important');
            part.style.setProperty('animation', 'none', 'important');
        });
        element.removeAttribute('id');
        element.inert = true;
        element.style.pointerEvents = 'none';
        animate(element, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.98)' }], duration, { easing: 'ease-in', fill: 'forwards' })
            .finished.catch(() => {}).then(() => element.remove());
    }

    // ---- Things that are simply switched on and off ----
    const watched = new WeakSet();
    const displayed = element => getComputedStyle(element).display !== 'none';
    const FOLDED = ['height', 'paddingTop', 'paddingBottom', 'marginTop', 'marginBottom', 'borderTopWidth', 'borderBottomWidth'];
    /**
     * From now on the element opens and closes with a movement, whatever code shows or hides it (display, hidden, a
     * class). It learns of the change before the next picture is drawn, so nothing is seen twice.
     * @param {'fold'|'pop'} how a part of the page that pushes what is below it, or a panel that lies over the page
     */
    function watch(element, how = 'fold') {
        if (!element || watched.has(element)) return;
        watched.add(element);
        let shown = displayed(element), display = getComputedStyle(element).display, moves = [];
        const stop = () => {
            moves.forEach(move => move.cancel());
            moves = [];
            element.classList.remove('sail-closing');
            element.style.removeProperty('--sail-old-display');
        };
        const observer = new MutationObserver(() => {
            const closing = element.classList.contains('sail-closing');
            if (closing) element.classList.remove('sail-closing');
            const now = displayed(element);
            if (now === shown) {
                if (closing) element.classList.add('sail-closing');
                if (now) display = getComputedStyle(element).display;
                observer.takeRecords();
                return;
            }
            shown = now;
            const from = moves.length && element.getClientRects().length ? { height: getComputedStyle(element).height, opacity: getComputedStyle(element).opacity } : null;
            stop();
            if (now) display = getComputedStyle(element).display;
            else {
                element.style.setProperty('--sail-old-display', display);
                element.classList.add('sail-closing');
            }
            // In a window or page that is itself just opening, everything is simply there.
            const home = element.parentElement && element.parentElement.closest('.modal-content');
            const quiet = still() || moving() || !element.getClientRects().length || home && home.getAnimations().some(entrance => entrance.playState === 'running');
            if (quiet) { stop(); observer.takeRecords(); return; }
            const style = getComputedStyle(element);
            if (how === 'fold') {
                const open = Object.fromEntries(FOLDED.map(name => [name, style[name]]));
                const shut = Object.fromEntries(FOLDED.map(name => [name, '0px']));
                const always = { minHeight: '0px', overflow: 'clip' };
                const start = now ? { ...shut, opacity: 0 } : { ...open, opacity: style.opacity };
                if (from) Object.assign(start, from);
                moves = [animate(element, [{ ...always, ...start }, { ...always, ...(now ? { ...open, opacity: style.opacity } : { ...shut, opacity: 0 }) }], now ? 260 : 200)];
            } else if (now) {
                if (!element.getAnimations().length) moves = [animate(element, [{ opacity: 0 }, {}], 150, { easing: 'ease' }), animate(element, ['translateY(-6px)', 'translateY(0)'].map(onTopOf(element)).map(transform => ({ transform })), 180)];
            } else {
                moves = [animate(element, [{}, { opacity: 0 }], 120, { easing: 'ease-in', fill: 'forwards' }), animate(element, ['translateY(0)', 'translateY(-4px)'].map(onTopOf(element)).map(transform => ({ transform })), 120, { easing: 'ease-in', fill: 'forwards' })];
            }
            const mine = moves;
            if (mine.length) Promise.all(mine.map(move => move.finished)).then(() => { if (moves === mine) { stop(); observer.takeRecords(); } }).catch(() => {});
            observer.takeRecords();
        });
        observer.observe(element, { attributes: true, attributeFilter: ['style', 'hidden', 'class'] });
    }
    const FOLDS = ['dlScheduleTimes', 'customFontWrapper', 'glassOpacityContainer', 'saveDetectionOptionsContainer', 'customKeysPanel', 'disableLocalSavesWarning',
        'storeIdRow', 'platformNotice', 'romInputsRow', 'selectModeControls', 'dlFilterBar', 'dlManagerToolbar', 'downloadQuarantinePanel', 'discordTokenRow'];
    const POPS = ['actionDropdownMenu', 'steamSearchDropdown', 'updMuteMenu', 'launchStatus', 'settingsSearchResults'];
    const watchAll = () => {
        FOLDS.forEach(id => watch(document.getElementById(id)));
        POPS.forEach(id => watch(document.getElementById(id), 'pop'));
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchAll); else watchAll();

    window.SailMotion = { EASE, reduced, animate, visible, transition, rehearse, whenPlaced, moving, settled, glide, resize, dismiss, watch };
})();
