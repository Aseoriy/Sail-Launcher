'use strict';

// Lets the page play its closing animation before the window is hidden. The page answers with the token when the
// animation is over; if it does not answer in time (busy or crashed) the window is hidden anyway.
function createWindowLeave({ setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    let pending = null;
    let nextToken = 0;

    function onScreen(win) {
        return typeof win.isVisible === 'function' && win.isVisible() && !win.isMinimized();
    }
    function settle(hide) {
        const { win, timer } = pending;
        pending = null;
        clearTimer(timer);
        if (win.isDestroyed()) return;
        if (hide) win.hide();
        win.webContents.send('window-left');
    }
    return {
        onScreen,
        // announce(token) tells the page to start. A window nobody can see has nothing to animate: it is announced
        // with token 0 and hidden at once.
        start(win, limitMs, announce) {
            if (pending) clearTimer(pending.timer);
            pending = null;
            if (!onScreen(win)) {
                announce(0);
                if (typeof win.hide === 'function') win.hide();
                return 0;
            }
            const token = ++nextToken;
            pending = { token, win, timer: setTimer(() => { if (pending && pending.token === token) settle(true); }, limitMs) };
            announce(token);
            return token;
        },
        finish(token) {
            if (!pending || pending.token !== token) return false;
            settle(true);
            return true;
        },
        // Sail stays open or was opened again: keep the window and make it fully visible.
        cancel() {
            if (!pending) return false;
            settle(false);
            return true;
        }
    };
}

module.exports = { createWindowLeave };
