'use strict';

// Steam games on Linux can be started through Steam itself (steam://rungameid/<id>), so they use Steam's own
// Proton version, prefix and saves, shader cache and video codecs, exactly like pressing Play in Steam.
// Sail cannot own that process, so it watches for it: Steam starts every game under its "reaper" helper with
// "SteamLaunch AppId=<id>" on the command line, and the game counts as running while that process lives.

const fs = require('node:fs');
const path = require('node:path');

const APP_ID = /^[1-9]\d{0,9}$/;
// Kept in the recovery journal's exeName, so a session survives a Sail restart and can be picked up again.
const EXE_PREFIX = 'steam-app-';

function steamLaunchPids(appId, { procRoot = '/proc', fileSystem = fs, uid = typeof process.getuid === 'function' ? process.getuid() : undefined } = {}) {
    if (!APP_ID.test(String(appId || ''))) return [];
    const marker = `AppId=${appId}`;
    let entries;
    try { entries = fileSystem.readdirSync(procRoot); } catch (_) { return []; }
    const pids = [];
    for (const entry of entries) {
        if (!/^\d+$/.test(entry)) continue;
        try {
            if (uid !== undefined && fileSystem.statSync(path.join(procRoot, entry)).uid !== uid) continue;
            const args = fileSystem.readFileSync(path.join(procRoot, entry, 'cmdline'), 'utf8').split('\0');
            const end = args.indexOf('--');
            const own = end < 0 ? args : args.slice(0, end);
            if (path.basename(own[0] || '') === 'reaper' && own.includes('SteamLaunch') && own.includes(marker)) pids.push(Number(entry));
        } catch (_) { /* the process ended or cannot be read */ }
    }
    return pids;
}

function createSteamPlayWatcher({ journal, findPids = steamLaunchPids, signal = (pid, name) => process.kill(pid, name),
    onEnded = () => {}, onChanged = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
    pollMs = 2000, startTimeoutMs = 10 * 60 * 1000, heartbeatMs = 30000, missesToEnd = 2 } = {}) {
    if (!journal) throw new TypeError('Steam play tracking needs the recovery journal.');
    const watches = new Map();
    let timer = null;
    const key = (libraryKey, gameId) => `${libraryKey}\n${gameId}`;
    const running = appId => { try { return findPids(appId).length > 0; } catch (_) { return false; } };

    function schedule() {
        if (timer || !watches.size) return;
        timer = setTimer(tick, pollMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
    }
    function finish(entryKey, watch, endedAt, reason) {
        watches.delete(entryKey);
        let event = null;
        try { event = journal.finishSession({ gameId: watch.gameId, libraryKey: watch.libraryKey, sessionId: watch.sessionId, endedAt, reason }); }
        catch (error) { console.warn('Steam play session could not be closed:', error.message); }
        if (event) onEnded(event);
    }
    function tick() {
        timer = null;
        let changed = false;
        for (const [entryKey, watch] of [...watches]) {
            const time = now(), alive = running(watch.appId);
            if (watch.phase === 'waiting') {
                if (alive) {
                    try {
                        const session = journal.startSession({ gameId: watch.gameId, gameName: watch.gameName, libraryKey: watch.libraryKey,
                            exeName: EXE_PREFIX + watch.appId, processConfirmed: true, startedAt: time });
                        Object.assign(watch, { phase: 'running', sessionId: session.sessionId, startedAt: session.startedAt, misses: 0, lastBeat: time });
                    } catch (error) {
                        console.warn('Steam play session could not start:', error.message);
                        watches.delete(entryKey);
                    }
                    changed = true;
                } else if (time - watch.since > startTimeoutMs) { watches.delete(entryKey); changed = true; }
                continue;
            }
            if (alive) {
                watch.misses = 0;
                if (time - watch.lastBeat >= heartbeatMs) {
                    try { journal.touchSession({ gameId: watch.gameId, libraryKey: watch.libraryKey, sessionId: watch.sessionId, observedAt: time }); } catch (_) { /* best effort */ }
                    watch.lastBeat = time;
                }
                continue;
            }
            // One missed look can be a process being replaced; two in a row is the game closing.
            if (++watch.misses < missesToEnd) continue;
            finish(entryKey, watch, time, 'process-exited');
            changed = true;
        }
        if (changed) onChanged();
        schedule();
    }

    function watch({ gameId, gameName, libraryKey, appId }) {
        if (!gameId || !libraryKey || !APP_ID.test(String(appId || ''))) throw new Error('A Steam game and library are required to track play.');
        const entryKey = key(libraryKey, String(gameId));
        if (!watches.has(entryKey)) {
            watches.set(entryKey, { gameId: String(gameId), gameName: String(gameName || ''), libraryKey, appId: String(appId), phase: 'waiting', since: now() });
            onChanged();
        }
        schedule();
        return state().find(item => item.gameId === String(gameId) && item.libraryKey === libraryKey);
    }

    // After Sail restarts: a game still running keeps its session; one that closed meanwhile ends at its last heartbeat.
    function resume() {
        let changed = false;
        for (const session of Object.values(journal.snapshot().activeSessions || {})) {
            if (session.provider === 'linux-native') continue;
            const exeName = String(session.exeName || '');
            const appId = exeName.startsWith(EXE_PREFIX) ? exeName.slice(EXE_PREFIX.length) : '';
            if (!APP_ID.test(appId)) continue;
            const entryKey = key(session.libraryKey, session.gameId);
            const watch = { gameId: session.gameId, gameName: session.gameName, libraryKey: session.libraryKey, appId, phase: 'running',
                sessionId: session.sessionId, startedAt: session.startedAt, misses: 0, lastBeat: now() };
            if (running(appId)) watches.set(entryKey, watch);
            else finish(entryKey, watch, session.lastHeartbeatAt || session.startedAt, 'launcher-recovered-session');
            changed = true;
        }
        if (changed) onChanged();
        schedule();
    }

    function stop(libraryKey, gameId) {
        const entryKey = key(libraryKey, String(gameId)), watch = watches.get(entryKey);
        if (!watch) return { stopped: false };
        if (watch.phase === 'waiting') { watches.delete(entryKey); onChanged(); return { stopped: true, waiting: true }; }
        // Steam's reaper ends the game it started when it is asked to stop, the same as Steam's own Stop button.
        let signalled = 0;
        for (const pid of findPids(watch.appId)) {
            try { signal(pid, 'SIGTERM'); signalled++; } catch (_) { /* already gone */ }
        }
        return { stopped: signalled > 0 };
    }

    function state() {
        return [...watches.values()].map(watch => ({ gameId: watch.gameId, libraryKey: watch.libraryKey, phase: watch.phase,
            ...(watch.phase === 'running' ? { sessionId: watch.sessionId, startedAt: watch.startedAt } : { since: watch.since }) }));
    }

    function dispose() { if (timer) clearTimer(timer); timer = null; }

    return { watch, resume, stop, state, dispose };
}

module.exports = { steamLaunchPids, createSteamPlayWatcher, EXE_PREFIX };
