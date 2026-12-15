'use strict';

// The download queue as it was when Sail last saved it: which downloads were waiting,
// running, paused or failed, in queue order, with the request each needs to start again.
// It lives in userData on this device only (never in synced settings).
//
// The renderer owns the list and its order. Main owns the one thing the renderer must never
// choose: which staging folder a Windows download continues in after a restart. That folder
// (and its identity, so a swapped folder is refused) is recorded here by main alone.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PROTOCOL = 1;
const MAX_ENTRIES = 200;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_ENTRY_BYTES = 64 * 1024;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const STATES = new Set(['queued', 'running', 'paused', 'error']);
// Never written to disk even if a caller passes them along.
const DROPPED_REQUEST_KEYS = new Set(['debridRetryToken', 'rootCapabilityId', 'rootExpectedRevision']);
const SECRET_KEY_RE = /(?:password|passphrase|secret|token|cookie|authorization|api[-_]?key)/i;

function text(value, max) {
    return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max) : '';
}

function plainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value)
        && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

// A copy of the renderer's download request with only JSON data and no credentials.
function cleanRequest(value, depth = 0) {
    if (depth > 6) return undefined;
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
    if (typeof value === 'string') return value.length <= 8192 ? value : undefined;
    if (Array.isArray(value)) return value.slice(0, 256).map(item => cleanRequest(item, depth + 1)).filter(item => item !== undefined);
    if (!plainObject(value)) return undefined;
    const output = {};
    for (const [key, item] of Object.entries(value)) {
        if (DROPPED_REQUEST_KEYS.has(key) || (depth === 0 && SECRET_KEY_RE.test(key))) continue;
        const cleaned = cleanRequest(item, depth + 1);
        if (cleaned !== undefined) output[key] = cleaned;
    }
    return output;
}

function cleanEntry(entry) {
    if (!plainObject(entry) || !ID_RE.test(String(entry.id || ''))) return null;
    const state = STATES.has(entry.state) ? entry.state : 'queued';
    const request = cleanRequest(entry.request);
    if (!plainObject(request) || request.id !== entry.id) return null;
    const output = {
        id: entry.id,
        state,
        name: text(entry.name, 240) || 'Download',
        image: /^https?:\/\//i.test(String(entry.image || '')) ? text(entry.image, 2048) : '',
        sourceId: text(entry.sourceId, 80),
        category: text(entry.category, 40) || 'game',
        url: text(entry.url, 4096),
        referrer: text(entry.referrer, 4096),
        partCount: Number.isSafeInteger(entry.partCount) && entry.partCount > 0 ? Math.min(entry.partCount, 999) : undefined,
        error: state === 'error' ? text(entry.error, 500) : '',
        addedAt: Number.isSafeInteger(entry.addedAt) && entry.addedAt > 0 ? entry.addedAt : Date.now(),
        request
    };
    if (output.partCount === undefined) delete output.partCount;
    return Buffer.byteLength(JSON.stringify(output)) <= MAX_ENTRY_BYTES ? output : null;
}

function writeAtomic(fsImpl, file, value) {
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    const temp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + crypto.randomBytes(6).toString('hex') + '.tmp');
    const fd = fsImpl.openSync(temp, 'wx', 0o600);
    try { fsImpl.writeFileSync(fd, value); fsImpl.fsyncSync(fd); } finally { fsImpl.closeSync(fd); }
    try { fsImpl.renameSync(temp, file); }
    finally { try { fsImpl.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
}

class DownloadQueueStore {
    constructor({ filePath, fs: fsImpl = fs } = {}) {
        if (!filePath) throw new Error('A download queue file path is required.');
        this.filePath = filePath;
        this.fs = fsImpl;
        this.state = null;
    }

    read() {
        if (this.state) return this.state;
        let parsed = null;
        try {
            const stat = this.fs.statSync(this.filePath);
            if (stat.isFile() && stat.size <= MAX_FILE_BYTES) parsed = JSON.parse(this.fs.readFileSync(this.filePath, 'utf8'));
        } catch (error) {
            // A missing file is an empty queue. A damaged one is kept aside, never silently lost.
            if (error && error.code !== 'ENOENT') {
                try { this.fs.renameSync(this.filePath, this.filePath + '.damaged-' + Date.now()); } catch (_) {}
            }
        }
        const entries = [];
        const folders = {};
        if (parsed && parsed.protocol === PROTOCOL && Array.isArray(parsed.entries)) {
            const seen = new Set();
            for (const raw of parsed.entries.slice(0, MAX_ENTRIES)) {
                const entry = cleanEntry(raw);
                if (!entry || seen.has(entry.id)) continue;
                seen.add(entry.id);
                entries.push(entry);
            }
            if (plainObject(parsed.folders)) {
                for (const [id, record] of Object.entries(parsed.folders)) {
                    if (!seen.has(id) || !plainObject(record) || typeof record.folder !== 'string' || !path.isAbsolute(record.folder) || !plainObject(record.identity)) continue;
                    folders[id] = { folder: record.folder, identity: record.identity, gameName: text(record.gameName, 240), installDir: text(record.installDir, 4096) };
                }
            }
        }
        this.state = { entries, folders };
        return this.state;
    }

    write() {
        const { entries, folders } = this.read();
        writeAtomic(this.fs, this.filePath, JSON.stringify({ protocol: PROTOCOL, savedAt: Date.now(), entries, folders }) + '\n');
    }

    // What the renderer gets back: the list, never folder paths.
    load() {
        return { entries: this.read().entries.map(entry => ({ ...entry, request: { ...entry.request } })) };
    }

    // The renderer's complete list, in order. Entries no longer listed lose their folder record.
    save(input) {
        const list = Array.isArray(input) ? input : [];
        if (list.length > MAX_ENTRIES) throw new Error('The download queue is too long to save.');
        const state = this.read();
        const seen = new Set();
        const entries = [];
        for (const raw of list) {
            const entry = cleanEntry(raw);
            if (!entry || seen.has(entry.id)) continue;
            seen.add(entry.id);
            entries.push(entry);
        }
        const folders = {};
        for (const [id, record] of Object.entries(state.folders)) if (seen.has(id)) folders[id] = record;
        const before = JSON.stringify({ entries: state.entries, folders: state.folders });
        this.state = { entries, folders };
        if (JSON.stringify({ entries, folders }) !== before) this.write();
        return { saved: entries.length };
    }

    // Main records the staging folder a download writes into, so it can continue there later.
    // gameName and installDir are what the job registry needs to take the folder back.
    rememberFolder(id, folder, identity, { gameName = '', installDir = '' } = {}) {
        if (!ID_RE.test(String(id || '')) || typeof folder !== 'string' || !path.isAbsolute(folder) || !plainObject(identity)) return;
        const state = this.read();
        const record = { folder, identity, gameName: text(gameName, 240), installDir: text(installDir, 4096) };
        if (JSON.stringify(state.folders[id] || null) === JSON.stringify(record)) return;
        // The renderer saves a row before it starts the download, so the row is already listed.
        state.folders[id] = record;
        this.write();
    }

    folderFor(id) {
        const record = this.read().folders[id];
        return record ? { ...record, identity: { ...record.identity } } : null;
    }

    forgetFolder(id) {
        const state = this.read();
        if (!state.folders[id]) return;
        delete state.folders[id];
        this.write();
    }
}

module.exports = { DownloadQueueStore, MAX_ENTRIES, cleanEntry, cleanRequest };
