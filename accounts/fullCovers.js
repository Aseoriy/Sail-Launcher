'use strict';

// A synced library carries only a small copy of each custom cover (ui/customBanner.js). The cover in full quality is
// a file of its own in Sail Cloud or on the linked drive, named after that small copy: whoever has the library knows which file belongs to
// a game, the library format stays as it is, and a cover that was replaced can never show up for the new one.
// Downloaded covers are kept in Sail's image folder as "synced-<name>.<type>".
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { imageExtension } = require('../runtime/imageLinks');

const PREFIX = 'launcher-cover:';
const KEY = /^[a-f0-9]{64}$/;
const TYPES = Object.freeze({ png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' });
const MAX_COVER_BYTES = 2 * 1024 * 1024;
// Covers never take the last part of the storage; that is for game saves.
const STORAGE_SHARE = 0.7;
const OLD_MS = 30 * 24 * 60 * 60 * 1000;

function coverKey(value) {
    if (typeof value !== 'string' || !KEY.test(value)) throw new TypeError('The cover name is invalid.');
    return value;
}

function coverType(bytes) {
    const type = imageExtension(bytes);
    if (!TYPES[type] || bytes.length > MAX_COVER_BYTES) throw new Error('That cover cannot be synced.');
    return type;
}

// Kept under its name in Sail's image folder, whole or not at all.
function keepCover(folder, key, bytes) {
    const file = path.join(folder, `synced-${coverKey(key)}.${coverType(bytes)}`);
    const temporary = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.mkdirSync(folder, { recursive: true });
    try {
        fs.writeFileSync(temporary, bytes);
        fs.renameSync(temporary, file);
    } finally { fs.rmSync(temporary, { force: true }); }
    return file;
}

/**
 * The same covers on a linked drive (cloudSync.js), as "<name>.<type>" in one folder for all profiles. Nothing is ever
 * removed there: a cover this profile does not use can belong to another one.
 */
function createDriveCovers({ service, customCreds, folder }) {
    const named = async () => new Map((await service.listCovers(customCreds)).flatMap(file => {
        const match = /^([a-f0-9]{64})\.(?:png|jpg|webp)$/.exec(String(file.name));
        return match ? [[match[1], file.id]] : [];
    }));
    return {
        async list() { return [...(await named()).keys()]; },
        async upload(key, data) {
            const bytes = Buffer.from(data), type = coverType(bytes);
            await service.uploadCover(customCreds, `${coverKey(key)}.${type}`, bytes, TYPES[type]);
            return true;
        },
        async download(key) {
            const id = (await named()).get(coverKey(key));
            if (!id) return '';
            const temporary = path.join(folder, `cover-${crypto.randomBytes(6).toString('hex')}.tmp`);
            fs.mkdirSync(folder, { recursive: true });
            try {
                await service.downloadFile(...(service.ownKeys ? [id, temporary] : [customCreds, id, temporary]));
                return keepCover(folder, key, fs.readFileSync(temporary));
            } finally { fs.rmSync(temporary, { force: true }); }
        }
    };
}

function createFullCovers({ accountService, folder }) {
    async function rows(profileId) {
        const { data, error } = await accountService.client.from('sync_artifacts').select('id,logical_key,revision,updated_at')
            .eq('profile_id', accountService.resolveCloudIdentity('profiles', profileId)).like('logical_key', `${PREFIX}%`).limit(1000);
        if (error) throw error;
        return (data || []).filter(row => Number(row.revision) > 0 && KEY.test(String(row.logical_key).slice(PREFIX.length)));
    }

    return {
        async list(profileId) { return (await rows(profileId)).map(row => row.logical_key.slice(PREFIX.length)); },

        /** @returns {Promise<boolean>} false when there is no room for covers */
        async upload(profileId, key, data) {
            const logicalKey = PREFIX + coverKey(key), bytes = Buffer.from(data);
            const type = coverType(bytes);
            const status = await accountService.storageStatus();
            if (Number(status.used_bytes) + bytes.length > Number(status.quota_bytes) * STORAGE_SHARE) return false;
            const current = await accountService.findArtifact(profileId, logicalKey);
            if (current && Number(current.revision) > 0) return true; // another PC was faster
            await accountService.sailCloud.uploadBytes({
                profileId: accountService.resolveCloudIdentity('profiles', profileId), libraryId: null, gameId: null, configEntryId: null,
                artifactType: 'theme', logicalKey, expectedRevision: 0, maxVersions: 1, contentType: TYPES[type]
            }, bytes);
            return true;
        },

        async download(profileId, key) {
            const artifact = await accountService.findArtifact(profileId, PREFIX + coverKey(key));
            if (!artifact) return '';
            const { bytes } = await accountService.sailCloud.downloadArtifact(artifact.id);
            return keepCover(folder(), key, bytes);
        },

        /** Removes covers no game uses any more. Only old ones: another PC can be about to sync the game of a new one. */
        async clean(profileId, used, now = Date.now()) {
            const keep = new Set(used.map(coverKey));
            let removed = 0;
            for (const row of await rows(profileId)) {
                const at = Date.parse(row.updated_at);
                if (keep.has(row.logical_key.slice(PREFIX.length)) || !(now - at > OLD_MS)) continue;
                await accountService.sailCloud.deleteArtifact(row.id);
                removed++;
            }
            return removed;
        }
    };
}

module.exports = { MAX_COVER_BYTES, createDriveCovers, createFullCovers };
