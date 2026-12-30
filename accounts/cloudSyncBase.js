'use strict';

// Which Sail Cloud revision of each game save (and game configuration) this PC last synced:
// the version it last uploaded, or last downloaded and applied. Uploads send it as the expected
// revision, so Sail Cloud refuses an upload when another PC changed the save in between, instead
// of the last upload silently winning. Before a launch, "did the cloud change?" becomes a revision
// comparison rather than a comparison of two PCs' clocks.
//
// Device-local (userData), never synced: each PC has its own answer.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PROTOCOL = 1;
const MAX_ENTRIES = 5000;
const KEY_PART = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,299}$/;

function baseKey(profileId, libraryId, logicalKey) {
    const parts = [profileId, libraryId, logicalKey].map(value => String(value || ''));
    if (!parts.every(part => KEY_PART.test(part))) return '';
    return parts.join('|');
}

function cleanBase(value) {
    if (!value || typeof value !== 'object') return null;
    const revision = Number(value.revision);
    const syncedAt = Number(value.syncedAt);
    if (!Number.isSafeInteger(revision) || revision < 1 || !Number.isFinite(syncedAt) || syncedAt <= 0) return null;
    const base = { revision, syncedAt };
    if (typeof value.via === 'string' && ['upload', 'download', 'adopted'].includes(value.via)) base.via = value.via;
    if (typeof value.content === 'string' && /^[0-9a-f]{64}$/.test(value.content)) base.content = value.content;
    return base;
}

class CloudSyncBaseStore {
    constructor({ filePath, fs: fsImpl = fs, now = Date.now } = {}) {
        if (!filePath) throw new Error('A cloud sync state file path is required.');
        Object.assign(this, { filePath, fs: fsImpl, now, entries: null });
    }

    read() {
        if (this.entries) return this.entries;
        const entries = new Map();
        this.account = '';
        try {
            const parsed = JSON.parse(this.fs.readFileSync(this.filePath, 'utf8'));
            if (parsed && parsed.protocol === PROTOCOL && parsed.bases && typeof parsed.bases === 'object') {
                if (typeof parsed.account === 'string') this.account = parsed.account;
                for (const [key, value] of Object.entries(parsed.bases).slice(0, MAX_ENTRIES)) {
                    const base = cleanBase(value);
                    if (base && key.split('|').length === 3) entries.set(key, base);
                }
            }
        } catch (error) {
            // A damaged file only costs the "last synced" memory; keep a copy for inspection.
            if (error && error.code !== 'ENOENT') {
                try { this.fs.renameSync(this.filePath, this.filePath + '.damaged-' + this.now()); } catch (_) {}
            }
        }
        this.entries = entries;
        return entries;
    }

    write() {
        const entries = this.read();
        const value = JSON.stringify({ protocol: PROTOCOL, ...(this.account ? { account: this.account } : {}), bases: Object.fromEntries(entries) }) + '\n';
        this.fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        const temp = this.filePath + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
        const fd = this.fs.openSync(temp, 'wx', 0o600);
        try { this.fs.writeFileSync(fd, value); this.fs.fsyncSync(fd); } finally { this.fs.closeSync(fd); }
        try { this.fs.renameSync(temp, this.filePath); }
        finally { try { this.fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
    }

    // The versions belong to one Sail account; those of another account say nothing about this one's files.
    useAccount(accountId) {
        const id = String(accountId || '');
        const entries = this.read();
        if (!id || this.account === id) return;
        if (this.account) entries.clear();
        this.account = id;
        this.write();
    }

    get(profileId, libraryId, logicalKey) {
        const key = baseKey(profileId, libraryId, logicalKey);
        const base = key ? this.read().get(key) : null;
        return base ? { ...base } : null;
    }

    // Revisions only move forward for a given key, except when the user picks an older version
    // on purpose (a restore), which passes { allowOlder: true }.
    set(profileId, libraryId, logicalKey, revision, via, { allowOlder = false, content = '' } = {}) {
        const key = baseKey(profileId, libraryId, logicalKey);
        const base = cleanBase({ revision, syncedAt: this.now(), via, content });
        if (!key || !base) return null;
        const entries = this.read();
        const current = entries.get(key);
        if (current && current.revision > base.revision && !allowOlder) return { ...current };
        entries.delete(key);
        entries.set(key, base);
        while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
        this.write();
        return { ...base };
    }

    forget(profileId, libraryId, logicalKey) {
        const key = baseKey(profileId, libraryId, logicalKey);
        if (!key || !this.read().delete(key)) return false;
        this.write();
        return true;
    }

    // Every base for one profile and library, by logical key (for sync badges).
    forLibrary(profileId, libraryId) {
        const prefix = `${profileId}|${libraryId}|`;
        const output = {};
        for (const [key, base] of this.read()) if (key.startsWith(prefix)) output[key.slice(prefix.length)] = { ...base };
        return output;
    }
}

module.exports = { CloudSyncBaseStore, baseKey };
