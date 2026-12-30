const crypto = require('crypto');
const fs = require('fs-extra');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const WebSocket = require('ws');
const { SailCloudClient, sha256 } = require('./sailCloud');
const { DeviceIdentity } = require('./deviceIdentity');
const { parseVersionTargets } = require('../ui/launcherLogic');

const ALERT_TABLES = { all: 'alerts', specific: 'version_alerts' };
const {
    PORTABLE_SCHEMA,
    admitPortableArtifact,
    canonicalPortableBytes,
    serializePortableArtifact,
    validatePortableArtifact
} = require('../sync/portableArtifactV3');

const LAUNCHER_COPY = 'launcher-config:portable';
const SAIL_SUPABASE_URL = 'https://vglpzpffejwgttlqrums.supabase.co';
const SAIL_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_BaNykIu4jFs-B1hVAd2Y1A_71t1BK2e';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CLOUD_UUID_NAMESPACE = Buffer.from('8b55b75f4acb4f14a856d9ace2b8df53', 'hex');

// Sail's SQL routing columns are UUIDs. Keep legacy launcher IDs in portable
// content and logical keys, while deriving stable UUIDv5 routing metadata.
function cloudUuid(kind, value, scope = '') {
    const clean = String(value || '').trim();
    if (!clean) return null;
    if (UUID_PATTERN.test(clean)) return clean.toLowerCase();
    const hash = crypto.createHash('sha1')
        .update(CLOUD_UUID_NAMESPACE)
        .update(Buffer.from(`${scope}:${kind}:${clean}`, 'utf8'))
        .digest();
    const bytes = Buffer.from(hash.subarray(0, 16));
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Drop expires_at: it's in the server's clock, and a PC with a wrong clock (dual boot) would
// think every session is expired. auth-js falls back to expires_in + the local clock.
async function clockSafeAuthFetch(input, init) {
    const response = await fetch(input, init);
    const url = typeof input === 'string' ? input : String(input && input.url || input || '');
    // Remember why the server refused to renew the sign-in, so a sign-out that follows can say why.
    if (!response.ok && response.status >= 400 && response.status < 500 && /\/auth\/v1\/token\?(.*&)?grant_type=refresh_token/.test(url)) {
        let code = '';
        try {
            const body = await response.clone().json();
            code = String(body && (body.error_code || body.code || body.error) || '');
        } catch (_) { /* The status alone is enough. */ }
        clockSafeAuthFetch.onRefreshRejected(code || `http_${response.status}`);
        return response;
    }
    if (!response.ok || !/\/auth\/v1\/(token|verify)(\?|$)/.test(url)) return response;
    let body;
    try {
        body = await response.clone().json();
    } catch (_) {
        return response;
    }
    if (!body || typeof body !== 'object' || !body.access_token
        || !Number.isFinite(body.expires_in) || body.expires_at === undefined) return response;
    const skewSeconds = Math.round(Date.now() / 1000 - (Number(body.expires_at) - body.expires_in));
    if (Math.abs(skewSeconds) > 60) clockSafeAuthFetch.onSkew(skewSeconds);
    delete body.expires_at;
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    headers.delete('content-encoding');
    return new Response(JSON.stringify(body), {
        status: response.status,
        statusText: response.statusText,
        headers
    });
}
clockSafeAuthFetch.onSkew = () => {};
clockSafeAuthFetch.onRefreshRejected = () => {};

// Shown after the server ends this PC's sign-in without the user signing out here.
const SIGNED_OUT_MESSAGES = Object.freeze({
    elsewhere: 'You were signed out of your Sail account on this PC because the sign-in was ended somewhere else: "Sign out everywhere" was used on another PC, or you signed out on the Sail Hub website. Sign in again to keep syncing.',
    account: 'You were signed out of your Sail account on this PC because the account was deleted or blocked.',
    expired: 'You were signed out of your Sail account on this PC because the sign-in expired and could not be renewed. Sign in again to keep syncing.',
    unknown: 'You were signed out of your Sail account on this PC by Sail Cloud. Sign in again to keep syncing.'
});

function signedOutReason(code) {
    const value = String(code || '');
    if (value === 'refresh_token_not_found' || value === 'session_not_found') return 'elsewhere';
    if (value === 'user_not_found' || value === 'user_banned') return 'account';
    if (value === 'refresh_token_already_used' || value === 'session_expired') return 'expired';
    return 'unknown';
}

function signedOutNoticeFor(code, at = new Date()) {
    const reason = signedOutReason(code);
    return { reason, code: String(code || '').slice(0, 60), at: new Date(at).toISOString(), message: SIGNED_OUT_MESSAGES[reason] };
}

function emptyRemoteIdentityAliases() {
    return {
        accountId: null,
        profiles: new Map(),
        libraries: new Map(),
        presets: new Map()
    };
}

function canonicalControlPlaneArtifact(input) {
    const admitted = admitPortableArtifact(input, { kindHint: 'control-plane' });
    if (admitted.artifact.kind !== 'control-plane') {
        throw new Error('A PortableArtifactV3 control plane is required.');
    }
    return admitted.artifact;
}

function isProfileNotFoundError(error) {
    const marker = String(error && (error.code || error.message) || '')
        .trim()
        .toUpperCase()
        .replace(/[\s-]+/g, '_');
    return marker === 'PROFILE_NOT_FOUND';
}

function identityNameKey(parentId, name) {
    return `${String(parentId || '')}\u0000${String(name || '')}`;
}

// A bulk upsert sends the union of every row's columns and fills the gaps with null, so one row without
// created_at fails the whole batch on the not-null column. Rows with the same columns are sent together.
function rowsByColumns(rows) {
    const groups = new Map();
    for (const row of rows) {
        const key = Object.keys(row).sort().join(',');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
    }
    return [...groups.values()];
}

// Profiles, libraries and presets are written by id, but a name may be used once per owner (per
// account for profiles, per profile for the other two). A row is written with this PC's name only
// when this PC's copy is newer than the cloud's; otherwise the cloud's name stays (another PC renamed
// it since). Rows that take each other's names (a swap) first get a temporary name. A name held by a
// row this PC doesn't write keeps the cloud's name, so one clash never stops the whole sync.
// rows: { id, name, updated_at?, ... }; remote: { id, name, updated_at }; ownerOf(row) -> owner key.
function planIdentityWrites(rows, remote, ownerOf) {
    const remoteById = new Map((remote || []).map(row => [String(row.id).toLowerCase(), row]));
    const planned = rows.map(row => {
        const current = remoteById.get(String(row.id).toLowerCase());
        if (!current || current.name === row.name) return row;
        const cloudTime = Date.parse(current.updated_at || '') || 0;
        const localTime = Date.parse(row.updated_at || '') || 0;
        if (localTime > cloudTime) return row;
        return { ...row, name: current.name, ...(current.updated_at ? { updated_at: current.updated_at } : {}) };
    });
    const writing = new Set(planned.map(row => String(row.id).toLowerCase()));
    const holder = new Map();
    for (const row of remote || []) holder.set(`${ownerOf(row)}\u0000${row.name}`, String(row.id).toLowerCase());
    const staged = [];
    const final = planned.map(row => {
        const id = String(row.id).toLowerCase();
        const current = remoteById.get(id);
        if (current && current.name === row.name) return row;
        const heldBy = holder.get(`${ownerOf(row)}\u0000${row.name}`);
        if (!heldBy || heldBy === id) return row;
        const other = planned.find(item => String(item.id).toLowerCase() === heldBy);
        if (writing.has(heldBy) && other && other.name !== row.name) {
            if (!staged.some(item => String(item.id).toLowerCase() === heldBy)) {
                staged.push({ ...other, name: `${String(other.name).slice(0, 60)} ~${heldBy.slice(0, 8)}` });
            }
            return row;
        }
        // A new row was already matched to the cloud row of the same name by reconcilePortableIdentities.
        return current ? { ...row, name: current.name } : row;
    });
    return { staged, rows: final };
}

function identityTimestamp(row) {
    return Date.parse(row && (row.updatedAt || row.createdAt) || '') || 0;
}

function selectIdentityCandidate(candidates, targetId, sourceId, row) {
    const candidate = { sourceId: String(sourceId), row };
    const current = candidates.get(targetId);
    if (!current
        || identityTimestamp(candidate.row) > identityTimestamp(current.row)
        || identityTimestamp(candidate.row) === identityTimestamp(current.row)
            && candidate.sourceId.toLowerCase() === targetId
            && current.sourceId.toLowerCase() !== targetId) {
        candidates.set(targetId, candidate);
    }
}

function reconcilePortableIdentities(artifact, remoteRows, accountId, previousAliases = null) {
    artifact = canonicalControlPlaneArtifact(artifact);
    const aliases = emptyRemoteIdentityAliases();
    aliases.accountId = accountId;
    const previous = previousAliases && previousAliases.accountId === accountId
        ? previousAliases
        : emptyRemoteIdentityAliases();

    const remoteProfiles = Array.isArray(remoteRows.profiles) ? remoteRows.profiles : [];
    const remoteProfileById = new Map(remoteProfiles.map(row => [String(row.id).toLowerCase(), row]));
    const profileTargetByName = new Map(remoteProfiles.map(row => [String(row.name), String(row.id).toLowerCase()]));
    const profileCandidates = new Map();
    for (const row of artifact.profiles) {
        const proposedId = cloudUuid('profile', row.id, accountId);
        const knownId = previous.profiles.get(row.id);
        const targetId = knownId && remoteProfileById.has(knownId)
            ? knownId
            : remoteProfileById.has(proposedId) ? proposedId : profileTargetByName.get(row.name) || proposedId;
        if (!profileTargetByName.has(row.name)) profileTargetByName.set(row.name, targetId);
        aliases.profiles.set(row.id, targetId);
        aliases.profiles.set(targetId, targetId);
        selectIdentityCandidate(profileCandidates, targetId, row.id, { ...row, id: targetId });
    }

    const remoteLibraries = Array.isArray(remoteRows.libraries) ? remoteRows.libraries : [];
    const remoteLibraryById = new Map(remoteLibraries.map(row => [String(row.id).toLowerCase(), row]));
    const libraryTargetByName = new Map(remoteLibraries.map(row => [
        identityNameKey(String(row.profile_id).toLowerCase(), row.name),
        String(row.id).toLowerCase()
    ]));
    const libraryCandidates = new Map();
    for (const row of artifact.libraries) {
        const profileId = aliases.profiles.get(row.profileId);
        const proposedId = cloudUuid('library', row.id, accountId);
        const exact = remoteLibraryById.get(proposedId);
        const knownId = previous.libraries.get(row.id);
        const known = knownId && remoteLibraryById.get(knownId);
        const nameKey = identityNameKey(profileId, row.name);
        const targetId = known && String(known.profile_id).toLowerCase() === profileId
            ? knownId
            : exact && String(exact.profile_id).toLowerCase() === profileId
            ? proposedId
            : libraryTargetByName.get(nameKey) || proposedId;
        if (!libraryTargetByName.has(nameKey)) libraryTargetByName.set(nameKey, targetId);
        aliases.libraries.set(row.id, targetId);
        aliases.libraries.set(targetId, targetId);
        selectIdentityCandidate(libraryCandidates, targetId, row.id, {
            ...row,
            id: targetId,
            profileId
        });
    }

    const remotePresets = Array.isArray(remoteRows.presets) ? remoteRows.presets : [];
    const remotePresetById = new Map(remotePresets.map(row => [String(row.id).toLowerCase(), row]));
    const presetTargetByName = new Map(remotePresets.map(row => [
        identityNameKey(String(row.profile_id).toLowerCase(), row.name),
        String(row.id).toLowerCase()
    ]));
    const presetCandidates = new Map();
    for (const row of artifact.presets) {
        const profileId = aliases.profiles.get(row.profileId);
        const proposedId = cloudUuid('preset', row.id, accountId);
        const exact = remotePresetById.get(proposedId);
        const knownId = previous.presets.get(row.id);
        const known = knownId && remotePresetById.get(knownId);
        const nameKey = identityNameKey(profileId, row.name);
        const targetId = known && String(known.profile_id).toLowerCase() === profileId
            ? knownId
            : exact && String(exact.profile_id).toLowerCase() === profileId
            ? proposedId
            : presetTargetByName.get(nameKey) || proposedId;
        if (!presetTargetByName.has(nameKey)) presetTargetByName.set(nameKey, targetId);
        aliases.presets.set(row.id, targetId);
        aliases.presets.set(targetId, targetId);
        selectIdentityCandidate(presetCandidates, targetId, row.id, {
            ...row,
            id: targetId,
            profileId
        });
    }

    return {
        artifact: validatePortableArtifact({
            ...artifact,
            profiles: [...profileCandidates.values()].map(candidate => candidate.row),
            libraries: [...libraryCandidates.values()].map(candidate => candidate.row),
            presets: [...presetCandidates.values()].map(candidate => candidate.row)
        }),
        aliases
    };
}

function emptyPortableControlPlane() {
    return {
        schema: PORTABLE_SCHEMA,
        kind: 'control-plane',
        exportedAt: new Date().toISOString(),
        profiles: [], libraries: [], presets: []
    };
}

function portablePresentation(artifact, extras = {}) {
    const canonical = canonicalControlPlaneArtifact(artifact);
    return {
        artifact: canonical,
        profiles: canonical.profiles.map(profile => ({
            id: profile.id,
            name: profile.name,
            conflict_mode: profile.conflictMode,
            created_at: profile.createdAt || null,
            updated_at: profile.updatedAt || null
        })),
        libraries: canonical.libraries.map(library => ({
            id: library.id,
            profile_id: library.profileId,
            name: library.name,
            catalog: { games: library.games, sections: library.sections },
            created_at: library.createdAt || null,
            updated_at: library.updatedAt || null
        })),
        presets: canonical.presets.map(preset => ({
            id: preset.id,
            profile_id: preset.profileId,
            name: preset.name,
            settings: preset.settings,
            created_at: preset.createdAt || null,
            updated_at: preset.updatedAt || null
        })),
        ...extras
    };
}

function componentArtifact(artifact, type, id) {
    const profileId = type === 'library'
        ? artifact.libraries.find(item => item.id === id)?.profileId
        : artifact.presets.find(item => item.id === id)?.profileId;
    const profile = artifact.profiles.find(item => item.id === profileId);
    if (!profile) throw new Error(`Portable ${type} references an unknown profile.`);
    return validatePortableArtifact({
        schema: PORTABLE_SCHEMA,
        kind: 'control-plane',
        exportedAt: artifact.exportedAt,
        profiles: [profile],
        libraries: type === 'library' ? artifact.libraries.filter(item => item.id === id) : [],
        presets: type === 'preset' ? artifact.presets.filter(item => item.id === id) : []
    });
}

async function functionErrorMessage(error, fallback) {
    const response = error && error.context;
    if (response && typeof response.clone === 'function') {
        try {
            const payload = await response.clone().json();
            const message = payload && (payload.error || payload.message);
            if (typeof message === 'string' && message.trim()) return message.trim();
        } catch (_) {}
    }
    return error && typeof error.message === 'string' && error.message.trim()
        ? error.message
        : fallback;
}

class SafeStorageAdapter {
    constructor(filePath, safeStorage) {
        this.filePath = filePath;
        this.safeStorage = safeStorage;
        this.cache = null;
    }

    load() {
        if (this.cache) return this.cache;
        // Don't cache an empty result while secure storage isn't ready yet (happens at startup),
        // or an existing session stays hidden until restart.
        if (!this.isEncryptionAvailable()) return {};
        // A refresh-token rotation can be interrupted while the session is
        // being written. Prefer a complete pending replacement, then the
        // primary file, and finally the previous committed file.
        for (const filePath of [
            `${this.filePath}.tmp`,
            this.filePath,
            `${this.filePath}.bak`
        ]) {
            const loaded = this.readEncryptedFile(filePath);
            if (loaded) {
                this.cache = loaded;
                return this.cache;
            }
        }
        this.cache = {};
        return this.cache;
    }

    readEncryptedFile(filePath) {
        if (!fs.existsSync(filePath)) return null;
        try {
            const payload = fs.readJsonSync(filePath);
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
            const loaded = {};
            for (const [key, encoded] of Object.entries(payload)) {
                const encrypted = Buffer.from(String(encoded), 'base64');
                loaded[key] = this.safeStorage.decryptString(encrypted);
            }
            return loaded;
        } catch (_) {
            return null;
        }
    }

    persist() {
        if (!this.isEncryptionAvailable()) return;
        fs.ensureDirSync(path.dirname(this.filePath));
        const output = {};
        for (const [key, value] of Object.entries(this.cache || {})) {
            const encrypted = this.safeStorage.encryptString(String(value));
            output[key] = encrypted.toString('base64');
        }
        const temporaryPath = `${this.filePath}.tmp`;
        const backupPath = `${this.filePath}.bak`;
        let descriptor;
        try {
            descriptor = fs.openSync(temporaryPath, 'w');
            fs.writeFileSync(descriptor, JSON.stringify(output, null, 2), 'utf8');
            fs.fsyncSync(descriptor);
        } finally {
            if (descriptor !== undefined) fs.closeSync(descriptor);
        }

        // Keep the old complete file available until the replacement has
        // itself been fully written and renamed. If the process stops between
        // these renames, load() can recover either complete snapshot.
        if (fs.existsSync(this.filePath)) {
            if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
            fs.renameSync(this.filePath, backupPath);
        }
        fs.renameSync(temporaryPath, this.filePath);
        try { fs.unlinkSync(backupPath); } catch (_) {}
    }

    isEncryptionAvailable() {
        try {
            return !!this.safeStorage.isEncryptionAvailable();
        } catch (_) {
            return false;
        }
    }

    async waitForEncryption(timeoutMs = 2500) {
        const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
        do {
            if (this.isEncryptionAvailable()) return true;
            if (Date.now() >= deadline) return false;
            await new Promise(resolve => setTimeout(resolve, 50));
        } while (Date.now() < deadline);
        return this.isEncryptionAvailable();
    }

    async getItem(key) {
        return this.load()[key] || null;
    }

    async setItem(key, value) {
        const cache = this.load();
        cache[key] = String(value);
        this.cache = cache;
        this.persist();
    }

    async removeItem(key) {
        const cache = this.load();
        delete cache[key];
        this.cache = cache;
        this.persist();
    }
}

// PostgREST's answer when a table isn't there yet (a server without the 6.1.0 migration).
function isMissingRelation(error) {
    const code = String(error && error.code || '');
    const message = String(error && error.message || '');
    return code === '42P01' || code === 'PGRST205' || /does not exist|could not find the table/i.test(message);
}

class AccountService {
    constructor({ app, safeStorage }) {
        this.storage = new SafeStorageAdapter(
            path.join(app.getPath('userData'), 'sail_account_session.json'),
            safeStorage
        );
        this.artifactCachePath = path.join(app.getPath('userData'), 'sail_cloud_artifact_cache');
        this.client = createClient(SAIL_SUPABASE_URL, SAIL_SUPABASE_PUBLISHABLE_KEY, {
            realtime: {
                transport: WebSocket
            },
            global: {
                fetch: clockSafeAuthFetch
            },
            auth: {
                persistSession: true,
                autoRefreshToken: true,
                detectSessionInUrl: false,
                storage: this.storage,
                flowType: 'pkce'
            }
        });
        this.passwordChallenge = null;
        // A short local record of sign-in events (names only, never tokens) so an unexpected sign-out can be traced.
        this.diagnosticsPath = path.join(app.getPath('userData'), 'auth-diagnostics.log');
        this.signedOutNoticePath = path.join(app.getPath('userData'), 'sail_signed_out_notice.json');
        this.signedOutNotice = this.readSignedOutNotice();
        this.signOutRequested = false;
        this.lastRefreshRejection = null;
        this.client.auth.onAuthStateChange(event => {
            this.recordAuth(`auth event: ${event}`);
            if (event === 'SIGNED_OUT') this.noteSignedOut();
            else if (event === 'SIGNED_IN') this.dismissSignedOutNotice();
        });
        clockSafeAuthFetch.onSkew = seconds => this.recordAuth(`device clock differs from the auth server by ${seconds}s`);
        clockSafeAuthFetch.onRefreshRejected = code => {
            this.lastRefreshRejection = { code, at: Date.now() };
            this.recordAuth(`sign-in renewal refused: ${code}`);
        };
        this.device = new DeviceIdentity({ directory: app.getPath('userData'), appVersion: typeof app.getVersion === 'function' ? app.getVersion() : '' });
        this.sailCloud = new SailCloudClient({
            getAccessToken: () => this.accessToken(),
            getDevice: () => this.device.describe()
        });
        this.deviceTouchedFor = null;
        this.remoteControlPlaneInFlight = new Map();
        this.artifactBytesCache = new Map();
        this.remoteIdentityAliases = emptyRemoteIdentityAliases();
        this.remoteIdentityInFlight = new Map();
        this.lookedUpIdentities = null;
        this.identitiesPath = path.join(app.getPath('userData'), 'cloud-identities.json');
    }

    recordAuth(message) {
        try {
            const line = `${new Date().toISOString()} ${String(message).replace(/[A-Za-z0-9_-]{40,}/g, '[removed]').slice(0, 300)}\n`;
            fs.appendFileSync(this.diagnosticsPath, line);
            if (fs.statSync(this.diagnosticsPath).size > 65536) fs.writeFileSync(this.diagnosticsPath, fs.readFileSync(this.diagnosticsPath, 'utf8').slice(-32768));
        } catch (_) { /* Diagnostics are best effort. */ }
    }

    resetCloudRequestState() {
        this.deviceTouchedFor = null;
        this.remoteControlPlaneInFlight = new Map();
        this.artifactBytesCache = new Map();
        this.remoteIdentityAliases = emptyRemoteIdentityAliases();
        this.remoteIdentityInFlight = new Map();
        this.lookedUpIdentities = null;
    }

    // Which cloud profile, library and preset each one on this PC belongs to. Kept between starts, so renaming
    // one on another PC does not make a second one in the cloud.
    knownIdentities(accountId) {
        if (this.remoteIdentityAliases && this.remoteIdentityAliases.accountId === accountId) return this.remoteIdentityAliases;
        try {
            const saved = JSON.parse(fs.readFileSync(this.identitiesPath, 'utf8'));
            if (saved.accountId !== accountId) return null;
            const pairs = value => new Map((Array.isArray(value) ? value : []).filter(pair => Array.isArray(pair) && pair.length === 2
                && pair.every(part => typeof part === 'string')));
            return { ...emptyRemoteIdentityAliases(), accountId, profiles: pairs(saved.profiles), libraries: pairs(saved.libraries), presets: pairs(saved.presets) };
        } catch (_) { return null; }
    }

    rememberIdentities(aliases) {
        const text = JSON.stringify({ accountId: aliases.accountId, profiles: [...aliases.profiles], libraries: [...aliases.libraries], presets: [...aliases.presets] });
        if (!this.identitiesPath || this.savedIdentities === text) return;
        try {
            fs.writeFileSync(this.identitiesPath + '.tmp', text, { mode: 0o600 });
            fs.renameSync(this.identitiesPath + '.tmp', this.identitiesPath);
            this.savedIdentities = text;
        } catch (error) { console.warn('Cloud profile matches were not saved:', error.code || error.message); }
    }

    async matchRemoteIdentities(account, artifact) {
        const [profilesResult, librariesResult, presetsResult] = await Promise.all([
            this.client.from('launcher_profiles').select('id,name,updated_at'),
            this.client.from('launcher_libraries').select('id,profile_id,name,updated_at'),
            this.client.from('launcher_presets').select('id,profile_id,name,updated_at')
        ]);
        for (const result of [profilesResult, librariesResult, presetsResult]) {
            if (result.error) throw result.error;
        }
        const reconciled = reconcilePortableIdentities(artifact, {
            profiles: profilesResult.data,
            libraries: librariesResult.data,
            presets: presetsResult.data
        }, account.user.id, this.knownIdentities(account.user.id));
        return { reconciled, profilesResult, librariesResult, presetsResult };
    }

    // Only reads. A PC whose profile was made here has other ids than the cloud; without this it asks for its
    // own ids and believes that the cloud has no copy.
    async lookUpIdentities(controlPlane, profileId, libraryId) {
        if (!controlPlane) return;
        const account = await this.state();
        if (!account.signedIn || this.remoteIdentityReady(account.user.id, profileId, libraryId)) return;
        const known = this.lookedUpIdentities;
        if (known && known.accountId === account.user.id && known.scope === `${profileId}|${libraryId}`) return;
        const { reconciled, profilesResult } = await this.matchRemoteIdentities(account, this.controlPlaneArtifact(controlPlane));
        const found = (profilesResult.data || []).some(row => String(row.id).toLowerCase() === reconciled.aliases.profiles.get(String(profileId)));
        // Without a cloud profile yet it is asked again next time: another PC may make one meanwhile.
        this.lookedUpIdentities = { ...reconciled.aliases, scope: found ? `${profileId}|${libraryId}` : '' };
    }

    readSignedOutNotice() {
        try {
            const notice = JSON.parse(fs.readFileSync(this.signedOutNoticePath, 'utf8'));
            if (!notice || !SIGNED_OUT_MESSAGES[notice.reason] || !Date.parse(notice.at)) return null;
            return { reason: notice.reason, code: String(notice.code || '').slice(0, 60), at: notice.at, message: SIGNED_OUT_MESSAGES[notice.reason] };
        } catch (_) { return null; }
    }

    // A sign-out this PC didn't ask for (Sign Out, Sign out everywhere and Delete account set
    // signOutRequested first). The reason comes from the refused renewal just before it.
    noteSignedOut() {
        if (this.signOutRequested) {
            this.signOutRequested = false;
            return;
        }
        const rejection = this.lastRefreshRejection && Date.now() - this.lastRefreshRejection.at < 60000
            ? this.lastRefreshRejection.code
            : '';
        this.signedOutNotice = signedOutNoticeFor(rejection);
        this.lastRefreshRejection = null;
        this.recordAuth(`signed out without a sign-out on this PC (${this.signedOutNotice.reason}${rejection ? `: ${rejection}` : ''})`);
        try { fs.writeFileSync(this.signedOutNoticePath, JSON.stringify(this.signedOutNotice)); } catch (_) { /* Best effort. */ }
        this.resetCloudRequestState();
        try { if (typeof this.onSignedOutNotice === 'function') this.onSignedOutNotice(this.signedOutNotice); } catch (_) { /* Best effort. */ }
    }

    dismissSignedOutNotice() {
        this.signedOutNotice = null;
        try { fs.removeSync(this.signedOutNoticePath); } catch (_) { /* Best effort. */ }
        return { dismissed: true };
    }

    async accessToken() {
        const session = await this.session();
        return session && session.access_token || null;
    }

    async session() {
        let session;
        let retryAfterStorageReady = false;
        try {
            const result = await this.client.auth.getSession();
            session = result && result.data && result.data.session;
        } catch (error) {
            this.recordAuth(`getSession failed: ${error && error.name}: ${error && error.message}`);
            if (!this.storage || !await this.storage.waitForEncryption()) throw error;
            retryAfterStorageReady = true;
        }
        if (!retryAfterStorageReady && (session || !this.storage || this.storage.isEncryptionAvailable())) return session || null;
        if (!await this.storage.waitForEncryption()) return null;
        const result = await this.client.auth.getSession();
        return result && result.data && result.data.session || null;
    }

    // The Sail Hub tab only ever gets the access token. When it also had the refresh token, the website and the
    // launcher both refreshed the same token, Supabase saw a revoked token reused and signed the launcher out.
    // The launcher refreshes early instead, so the copy it hands over always has at least minimumSeconds left.
    async sessionForWebsite(minimumSeconds = 300) {
        const session = await this.session();
        if (!session || typeof session.access_token !== 'string') return null;
        const secondsLeft = Number(session.expires_at) - Date.now() / 1000;
        if (secondsLeft >= minimumSeconds) return session;
        const { data, error } = await this.client.auth.refreshSession();
        if (!error && data && data.session) return data.session;
        this.recordAuth(`Sail Hub tab: refresh before hand-off failed: ${error && error.name}`);
        return secondsLeft > 60 ? session : null;
    }

    async state() {
        const session = await this.session();
        if (!session || !session.user) {
            this.recordAuth(`state: signed out (secure storage available: ${this.storage ? this.storage.isEncryptionAvailable() : 'n/a'})`);
            return { signedIn: false, user: null, profile: null, signedOutNotice: this.signedOutNotice || null };
        }
        const { data: profile } = await this.client
            .from('profiles')
            .select('id,username,avatar_url,created_at')
            .eq('id', session.user.id)
            .maybeSingle();
        // The first time this run sees the account signed in, it lists this PC on the account (in the
        // background; the devices list is optional and never holds up sign-in).
        if (this.deviceTouchedFor !== session.user.id && !this.deviceTouchInFlight) {
            this.deviceTouchInFlight = this.touchDevice({ userId: session.user.id }).finally(() => { this.deviceTouchInFlight = null; });
        }
        return {
            signedIn: true,
            user: { id: session.user.id, email: session.user.email || '' },
            profile: profile || {
                id: session.user.id,
                username: session.user.user_metadata && session.user.user_metadata.username || session.user.email || 'Sail User',
                avatar_url: null
            }
        };
    }

    async signIn(identifier, password) {
        const value = String(identifier || '').trim();
        if (!value || !password) throw new Error('Email or username and password are required.');
        if (this.storage && !this.storage.isEncryptionAvailable()) await this.storage.waitForEncryption();
        let data;
        let error;
        if (value.includes('@')) {
            ({ data, error } = await this.client.auth.signInWithPassword({ email: value, password }));
        } else {
            let result;
            try {
                result = await this.client.functions.invoke('account-login', {
                    body: { identifier: value, password }
                });
            } catch (invokeError) {
                throw new Error(await functionErrorMessage(
                    invokeError,
                    'Unable to sign in right now.'
                ));
            }
            if (result.error) {
                throw new Error(await functionErrorMessage(
                    result.error,
                    'Unable to sign in right now.'
                ));
            }
            if (!result.data || !result.data.session) throw new Error('Invalid email, username, or password.');
            ({ data, error } = await this.client.auth.setSession({
                access_token: result.data.session.access_token,
                refresh_token: result.data.session.refresh_token
            }));
        }
        if (error) throw error;
        this.resetCloudRequestState();
        return this.state();
    }

    async signUp(email, username, password) {
        const cleanUsername = String(username || '').trim();
        if (!cleanUsername || cleanUsername.length < 3) throw new Error('Username must be at least 3 characters.');
        if (String(password || '').length < 8) throw new Error('Password must be at least 8 characters.');
        const { error } = await this.client.auth.signUp({
            email: String(email || '').trim(),
            password,
            options: { data: { username: cleanUsername } }
        });
        if (error) throw error;
        return { success: true, message: 'Check your email to verify the new Sail account.' };
    }

    async resetPassword(email) {
        const { error } = await this.client.auth.resetPasswordForEmail(String(email || '').trim(), {
            redirectTo: 'https://sail-launcher.sailhub.fyi/auth'
        });
        if (error) throw error;
        return { success: true };
    }

    async requestPasswordChangeVerification() {
        const account = await this.state();
        if (!account.signedIn) throw new Error('Sign in before changing your password.');
        this.passwordChallenge = null;
        const { error } = await this.client.auth.signInWithOtp({
            email: account.user.email,
            options: { shouldCreateUser: false }
        });
        if (error) throw error;
        this.passwordChallenge = {
            userId: account.user.id,
            email: account.user.email,
            requestedAt: Date.now(),
            attempts: 0
        };
        return { success: true, message: 'An 8-digit verification code was sent to your account email.' };
    }

    // Sensitive account changes (username, deletion) need the same emailed 8-digit code as a password change.
    async requestAccountVerification() {
        const result = await this.requestPasswordChangeVerification();
        return { ...result, message: 'An 8-digit verification code was sent to your account email.' };
    }

    async changePassword(password, nonce) {
        const nextPassword = String(password || '');
        if (nextPassword.length < 8) throw new Error('The new password must be at least 8 characters.');
        await this.consumeVerificationCode(nonce);
        const { error } = await this.client.auth.updateUser({ password: nextPassword });
        if (error) throw error;
        return { success: true };
    }

    // Checks the emailed code once. Afterwards the session counts as freshly verified, which the
    // account edge functions require.
    async consumeVerificationCode(nonce) {
        const verificationCode = String(nonce || '').trim();
        if (!/^\d{8}$/.test(verificationCode)) throw new Error('Enter all 8 digits from the code in your email.');
        const challenge = this.passwordChallenge;
        if (!challenge) throw new Error('Email a verification code first, then enter it here.');
        if (Date.now() - challenge.requestedAt > 10 * 60 * 1000) {
            this.passwordChallenge = null;
            throw new Error('That verification code expired. Email a new code and try again.');
        }
        if (challenge.attempts >= 5) {
            this.passwordChallenge = null;
            throw new Error('Too many incorrect attempts. Email a new verification code.');
        }

        challenge.attempts += 1;
        const { data: verified, error: verificationError } = await this.client.auth.verifyOtp({
            email: challenge.email,
            token: verificationCode,
            type: 'email'
        });
        if (verificationError) throw new Error('That verification code is incorrect or expired.');
        if (!verified || !verified.user || verified.user.id !== challenge.userId) {
            this.passwordChallenge = null;
            throw new Error('The verification code did not match this Sail account.');
        }

        // Consume the challenge before the change so a successful OTP cannot be replayed.
        this.passwordChallenge = null;
        return verified.user;
    }

    async invokeAccountFunction(name, body, fallback) {
        let result;
        try { result = await this.client.functions.invoke(name, { body }); }
        catch (error) { throw new Error(await functionErrorMessage(error, fallback)); }
        if (result.error) throw new Error(await functionErrorMessage(result.error, fallback));
        return result.data || {};
    }

    async changeUsername(username, nonce) {
        const clean = String(username || '').trim();
        if (!/^[A-Za-z0-9_.-]{3,32}$/.test(clean)) {
            throw new Error('Username must be 3-32 characters using letters, numbers, dots, dashes, or underscores.');
        }
        const account = await this.state();
        if (!account.signedIn) throw new Error('Sign in before changing your username.');
        await this.consumeVerificationCode(nonce);
        await this.invokeAccountFunction('account-update-username', { username: clean }, 'Unable to change the username right now.');
        return this.state();
    }

    // The PCs signed in to this account, newest first, with this one marked. `available: false` means the
    // server doesn't have the devices list yet (6.1.0 migration not applied), so the UI can say so.
    async listDevices() {
        const account = await this.state();
        if (!account.signedIn) throw new Error('Sign in to see your devices.');
        const self = this.device.describe();
        await this.touchDevice({ force: true, userId: account.user.id });
        const { data, error } = await this.client.from('sail_devices')
            .select('device_key,name,platform,app_version,created_at,last_seen_at')
            .order('last_seen_at', { ascending: false });
        if (error) {
            if (isMissingRelation(error)) return { available: false, current: self, devices: [] };
            throw error;
        }
        return {
            available: true,
            current: self,
            devices: (data || []).map(row => ({ ...row, current: row.device_key === self.key }))
        };
    }

    // Tells the server this PC is signed in (name, platform, Sail version). Once per account per run
    // unless forced; never fails the caller.
    async touchDevice({ force = false, userId = null } = {}) {
        try {
            if (!userId) {
                const account = await this.state();
                if (!account.signedIn || !account.user) return false;
                userId = account.user.id;
            }
            if (!force && this.deviceTouchedFor === userId) return true;
            const self = this.device.describe();
            const { error } = await this.client.rpc('sail_touch_device', {
                p_device_key: self.key, p_name: self.name, p_platform: self.platform, p_app_version: self.appVersion
            });
            if (error) return false;
            this.deviceTouchedFor = userId;
            return true;
        } catch (_) { return false; }
    }

    async renameDevice(name) {
        const described = this.device.rename(name);
        const account = await this.state();
        if (account.signedIn) await this.touchDevice({ force: true, userId: account.user.id });
        return described;
    }

    // Removes a PC from the list. It doesn't sign that PC out (Sign out everywhere does); if it is still
    // signed in it shows up again the next time it starts.
    async forgetDevice(deviceKey) {
        const key = String(deviceKey || '');
        if (!/^[a-f0-9]{32}$/.test(key)) throw new Error('That device was not found.');
        if (key === this.device.describe().key) throw new Error('This PC can\'t be removed while you are signed in on it. Sign out instead.');
        const account = await this.state();
        if (!account.signedIn) throw new Error('Sign in to manage your devices.');
        const { error } = await this.client.from('sail_devices').delete().eq('device_key', key);
        if (error) throw error;
        return this.listDevices();
    }

    // Revokes every session of this account (all PCs and the website), then this one.
    async signOutEverywhere() {
        const account = await this.state();
        if (!account.signedIn) return { signedIn: false, user: null, profile: null };
        this.recordAuth('sign out everywhere requested by the launcher');
        const { error } = await this.requestedSignOut('global');
        if (error) throw error;
        this.passwordChallenge = null;
        this.resetCloudRequestState();
        return { signedIn: false, user: null, profile: null };
    }

    // Deletes the account and its Sail Cloud data on the server. Local libraries on this PC stay.
    async deleteAccount(nonce, confirmation) {
        if (String(confirmation || '') !== 'DELETE') throw new Error('Type DELETE to confirm account deletion.');
        const account = await this.state();
        if (!account.signedIn) throw new Error('Sign in before deleting your account.');
        await this.consumeVerificationCode(nonce);
        await this.invokeAccountFunction('account-delete', { confirm: 'DELETE' }, 'Unable to delete the account right now.');
        this.recordAuth('account deleted from the launcher');
        try { await this.requestedSignOut('local'); } catch (_) {}
        this.resetCloudRequestState();
        return { signedIn: false, user: null, profile: null, deleted: true };
    }

    // Everything Sail Cloud keeps for this account, newest version of each item, written into
    // `directory` (account.json plus one file per cloud item).
    async exportAccountData(directory) {
        const account = await this.state();
        if (!account.signedIn) throw new Error('Sign in before exporting your account data.');
        const files = await this.listCloudFiles();
        const written = [];
        const safe = value => String(value || '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120) || 'item';
        for (const file of files) {
            const { metadata, bytes } = await this.sailCloud.downloadArtifact(file.id);
            const type = String(metadata && metadata.content_type || '');
            const extension = /zip/.test(type) ? '.zip' : /json/.test(type) ? '.json' : '.bin';
            const relative = path.join('sail-cloud', safe(file.artifact_type), `${safe(file.logical_key)}-v${file.revision}${extension}`);
            fs.mkdirSync(path.join(directory, path.dirname(relative)), { recursive: true });
            fs.writeFileSync(path.join(directory, relative), Buffer.from(bytes));
            written.push({ ...file, file: relative.split(path.sep).join('/') });
        }
        fs.writeFileSync(path.join(directory, 'account.json'), JSON.stringify({
            exportedAt: new Date().toISOString(),
            account: { id: account.user.id, email: account.user.email, username: account.profile && account.profile.username || '',
                createdAt: account.profile && account.profile.created_at || null, avatarUrl: account.profile && account.profile.avatar_url || null },
            sailCloud: written
        }, null, 2) + '\n');
        return { files: written.length };
    }

    // auth-js announces SIGNED_OUT before signOut() returns, so the flag covers exactly this call.
    async requestedSignOut(scope) {
        this.signOutRequested = true;
        this.dismissSignedOutNotice();
        try {
            return await this.client.auth.signOut({ scope });
        } finally {
            this.signOutRequested = false;
        }
    }

    async signOut() {
        this.recordAuth('sign out requested by the launcher');
        this.passwordChallenge = null;
        await this.requestedSignOut('local');
        this.resetCloudRequestState();
        return { signedIn: false, user: null, profile: null };
    }

    async alertAdminState() {
        const { data, error } = await this.client.auth.getUser();
        if (error || !data || !data.user) {
            return { signedIn: false, authorized: false, email: '' };
        }
        const user = data.user;
        return {
            signedIn: true,
            authorized: !!(user.app_metadata && user.app_metadata.alert_admin === true),
            email: user.email || ''
        };
    }

    async publishAlert(payload = {}) {
        const admin = await this.alertAdminState();
        if (!admin.signedIn) throw new Error('Sign in to your Sail Hub account before using Alerts Manager.');
        if (!admin.authorized) throw new Error('This Sail Hub account is not authorized to publish launcher alerts.');

        const audience = payload.audience === 'specific' ? 'specific' : 'all';
        const row = this.alertRow(payload, audience);
        const { error } = await this.client.from(ALERT_TABLES[audience]).insert(row);
        if (error) throw error;
        return { published: true, audience, email: admin.email };
    }

    alertRow(payload, audience) {
        const row = {
            message: String(payload.message || '').trim(),
            type: ['info', 'warning', 'critical'].includes(payload.type) ? payload.type : 'info',
            active: payload.active !== false,
            action_text: payload.actionText ? String(payload.actionText).trim() : null,
            action_url: payload.actionUrl ? String(payload.actionUrl).trim() : null
        };
        if (!row.message) throw new Error('Enter an alert message.');
        if (audience === 'specific') {
            row.target_versions = Array.isArray(payload.targetVersions)
                ? payload.targetVersions.map(version => String(version))
                : [];
            if (!row.target_versions.length) throw new Error('Add at least one target version.');
        }
        return row;
    }

    // Which alert is meant: global alerts have a number as id, version alerts a UUID.
    alertTarget(payload = {}) {
        const audience = payload.audience === 'specific' ? 'specific' : 'all';
        const id = String(payload.id || '');
        if (!(audience === 'specific' ? /^[0-9a-f-]{36}$/i : /^[1-9]\d{0,18}$/).test(id)) throw new Error('Unknown alert.');
        return { audience, id, table: ALERT_TABLES[audience] };
    }

    async listAlerts() {
        await this.requireAlertAdmin();
        const columns = 'id,created_at,message,type,action_text,action_url,active';
        const [all, specific] = await Promise.all([
            this.client.from('alerts').select(columns).order('created_at', { ascending: false }).limit(100),
            this.client.from('version_alerts').select(`${columns},target_versions`).order('created_at', { ascending: false }).limit(100)
        ]);
        if (all.error || specific.error) throw all.error || specific.error;
        return [...(all.data || []).map(row => ({ ...row, audience: 'all' })), ...(specific.data || []).map(row => ({ ...row, audience: 'specific' }))]
            .map(row => ({ ...row, id: String(row.id) }))
            .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    }

    async updateAlert(payload = {}) {
        await this.requireAlertAdmin();
        const { audience, id, table } = this.alertTarget(payload);
        return this.changeAlert(this.client.from(table).update(this.alertRow(payload, audience)).eq('id', id));
    }

    async setAlertActive(payload = {}) {
        await this.requireAlertAdmin();
        const { id, table } = this.alertTarget(payload);
        return this.changeAlert(this.client.from(table).update({ active: payload.active === true }).eq('id', id));
    }

    async deleteAlert(payload = {}) {
        await this.requireAlertAdmin();
        const { id, table } = this.alertTarget(payload);
        return this.changeAlert(this.client.from(table).delete().eq('id', id));
    }

    // The database answers without an error when its rules let nothing change, so the changed row is asked for.
    async changeAlert(request) {
        const { data, error } = await request.select('id');
        if (error) throw error;
        if (!Array.isArray(data) || data.length !== 1) throw new Error('Nothing was changed. It may be gone already, press Refresh.');
        return { id: String(data[0].id) };
    }

    async requireAlertAdmin() {
        const admin = await this.alertAdminState();
        if (!admin.signedIn) throw new Error('Sign in to your Sail Hub account before using Dev Controls.');
        if (!admin.authorized) throw new Error('This Sail Hub account is not authorized to publish launcher updates.');
        return admin;
    }

    // Rollbacks and re-updates (Dev Controls > Updates). The row is checked again by the database.
    async publishUpdateDirective(payload = {}) {
        await this.requireAlertAdmin();
        const kind = payload.kind === 'reupdate' ? 'reupdate' : payload.kind === 'rollback' ? 'rollback' : null;
        if (!kind) throw new Error('Choose rollback or re-update.');
        const parsed = parseVersionTargets(Array.isArray(payload.fromVersions) ? payload.fromVersions : []);
        if (parsed.invalid.length || parsed.unsupported.length || parsed.duplicates.length) {
            throw new Error(`Check the version tags: ${[...parsed.invalid, ...parsed.unsupported, ...parsed.duplicates].join(', ')}`);
        }
        if (!parsed.versions.length) throw new Error('Add at least one version.');
        const row = {
            kind,
            from_versions: parsed.versions,
            target_version: null,
            notes: String(payload.notes || '').slice(0, 131072)
        };
        if (kind === 'rollback') {
            const target = parseVersionTargets([payload.targetVersion || '']);
            if (target.versions.length !== 1) throw new Error('Enter the version to roll back to.');
            if (parsed.versions.includes(target.versions[0])) throw new Error('A version cannot roll back to itself.');
            row.target_version = target.versions[0];
        }
        const { data, error } = await this.client.from('launcher_update_directives').insert(row).select('id').single();
        if (error) throw error;
        return { published: true, id: data && data.id };
    }

    async listUpdateDirectives() {
        await this.requireAlertAdmin();
        const { data, error } = await this.client.from('launcher_update_directives')
            .select('id,created_at,kind,from_versions,target_version,notes,active')
            .order('created_at', { ascending: false })
            .limit(50);
        if (error) throw error;
        return Array.isArray(data) ? data : [];
    }

    async setUpdateDirectiveActive(payload = {}) {
        await this.requireAlertAdmin();
        const id = String(payload.id || '');
        if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Unknown rollback or re-update.');
        const { error } = await this.client.from('launcher_update_directives').update({ active: payload.active === true }).eq('id', id);
        if (error) throw error;
        return { id, active: payload.active === true };
    }

    async deleteUpdateDirective(payload = {}) {
        await this.requireAlertAdmin();
        const id = String(payload.id || '');
        if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Unknown rollback or re-update.');
        return this.changeAlert(this.client.from('launcher_update_directives').delete().eq('id', id).eq('active', false));
    }

    async listRemoteControlPlane(options = {}) {
        const account = await this.state();
        if (!account.signedIn) return portablePresentation(emptyPortableControlPlane(), { connections: [], policies: [], storage: null });
        if (!this.remoteControlPlaneInFlight) this.remoteControlPlaneInFlight = new Map();
        const accountId = account.user.id;
        const includeStorage = options.includeStorage !== false;
        const requestKey = `${accountId}:${includeStorage ? 'with-storage' : 'metadata-only'}`;
        if (this.remoteControlPlaneInFlight.has(requestKey)) {
            return this.remoteControlPlaneInFlight.get(requestKey);
        }
        const operation = this.loadRemoteControlPlane(account, { includeStorage });
        this.remoteControlPlaneInFlight.set(requestKey, operation);
        try {
            return await operation;
        } finally {
            if (this.remoteControlPlaneInFlight.get(requestKey) === operation) {
                this.remoteControlPlaneInFlight.delete(requestKey);
            }
        }
    }

    artifactCacheKey(accountId, artifactId, revision) {
        return `${accountId}:${artifactId}:${revision}`;
    }

    artifactCacheFile(accountId, artifactId, revision) {
        if (!this.artifactCachePath) return null;
        const accountScope = sha256(Buffer.from(String(accountId), 'utf8'));
        const artifactScope = sha256(Buffer.from(String(artifactId), 'utf8'));
        return path.join(this.artifactCachePath, accountScope, `${artifactScope}-${Number(revision)}.json`);
    }

    readArtifactCache(accountId, artifact) {
        const filePath = this.artifactCacheFile(accountId, artifact.id, artifact.revision);
        if (!filePath || !artifact.content_hash || !fs.existsSync(filePath)) return null;
        try {
            const bytes = fs.readFileSync(filePath);
            if (sha256(bytes) !== String(artifact.content_hash).toLowerCase()) {
                fs.unlinkSync(filePath);
                return null;
            }
            return bytes;
        } catch (_) {
            return null;
        }
    }

    writeArtifactCache(accountId, artifactId, revision, bytes) {
        const filePath = this.artifactCacheFile(accountId, artifactId, revision);
        if (!filePath) return;
        const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        try {
            fs.ensureDirSync(path.dirname(filePath));
            fs.writeFileSync(temporary, bytes);
            fs.moveSync(temporary, filePath, { overwrite: true });
        } catch (_) {
            try { fs.unlinkSync(temporary); } catch (_) {}
        }
    }

    cacheArtifactBytes(accountId, artifactId, revision, bytes) {
        if (!artifactId || !Number.isSafeInteger(Number(revision))) return;
        if (!this.artifactBytesCache) this.artifactBytesCache = new Map();
        this.artifactBytesCache.set(
            this.artifactCacheKey(accountId, artifactId, Number(revision)),
            Buffer.from(bytes)
        );
        this.writeArtifactCache(accountId, artifactId, revision, bytes);
    }

    async artifactBytes(accountId, artifact) {
        const key = this.artifactCacheKey(accountId, artifact.id, Number(artifact.revision));
        if (!this.artifactBytesCache) this.artifactBytesCache = new Map();
        if (this.artifactBytesCache.has(key)) return this.artifactBytesCache.get(key);
        const cached = this.readArtifactCache(accountId, artifact);
        if (cached) {
            this.artifactBytesCache.set(key, cached);
            return cached;
        }
        const { bytes } = await this.sailCloud.downloadArtifact(artifact.id, artifact.revision);
        this.cacheArtifactBytes(accountId, artifact.id, artifact.revision, bytes);
        return bytes;
    }

    pruneArtifactBytes(accountId, activeArtifacts) {
        if (!this.artifactBytesCache) this.artifactBytesCache = new Map();
        const prefix = `${accountId}:`;
        const activeKeys = new Set(activeArtifacts.map(artifact =>
            this.artifactCacheKey(accountId, artifact.id, Number(artifact.revision))
        ));
        for (const key of this.artifactBytesCache.keys()) {
            if (key.startsWith(prefix) && !activeKeys.has(key)) this.artifactBytesCache.delete(key);
        }
        if (!this.artifactCachePath) return;
        const activeFiles = new Set(activeArtifacts.map(artifact =>
            path.basename(this.artifactCacheFile(accountId, artifact.id, artifact.revision))
        ));
        const accountPath = path.dirname(this.artifactCacheFile(accountId, 'artifact', 0));
        try {
            for (const name of fs.readdirSync(accountPath)) {
                if (!activeFiles.has(name)) fs.unlinkSync(path.join(accountPath, name));
            }
        } catch (_) {}
    }

    async loadRemoteControlPlane(account, { includeStorage = true } = {}) {
        const accountId = account.user.id;
        const [profiles, libraries, presets, policies, connections, artifacts] = await Promise.all([
            this.client.from('launcher_profiles').select('*').order('created_at'),
            this.client.from('launcher_libraries').select('*').order('created_at'),
            this.client.from('launcher_presets').select('*').order('created_at'),
            this.client.from('sync_policies').select('*'),
            this.client.from('cloud_connections').select('id,provider,provider_account_label,status,last_verified_at,created_at'),
            this.client.from('sync_artifacts')
                .select('id,profile_id,library_id,artifact_type,logical_key,revision,content_hash,updated_at')
                .in('artifact_type', ['library', 'preset'])
        ]);
        for (const result of [profiles, libraries, presets, policies, connections, artifacts]) {
            if (result.error) throw result.error;
        }
        const artifactRows = artifacts.data || [];
        const hydrate = async (row, type, field, emptyValue) => {
            const artifact = artifactRows.find(item =>
                item.artifact_type === type
                && item.profile_id === row.profile_id
                && item.logical_key === `${type}:${row.id}`
            );
            if (!artifact) return row;
            const bytes = await this.artifactBytes(accountId, artifact);
            let value;
            try { value = JSON.parse(bytes.toString('utf8')); } catch (_) {
                throw new Error(`The cloud ${type} payload is not valid JSON.`);
            }
            if (value && value.schema === PORTABLE_SCHEMA) {
                const admitted = admitPortableArtifact(value, { kindHint: 'control-plane' }).artifact;
                value = type === 'library'
                    ? admitted.libraries.find(item => item.id === row.id)
                    : admitted.presets.find(item => item.id === row.id);
                value = type === 'library'
                    ? value && { games: value.games, sections: value.sections }
                    : value && value.settings;
                if (!value) throw new Error(`The cloud ${type} artifact does not contain its declared item.`);
            }
            return { ...row, [field]: value || emptyValue, sail_artifact: artifact };
        };
        const hydratedLibraries = await Promise.all((libraries.data || []).map(row =>
            hydrate(row, 'library', 'catalog', { games: [], sections: [] })
        ));
        const hydratedPresets = await Promise.all((presets.data || []).map(row =>
            hydrate(row, 'preset', 'settings', {})
        ));
        this.pruneArtifactBytes(accountId, artifactRows);
        let storage = null;
        if (includeStorage) {
            try {
                storage = await this.sailCloud.status();
            } catch (error) {
                storage = {
                    unavailable: true,
                    error: error && error.message ? error.message : 'Sail Cloud is temporarily unavailable.'
                };
            }
        }
        const admitted = admitPortableArtifact({
            profiles: profiles.data || [],
            libraries: hydratedLibraries,
            presets: hydratedPresets
        }, { kindHint: 'control-plane' });
        return portablePresentation(admitted.artifact, {
            diagnostics: admitted.diagnostics,
            policies: policies.data || [],
            connections: connections.data || [],
            storage
        });
    }

    async startCloudOAuth(provider) {
        const account = await this.state();
        if (!account.signedIn) throw new Error('Sign in to make a cloud connection portable.');
        if (!['google', 'dropbox'].includes(provider)) {
            throw new Error(provider === 'onedrive'
                ? 'OneDrive requires a custom app and remains local to this PC.'
                : 'This provider uses its local connection flow.');
        }
        const { data, error } = await this.client.functions.invoke('cloud-oauth-start', {
            body: { provider }
        });
        if (error) throw error;
        if (!data || !data.url) throw new Error('Cloud authorization URL was not returned.');
        return { provider, url: data.url };
    }

    async portableCloudAccess(provider) {
        const account = await this.state();
        if (!account.signedIn) return null;
        const { data, error } = await this.client.functions.invoke('cloud-access-token', {
            body: { provider }
        });
        if (error) throw error;
        return data && data.access_token ? data : null;
    }

    async disconnectPortableCloud(provider) {
        const { data, error } = await this.client.functions.invoke('cloud-disconnect', {
            body: { provider }
        });
        if (error) throw error;
        return data || { success: true };
    }

    async uploadJsonArtifactIfChanged(accountId, payload, value, current) {
        const bytes = Buffer.from(serializePortableArtifact(value), 'utf8');
        const digest = sha256(bytes);
        if (current && current.content_hash === digest) {
            this.cacheArtifactBytes(accountId, current.id, current.revision, bytes);
            return {
                artifact_id: current.id,
                revision: current.revision,
                unchanged: true
            };
        }
        const result = await this.sailCloud.uploadBytes({
            ...payload,
            expectedRevision: current ? current.revision : 0,
            contentType: 'application/json; charset=utf-8'
        }, bytes);
        this.cacheArtifactBytes(accountId, result.artifact_id, result.revision, bytes);
        return result;
    }

    controlPlaneArtifact(payload) {
        const canonical = canonicalControlPlaneArtifact(payload);
        return validatePortableArtifact(JSON.parse(serializePortableArtifact(canonical)));
    }

    resolveCloudIdentity(kind, value) {
        const clean = String(value || '').trim();
        if (!clean) return null;
        const written = this.remoteIdentityAliases || emptyRemoteIdentityAliases();
        const aliases = written.accountId || !this.lookedUpIdentities ? written : this.lookedUpIdentities;
        const aliasMap = aliases[kind];
        if (aliasMap && aliasMap.has(clean)) return aliasMap.get(clean);
        const scopedKinds = new Set(['profiles', 'libraries', 'presets']);
        const singular = {
            profiles: 'profile', libraries: 'library', presets: 'preset',
            games: 'game', configEntries: 'config-entry'
        }[kind] || kind;
        return cloudUuid(singular, clean, scopedKinds.has(kind) ? aliases.accountId || '' : '');
    }

    remoteIdentityReady(accountId, profileId, libraryId) {
        const aliases = this.remoteIdentityAliases;
        return !!aliases && aliases.accountId === accountId
            && aliases.profiles.has(String(profileId || ''))
            && (!libraryId || aliases.libraries.has(String(libraryId)));
    }

    // `open`: the profile, library and preset that are open on this PC. The others may be older here than in the
    // cloud, because only the open ones are compared with it, so what the cloud already has of them stays as it is.
    async writeControlPlaneIdentities(account, artifact, open = null) {
        const { reconciled, profilesResult, librariesResult, presetsResult } = await this.matchRemoteIdentities(account, artifact);
        const remoteArtifact = reconciled.artifact;
        const profiles = remoteArtifact.profiles.map(row => ({
            id: row.id,
            user_id: account.user.id,
            name: row.name,
            conflict_mode: row.conflictMode,
            ...(row.createdAt ? { created_at: row.createdAt } : {}),
            ...(row.updatedAt ? { updated_at: row.updatedAt } : {})
        }));
        const libraries = remoteArtifact.libraries.map(row => ({
            id: row.id,
            profile_id: row.profileId,
            user_id: account.user.id,
            name: row.name,
            catalog: { games: [], sections: [] },
            ...(row.createdAt ? { created_at: row.createdAt } : {}),
            ...(row.updatedAt ? { updated_at: row.updatedAt } : {})
        }));
        const presets = remoteArtifact.presets.map(row => ({
            id: row.id,
            profile_id: row.profileId,
            user_id: account.user.id,
            name: row.name,
            settings: {},
            ...(row.createdAt ? { created_at: row.createdAt } : {}),
            ...(row.updatedAt ? { updated_at: row.updatedAt } : {})
        }));
        const byProfile = row => String(row.profile_id || '').toLowerCase();
        const openIds = open && {
            profile: reconciled.aliases.profiles.get(open.profileId),
            library: reconciled.aliases.libraries.get(open.libraryId),
            preset: reconciled.aliases.presets.get(open.presetId)
        };
        const writable = (rows, remote, openId) => {
            if (!open) return rows;
            const known = new Set((remote || []).map(row => String(row.id).toLowerCase()));
            return rows.filter(row => row.id === openId || !known.has(String(row.id).toLowerCase()));
        };
        const writes = [
            ['launcher_profiles', planIdentityWrites(writable(profiles, profilesResult.data, openIds?.profile), profilesResult.data, () => '')],
            ['launcher_libraries', planIdentityWrites(writable(libraries, librariesResult.data, openIds?.library), librariesResult.data, byProfile)],
            ['launcher_presets', planIdentityWrites(writable(presets, presetsResult.data, openIds?.preset), presetsResult.data, byProfile)]
        ];
        for (const [table, plan] of writes) {
            for (const batch of [plan.staged, plan.rows]) {
                for (const rows of rowsByColumns(batch)) {
                    const { error } = await this.client.from(table).upsert(rows, { onConflict: 'id' });
                    if (error) throw error;
                }
            }
        }
        this.remoteIdentityAliases = reconciled.aliases;
        this.rememberIdentities(reconciled.aliases);
        return { artifact: remoteArtifact, profiles, libraries, presets, openIds };
    }

    async reconcileControlPlaneIdentities(account, artifact, open = null) {
        if (!this.remoteIdentityInFlight) this.remoteIdentityInFlight = new Map();
        const key = open ? [account.user.id, open.profileId, open.libraryId, open.presetId].join('|') : account.user.id;
        if (this.remoteIdentityInFlight.has(key)) return this.remoteIdentityInFlight.get(key);
        const operation = this.writeControlPlaneIdentities(account, artifact, open);
        this.remoteIdentityInFlight.set(key, operation);
        try {
            return await operation;
        } finally {
            if (this.remoteIdentityInFlight.get(key) === operation) {
                this.remoteIdentityInFlight.delete(key);
            }
        }
    }

    async ensureControlPlaneIdentity(payload, expected = {}, account = null, open = null) {
        const currentAccount = account || await this.state();
        if (!currentAccount.signedIn) throw new Error('Sign in to sync launcher profiles.');
        if (!this.remoteIdentityReady(currentAccount.user.id, expected.profileId, expected.libraryId)) {
            await this.reconcileControlPlaneIdentities(currentAccount, this.controlPlaneArtifact(payload), open);
        }
        if (!this.remoteIdentityReady(currentAccount.user.id, expected.profileId, expected.libraryId)) {
            throw new Error('The active launcher profile could not be prepared for Sail Cloud.');
        }
        return {
            profileId: this.resolveCloudIdentity('profiles', expected.profileId),
            libraryId: expected.libraryId ? this.resolveCloudIdentity('libraries', expected.libraryId) : null
        };
    }

    async upsertControlPlane(payload = {}, open = null) {
        const account = await this.state();
        if (!account.signedIn) throw new Error('Sign in to sync launcher profiles.');
        const reconciled = await this.reconcileControlPlaneIdentities(account, this.controlPlaneArtifact(payload), open);
        const { artifact, libraries, presets, openIds } = reconciled;
        for (const library of libraries) {
            const current = await this.findArtifact(library.profile_id, `library:${library.id}`);
            if (current && openIds && library.id !== openIds.library) continue;
            await this.uploadJsonArtifactIfChanged(account.user.id, {
                profileId: library.profile_id,
                libraryId: library.id,
                artifactType: 'library',
                logicalKey: `library:${library.id}`,
                maxVersions: 1
            }, componentArtifact(artifact, 'library', library.id), current);
        }
        for (const preset of presets) {
            const current = await this.findArtifact(preset.profile_id, `preset:${preset.id}`);
            if (current && openIds && preset.id !== openIds.preset) continue;
            await this.uploadJsonArtifactIfChanged(account.user.id, {
                profileId: preset.profile_id,
                artifactType: 'preset',
                logicalKey: `preset:${preset.id}`,
                maxVersions: 1
            }, componentArtifact(artifact, 'preset', preset.id), current);
        }
        return this.listRemoteControlPlane();
    }

    async findArtifact(profileId, logicalKey) {
        const remoteProfileId = this.resolveCloudIdentity('profiles', profileId);
        const { data, error } = await this.client
            .from('sync_artifacts')
            .select('id,profile_id,library_id,game_id,config_entry_id,artifact_type,logical_key,revision,content_hash,updated_at')
            .eq('profile_id', remoteProfileId)
            .eq('logical_key', logicalKey)
            .maybeSingle();
        if (error) throw error;
        return data || null;
    }

    async findArtifactById(profileId, artifactId) {
        const remoteProfileId = this.resolveCloudIdentity('profiles', profileId);
        const { data, error } = await this.client
            .from('sync_artifacts')
            .select('id,profile_id,library_id,game_id,config_entry_id,artifact_type,logical_key,revision,content_hash,updated_at')
            .eq('profile_id', remoteProfileId)
            .eq('id', artifactId)
            .maybeSingle();
        if (error) throw error;
        return data || null;
    }

    storageStatus() {
        return this.sailCloud.status();
    }

    async listCloudFiles() {
        const rows = await this.sailCloud.files();
        const types = new Set(['launcher-config', 'game-save', 'game-config', 'library', 'preset']);
        const timestamp = value => {
            const parsed = Date.parse(String(value || ''));
            return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
        };
        return (Array.isArray(rows) ? rows : []).slice(0, 500).map(row => {
            if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
            const id = String(row.id || '');
            const profileId = String(row.profile_id || '');
            const logicalKey = String(row.logical_key || '');
            const artifactType = String(row.artifact_type || '');
            const revision = Number(row.revision);
            const sizeBytes = Number(row.size_bytes);
            const versionCount = Number(row.version_count);
            if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(profileId)
                || !types.has(artifactType) || !logicalKey || logicalKey.length > 300
                || /[\u0000-\u001f\u007f<>"'\\]/.test(logicalKey)
                || !Number.isSafeInteger(revision) || revision < 1
                || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0
                || !Number.isSafeInteger(versionCount) || versionCount < 1 || versionCount > 2500) {
                return null;
            }
            return {
                id,
                profile_id: profileId,
                artifact_type: artifactType,
                logical_key: logicalKey,
                revision,
                updated_at: timestamp(row.updated_at),
                size_bytes: sizeBytes,
                version_count: versionCount,
                latest_created_at: timestamp(row.latest_created_at)
            };
        }).filter(Boolean);
    }

    async deleteCloudFile(artifactId) {
        const result = await this.sailCloud.deleteArtifact(artifactId);
        if (this.artifactBytesCache) {
            const marker = `:${artifactId}:`;
            for (const key of this.artifactBytesCache.keys()) {
                if (key.includes(marker)) this.artifactBytesCache.delete(key);
            }
        }
        return result;
    }

    async uploadCloudFile(payload = {}) {
        const account = await this.state();
        if (!account.signedIn) throw new Error('Sign in to use Sail Cloud.');
        const logicalKey = String(payload.logicalKey || '');
        const resolved = path.resolve(payload.filePath || '');
        const stat = fs.statSync(resolved);
        if (!stat.isFile()) throw new Error('The Sail Cloud upload source must be a file.');
        let bytes = fs.readFileSync(resolved);
        if (payload.artifactType === 'launcher-config') {
            bytes = canonicalPortableBytes(bytes, {
                kindHint: 'launcher-snapshot',
                expectedKind: 'launcher-snapshot'
            }).bytes;
        }
        const controlPlane = payload.controlPlane ? this.controlPlaneArtifact(payload.controlPlane) : null;
        if (controlPlane) {
            await this.ensureControlPlaneIdentity(controlPlane, {
                profileId: payload.profileId,
                libraryId: payload.libraryId
            }, account, payload.open || null);
        }
        const digest = sha256(bytes);
        const prepareUpload = async () => {
            const route = {
                profileId: this.resolveCloudIdentity('profiles', payload.profileId),
                libraryId: this.resolveCloudIdentity('libraries', payload.libraryId),
                gameId: this.resolveCloudIdentity('games', payload.gameId),
                configEntryId: this.resolveCloudIdentity('configEntries', payload.configEntryId)
            };
            const { key, artifact: current } = logicalKey === LAUNCHER_COPY ? await this.findLauncherCopy(route.profileId, route.libraryId)
                : { key: logicalKey, artifact: await this.findArtifact(route.profileId, logicalKey) };
            // The same content again would only push out an older version people could go back to.
            const alreadyThere = payload.unchangedSince > 0 && current && Number(current.revision) === payload.unchangedSince;
            if (current && (current.content_hash === digest || alreadyThere)) {
                return {
                    unchanged: {
                        artifact_id: current.id,
                        revision: current.revision,
                        unchanged: true
                    }
                };
            }
            return {
                request: {
                    ...route,
                    artifactType: payload.artifactType,
                    logicalKey: key,
                    expectedRevision: payload.expectedRevision === undefined
                        ? (current ? current.revision : 0)
                        : payload.expectedRevision,
                    maxVersions: payload.maxVersions,
                    contentType: payload.contentType || 'application/zip'
                }
            };
        };
        let prepared = await prepareUpload();
        if (prepared.unchanged) return prepared.unchanged;
        try {
            return await this.sailCloud.uploadBytes(prepared.request, bytes);
        } catch (error) {
            if (!controlPlane || !isProfileNotFoundError(error)) throw error;
        }

        this.remoteIdentityAliases = emptyRemoteIdentityAliases();
        await this.reconcileControlPlaneIdentities(account, controlPlane, payload.open || null);
        prepared = await prepareUpload();
        if (prepared.unchanged) return prepared.unchanged;
        return this.sailCloud.uploadBytes(prepared.request, bytes);
    }

    /**
     * Every library of a profile has its own launcher copy. The one that was uploaded first keeps the old key, which was
     * the only one up to 6.5 and is remembered in the cloud as that library's.
     */
    async findLauncherCopy(profileId, libraryId) {
        const first = await this.findArtifact(profileId, LAUNCHER_COPY);
        if (!libraryId || !first || first.library_id === libraryId) return { key: LAUNCHER_COPY, artifact: first };
        const key = `${LAUNCHER_COPY}:${libraryId}`, own = await this.findArtifact(profileId, key);
        return own || first.library_id ? { key, artifact: own } : { key: LAUNCHER_COPY, artifact: first };
    }

    async listCloudVersions(payload = {}) {
        await this.lookUpIdentities(payload.controlPlane, payload.profileId, payload.libraryId);
        const profileId = this.resolveCloudIdentity('profiles', payload.profileId);
        const libraryId = this.resolveCloudIdentity('libraries', payload.libraryId);
        const gameId = payload.gameId === 'launcher-portable'
            ? null
            : this.resolveCloudIdentity('games', payload.gameId);
        const artifact = payload.logicalKey === LAUNCHER_COPY ? (await this.findLauncherCopy(profileId, libraryId)).artifact
            : await this.findArtifact(profileId, payload.logicalKey);
        if (!artifact) return [];
        if (payload.expectedArtifactType && artifact.artifact_type !== payload.expectedArtifactType) {
            throw new Error('That Sail Cloud item has the wrong artifact type.');
        }
        if (libraryId && artifact.library_id && artifact.library_id !== libraryId) {
            throw new Error('That Sail Cloud item belongs to another launcher library.');
        }
        if (gameId && artifact.game_id && artifact.game_id !== gameId) {
            throw new Error('That Sail Cloud item belongs to another game.');
        }
        return this.sailCloud.versions(artifact.id);
    }

    async downloadCloudFile(payload = {}) {
        await this.lookUpIdentities(payload.controlPlane, payload.profileId, payload.libraryId);
        const profileId = this.resolveCloudIdentity('profiles', payload.profileId);
        const libraryId = this.resolveCloudIdentity('libraries', payload.libraryId);
        const gameId = payload.gameId === 'launcher-portable'
            ? null
            : this.resolveCloudIdentity('games', payload.gameId);
        const artifact = payload.artifactId
            ? await this.findArtifactById(profileId, payload.artifactId)
            : payload.logicalKey === LAUNCHER_COPY ? (await this.findLauncherCopy(profileId, libraryId)).artifact
                : await this.findArtifact(profileId, payload.logicalKey);
        if (!artifact) throw new Error('That Sail Cloud item has no uploaded version.');
        if (payload.expectedArtifactType && artifact.artifact_type !== payload.expectedArtifactType) {
            throw new Error('That Sail Cloud item has the wrong artifact type.');
        }
        const isLauncherCopy = artifact.logical_key === LAUNCHER_COPY || artifact.logical_key === `${LAUNCHER_COPY}:${libraryId}`;
        if (payload.logicalKey && artifact.logical_key !== payload.logicalKey && !(payload.logicalKey === LAUNCHER_COPY && isLauncherCopy)) {
            throw new Error('That Sail Cloud item does not match the requested data type.');
        }
        if (libraryId && artifact.library_id && artifact.library_id !== libraryId) {
            throw new Error('That Sail Cloud item belongs to another launcher library.');
        }
        if (payload.gameId === 'launcher-portable') {
            if (!isLauncherCopy) {
                throw new Error('That Sail Cloud item is not a portable launcher configuration.');
            }
        } else if (payload.gameId) {
            const gamePrefix = `game-config:${payload.gameId}:`;
            if (artifact.game_id && artifact.game_id !== gameId
                || artifact.logical_key !== `game-save:${payload.gameId}` && !artifact.logical_key.startsWith(gamePrefix)) {
                throw new Error('That Sail Cloud item belongs to another game.');
            }
        }
        return this.sailCloud.downloadArtifactToFile(artifact.id, payload.destinationPath, payload.revision || null);
    }

    async deleteRemoteProfile(profileId, profileName) {
        const account = await this.state();
        if (!account.signedIn) return { deleted: false };
        const { data, error } = await this.client
            .from('launcher_profiles')
            .select('id,name');
        if (error) throw error;
        const target = (data || []).find(item => item.id === profileId)
            || (data || []).find(item => String(item.name || '').toLowerCase() === String(profileName || '').toLowerCase());
        if (!target) return { deleted: false };
        await this.sailCloud.deleteProfile(target.id);
        if (this.artifactBytesCache) this.artifactBytesCache.clear();
        this.remoteIdentityAliases = emptyRemoteIdentityAliases();
        this.remoteIdentityInFlight = new Map();
        return { deleted: true };
    }

    async uploadAvatar(filePath) {
        const account = await this.state();
        if (!account.signedIn) throw new Error('Sign in before changing the public avatar.');
        const ext = path.extname(filePath).toLowerCase();
        const contentTypes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
        if (!contentTypes[ext]) throw new Error('Avatar must be a PNG, JPEG, or WebP image.');
        const stat = fs.statSync(filePath);
        if (stat.size > 2 * 1024 * 1024) throw new Error('Avatar must be 2 MB or smaller.');
        const objectPath = `${account.user.id}/avatar${ext === '.jpeg' ? '.jpg' : ext}`;
        const bytes = fs.readFileSync(filePath);
        const { error } = await this.client.storage.from('avatars').upload(objectPath, bytes, {
            contentType: contentTypes[ext],
            upsert: true
        });
        if (error) throw error;
        const { data } = this.client.storage.from('avatars').getPublicUrl(objectPath);
        const avatarUrl = `${data.publicUrl}?v=${Date.now()}`;
        const { error: updateError } = await this.client.from('profiles').update({ avatar_url: avatarUrl }).eq('id', account.user.id);
        if (updateError) throw updateError;
        return this.state();
    }
}

module.exports = {
    AccountService,
    SafeStorageAdapter,
    planIdentityWrites,
    signedOutNoticeFor,
    clockSafeAuthFetch,
    SAIL_SUPABASE_URL,
    SAIL_SUPABASE_PUBLISHABLE_KEY
};
