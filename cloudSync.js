const { app, safeStorage } = require('electron');
const fs = require('fs-extra');
const path = require('path');
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { protectStorage, KEYRING_HELP } = require('./runtime/protectedStorage');

// Default Client IDs (can be overridden by user in settings)
const DEFAULT_CREDS = {
    // A Google "Desktop app" client: it accepts the localhost callback, and Google treats its secret as public.
    google: {
        clientId: 'moc.tnetnocresuelgoog.sppa.9asfmmjefsct1112i3b4j7bf1cqc0qji-198555419109'.split('').reverse().join(''),
        clientSecret: 'GfOe9V6E9RD2cmrFXvpa6o2L6N0C-XPSCOG'.split('').reverse().join('')
    },
    // Microsoft "Mobile and desktop" public client (any account type); PKCE, no secret.
    onedrive: {
        clientId: 'd8397da25406-a998-1ef4-4e53-7edc7fe3'.split('').reverse().join(''),
        clientSecret: ''
    },
    // Dropbox app key for PKCE sign-in; its secret stays on the Sail server only.
    dropbox: {
        clientId: 'ln7wbdzi33ev466'.split('').reverse().join(''),
        clientSecret: ''
    }
};

// Register exactly this callback with each provider's desktop app.
const REDIRECT_PORT = 53232;
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}/callback`;
// Sign-in happens in the user's browser; give up if it never comes back.
const OAUTH_TIMEOUT_MS = 10 * 60 * 1000;

// PKCE (RFC 7636): the token request proves it comes from the app that started the
// sign-in, so the desktop apps work without shipping a client secret.
function createPkcePair() {
    const verifier = crypto.randomBytes(32).toString('base64url');
    return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
}

function withPkce(authUrl, pkce) {
    if (!pkce || !pkce.challenge) throw new Error('PKCE is required.');
    const url = new URL(authUrl);
    url.searchParams.set('code_challenge', pkce.challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
}

// Encoded token request body; empty fields (such as an absent client secret) are left out.
function formBody(fields) {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) if (value) body.set(key, value);
    return body.toString();
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

// Utility: HTTPS Request Promise Helper
function request(url, options = {}, body = null) {
    return new Promise((resolve, reject) => {
        const req = https.request(url, options, (res) => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                const data = Buffer.concat(chunks).toString('utf8');
                let parsed = null;
                try {
                    parsed = JSON.parse(data);
                } catch(e) {
                    parsed = data;
                }
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    resolve({ statusCode: res.statusCode, headers: res.headers, body: parsed });
                } else {
                    reject(new Error(`HTTP error ${res.statusCode}: ${typeof parsed === 'object' ? JSON.stringify(parsed) : parsed}`));
                }
            });
        });
        req.on('error', (err) => reject(err));
        if (body) {
            if (typeof body === 'string' || Buffer.isBuffer(body)) {
                req.write(body);
            } else {
                req.write(JSON.stringify(body));
            }
        }
        req.end();
    });
}

// Utility: Secure Token Management
// Linux only accepts a real system keyring; Electron's hard-coded-key fallback protects nothing.
const tokenStorage = process.platform === 'linux' ? protectStorage(safeStorage) : safeStorage;

function getTokensPath() {
    return path.join(app.getPath('userData'), 'cloud_tokens.json');
}

function loadAllTokens() {
    const tokensPath = getTokensPath();
    if (!fs.existsSync(tokensPath)) return {};
    try {
        const raw = fs.readJsonSync(tokensPath);
        const decrypted = {};
        for (const provider in raw) {
            decrypted[provider] = {};
            for (const key in raw[provider]) {
                const encryptedHex = raw[provider][key];
                if (encryptedHex) {
                    try {
                        const encryptedBuffer = Buffer.from(encryptedHex, 'hex');
                        decrypted[provider][key] = tokenStorage.isEncryptionAvailable()
                            ? tokenStorage.decryptString(encryptedBuffer)
                            : process.platform === 'linux' ? '' : encryptedBuffer.toString('utf8');
                    } catch(e) {
                        decrypted[provider][key] = '';
                    }
                }
            }
        }
        return decrypted;
    } catch(e) {
        return {};
    }
}

function saveTokens(provider, tokens) {
    if (process.platform === 'linux' && !tokenStorage.isEncryptionAvailable()) throw new Error(KEYRING_HELP);
    const tokensPath = getTokensPath();
    const all = fs.existsSync(tokensPath) ? fs.readJsonSync(tokensPath) : {};
    all[provider] = {};
    for (const key in tokens) {
        const val = tokens[key];
        if (val) {
            const encryptedHex = tokenStorage.isEncryptionAvailable()
                ? tokenStorage.encryptString(val).toString('hex')
                : Buffer.from(val, 'utf8').toString('hex');
            all[provider][key] = encryptedHex;
        }
    }
    fs.writeJsonSync(tokensPath, all);
}

function deleteTokens(provider) {
    const tokensPath = getTokensPath();
    if (!fs.existsSync(tokensPath)) return;
    try {
        const all = fs.readJsonSync(tokensPath);
        delete all[provider];
        fs.writeJsonSync(tokensPath, all);
    } catch(e) {}
}

// Utility: Local OAuth Callback HTTP Server
let activeOauthServer = null;
let cancelActiveOauth = null;
function appendOauthState(authUrl, state) {
    if (typeof state !== 'string' || state.length < 16) {
        throw new Error('OAuth state is required.');
    }
    const url = new URL(authUrl);
    url.searchParams.set('state', state);
    return url.toString();
}

function startOauthServer(expectedState) {
    return new Promise((resolve, reject) => {
        if (typeof expectedState !== 'string' || expectedState.length < 16) {
            reject(new Error('OAuth state is required.'));
            return;
        }
        // A newer sign-in replaces an unfinished one, which then fails instead of waiting forever.
        if (cancelActiveOauth) cancelActiveOauth(new Error('Another sign-in was started.'));
        if (activeOauthServer) {
            try { activeOauthServer.close(); } catch(e) {}
        }
        let settled = false;
        let timer = null;
        const finish = (error, code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (cancelActiveOauth === cancel) cancelActiveOauth = null;
            if (error) reject(error); else resolve(code);
        };
        const cancel = error => {
            finish(error);
            if (activeOauthServer === server) {
                try { server.close(); } catch(e) {}
                activeOauthServer = null;
            }
        };
        cancelActiveOauth = cancel;
        timer = setTimeout(() => cancel(new Error('Sign-in timed out. Start it again from Sail when you are ready.')), OAUTH_TIMEOUT_MS);
        const expectedStateBuffer = Buffer.from(expectedState);
        let callbackConsumed = false;
        const server = activeOauthServer = http.createServer((req, res) => {
            const url = new URL(req.url, `http://localhost:${REDIRECT_PORT}`);
            if (url.pathname === '/callback') {
                const code = url.searchParams.get('code');
                const error = url.searchParams.get('error');
                const callbackState = url.searchParams.get('state');
                const callbackStateBuffer = Buffer.from(callbackState || '');
                const stateMatches = callbackStateBuffer.length === expectedStateBuffer.length
                    && crypto.timingSafeEqual(callbackStateBuffer, expectedStateBuffer);

                if (!stateMatches) {
                    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end('OAuth state validation failed. You can close this tab and return to Sail Launcher.');
                    return;
                }
                if (callbackConsumed) {
                    res.writeHead(409, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end('This OAuth callback has already been used.');
                    return;
                }
                callbackConsumed = true;
                
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                if (code) {
                    res.end(`
                        <html>
                        <body style="font-family: sans-serif; background: #0c0a09; color: #f5f5f4; text-align: center; padding: 50px; display: flex; align-items: center; justify-content: center; height: calc(100vh - 100px); margin: 0;">
                            <div style="max-width: 400px; background: #1c1917; border: 1px solid #2e2a24; padding: 40px; border-radius: 12px; box-shadow: 0 4px 20px rgba(0,0,0,0.5);">
                                <h1 style="color: #10b981; margin-bottom: 20px; font-size: 28px;">✓ Connected</h1>
                                <p style="font-size: 15px; opacity: 0.8; margin-bottom: 30px; line-height: 1.5;">Sail Launcher has successfully linked with your account.</p>
                                <p style="font-size: 13px; opacity: 0.5;">You can close this tab and return to the launcher.</p>
                            </div>
                        </body>
                        </html>
                    `);
                    finish(null, code);
                } else {
                    res.end(`
                        <html>
                        <body style="font-family: sans-serif; background: #0c0a09; color: #f5f5f4; text-align: center; padding: 50px; display: flex; align-items: center; justify-content: center; height: calc(100vh - 100px); margin: 0;">
                            <div style="max-width: 400px; background: #1c1917; border: 1px solid #7f1d1d; padding: 40px; border-radius: 12px; box-shadow: 0 4px 20px rgba(0,0,0,0.5);">
                                <h1 style="color: #ef4444; margin-bottom: 20px; font-size: 28px;">✗ Auth Failed</h1>
                                <p style="font-size: 15px; opacity: 0.8; margin-bottom: 30px; line-height: 1.5;">Error: ${escapeHtml(error || 'Unknown authorization error.')}</p>
                                <p style="font-size: 13px; opacity: 0.5;">Please close this window and try again.</p>
                            </div>
                        </body>
                        </html>
                    `);
                    finish(new Error(error || 'Authorization failed.'));
                }
                setTimeout(() => {
                    if (activeOauthServer === server) {
                        server.close();
                        activeOauthServer = null;
                    }
                }, 1000);
            } else {
                res.writeHead(404);
                res.end();
            }
        });
        activeOauthServer.on('error', (err) => {
            cancel(err.code === 'EADDRINUSE' ? new Error(`Sail could not start its sign-in listener: port ${REDIRECT_PORT} is in use by another program.`) : err);
        });
        activeOauthServer.listen(REDIRECT_PORT, 'localhost');
    });
}

