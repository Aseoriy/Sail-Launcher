'use strict';

// Covers and folder icons can come from a link instead of a file on this PC. The picture is downloaded once into
// Sail's own image folder and then used like a picked file, so it still shows offline, the library never loads
// pictures from other sites while you browse, and the small copy that syncs with a game is made the usual way.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const IMAGE_LINK_CHANNEL = 'image-from-link';
const IMAGE_FOLDER = 'SailImages';
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const TIMEOUT_MS = 20000;

function linkError(message, code = 'SAIL_IMAGE_LINK_INVALID') {
    const error = new Error(message);
    error.code = code;
    return error;
}

function parseImageLink(raw) {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) throw linkError('Paste a link to a picture.');
    if (text.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(text)) throw linkError('That link is too long or has spaces in it.');
    let url;
    try { url = new URL(text); } catch (_) { throw linkError('That is not a valid link.'); }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw linkError('Only http:// and https:// links can be used for pictures.');
    if (url.username || url.password) throw linkError('Links with a username or password in them can\'t be used.');
    url.hash = '';
    return url;
}

// The file decides, not the address or the server's word for it. SVG is left out on purpose: it can carry scripts.
function imageExtension(bytes) {
    const b = bytes;
    const ascii = (start, text) => b.length >= start + text.length && b.toString('latin1', start, start + text.length) === text;
    if (b.length >= 8 && b[0] === 0x89 && ascii(1, 'PNG\r\n\x1a\n')) return 'png';
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
    if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'gif';
    if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'webp';
    if (ascii(4, 'ftyp') && (ascii(8, 'avif') || ascii(8, 'avis'))) return 'avif';
    if (b.length >= 26 && ascii(0, 'BM')) return 'bmp';
    if (b.length >= 6 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0 && (b[4] || b[5])) return 'ico';
    return '';
}

async function readLimited(response, limit) {
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > limit) throw linkError('That picture is bigger than 15 MB.', 'SAIL_IMAGE_LINK_TOO_LARGE');
    if (!response.body || typeof response.body.getReader !== 'function') {
        const whole = Buffer.from(await response.arrayBuffer());
        if (whole.length > limit) throw linkError('That picture is bigger than 15 MB.', 'SAIL_IMAGE_LINK_TOO_LARGE');
        return whole;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > limit) {
            try { await reader.cancel(); } catch (_) { /* Already stopping. */ }
            throw linkError('That picture is bigger than 15 MB.', 'SAIL_IMAGE_LINK_TOO_LARGE');
        }
        chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
}

async function downloadImageLink(raw, { fetch, folder, timeoutMs = TIMEOUT_MS, maxBytes = MAX_IMAGE_BYTES }) {
    const url = parseImageLink(raw);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let bytes;
    try {
        let response;
        try {
            response = await fetch(url.href, {
                redirect: 'follow',
                signal: controller.signal,
                headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8' }
            });
        } catch (error) {
            throw linkError(controller.signal.aborted ? 'The link took too long to answer.' : 'The link could not be reached. Check that it is right and that you are online.',
                'SAIL_IMAGE_LINK_UNREACHABLE');
        }
        const landed = response.url ? new URL(response.url) : url;
        if (landed.protocol !== 'https:' && landed.protocol !== 'http:') throw linkError('The link sent Sail somewhere that is not a web address.');
        if (!response.ok) throw linkError(`The link answered with an error (${response.status}).`, 'SAIL_IMAGE_LINK_UNREACHABLE');
        bytes = await readLimited(response, maxBytes);
    } finally {
        clearTimeout(timer);
    }
    const extension = imageExtension(bytes);
    if (!extension) throw linkError('That link is not a picture. Use a direct link to a PNG, JPEG, WebP, GIF, AVIF, BMP, or ICO file (right-click the picture and copy its image address).', 'SAIL_IMAGE_LINK_NOT_IMAGE');
    // Named by its contents, so the same picture linked twice is stored once.
    const name = `${crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 32)}.${extension}`;
    const destination = path.join(folder, name);
    fs.mkdirSync(folder, { recursive: true });
    if (!fs.existsSync(destination)) {
        const temporary = `${destination}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        try {
            fs.writeFileSync(temporary, bytes, { mode: 0o644 });
            fs.renameSync(temporary, destination);
        } finally {
            try { fs.unlinkSync(temporary); } catch (_) { /* Moved into place. */ }
        }
    }
    return { path: destination, bytes: bytes.length, type: extension };
}

function registerImageLinkIpc({ ipcMain, net, app }) {
    const folder = () => path.join(app.getPath('userData'), IMAGE_FOLDER);
    ipcMain.handle(IMAGE_LINK_CHANNEL, (_event, payload) => {
        const url = payload && typeof payload === 'object' ? payload.url : payload;
        return downloadImageLink(url, { fetch: (target, options) => net.fetch(target, options), folder: folder() });
    });
}

module.exports = { IMAGE_FOLDER, IMAGE_LINK_CHANNEL, MAX_IMAGE_BYTES, downloadImageLink, imageExtension, parseImageLink, registerImageLinkIpc };
