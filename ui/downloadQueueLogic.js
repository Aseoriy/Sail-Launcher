'use strict';

// The download queue: N downloads run at once (Downloads settings → Max Concurrent Downloads),
// the rest wait in a user-ordered list, and the whole list survives a restart.
// Pure functions only; index.html owns the rows and talks to main.

// States that hold one of the N download slots.
const RUNNING_STATES = Object.freeze(['resolving', 'starting', 'downloading', 'processing', 'installing']);
const WAITING_STATE = 'queued';

function asArray(downloads) {
    if (!downloads) return [];
    if (typeof downloads.values === 'function') return Array.from(downloads.values());
    return Array.isArray(downloads) ? downloads : Array.from(downloads);
}

function normalizeLimit(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(1, Math.min(10, Math.floor(number))) : 3;
}

function isRunning(download) {
    return !!download && (RUNNING_STATES.includes(download.state) || download.retrying === true);
}

function runningCount(downloads) {
    return asArray(downloads).filter(isRunning).length;
}

// The order list keeps only downloads that still exist; new ones go to the end.
function syncOrder(order, downloads) {
    const ids = asArray(downloads).filter(Boolean).map(download => download.id);
    const present = new Set(ids);
    const next = (Array.isArray(order) ? order : []).filter((id, index, list) => present.has(id) && list.indexOf(id) === index);
    for (const id of ids) if (!next.includes(id)) next.push(id);
    return next;
}

function byId(downloads) {
    const map = new Map();
    for (const download of asArray(downloads)) if (download) map.set(download.id, download);
    return map;
}

// Which waiting downloads to start now, in queue order. Nothing starts while the queue is held
// (a game is running and "pause downloads while playing" is on, or the user paused the queue).
function nextToStart(order, downloads, limit, { held = false } = {}) {
    if (held) return [];
    const rows = byId(downloads);
    const free = normalizeLimit(limit) - runningCount(downloads);
    if (free <= 0) return [];
    return syncOrder(order, downloads).filter(id => rows.get(id) && rows.get(id).state === WAITING_STATE).slice(0, free);
}

// 1-based place among waiting downloads, or 0 when the download isn't waiting.
function queuePosition(order, downloads, id) {
    const rows = byId(downloads);
    const waiting = syncOrder(order, downloads).filter(item => rows.get(item) && rows.get(item).state === WAITING_STATE);
    return waiting.indexOf(id) + 1;
}

function moveTo(order, id, index) {
    const list = (Array.isArray(order) ? order : []).filter(item => item !== id);
    if (!(Array.isArray(order) && order.includes(id))) return list;
    const target = Math.max(0, Math.min(list.length, Math.floor(Number(index) || 0)));
    list.splice(target, 0, id);
    return list;
}

// Move a waiting download in front of every other waiting download (running ones keep their place).
function moveToTop(order, downloads, id) {
    const rows = byId(downloads);
    const list = syncOrder(order, downloads);
    const firstWaiting = list.findIndex(item => rows.get(item) && rows.get(item).state === WAITING_STATE);
    return firstWaiting < 0 ? list : moveTo(list, id, firstWaiting);
}

// Drag and drop between two waiting rows: put `id` where `targetId` is.
function moveBefore(order, downloads, id, targetId) {
    const list = syncOrder(order, downloads);
    if (id === targetId || !list.includes(id) || !list.includes(targetId)) return list;
    const without = list.filter(item => item !== id);
    without.splice(without.indexOf(targetId), 0, id);
    return without;
}

// Downloads page order: what is running, then Up Next in queue order, then everything else
// (paused, failed, finished) newest first.
function displayOrder(order, downloads) {
    const rows = byId(downloads);
    const list = syncOrder(order, downloads);
    const running = list.filter(id => isRunning(rows.get(id)));
    const waiting = list.filter(id => !running.includes(id) && rows.get(id).state === WAITING_STATE);
    const rest = asArray(downloads).filter(Boolean).map(download => download.id)
        .filter(id => !running.includes(id) && !waiting.includes(id)).reverse();
    return [...running, ...waiting, ...rest].map(id => rows.get(id));
}

// Rows worth keeping across a restart. Windows keeps everything unfinished, because main can
// continue its partial files. On Linux main already keeps started downloads itself, so only
// downloads that never started (waiting, or paused before their turn came) are kept here.
function persistableEntries(order, downloads, { platform = process.platform } = {}) {
    const rows = byId(downloads);
    const entries = [];
    for (const id of syncOrder(order, downloads)) {
        const download = rows.get(id);
        if (!download || !download.resumeOpts || download.browserCapture || download.linuxRetained) continue;
        let state;
        if (download.state === WAITING_STATE) state = 'queued';
        else if (platform === 'linux') {
            if (download.state !== 'paused' || download.started) continue;
            state = 'paused';
        }
        else if (isRunning(download)) state = 'running';
        else if (download.state === 'paused') state = 'paused';
        else if (download.state === 'error') state = 'error';
        else continue;
        entries.push({
            id: download.id, state, name: download.name, image: download.image, sourceId: download.sourceId,
            category: download.category, url: download.url, referrer: download.referrer, partCount: download.partCount,
            error: state === 'error' ? String(download.error || '') : '', addedAt: download.addedAt, request: download.resumeOpts
        });
    }
    return entries;
}

// Rows for the renderer after a restart. Downloads that were running or waiting go back in the
// queue (and start again on their own, in order); paused and failed ones wait for the user.
function restoredRows(entries) {
    const rows = [];
    for (const entry of Array.isArray(entries) ? entries : []) {
        if (!entry || !entry.id || !entry.request) continue;
        const wasActive = entry.state === 'running' || entry.state === 'queued';
        rows.push({
            id: entry.id, name: entry.name, image: entry.image || '', sourceId: entry.sourceId, category: entry.category || 'game',
            url: entry.url || '', referrer: entry.referrer || '', partCount: entry.partCount, addedAt: entry.addedAt,
            percent: 0, resumeOpts: { ...entry.request, id: entry.id }, restored: true,
            state: wasActive ? WAITING_STATE : entry.state,
            label: entry.state === 'running' ? 'Waiting to continue where it stopped…'
                : entry.state === 'paused' ? 'Paused' : entry.state === 'error' ? '' : 'Queued',
            error: entry.state === 'error' ? entry.error || 'The download failed before Sail closed.' : ''
        });
    }
    return rows;
}

// Download schedule: "HH:MM" to "HH:MM" in local time. A window that ends before it starts runs
// overnight (23:00 to 07:00). Equal times or a bad value mean "any time", so a typo never stops downloads.
function parseClock(value) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

function insideDownloadWindow(date, start, end) {
    const from = parseClock(start);
    const to = parseClock(end);
    if (from === null || to === null || from === to) return true;
    const now = date.getHours() * 60 + date.getMinutes();
    return from < to ? now >= from && now < to : now >= from || now < to;
}

module.exports = {
    RUNNING_STATES,
    WAITING_STATE,
    displayOrder,
    insideDownloadWindow,
    isRunning,
    moveBefore,
    moveTo,
    moveToTop,
    nextToStart,
    parseClock,
    normalizeLimit,
    persistableEntries,
    queuePosition,
    restoredRows,
    runningCount,
    syncOrder
};