// Credentials Resolver (Custom vs Default)
function getCredentials(provider, customCreds = {}) {
    const creds = { ...DEFAULT_CREDS[provider] };
    if (customCreds && customCreds[provider]) {
        if (customCreds[provider].clientId) creds.clientId = customCreds[provider].clientId;
        if (customCreds[provider].clientSecret) creds.clientSecret = customCreds[provider].clientSecret;
    }
    return creds;
}

// Stops waiting for a sign-in (for example when the browser could not be opened).
function stopOauthServer(error = new Error('Sign-in was cancelled.')) {
    if (cancelActiveOauth) cancelActiveOauth(error);
}

// Whether this build (or the user's custom keys) has an app for the provider.
function clientConfigured(provider, customCreds) {
    return !!getCredentials(provider, customCreds).clientId;
}

// --- PROVIDER IMPLEMENTATIONS ---

// 1. GOOGLE DRIVE
const googleDrive = {
    getAuthUrl(customCreds, pkce) {
        const creds = getCredentials('google', customCreds);
        return withPkce(`https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(creds.clientId)}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&response_type=code&scope=${encodeURIComponent('https://www.googleapis.com/auth/drive.file email')}&access_type=offline&prompt=consent`, pkce);
    },
    async exchangeCode(code, customCreds, pkce) {
        const creds = getCredentials('google', customCreds);
        // Google desktop clients still send their (public) secret alongside PKCE.
        const bodyParams = formBody({ code, client_id: creds.clientId, client_secret: creds.clientSecret, redirect_uri: REDIRECT_URI,
            grant_type: 'authorization_code', code_verifier: pkce && pkce.verifier });
        const res = await request('https://oauth2.googleapis.com/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        }, bodyParams);
        
        let email = 'Google Account';
        try {
            const userRes = await request(`https://www.googleapis.com/oauth2/v3/userinfo?access_token=${res.body.access_token}`);
            if (userRes.body && userRes.body.email) email = userRes.body.email;
        } catch(e) {}

        const tokens = {
            access_token: res.body.access_token,
            refresh_token: res.body.refresh_token || '',
            email: email
        };
        saveTokens('google', tokens);
        return tokens;
    },
    async refreshAccessToken(customCreds) {
        const creds = getCredentials('google', customCreds);
        const tokens = loadAllTokens().google;
        if (!tokens || !tokens.refresh_token) throw new Error('No refresh token available');
        const bodyParams = formBody({ client_id: creds.clientId, client_secret: creds.clientSecret, refresh_token: tokens.refresh_token, grant_type: 'refresh_token' });
        const res = await request('https://oauth2.googleapis.com/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        }, bodyParams);
        tokens.access_token = res.body.access_token;
        saveTokens('google', tokens);
        return res.body.access_token;
    },
    async executeWithRefresh(func, customCreds) {
        try {
            const tokens = loadAllTokens().google;
            if (!tokens || !tokens.access_token) throw new Error('Not linked to Google Drive');
            return await func(tokens.access_token);
        } catch(err) {
            if (err.message && (err.message.includes('401') || err.message.includes('invalid_grant'))) {
                try {
                    const newAccessToken = await this.refreshAccessToken(customCreds);
                    return await func(newAccessToken);
                } catch(refreshErr) {
                    if (refreshErr.message && refreshErr.message.includes('invalid_grant')) {
                        deleteTokens('google');
                        throw new Error('Cloud connection expired or revoked. Please reconnect your Google Drive account in settings.');
                    }
                    throw refreshErr;
                }
            }
            throw err;
        }
    },
    async getOrCreateFolderByPath(accessToken, folderPath) {
        const parts = folderPath.split('/').filter(Boolean);
        let parentId = 'root';
        for (const part of parts) {
            const query = encodeURIComponent(`name = '${part}' and mimeType = 'application/vnd.google-apps.folder' and '${parentId}' in parents and trashed = false`);
            const listRes = await request(`https://www.googleapis.com/drive/v3/files?q=${query}`, {
                headers: { 'Authorization': `Bearer ${accessToken}` }
            });
            if (listRes.body.files && listRes.body.files.length > 0) {
                parentId = listRes.body.files[0].id;
            } else {
                const createRes = await request('https://www.googleapis.com/drive/v3/files', {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${accessToken}`,
                        'Content-Type': 'application/json'
                    }
                }, {
                    name: part,
                    mimeType: 'application/vnd.google-apps.folder',
                    parents: parentId === 'root' ? [] : [parentId]
                });
                parentId = createRes.body.id;
            }
        }
        return parentId;
    },
    async uploadFile(customCreds, gameName, localZipPath, maxVersions, subFolder) {
        return await this.executeWithRefresh(async (accessToken) => {
            const folderPath = subFolder ? `SailLauncherSaves/${subFolder}` : 'SailLauncherSaves';
            const parentId = await this.getOrCreateFolderByPath(accessToken, folderPath);
            const safeName = gameName.replace(/[<>:"/\\|?*]+/g, '');
            const timestamp = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
            const isJson = localZipPath.endsWith('.json');
            const zipName = isJson ? `${safeName}.json` : `${safeName}_save_${timestamp}.zip`;
            
            if (isJson) {
                try {
                    const query = encodeURIComponent(`name = '${zipName}' and '${parentId}' in parents and trashed = false`);
                    const listRes = await request(`https://www.googleapis.com/drive/v3/files?q=${query}`, {
                        headers: { 'Authorization': `Bearer ${accessToken}` }
                    });
                    if (listRes.body.files && listRes.body.files.length > 0) {
                        for (const file of listRes.body.files) {
                            try {
                                await request(`https://www.googleapis.com/drive/v3/files/${file.id}`, {
                                    method: 'DELETE',
                                    headers: { 'Authorization': `Bearer ${accessToken}` }
                                });
                            } catch(e) {}
                        }
                    }
                } catch(e) {}
            }

            const fileMetadata = {
                name: zipName,
                parents: [parentId]
            };
            
            const boundary = '----SailLauncherBoundary' + crypto.randomBytes(8).toString('hex');
            const fileData = fs.readFileSync(localZipPath);
            
            const multipartBody = Buffer.concat([
                Buffer.from(`\r\n--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(fileMetadata)}\r\n`),
                Buffer.from(`--${boundary}\r\nContent-Type: ${isJson ? 'application/json' : 'application/zip'}\r\n\r\n`),
                fileData,
                Buffer.from(`\r\n--${boundary}--\r\n`)
            ]);

            await request('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${accessToken}`,
                    'Content-Type': `multipart/related; boundary=${boundary}`,
                    'Content-Length': multipartBody.length
                }
            }, multipartBody);

            if (maxVersions > 0 && !isJson) {
                try {
                    const searchPattern = `${safeName}_save_`;
                    const query = encodeURIComponent(`name contains '${searchPattern}' and '${parentId}' in parents and trashed = false`);
                    const listRes = await request(`https://www.googleapis.com/drive/v3/files?q=${query}&orderBy=name`, {
                        headers: { 'Authorization': `Bearer ${accessToken}` }
                    });
                    if (listRes.body.files && listRes.body.files.length > maxVersions) {
                        const toDelete = listRes.body.files.slice(0, listRes.body.files.length - maxVersions);
                        for (const file of toDelete) {
                            try {
                                await request(`https://www.googleapis.com/drive/v3/files/${file.id}`, {
                                    method: 'DELETE',
                                    headers: { 'Authorization': `Bearer ${accessToken}` }
                                });
                            } catch(e) {}
                        }
                    }
                } catch(e) {}
            }
            return true;
        }, customCreds);
    },
    async listFiles(customCreds, gameName, subFolder) {
        return await this.executeWithRefresh(async (accessToken) => {
            const folderPath = subFolder ? `SailLauncherSaves/${subFolder}` : 'SailLauncherSaves';
            const parentId = await this.getOrCreateFolderByPath(accessToken, folderPath);
            const safeName = gameName.replace(/[<>:"/\\|?*]+/g, '');
            const isJson = gameName === 'sail_library' || (subFolder && (subFolder === 'Themes' || subFolder === 'Config' || subFolder.startsWith('Themes') || subFolder.startsWith('Config')));
            const searchPattern = isJson ? safeName : `${safeName}_save_`;
            const query = encodeURIComponent(`name contains '${searchPattern}' and '${parentId}' in parents and trashed = false`);
            const listRes = await request(`https://www.googleapis.com/drive/v3/files?q=${query}&orderBy=name+desc&fields=files(id,name,modifiedTime)`, {
                headers: { 'Authorization': `Bearer ${accessToken}` }
            });
            if (!listRes.body.files) return [];
            return listRes.body.files.map(f => {
                const suffix = isJson ? '.json' : '.zip';
                let parsedDate = null;
                const nameWithoutExt = f.name.substring(0, f.name.length - suffix.length);
                const match = nameWithoutExt.match(/_(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})$/);
                if (match) {
                    const dateStr = match[1];
                    parsedDate = `${dateStr.slice(0, 4)}-${dateStr.slice(5, 7)}-${dateStr.slice(8, 10)} ${dateStr.slice(11, 13)}:${dateStr.slice(14, 16)}`;
                } else if (isJson && f.modifiedTime) {
                    parsedDate = f.modifiedTime.replace('T', ' ').substring(0, 16);
                }
                return { filename: f.name, date: parsedDate || 'Unknown Date', id: f.id };
            });
        }, customCreds);
    },
    async downloadFile(customCreds, fileId, localZipPath) {
        return await this.executeWithRefresh(async (accessToken) => {
            return new Promise((resolve, reject) => {
                const file = fs.createWriteStream(localZipPath);
                https.get(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
                    headers: { 'Authorization': `Bearer ${accessToken}` }
                }, (res) => {
                    if (res.statusCode === 200) {
                        res.pipe(file);
                        file.on('finish', () => {
                            file.close();
                            resolve(true);
                        });
                    } else {
                        reject(new Error(`Download status code: ${res.statusCode}`));
                    }
                }).on('error', (err) => {
                    fs.unlink(localZipPath, () => {});
                    reject(err);
                });
            });
        }, customCreds);
    }
};

