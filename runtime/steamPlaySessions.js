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

/** Everything a process started, found by its parents. The game itself comes last, so it is not started again. */
function descendantPids(rootPid, { procRoot = '/proc', fileSystem = fs } = {}) {
    const children = new Map();
    let entries;
    try { entries = fileSystem.readdirSync(procRoot); } catch (_) { return []; }
    for (const entry of entries) {
        if (!/^\d+$/.test(entry)) continue;
        try {
            // "pid (name) state parent ..."; the name can hold spaces and brackets.
            const stat = fileSystem.readFileSync(path.join(procRoot, entry, 'stat'), 'utf8');
            const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
            if (!children.has(parent)) children.set(parent, []);
            children.get(parent).push(Number(entry));
        } catch (_) { /* the process ended */ }
    }
    const found = [];
    for (let queue = [rootPid]; queue.length;) for (const pid of children.get(queue.shift()) || []) if (!found.includes(pid) && pid !== rootPid) { found.push(pid); queue.push(pid); }
    return found;
}

/** When a process started, in milliseconds, or 0 when that can't be read. */
function processStartedAt(pid, { procRoot = '/proc', fileSystem = fs } = {}) {
    try {
        const stat = fileSystem.readFileSync(path.join(procRoot, String(pid), 'stat'), 'utf8');
        const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
        const boot = Number(/^btime (\d+)$/m.exec(fileSystem.readFileSync(path.join(procRoot, 'stat'), 'utf8'))[1]);
        return Number.isFinite(ticks) && boot ? Math.round(boot * 1000 + ticks * 10) : 0; // Linux counts these in 1/100 s
    } catch (_) { return 0; }
}

/** Starts that Steam has not opened yet, kept in a small file so that closing Sail does not forget them. */
function waitingFile(file, fileSystem = fs) {
    return {
        load() {
            try {
                const rows = JSON.parse(fileSystem.readFileSync(file, 'utf8')).waiting;
                return Array.isArray(rows) ? rows.filter(row => row && row.gameId && row.libraryKey && APP_ID.test(String(row.appId || '')) && Number.isFinite(row.since)).slice(0, 100) : [];
            } catch (_) { return []; }
        },
        save(rows) {
            try {
                if (!rows.length) { fileSystem.rmSync(file, { force: true }); return; }
                fileSystem.mkdirSync(path.dirname(file), { recursive: true });
                fileSystem.writeFileSync(file + '.new', JSON.stringify({ waiting: rows }), { mode: 0o600 });
                fileSystem.renameSync(file + '.new', file);
            } catch (error) { console.warn('Waiting Steam starts could not be saved:', error.message); }
        }
    };
}

