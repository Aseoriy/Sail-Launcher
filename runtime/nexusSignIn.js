'use strict';

/**
 * "Sign in with Nexus Mods": OAuth 2 with PKCE, as they describe it for desktop apps (modding.wiki/en/api/oauth2-guide).
 *
 * The person signs in on users.nexusmods.com in their own browser. Nexus Mods then sends that browser to an address on
 * this PC with a code that works once, and Sail trades it for tokens. Sail never sees the password.
 */
const http = require('http');
const crypto = require('crypto');

const SITE = 'https://users.nexusmods.com/oauth';
const WAIT_MS = 10 * 60 * 1000;

const cancelled = () => Object.assign(new Error('The sign-in was cancelled.'), { cancelled: true });
const same = (left, right) => { const a = Buffer.from(String(left || '')), b = Buffer.from(right); return a.length === b.length && crypto.timingSafeEqual(a, b); };

function answerPage(title, text) {
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Sail Launcher</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#0f0d14;color:#f4f2f8;text-align:center">
<main style="padding:36px 44px;border-radius:18px;background:#1a1722"><h1 style="margin:0 0 10px;font-size:24px">${title}</h1><p style="margin:0;opacity:.75">${text}</p></main></body></html>`;
}

/** Waits for the browser to come back with the code. `ready` is called once the address on this PC answers. */
function waitForCode({ port, state, signal, ready, waitMs = WAIT_MS }) {
    return new Promise((resolve, reject) => {
        const host = `127.0.0.1:${port}`;
        let over = false;
        const finish = (act, value) => {
            if (over) return;
            over = true;
            clearTimeout(timer);
            signal.removeEventListener('abort', stop);
            server.close();
            server.closeIdleConnections();
            act(value);
        };
        const stop = () => finish(reject, cancelled());
        const timer = setTimeout(() => finish(reject, new Error('The sign-in took too long. Start it again when you are ready.')), waitMs);
        const server = http.createServer((request, response) => {
            const say = (status, title, text) => {
                response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', Connection: 'close' });
                response.end(answerPage(title, text));
            };
            let url;
            try { url = new URL(request.url, `http://${host}`); } catch (_) { say(400, 'Not found', ''); return; }
            if (request.method !== 'GET' || request.headers.host !== host || url.pathname !== '/callback') { say(404, 'Not found', ''); return; }
            // Any page can call this address, so only the answer to this very sign-in counts. The real one may still come.
            if (over || !same(url.searchParams.get('state'), state)) { say(400, 'This sign-in is not the current one', 'Go back to Sail and try again.'); return; }
            const code = url.searchParams.get('code') || '';
            if (/^[\w.~+/=-]{8,2000}$/.test(code)) {
                say(200, 'You are signed in', 'You can close this tab and go back to Sail.');
                finish(resolve, code);
            } else {
                say(200, 'Not signed in', 'You can close this tab. Start again in Sail if you change your mind.');
                finish(reject, url.searchParams.get('error') === 'access_denied' ? cancelled() : new Error('Nexus Mods did not finish the sign-in. Try again.'));
            }
        });
        server.on('error', error => finish(reject, new Error(error.code === 'EADDRINUSE'
            ? 'Another program on this PC uses the address Sail needs for the sign-in. Restart the PC and try again.' : 'Sail could not start the sign-in. Try again.')));
        if (signal.aborted) { stop(); return; }
        signal.addEventListener('abort', stop, { once: true });
        server.listen({ host: '127.0.0.1', port, exclusive: true }, () => Promise.resolve().then(ready).catch(() => finish(reject, new Error('Sail could not open your browser.'))));
    });
}

/** Name and membership are in the token itself. It came straight from Nexus Mods, and they check it again on every use. */
function personOf(token) {
    try {
        const { user } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
        const roles = Array.isArray(user.membership_roles) ? user.membership_roles : [];
        return { name: String(user.username || ''), premium: roles.some(role => /premium$/i.test(String(role))) };
    } catch (_) { return { name: '', premium: false }; }
}

function createNexusSignIn({ clientId, port, openExternal, fetch, now = Date.now, waitMs }) {
    const redirect = `http://127.0.0.1:${port}/callback`;

    async function askTokens(fields, signal) {
        let answer;
        try {
            const limit = AbortSignal.timeout(25000);
            answer = await fetch(`${SITE}/token`, {
                method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, limit]) : limit,
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams({ client_id: clientId, ...fields }).toString()
            });
        } catch (_) {
            if (signal && signal.aborted) throw cancelled();
            throw new Error('Sail could not reach Nexus Mods. Check your internet connection and try again.');
        }
        const data = await answer.json().catch(() => null);
        // `ended`: they no longer know this sign-in, and asking again does not help.
        if (!answer.ok || !data || typeof data.access_token !== 'string' || !data.access_token) {
            throw Object.assign(new Error('Nexus Mods did not accept the sign-in. Try again in a moment.'), { ended: [400, 401].includes(answer.status) });
        }
        const lasts = Number(data.expires_in);
        return { access: data.access_token, refresh: typeof data.refresh_token === 'string' ? data.refresh_token : '', until: now() + (lasts > 0 ? lasts : 3600) * 1000, ...personOf(data.access_token) };
    }

    return {
        async signIn(signal) {
            const verifier = crypto.randomBytes(48).toString('base64url'), state = crypto.randomBytes(24).toString('base64url');
            const address = `${SITE}/authorize?${new URLSearchParams({
                client_id: clientId, response_type: 'code', scope: '', redirect_uri: redirect, state,
                code_challenge_method: 'S256', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url')
            })}`;
            const code = await waitForCode({ port, state, signal, ready: () => openExternal(address), waitMs });
            return askTokens({ grant_type: 'authorization_code', redirect_uri: redirect, code, code_verifier: verifier }, signal);
        },
        renew: refresh => askTokens({ grant_type: 'refresh_token', refresh_token: refresh }),
        /** Tells Nexus Mods to forget it too. When that fails, the tokens are gone from this PC all the same. */
        async revoke(token) {
            await fetch(`${SITE}/revoke`, {
                method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, token }).toString()
            }).catch(() => {});
        }
    };
}

module.exports = { createNexusSignIn, personOf };
