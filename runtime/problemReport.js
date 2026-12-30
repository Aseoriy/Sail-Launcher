'use strict';

// Settings -> System -> Report a problem. The main process puts the report together and keeps it, the window shows it
// word for word, and only the prepared text the person looked at is sent.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cleanReportText } = require('./reportPrivacy');

const MAX_MESSAGE = 4000;
const MAX_CONTACT = 200;
const MAX_LOG_CHARS = 120000;
const TIMEOUT_MS = 30000;

function reportError(message, code) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function readTail(file, maxChars) {
    try {
        const text = fs.readFileSync(file, 'utf8');
        if (text.length <= maxChars) return text.trim();
        const tail = text.slice(-maxChars);
        return tail.slice(tail.indexOf('\n') + 1).trim();
    } catch (_) { return ''; }
}

function installedPlugins(directory) {
    let folders = [];
    try { folders = fs.readdirSync(directory, { withFileTypes: true }); } catch (_) { return []; }
    return folders.filter(entry => entry.isDirectory()).slice(0, 100).flatMap(entry => {
        try {
            const manifest = JSON.parse(fs.readFileSync(path.join(directory, entry.name, 'plugin.json'), 'utf8').replace(/^\uFEFF/, ''));
            return [`${String(manifest.name || entry.name).slice(0, 80)} ${String(manifest.version || '').slice(0, 20)}`.trim()];
        } catch (_) { return []; }
    });
}

function createProblemReports({ app, log, fetch, endpoint, publishableKey, platform = process.platform }) {
    let draft = null;

    function prepare() {
        const userData = app.getPath('userData');
        const details = [
            `Sail ${app.getVersion()}${app.isPackaged ? '' : ' (from source)'}`,
            `System: ${typeof os.version === 'function' ? os.version() : platform} (${os.release()}, ${process.arch})`,
            platform === 'linux' ? `Desktop: ${process.env.XDG_CURRENT_DESKTOP || 'unknown'}, ${process.env.XDG_SESSION_TYPE || 'unknown session'}` : '',
            `Memory: ${Math.round(os.totalmem() / 1024 ** 3)} GB`
        ].filter(Boolean).join('\n');
        const plugins = installedPlugins(path.join(userData, 'plugins'));
        const sections = [
            ['Plugins', plugins.join('\n') || 'None'],
            ['Last game session', readTail(path.join(userData, 'runtime', 'activity-last-session.json'), 2000)],
            ['Sign-in events', readTail(path.join(userData, 'auth-diagnostics.log'), 6000)],
            ['Errors and warnings', log.read(MAX_LOG_CHARS).trim() || 'None recorded yet']
        ].filter(([, text]) => text);
        draft = {
            id: crypto.randomUUID(),
            appVersion: app.getVersion(),
            platform,
            details: cleanReportText(details).slice(0, 4000),
            logs: cleanReportText(sections.map(([title, text]) => `=== ${title} ===\n${text}`).join('\n\n'))
        };
        return { id: draft.id, details: draft.details, logs: draft.logs };
    }

    async function send(payload) {
        const input = payload && typeof payload === 'object' ? payload : {};
        // The id stays the same on a second try, so an answer that got lost can't turn into two reports.
        if (!draft || input.id !== draft.id) throw reportError('This report is out of date. Close the window and open it again.', 'SAIL_REPORT_STALE');
        const message = typeof input.message === 'string' ? input.message.trim() : '';
        const contact = typeof input.contact === 'string' ? input.contact.trim() : '';
        if (!message) throw reportError('Write what went wrong first.', 'SAIL_REPORT_EMPTY');
        if (message.length > MAX_MESSAGE || contact.length > MAX_CONTACT) throw reportError('That text is too long.', 'SAIL_REPORT_TOO_LONG');
        const { logs, ...report } = draft;
        let response;
        try {
            response = await fetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', apikey: publishableKey },
                credentials: 'omit',
                body: JSON.stringify({ ...report, message, contact, ...(input.includeLogs === true ? { logs } : {}) }),
                signal: AbortSignal.timeout(TIMEOUT_MS)
            });
        } catch (_) {
            throw reportError('Sail could not reach the server. Your text is still here, so you can try again.', 'SAIL_REPORT_OFFLINE');
        }
        if (response.status === 429) throw reportError('Too many reports were sent just now. Try again in an hour.', 'SAIL_REPORT_LIMITED');
        const result = response.ok ? await response.json().catch(() => null) : null;
        if (!result || result.ok !== true) throw reportError('The report could not be delivered. Your text is still here, so you can try again.', 'SAIL_REPORT_FAILED');
        draft = null;
        return { ok: true };
    }

    return { prepare, send };
}

function registerProblemReportIpc({ ipcMain, ...options }) {
    const reports = createProblemReports(options);
    ipcMain.handle('problem-report-prepare', () => reports.prepare());
    // Errors go back as a value: Electron puts its own words around a thrown one.
    ipcMain.handle('problem-report-send', async (_event, payload) => {
        try { return await reports.send(payload); }
        catch (error) { return { ok: false, error: error.message, code: error.code || '' }; }
    });
}

module.exports = { MAX_CONTACT, MAX_MESSAGE, createProblemReports, registerProblemReportIpc };