function createSteamPlayWatcher({ journal, findPids = steamLaunchPids, findDescendants = descendantPids, signal = (pid, name) => process.kill(pid, name),
    onEnded = () => {}, onChanged = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
    pollMs = 2000, startTimeoutMs = 10 * 60 * 1000, quietPollMs = 15000, giveUpMs = 24 * 60 * 60 * 1000, waiting = null, startedAtOf = processStartedAt, heartbeatMs = 30000, missesToEnd = 2,
    stopPollMs = 500, stopWaitMs = 90 * 1000, insistMs = 5000 } = {}) {
    if (!journal) throw new TypeError('Steam play tracking needs the recovery journal.');
    const watches = new Map();
    let timer = null;
    const key = (libraryKey, gameId) => `${libraryKey}\n${gameId}`;
    const running = appId => { try { return findPids(appId).length > 0; } catch (_) { return false; } };

    function schedule() {
        if (timer || !watches.size) return;
        timer = setTimer(tick, [...watches.values()].some(watch => watch.stopAt) ? stopPollMs
            : [...watches.values()].every(watch => watch.quiet) ? quietPollMs : pollMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
    }
    let saved = '';
    function remember() {
        if (!waiting) return;
        const rows = [...watches.values()].filter(watch => watch.phase === 'waiting')
            .map(({ gameId, gameName, libraryKey, appId, since }) => ({ gameId, gameName, libraryKey, appId, since }));
        const text = JSON.stringify(rows);
        if (text !== saved) { saved = text; waiting.save(rows); }
    }
    /** When the game started. Later looks (after a pause of minutes, or a Sail restart) ask the process itself. */
    function startOf(watch, time) {
        if (!watch.quiet && !watch.restored) return time;
        const started = Math.max(0, ...findPids(watch.appId).map(pid => startedAtOf(pid)));
        return started ? Math.min(time, Math.max(watch.since, started)) : time;
    }
    function finish(entryKey, watch, endedAt, reason) {
        watches.delete(entryKey);
        let event = null;
        try { event = journal.finishSession({ gameId: watch.gameId, libraryKey: watch.libraryKey, sessionId: watch.sessionId, endedAt, reason }); }
        catch (error) { console.warn('Steam play session could not be closed:', error.message); }
        if (event) onEnded(event);
    }
    function send(pids, name) {
        let sent = 0;
        for (const pid of pids) { try { signal(pid, name); sent++; } catch (_) { /* already gone */ } }
        return sent;
    }
    /** Asks Steam's reaper to end the game, as Steam's own Stop button does. What stays open after that is closed for it. */
    function end(watch, time) {
        const pids = findPids(watch.appId);
        if (!pids.length) return 0;
        if (!watch.askedAt) { watch.askedAt = time; return send(pids, 'SIGTERM'); }
        if (time - watch.askedAt < insistMs * (watch.insisted ? 2 : 1)) return 0;
        const name = watch.insisted ? 'SIGKILL' : 'SIGTERM';
        if (watch.insisted === 'SIGKILL') return 0;
        watch.insisted = name;
        return send([...pids.flatMap(pid => findDescendants(pid)), ...pids], name);
    }
    function tick() {
        timer = null;
        let changed = false;
        for (const [entryKey, watch] of [...watches]) {
            const time = now(), alive = running(watch.appId);
            if (watch.stopAt && alive) end(watch, time);
            if (watch.phase === 'stopping') {
                // Steam can't be told to call off a start, so the game is ended as soon as Steam opens it.
                watch.misses = alive ? 0 : watch.misses + 1;
                if (watch.askedAt ? !alive && watch.misses >= missesToEnd : time - watch.stopAt > stopWaitMs) { watches.delete(entryKey); changed = true; }
                continue;
            }
            if (watch.phase === 'waiting') {
                if (alive) {
                    try {
                        const session = journal.startSession({ gameId: watch.gameId, gameName: watch.gameName, libraryKey: watch.libraryKey,
                            exeName: EXE_PREFIX + watch.appId, processConfirmed: true, startedAt: startOf(watch, time) });
                        Object.assign(watch, { phase: 'running', quiet: false, sessionId: session.sessionId, startedAt: session.startedAt, misses: 0, lastBeat: time });
                    } catch (error) {
                        console.warn('Steam play session could not start:', error.message);
                        watches.delete(entryKey);
                    }
                    changed = true;
                } else if (time - watch.since > giveUpMs) { watches.delete(entryKey); changed = true; }
                // A big update can keep Steam busy for hours: the game no longer shows as starting, but its play still counts.
                else if (!watch.quiet && time - watch.since > startTimeoutMs) { watch.quiet = true; changed = true; }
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
        remember();
        if (changed) onChanged();
        schedule();
    }

    function watch({ gameId, gameName, libraryKey, appId }) {
        if (!gameId || !libraryKey || !APP_ID.test(String(appId || ''))) throw new Error('A Steam game and library are required to track play.');
        const entryKey = key(libraryKey, String(gameId));
        // Played again while the last start was being called off.
        if (watches.get(entryKey)?.phase === 'stopping' || watches.get(entryKey)?.quiet) {
            watches.delete(entryKey);
            if (timer) { clearTimer(timer); timer = null; }
        }
        if (!watches.has(entryKey)) {
            watches.set(entryKey, { gameId: String(gameId), gameName: String(gameName || ''), libraryKey, appId: String(appId), phase: 'waiting', since: now() });
            remember();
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
        for (const row of waiting ? waiting.load() : []) {
            const entryKey = key(row.libraryKey, String(row.gameId)), age = now() - row.since;
            if (watches.has(entryKey) || age < 0 || age > giveUpMs) continue;
            watches.set(entryKey, { gameId: String(row.gameId), gameName: String(row.gameName || ''), libraryKey: String(row.libraryKey), appId: String(row.appId),
                phase: 'waiting', since: row.since, restored: true, quiet: age > startTimeoutMs });
            changed = true;
        }
        remember();
        if (changed) onChanged();
        schedule();
    }

    function stop(libraryKey, gameId) {
        const entryKey = key(libraryKey, String(gameId)), watch = watches.get(entryKey);
        if (!watch) return { stopped: false };
        const starting = watch.phase !== 'running', time = now();
        if (starting) Object.assign(watch, { phase: 'stopping', misses: 0 });
        watch.stopAt = time;
        const signalled = end(watch, time);
        if (timer) { clearTimer(timer); timer = null; } // look more often until it is gone
        schedule();
        remember();
        if (starting) onChanged();
        return starting ? { stopped: true, waiting: true } : { stopped: signalled > 0 || !!watch.askedAt };
    }

    function state() {
        return [...watches.values()].filter(watch => !watch.quiet).map(watch => ({ gameId: watch.gameId, libraryKey: watch.libraryKey, phase: watch.phase,
            ...(watch.phase === 'running' ? { sessionId: watch.sessionId, startedAt: watch.startedAt } : { since: watch.since }) }));
    }

    function dispose() { if (timer) clearTimer(timer); timer = null; }

    return { watch, resume, stop, state, dispose };
}

module.exports = { steamLaunchPids, descendantPids, processStartedAt, waitingFile, createSteamPlayWatcher, EXE_PREFIX };
