'use strict';

/**
 * Discord friends in the friends list (experimental, off unless the user turns it on).
 *
 * Discord has no simple official way to do this, so it uses the user's own account token, which Discord forbids and can
 * ban for. The window warns about that before a token can be entered. To keep the damage small:
 * - The token is stored encrypted on this PC only. After it was entered this file never hands it out again: not to the
 *   window, sync or logs. Plugins run with full access, so a bad one could still take it; the warning says so.
 * - Sail only listens. It never sends messages, opens chats or changes anything on the account.
 * - Sail says who it is instead of posing as Discord's own app.
 */
const fs = require('fs');
const path = require('path');

const GATEWAY = 'wss://gateway.discord.gg/?v=9&encoding=json';
const FIRST_RETRY_MS = 15000;
const LAST_RETRY_MS = 5 * 60 * 1000;
const ANSWER_MS = 30000; // to be signed in
const STEADY_MS = 5 * 60 * 1000; // a connection this old starts the waiting times over
const FRIEND = 1;
const STATUS = { online: 'Online', idle: 'Idle', dnd: 'Do Not Disturb' };
const REFUSED_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]); // asking again would only be refused again

const isId = value => /^\d{5,25}$/.test(String(value || ''));
const text = (value, max) => String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

function cleanToken(value) {
    const token = String(value || '').trim().replace(/^["']|["']$/g, '');
    return /^[\w.-]{30,200}$/.test(token) ? token : '';
}

function statusText(presence) {
    const playing = (Array.isArray(presence.activities) ? presence.activities : []).find(activity => activity && activity.type === 0 && activity.name);
    return playing ? `Playing: ${text(playing.name, 120)}` : STATUS[presence.status];
}

function createDiscordFriends({ filePath, safeStorage, WebSocket, onChange = () => {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
    let state = 'off', socket = null, retry = null, beat = null, limit = null, announce = null, retryMs = FIRST_RETRY_MS;
    let people = new Map(), presences = new Map();

    const canStore = () => { try { return !!safeStorage.isEncryptionAvailable(); } catch (_) { return false; } };
    function readToken() {
        try { return cleanToken(safeStorage.decryptString(Buffer.from(JSON.parse(fs.readFileSync(filePath, 'utf8')).token, 'base64'))); }
        catch (_) { return ''; }
    }
    function writeToken(token) {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const temporary = `${filePath}.tmp`;
        fs.writeFileSync(temporary, JSON.stringify({ token: safeStorage.encryptString(token).toString('base64') }), { mode: 0o600 });
        fs.renameSync(temporary, filePath);
    }

    /** What the window may know: online friends by name, never the token. */
    function snapshot() {
        const friends = [];
        for (const [id, person] of people) {
            const presence = presences.get(id);
            if (!presence || !STATUS[presence.status]) continue;
            friends.push({ id, name: person.name, avatar: person.avatar, status: statusText(presence) });
        }
        return { state, friends };
    }
    function changed(now = false) {
        if (now) { clearTimer(announce); announce = null; onChange(snapshot()); return; }
        // A busy friends list changes many times a second.
        if (!announce) { announce = setTimer(() => { announce = null; onChange(snapshot()); }, 1000); announce?.unref?.(); }
    }
    function setState(next) { state = next; changed(true); }

    function addPerson(relationship, users) {
        const user = relationship && (relationship.user || (users && users.get(relationship.user_id || relationship.id)));
        if (!user || relationship.type !== FRIEND || !isId(user.id)) return;
        people.set(user.id, {
            name: text(relationship.nickname || user.global_name || user.username, 80) || 'Discord friend',
            avatar: /^(?:a_)?[0-9a-f]{32}$/i.test(user.avatar || '')
                ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=64` : 'https://cdn.discordapp.com/embed/avatars/0.png'
        });
    }
    function setPresence(presence) {
        const id = presence && ((presence.user && presence.user.id) || presence.user_id);
        if (isId(id)) presences.set(id, { status: presence.status, activities: presence.activities });
    }

    function hangUp() {
        clearTimer(retry); clearTimer(beat); clearTimer(limit); retry = beat = limit = null;
        const old = socket;
        socket = null;
        if (old) { try { old.close(1000); } catch (_) {} }
    }

    function connect() {
        hangUp();
        const token = readToken();
        if (!token) { setState('off'); return; }
        setState('connecting');
        let mine;
        try { mine = socket = new WebSocket(GATEWAY); } catch (_) { later(); return; }
        let sequence = null, answered = true;
        limit = setTimer(later, ANSWER_MS);
        limit?.unref?.();
        const send = message => { if (mine === socket) { try { mine.send(JSON.stringify(message)); } catch (_) {} } };
        const heartbeat = every => {
            if (mine !== socket) return;
            if (!answered) { later(); return; } // the line is dead
            answered = false;
            send({ op: 1, d: sequence });
            beat = setTimer(() => heartbeat(every), every);
            beat?.unref?.();
        };
        mine.on('message', raw => {
            if (mine !== socket) return;
            let message;
            try { message = JSON.parse(String(raw)); } catch (_) { return; }
            if (!message || typeof message !== 'object') return;
            if (Number.isInteger(message.s)) sequence = message.s;
            const data = message.d || {};
            if (message.op === 10) {
                const every = Math.min(120000, Math.max(5000, Number(data.heartbeat_interval) || 41250));
                beat = setTimer(() => heartbeat(every), Math.round(every * Math.random()));
                beat?.unref?.();
                // Invisible and "afk": Sail being open must not make the user look online or silence their phone.
                send({ op: 2, d: { token, properties: { os: process.platform, browser: 'Sail Launcher', device: 'Sail Launcher' },
                    presence: { status: 'invisible', since: 0, activities: [], afk: true } } });
            } else if (message.op === 11) answered = true;
            else if (message.op === 1) send({ op: 1, d: sequence });
            else if (message.op === 7 || message.op === 9) later();
            else if (message.t === 'READY') {
                people = new Map(); presences = new Map();
                // Discord sends people inside each friendship, or once in "users" with only their id in the friendship.
                const users = new Map((Array.isArray(data.users) ? data.users : []).filter(user => user && user.id).map(user => [user.id, user]));
                (Array.isArray(data.relationships) ? data.relationships : []).forEach(relationship => addPerson(relationship, users));
                (Array.isArray(data.presences) ? data.presences : []).forEach(setPresence);
                clearTimer(limit);
                limit = setTimer(() => { retryMs = FIRST_RETRY_MS; }, STEADY_MS);
                limit?.unref?.();
                setState('online');
            } else if (message.t === 'READY_SUPPLEMENTAL') {
                const friends = data.merged_presences && data.merged_presences.friends;
                (Array.isArray(friends) ? friends : []).forEach(setPresence);
                changed();
            } else if (message.t === 'PRESENCE_UPDATE') {
                if (data.user && people.has(data.user.id)) { setPresence(data); changed(); }
            } else if (message.t === 'RELATIONSHIP_ADD') { addPerson(data); changed(); }
            else if (message.t === 'RELATIONSHIP_REMOVE') { people.delete(data.id); presences.delete(data.id); changed(); }
        });
        mine.on('error', () => {}); // "close" follows
        mine.on('close', code => {
            if (mine !== socket) return;
            if (REFUSED_CODES.has(code)) { hangUp(); people = new Map(); presences = new Map(); setState('rejected'); } else later();
        });
    }
    function later() {
        hangUp();
        people = new Map(); presences = new Map();
        setState('waiting');
        retry = setTimer(connect, Math.round(retryMs * (1 + Math.random() * 0.2)));
        retry?.unref?.();
        retryMs = Math.min(LAST_RETRY_MS, retryMs * 2);
    }

    return {
        snapshot,
        start() { if (canStore() && fs.existsSync(filePath)) connect(); },
        /** Saves the token and connects. Returns why not, or ''. */
        save(value) {
            const token = cleanToken(value);
            if (!token) return 'invalid';
            if (!canStore()) return 'storage';
            writeToken(token);
            retryMs = FIRST_RETRY_MS;
            connect();
            return '';
        },
        /** Disconnects and deletes the token from this PC. */
        forget() {
            hangUp();
            people = new Map(); presences = new Map();
            for (const file of [filePath, `${filePath}.tmp`]) fs.rmSync(file, { force: true });
            setState('off');
        },
        stop() { hangUp(); clearTimer(announce); announce = null; }
    };
}

module.exports = { createDiscordFriends };
