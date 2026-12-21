'use strict';

const crypto = require('node:crypto');

// "Choose games" imports scan first and add later. The scanned rows (with their install paths) stay
// in the main process; the page only gets names and opaque keys, and sends back the keys it picked.
// A scan belongs to the window that asked for it, is used once, and expires.
const IMPORT_SOURCES = Object.freeze(['steam', 'epic', 'gog']);
const DEFAULT_TTL_MS = 10 * 60 * 1000;
const MAX_ROWS = 5000;

function importError(message) {
    const error = new Error(message);
    error.code = 'SAIL_IMPORT_SCAN_INVALID';
    return error;
}

function createImportScanRegistry({ now = Date.now, ttlMs = DEFAULT_TTL_MS, maxScans = 8, makeId = () => crypto.randomUUID() } = {}) {
    const scans = new Map();

    function prune() {
        const time = now();
        for (const [id, scan] of scans) if (scan.expiresAt <= time) scans.delete(id);
    }

    return {
        // rows: what the launcher reported, in order. Returns the id the page sends back with its picks.
        create(senderId, { source, tag, rows, meta = {} }) {
            if (!IMPORT_SOURCES.includes(source)) throw importError('Unknown import source.');
            if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw importError('The import scan result is invalid.');
            prune();
            // One open scan per window and source: a new scan replaces the last one.
            for (const [id, scan] of scans) if (scan.senderId === senderId && scan.source === source) scans.delete(id);
            while (scans.size >= maxScans) scans.delete(scans.keys().next().value);
            const scanId = makeId();
            scans.set(scanId, { senderId, source, tag, rows: rows.slice(), meta, expiresAt: now() + ttlMs });
            return scanId;
        },

        // Hands back the picked rows once; an expired, unknown or foreign scan is refused.
        take(senderId, scanId, keys) {
            prune();
            const scan = typeof scanId === 'string' ? scans.get(scanId) : undefined;
            if (!scan || scan.senderId !== senderId) throw importError('This scan has expired. Scan again to pick games.');
            if (!Array.isArray(keys) || !keys.length || keys.length > scan.rows.length) throw importError('No games were picked.');
            const indexes = [...new Set(keys.map(key => String(key)))].map(key => (/^(0|[1-9]\d{0,4})$/.test(key) ? Number(key) : -1));
            if (indexes.some(index => index < 0 || index >= scan.rows.length)) throw importError('A picked game is not part of this scan.');
            scans.delete(scanId);
            return { source: scan.source, tag: scan.tag, meta: scan.meta, rows: indexes.map(index => scan.rows[index]) };
        },

        get size() { prune(); return scans.size; }
    };
}

module.exports = { IMPORT_SOURCES, createImportScanRegistry };
