'use strict';

// The closing counterpart of the startup screen: the same logo, ring and dots while Sail saves, then the window
// fades away. Closing to the tray only fades the window.

const SHOW_AT_LEAST_MS = 900;
// Saving can include a slow upload. After this the window goes and the save finishes out of sight.
const SHOW_AT_MOST_MS = 2600;
const EXIT_FADE_MS = 300;
const TRAY_FADE_MS = 180;

function createClosingScreen({ document, rate = () => 1, reducedMotion = () => false, setTimer = setTimeout,
    clearTimer = clearTimeout, nextFrame = callback => requestAnimationFrame(callback) }) {
    let fade = null;
    let current = null;

    const wait = ms => new Promise(resolve => setTimer(resolve, ms));

    // Sail's window is transparent, so fading the page fades the whole window.
    async function fadeWindow(ms) {
        showWindow();
        if (reducedMotion()) return;
        const duration = ms / rate();
        fade = document.documentElement.animate(
            [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.97)' }],
            { duration, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' });
        // A timer, not the animation's own end: a covered window stops animating but must still close.
        await wait(duration);
    }
    function showWindow() {
        if (fade) fade.cancel();
        fade = null;
    }
    function build(restart) {
        const screen = document.createElement('div');
        screen.id = 'closingScreen';
        // A dialog: plugins that repaint the window's panels leave those alone, so it stays solid.
        screen.setAttribute('role', 'dialog');
        screen.setAttribute('aria-live', 'polite');
        screen.setAttribute('aria-label', 'Sail Launcher');
        screen.innerHTML = '<div class="startup-mark"><div class="startup-logo-shell"><img src="icon.ico" alt=""></div>'
            + '<strong>Sail Launcher</strong><small></small>'
            + '<span class="startup-dots essential-motion" aria-hidden="true"><i></i><i></i><i></i></span></div>';
        screen.querySelector('small').textContent = restart ? 'Saving and restarting' : 'Saving and closing';
        return screen;
    }

    return {
        // painted: the screen is visible, so work that blocks the page can start.
        // saved(): call when saving is done; resolves when the animation is over.
        // onLeft: the window has faded away. Without fades (a window that must not be hidden) the screen just stays.
        show({ restart = false, fades = true, onLeft = () => {} } = {}) {
            if (current) current.cancel();
            showWindow();
            const screen = build(restart);
            document.body.appendChild(screen);
            let cancelled = false;
            let markSaved;
            const saved = new Promise(resolve => { markSaved = resolve; });
            let latest;
            const tooLong = new Promise(resolve => { latest = setTimer(resolve, SHOW_AT_MOST_MS); });
            const left = Promise.all([wait(SHOW_AT_LEAST_MS / Math.max(1, rate())), Promise.race([saved, tooLong])]).then(async () => {
                clearTimer(latest);
                if (cancelled || !fades) return;
                await fadeWindow(EXIT_FADE_MS);
                if (!cancelled) onLeft();
            });
            const self = {
                painted: Promise.race([new Promise(resolve => nextFrame(() => nextFrame(resolve))), wait(120)]),
                saved() { markSaved(); return left; },
                cancel() {
                    if (cancelled) return;
                    cancelled = true;
                    clearTimer(latest);
                    markSaved();
                    if (current === self) current = null;
                    showWindow();
                    screen.remove();
                }
            };
            current = self;
            return self;
        },
        async leaveToTray(onLeft) {
            await fadeWindow(TRAY_FADE_MS);
            onLeft();
        },
        showWindow
    };
}

module.exports = { createClosingScreen, SHOW_AT_LEAST_MS, SHOW_AT_MOST_MS, EXIT_FADE_MS, TRAY_FADE_MS };
