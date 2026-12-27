'use strict';

// A full-screen Sail window stays above everything else (docks included) while it is being used. This decides
// when it has to step aside for a game, and when it comes back.
//
// Windows does not always let a starting game take the front by itself, so when Sail is still in front a few
// seconds after Play it is minimized, and it returns when the game closes. A splash screen or the store's own
// window may come and go first, so that is checked again for as long as a game normally takes to appear.

const STEP_ASIDE_MS = 4000;
const STARTING_MS = 25000;

function createFullscreenGameYield({
    isFullscreen, isFocused, raise, lower, minimize, comeBack, canMinimize = true,
    now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout
}) {
    const running = new Set();
    let launching = false;
    let startingUntil = 0;
    let timer = null;

    const stopTimer = () => {
        if (timer !== null) clearTimer(timer);
        timer = null;
    };
    const stepAsideSoon = () => {
        stopTimer();
        timer = setTimer(() => {
            timer = null;
            if (canMinimize && isFullscreen() && isFocused()) minimize();
        }, STEP_ASIDE_MS);
    };
    const mayRaise = () => !launching && !running.size && now() >= startingUntil;

    return {
        mayRaise,
        // Before the game starts: a window that stops being on top is placed above the windows already open,
        // so doing this after the game has opened would cover it.
        gameLaunching() {
            if (!isFullscreen()) return;
            stopTimer();
            launching = true;
            lower();
        },
        launchCancelled() {
            launching = false;
            if (isFullscreen() && isFocused() && mayRaise()) raise();
        },
        gameLaunched(gameId, tracked = true) {
            launching = false;
            if (!isFullscreen()) return;
            // Without tracking nothing says when the game closes, so only its start is given room.
            if (tracked) running.add(String(gameId));
            startingUntil = now() + STARTING_MS;
            if (isFocused()) stepAsideSoon();
        },
        gameEnded(gameId) {
            if (!running.delete(String(gameId)) || running.size) return;
            stopTimer();
            startingUntil = 0;
            if (isFullscreen()) comeBack();
        },
        blurred() {
            stopTimer();
            lower();
        },
        focused() {
            if (!isFullscreen()) return;
            if (now() < startingUntil) stepAsideSoon();
            else if (mayRaise()) raise();
        }
    };
}

module.exports = { STEP_ASIDE_MS, STARTING_MS, createFullscreenGameYield };