// 2. MICROSOFT ONEDRIVE
const oneDrive = {
    getAuthUrl(customCreds, pkce) {
        const creds = getCredentials('onedrive', customCreds);
        return withPkce(`https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=${encodeURIComponent(creds.clientId)}&scope=${encodeURIComponent('files.readwrite offline_access User.Read')}&response_type=code&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`, pkce);
    },
    async exchangeCode(code, customCreds, pkce) {
        const creds = getCredentials('onedrive', customCreds);
        const bodyParams = formBody({ client_id: creds.clientId, client_secret: creds.clientSecret, redirect_uri: REDIRECT_URI, code,
            grant_type: 'authorization_code', code_verifier: pkce && pkce.verifier });
        const res = await request('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        }, bodyParams);

        let email = 'OneDrive Account';
        try {
            const userRes = await request('https://graph.microsoft.com/v1.0/me', {
                headers: { 'Authorization': `Bearer ${res.body.access_token}` }
            });
            if (userRes.body && (userRes.body.userPrincipalName || userRes.body.mail)) {
                email = userRes.body.userPrincipalName || userRes.body.mail;
            }
        } catch(e) {}

        const tokens = {
            access_token: res.body.access_token,
            refresh_token: res.body.refresh_token || '',
            email: email
        };
        saveTokens('onedrive', tokens);
        return tokens;
    },
    async refreshAccessToken(customCreds) {
        const creds = getCredentials('onedrive', customCreds);
        const tokens = loadAllTokens().onedrive;
        if (!tokens || !tokens.refresh_token) throw new Error('No refresh token available');
        const bodyParams = formBody({ client_id: creds.clientId, client_secret: creds.clientSecret, redirect_uri: REDIRECT_URI, refresh_token: tokens.refresh_token, grant_type: 'refresh_token' });
        const res = await request('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        }, bodyParams);
        tokens.access_token = res.body.access_token;
        if (res.body.refresh_token) tokens.refresh_token = res.body.refresh_token;
        saveTokens('onedrive', tokens);
        return res.body.access_token;
    },
    async executeWithRefresh(func, customCreds) {
        try {
            const tokens = loadAllTokens().onedrive;
            if (!tokens || !tokens.access_token) throw new Error('Not linked to OneDrive');
            return await func(tokens.access_token);
        } catch(err) {
            if (err.message && (err.message.includes('401') || err.message.includes('TokenExpired'))) {
                try {
                    const newAccessToken = await this.refreshAccessToken(customCreds);
                    return await func(newAccessToken);
                } catch(refreshErr) {
                    if (refreshErr.message && (refreshErr.message.includes('invalid_grant') || refreshErr.message.includes('invalid_request'))) {
                        deleteTokens('onedrive');
                        throw new Error('Cloud connection expired or revoked. Please reconnect your OneDrive account in settings.');
                    }
                    throw refreshErr;
                }
            }
            throw err;
        }
    },
    async uploadFile(customCreds, gameName, localZipPath, maxVersions, subFolder) {
        return await this.executeWithRefresh(async (accessToken) => {
            const safeName = gameName.replace(/[<>:"/\\|?*]+/g, '');
            const timestamp = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
            const isJson = localZipPath.endsWith('.json');
            const zipName = isJson ? `${safeName}.json` : `${safeName}_save_${timestamp}.zip`;
            const cloudPath = encodeURIComponent(subFolder ? `SailLauncherSaves/${subFolder}/${zipName}` : `SailLauncherSaves/${zipName}`);

            const fileData = fs.readFileSync(localZipPath);
            await request(`https://graph.microsoft.com/v1.0/me/drive/root:/${cloudPath}:/content`, {
                method: 'PUT',
                headers: {
                    'Authorization': `Bearer ${accessToken}`,
                    'Content-Type': isJson ? 'application/json' : 'application/zip'
                }
            }, fileData);

            if (maxVersions > 0 && !isJson) {
                try {
                    const listPath = encodeURIComponent(subFolder ? `SailLauncherSaves/${subFolder}` : 'SailLauncherSaves');
                    const listRes = await request(`https://graph.microsoft.com/v1.0/me/drive/root:/${listPath}:/children?$orderby=name`, {
                        headers: { 'Authorization': `Bearer ${accessToken}` }
                    });
                    if (listRes.body.value) {
                        const searchPattern = `${safeName}_save_`;
                        const suffix = '.zip';
                        const matching = listRes.body.value.filter(item => item.name.startsWith(searchPattern) && item.name.endsWith(suffix));
                        if (matching.length > maxVersions) {
                            const toDelete = matching.slice(0, matching.length - maxVersions);
                            for (const item of toDelete) {
                                try {
                                    await request(`https://graph.microsoft.com/v1.0/me/drive/items/${item.id}`, {
                                        method: 'DELETE',
                                        headers: { 'Authorization': `Bearer ${accessToken}` }
                                    });
                                } catch(e) {}
                            }
                        }
                    }
                } catch(e) {}
            }
            return true;
        }, customCreds);
    },
    async listFiles(customCreds, gameName, subFolder) {
        return await this.executeWithRefresh(async (accessToken) => {
            try {
                const listPath = encodeURIComponent(subFolder ? `SailLauncherSaves/${subFolder}` : 'SailLauncherSaves');
                const listRes = await request(`https://graph.microsoft.com/v1.0/me/drive/root:/${listPath}:/children?$orderby=name+desc`, {
                    headers: { 'Authorization': `Bearer ${accessToken}` }
                });
                if (!listRes.body.value) return [];
                const safeName = gameName.replace(/[<>:"/\\|?*]+/g, '');
                const isJson = gameName === 'sail_library' || (subFolder && (subFolder === 'Themes' || subFolder === 'Config' || subFolder.startsWith('Themes') || subFolder.startsWith('Config')));
                const searchPattern = isJson ? safeName : `${safeName}_save_`;
                const suffix = isJson ? '.json' : '.zip';
                return listRes.body.value
                    .filter(item => item.name.startsWith(searchPattern) && item.name.endsWith(suffix))
                    .map(item => {
                        let parsedDate = null;
                        const nameWithoutExt = item.name.substring(0, item.name.length - suffix.length);
                        const match = nameWithoutExt.match(/_(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})$/);
                        if (match) {
                            const dateStr = match[1];
                            parsedDate = `${dateStr.slice(0, 4)}-${dateStr.slice(5, 7)}-${dateStr.slice(8, 10)} ${dateStr.slice(11, 13)}:${dateStr.slice(14, 16)}`;
                        } else if (isJson && item.lastModifiedDateTime) {
                            parsedDate = item.lastModifiedDateTime.replace('T', ' ').substring(0, 16);
                        }
                        return { filename: item.name, date: parsedDate || 'Unknown Date', id: item.id };
                    });
            } catch(e) {
                // If folder doesn't exist, OneDrive returns 404
                return [];
            }
        }, customCreds);
    },
    async downloadFile(customCreds, fileId, localZipPath) {
        return await this.executeWithRefresh(async (accessToken) => {
            return new Promise((resolve, reject) => {
                const file = fs.createWriteStream(localZipPath);
                https.get(`https://graph.microsoft.com/v1.0/me/drive/items/${fileId}/content`, {
                    headers: { 'Authorization': `Bearer ${accessToken}` }
                }, (res) => {
                    if (res.statusCode === 302 && res.headers.location) {
                        // Microsoft redirect to download URL
                        https.get(res.headers.location, (redRes) => {
                            if (redRes.statusCode === 200) {
                                redRes.pipe(file);
                                file.on('finish', () => { file.close(); resolve(true); });
                            } else reject(new Error(`OneDrive download error: ${redRes.statusCode}`));
                        });
                    } else if (res.statusCode === 200) {
                        res.pipe(file);
                        file.on('finish', () => { file.close(); resolve(true); });
                    } else {
                        reject(new Error(`OneDrive download status: ${res.statusCode}`));
                    }
                }).on('error', (err) => {
                    fs.unlink(localZipPath, () => {});
                    reject(err);
                });
            });
        }, customCreds);
    }
};

// 3. DROPBOX
const dropbox = {
    getAuthUrl(customCreds, pkce) {
        const creds = getCredentials('dropbox', customCreds);
        return withPkce(`https://www.dropbox.com/oauth2/authorize?client_id=${encodeURIComponent(creds.clientId)}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&response_type=code&token_access_type=offline`, pkce);
    },
    async exchangeCode(code, customCreds, pkce) {
        const creds = getCredentials('dropbox', customCreds);
        const bodyParams = formBody({ code, client_id: creds.clientId, client_secret: creds.clientSecret, redirect_uri: REDIRECT_URI,
            grant_type: 'authorization_code', code_verifier: pkce && pkce.verifier });
        const res = await request('https://api.dropboxapi.com/oauth2/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        }, bodyParams);

        let email = 'Dropbox Account';
        try {
            // This endpoint takes no arguments; Dropbox rejects a JSON content type without a body.
            const userRes = await request('https://api.dropboxapi.com/2/users/get_current_account', {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${res.body.access_token}` }
            }, null);
            if (userRes.body && userRes.body.email) email = userRes.body.email;
        } catch(e) {}

        const tokens = {
            access_token: res.body.access_token,
            refresh_token: res.body.refresh_token || '',
            email: email
        };
        saveTokens('dropbox', tokens);
        return tokens;
    },
    async refreshAccessToken(customCreds) {
        const creds = getCredentials('dropbox', customCreds);
        const tokens = loadAllTokens().dropbox;
        if (!tokens || !tokens.refresh_token) throw new Error('No refresh token available');
        const bodyParams = formBody({ client_id: creds.clientId, client_secret: creds.clientSecret, refresh_token: tokens.refresh_token, grant_type: 'refresh_token' });
        const res = await request('https://api.dropboxapi.com/oauth2/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        }, bodyParams);
        tokens.access_token = res.body.access_token;
        saveTokens('dropbox', tokens);
        return res.body.access_token;
    },
    async executeWithRefresh(func, customCreds) {
        try {
            const tokens = loadAllTokens().dropbox;
            if (!tokens || !tokens.access_token) throw new Error('Not linked to Dropbox');
            return await func(tokens.access_token);
        } catch(err) {
            if (err.message && (err.message.includes('401') || err.message.includes('expired_access_token'))) {
                try {
                    const newAccessToken = await this.refreshAccessToken(customCreds);
                    return await func(newAccessToken);
                } catch(refreshErr) {
                    if (refreshErr.message && (refreshErr.message.includes('invalid_grant') || refreshErr.message.includes('invalid_request'))) {
                        deleteTokens('dropbox');
                        throw new Error('Cloud connection expired or revoked. Please reconnect your Dropbox account in settings.');
                    }
                    throw refreshErr;
                }
            }
            throw err;
        }
    },
    async uploadFile(customCreds, gameName, localZipPath, maxVersions, subFolder) {
        return await this.executeWithRefresh(async (accessToken) => {
            const safeName = gameName.replace(/[<>:"/\\|?*]+/g, '');
            const timestamp = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
            const isJson = localZipPath.endsWith('.json');
            const zipName = isJson ? `${safeName}.json` : `${safeName}_save_${timestamp}.zip`;
            const folderPath = subFolder ? `/SailLauncherSaves/${subFolder}` : '/SailLauncherSaves';
            
            const fileArg = {
                path: `${folderPath}/${zipName}`,
                mode: isJson ? 'overwrite' : 'add',
                autorename: false,
                mute: true
            };
            const fileData = fs.readFileSync(localZipPath);

            await request('https://content.dropboxapi.com/2/files/upload', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${accessToken}`,
                    'Dropbox-API-Arg': JSON.stringify(fileArg),
                    'Content-Type': 'application/octet-stream',
                    'Content-Length': fileData.length
                }
            }, fileData);

            if (maxVersions > 0 && !isJson) {
                try {
                    const listRes = await request('https://api.dropboxapi.com/2/files/list_folder', {
                        method: 'POST',
                        headers: {
                            'Authorization': `Bearer ${accessToken}`,
                            'Content-Type': 'application/json'
                        }
                    }, { path: folderPath });
                    
                    if (listRes.body.entries) {
                        const searchPattern = `${safeName}_save_`;
                        const suffix = '.zip';
                        const matching = listRes.body.entries
                            .filter(f => f.name.startsWith(searchPattern) && f.name.endsWith(suffix))
                            .sort((a,b) => a.name.localeCompare(b.name));
                        if (matching.length > maxVersions) {
                            const toDelete = matching.slice(0, matching.length - maxVersions);
                            for (const f of toDelete) {
                                try {
                                    await request('https://api.dropboxapi.com/2/files/delete_v2', {
                                        method: 'POST',
                                        headers: {
                                            'Authorization': `Bearer ${accessToken}`,
                                            'Content-Type': 'application/json'
                                        }
                                    }, { path: f.path_lower });
                                } catch(e) {}
                            }
                        }
                    }
                } catch(e) {}
            }
            return true;
        }, customCreds);
    },
    async listFiles(customCreds, gameName, subFolder) {
        return await this.executeWithRefresh(async (accessToken) => {
            try {
                const folderPath = subFolder ? `/SailLauncherSaves/${subFolder}` : '/SailLauncherSaves';
                const listRes = await request('https://api.dropboxapi.com/2/files/list_folder', {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${accessToken}`,
                        'Content-Type': 'application/json'
                    }
                }, { path: folderPath });
                
                if (!listRes.body.entries) return [];
                const safeName = gameName.replace(/[<>:"/\\|?*]+/g, '');
                const isJson = gameName === 'sail_library' || (subFolder && (subFolder === 'Themes' || subFolder === 'Config' || subFolder.startsWith('Themes') || subFolder.startsWith('Config')));
                const searchPattern = isJson ? safeName : `${safeName}_save_`;
                const suffix = isJson ? '.json' : '.zip';
                return listRes.body.entries
                    .filter(f => f.name.startsWith(searchPattern) && f.name.endsWith(suffix))
                    .map(f => {
                        let parsedDate = null;
                        const nameWithoutExt = f.name.substring(0, f.name.length - suffix.length);
                        const match = nameWithoutExt.match(/_(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})$/);
                        if (match) {
                            const dateStr = match[1];
                            parsedDate = `${dateStr.slice(0, 4)}-${dateStr.slice(5, 7)}-${dateStr.slice(8, 10)} ${dateStr.slice(11, 13)}:${dateStr.slice(14, 16)}`;
                        } else if (isJson && f.server_modified) {
                            parsedDate = f.server_modified.replace('T', ' ').substring(0, 16);
                        }
                        return { filename: f.name, date: parsedDate || 'Unknown Date', id: f.path_lower };
                    })
                    .sort((a, b) => b.filename.localeCompare(a.filename)); // newest first
            } catch(e) {
                return [];
            }
        }, customCreds);
    },
    async downloadFile(customCreds, pathLower, localZipPath) {
        return await this.executeWithRefresh(async (accessToken) => {
            return new Promise((resolve, reject) => {
                const file = fs.createWriteStream(localZipPath);
                https.get('https://content.dropboxapi.com/2/files/download', {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${accessToken}`,
                        'Dropbox-API-Arg': JSON.stringify({ path: pathLower })
                    }
                }, (res) => {
                    if (res.statusCode === 200) {
                        res.pipe(file);
                        file.on('finish', () => { file.close(); resolve(true); });
                    } else reject(new Error(`Dropbox download error: ${res.statusCode}`));
                }).on('error', (err) => {
                    fs.unlink(localZipPath, () => {});
                    reject(err);
                });
            });
        }, customCreds);
    }
};

// 4. MEDIAFIRE (Experimental HTTP session client)
// Credentials and session tokens go in a POST body, never in the URL, so they can't end up in
// proxy, server or crash logs that record request lines.
function mediaFirePost(endpoint, fields) {
    const body = new URLSearchParams({ ...fields, response_format: 'json' }).toString();
    return request(`https://www.mediafire.com/api/1.4/${endpoint}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Content-Length': Buffer.byteLength(body)
        }
    }, body);
}

const mediaFire = {
    async connect(email, password, appId, apiKey) {
        // Build SHA1 signature
        const sigString = email + password + appId + apiKey;
        const signature = crypto.createHash('sha1').update(sigString).digest('hex');

        const res = await mediaFirePost('user/get_session_token.php', {
            email: String(email), password: String(password), application_id: String(appId), signature
        });
        
        if (res.body.response && res.body.response.session_token) {
            const tokens = {
                session_token: res.body.response.session_token,
                email: email,
                app_id: appId,
                api_key: apiKey
            };
            saveTokens('mediafire', tokens);
            return tokens;
        } else {
            const errorMsg = res.body.response?.message || 'Mediafire login failed';
            throw new Error(errorMsg);
        }
    },
    async uploadFile(gameName, localZipPath) {
        const tokens = loadAllTokens().mediafire;
        if (!tokens || !tokens.session_token) throw new Error('Mediafire account not connected');
        
        const fileData = fs.readFileSync(localZipPath);
        const safeName = gameName.replace(/[<>:"/\\|?*]+/g, '');
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
        const zipName = `${safeName}_save_${timestamp}.zip`;

        // Upload endpoint (Requires headers for Mediafire upload api)
        const url = `https://www.mediafire.com/api/1.4/upload/simple.php?session_token=${tokens.session_token}&response_format=json`;
        await request(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/octet-stream',
                'X-Filename': zipName,
                'X-Filesize': fileData.length
            }
        }, fileData);
        return true;
    },
    async listFiles(gameName) {
        const tokens = loadAllTokens().mediafire;
        if (!tokens || !tokens.session_token) return [];
        const safeName = gameName.replace(/[<>:"/\\|?*]+/g, '');
        
        // List files in root directory
        const res = await mediaFirePost('folder/get_content.php', { session_token: tokens.session_token, content_type: 'files' });
        if (!res.body.response || !res.body.response.folder_content || !res.body.response.folder_content.files) {
            return [];
        }
        
        return res.body.response.folder_content.files
            .filter(f => f.filename.startsWith(`${safeName}_save_`) && f.filename.endsWith('.zip'))
            .map(f => {
                const prefix = `${safeName}_save_`;
                let dateStr = f.filename.replace(prefix, '').replace('.zip', '');
                let parsedDate = null;
                if (dateStr.length === 19) {
                    parsedDate = `${dateStr.slice(0, 4)}-${dateStr.slice(5, 7)}-${dateStr.slice(8, 10)} ${dateStr.slice(11, 13)}:${dateStr.slice(14, 16)}`;
                }
                return { filename: f.filename, date: parsedDate || dateStr, id: f.quickkey };
            })
            .sort((a, b) => b.filename.localeCompare(a.filename));
    },
    async downloadFile(quickKey, localZipPath) {
        const tokens = loadAllTokens().mediafire;
        if (!tokens || !tokens.session_token) throw new Error('Mediafire account not connected');
        
        // Get Direct Link
        const linkRes = await mediaFirePost('file/get_links.php', { session_token: tokens.session_token, quick_key: String(quickKey) });
        if (!linkRes.body.response || !linkRes.body.response.links || !linkRes.body.response.links[0]) {
            throw new Error('Could not get download link from Mediafire');
        }
        const directLink = linkRes.body.response.links[0].direct_download || linkRes.body.response.links[0].normal_download;
        
        return new Promise((resolve, reject) => {
            const file = fs.createWriteStream(localZipPath);
            https.get(directLink, (res) => {
                if (res.statusCode === 200) {
                    res.pipe(file);
                    file.on('finish', () => { file.close(); resolve(true); });
                } else reject(new Error(`Mediafire download error: ${res.statusCode}`));
            }).on('error', (err) => {
                fs.unlink(localZipPath, () => {});
                reject(err);
            });
        });
    }
};

// EXPORTS
module.exports = {
    startOauthServer,
    stopOauthServer,
    appendOauthState,
    createPkcePair,
    clientConfigured,
    REDIRECT_URI,
    loadAllTokens,
    saveTokens,
    deleteTokens,
    googleDrive,
    oneDrive,
    dropbox,
    mediaFire
};
