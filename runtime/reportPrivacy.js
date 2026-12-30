'use strict';

// Takes personal details out of text before it is written to Sail's log or put in a problem report.
const os = require('os');

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function deviceNames() {
    let user = '';
    try { user = os.userInfo().username; } catch (_) { /* Some Linux containers have no user entry. */ }
    return { home: os.homedir(), names: [user, os.hostname()] };
}

function cleanReportText(value, { home, names } = deviceNames()) {
    let text = String(value == null ? '' : value);
    if (home) {
        // C:\Users\me, C:/Users/me, C:\\Users\\me (inside JSON) and C:/Users/some%20one (inside file links).
        const variants = [home, encodeURI(home.replace(/\\/g, '/'))];
        for (const variant of variants) {
            const pattern = variant.split(/[\\/]+/).map(escapeRegExp).join('[\\\\/]+');
            text = text.replace(new RegExp(pattern, 'gi'), '~');
        }
    }
    text = text
        .replace(/([a-z]:[\\/]+users[\\/]+)[^\\/:*?"<>|\r\n]+/gi, '$1[user]')
        .replace(/((?:^|[\s"'(=:])\/(?:var\/)?home\/)[^/\s"']+/g, '$1[user]')
        // Only the site stays: the rest of a link can carry a file name, an account or a key.
        .replace(/\b((?:https?|wss?|ftp):\/\/)(?:[^\s/@"'<>]*@)?([^\s/?#"'<>)\]]+)[^\s"'<>)\]]*/gi, '$1$2/…')
        .replace(/\bmagnet:\?[^\s"'<>]+/gi, 'magnet:[removed]')
        .replace(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi, '[email]')
        .replace(/\b(bearer|basic)\s+[a-z0-9._~+/=-]{6,}/gi, '$1 [removed]')
        .replace(/((?:token|secret|api[_-]?key|password|passwd|cookie|credential|authorization)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}]+(?: \[removed\])?)/gi, '$1[removed]')
        .replace(/[A-Za-z0-9_-]{24,}(?:\.[A-Za-z0-9_-]{6,}){1,2}/g, '[removed]')
        .replace(/\b(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{32,}\b/g, '[removed]')
        .replace(/\b7656119\d{10}\b/g, '[steam id]')
        .replace(/(?<![\d.])(?!127\.)(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g, '[ip]');
    for (const name of names || []) {
        if (!name || name.length < 3) continue;
        text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, 'giu'), '[user]');
    }
    return text;
}

module.exports = { cleanReportText };
