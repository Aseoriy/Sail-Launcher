'use strict';

// Files downloaded in a browser window inside Sail that Sail doesn't take over itself: the person picks where they go.
// Sail follows them, so they show how far they are, say when they are done or failed, and are not lost silently.
const ARCHIVE = /\.(?:zip|rar|7z|001|r00)$/i;

function createBrowserFileDownloads({ emit = () => {}, setProgress = () => {}, now = Date.now, retryMs = 3000, setTimer = setTimeout } = {}) {
    const active = new Map();
    let next = 0;
    const share = () => {
        const known = [...active.values()].filter(row => row.total > 0);
        setProgress(known.length ? known.reduce((sum, row) => sum + row.received, 0) / known.reduce((sum, row) => sum + row.total, 0) : -1);
    };
    const tell = (row, state, extra = {}) => emit('browser-file-download', { id: row.id, name: row.name, state, received: row.received, total: row.total, ...extra });

    function track(item, name) {
        const row = { id: `file_${++next}`, name: String(name || 'Download').slice(0, 240), item, received: 0, total: Number(item.getTotalBytes?.()) || 0, last: 0, retries: 0 };
        active.set(row.id, row);
        tell(row, 'downloading');
        item.on('updated', (_event, state) => {
            const received = Number(item.getReceivedBytes?.()) || 0;
            if (received > row.received) row.retries = 0;
            row.received = received; row.total = Number(item.getTotalBytes?.()) || row.total;
            // A connection that broke off can often go on where it was.
            if (state === 'interrupted' && row.retries < 3 && item.canResume?.()) {
                row.retries += 1;
                setTimer(() => { if (active.has(row.id)) { try { item.resume(); } catch (_) { /* `done` says how it ended */ } } }, retryMs);
                return tell(row, 'waiting');
            }
            if (state === 'interrupted') { try { item.cancel(); } catch (_) {} row.broken = true; return; }
            if (now() - row.last < 500) return;
            row.last = now(); share(); tell(row, 'downloading');
        });
        item.once('done', (_event, state) => {
            active.delete(row.id); share();
            row.received = Number(item.getReceivedBytes?.()) || row.received;
            if (state === 'completed') tell(row, 'completed', { archive: ARCHIVE.test(row.name) });
            else tell(row, state === 'cancelled' && !row.broken ? 'cancelled' : 'failed');
        });
        return row.id;
    }
    function cancel(id) { const row = active.get(String(id)); if (!row) return false; row.item.cancel(); return true; }
    return { track, cancel, get size() { return active.size; } };
}

module.exports = { createBrowserFileDownloads };
