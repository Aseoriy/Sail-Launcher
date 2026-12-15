'use strict';

// Checks that run before Sail commits disk space or touches the game folder:
// - is there room for the download, and later for what the archives unpack to,
// - are zip / 7z archives intact (7-Zip "t") before anything is extracted.
// Failing early with "needs X, you have Y" beats failing at 90 percent.

const fs = require('node:fs');
const path = require('node:path');

// Headroom kept free beyond the payload, so Windows and other programs never hit a full disk.
const RESERVE_BYTES = 256 * 1024 * 1024;
// Archives 7-Zip can test and list here. RAR goes through node-unrar-js, which checks CRCs while extracting.
const SEVEN_ZIP_TESTABLE = /\.(zip|7z)(\.001)?$/i;

function formatSpace(bytes) {
    const value = Math.max(0, Number(bytes) || 0);
    if (value >= 1024 ** 3) return (value / 1024 ** 3).toFixed(1) + ' GB';
    if (value >= 1024 ** 2) return Math.ceil(value / 1024 ** 2) + ' MB';
    return Math.ceil(value / 1024) + ' KB';
}

// Free bytes on the drive that holds `target` (the nearest folder that exists).
function freeBytes(target, statfs = fs.statfsSync) {
    let current = path.resolve(String(target || '.'));
    for (let depth = 0; depth < 64; depth++) {
        try {
            const stats = statfs(current);
            return Number(stats.bavail) * Number(stats.bsize);
        } catch (error) {
            if (!error || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) return null;
            const parent = path.dirname(current);
            if (parent === current) return null;
            current = parent;
        }
    }
    return null;
}

// The game's own size and the margin Sail keeps free are reported separately, so a 42 MB
// game doesn't read as "needs 297 MB".
function notEnoughSpaceError(neededBytes, availableBytes, purpose, reserveBytes = 0) {
    const margin = reserveBytes > 0 ? `, plus ${formatSpace(reserveBytes)} Sail keeps free on the drive,` : '';
    const error = new Error(`Not enough disk space ${purpose}: it needs ${formatSpace(neededBytes)}${margin} and the drive has ${formatSpace(availableBytes)} free. Free up space or choose another download folder in Downloads settings, then use Retry.`);
    error.diskSpace = true;
    error.neededBytes = neededBytes;
    error.reserveBytes = reserveBytes;
    error.availableBytes = availableBytes;
    return error;
}

// Throws when `neededBytes` (plus the reserve) doesn't fit. Unknown sizes or an unreadable
// drive never block: the transfer itself still reports a full disk.
function ensureFreeSpace(target, neededBytes, purpose, { statfs, reserve = RESERVE_BYTES } = {}) {
    const needed = Number(neededBytes);
    if (!Number.isFinite(needed) || needed <= 0) return;
    const available = freeBytes(target, statfs);
    if (available === null) return;
    if (available < needed + reserve) throw notEnoughSpaceError(needed, available, purpose, reserve);
}

// Uncompressed total from the summary line of `7z l` ("<size> <packed> 12 files, 3 folders").
function parseSevenZipListTotal(output) {
    const lines = String(output || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    for (let index = lines.length - 1; index >= 0; index--) {
        const match = lines[index].match(/(\d+)\s+(?:\d+\s+)?\d+ files?(?:, \d+ folders?)?$/);
        if (match) return Number(match[1]);
    }
    return null;
}

// 7-Zip prompts for a password on encrypted archives; a dummy one makes it fail fast instead.
const NO_PROMPT_PASSWORD = '-psail-no-password';
const PASSWORD_PROBLEM = /wrong password|encrypted|can not open encrypted/i;

async function testArchive(sevenZip, archivePath, run, work) {
    try {
        await run(sevenZip, ['t', archivePath, '-y', NO_PROMPT_PASSWORD], work, { captureStdout: true });
        return { ok: true };
    } catch (error) {
        if (/cancel/i.test(error && error.message || '')) throw error;
        const output = [error && error.message, error && error.stderr, error && error.stdout].map(value => String(value || '')).join('\n');
        // A password-protected archive isn't damaged; leave it to extraction as before.
        if (PASSWORD_PROBLEM.test(output)) return { ok: true, skipped: 'password' };
        // 7-Zip's own words for the problem, never a line that carries a path.
        const reason = output.split(/\r?\n/).map(line => line.trim())
            .find(line => /crc failed|data error|headers error|unexpected end|is not archive|can ?not open|checksum|corrupt/i.test(line) && !/[\\/]/.test(line));
        return { ok: false, detail: reason ? reason.replace(/^ERROR:\s*/i, '').slice(0, 160) : '' };
    }
}

async function unpackedBytes(sevenZip, archivePath, run, work, listRar) {
    try {
        if (/\.rar$/i.test(archivePath)) return listRar ? await listRar(archivePath, work) : null;
        const result = await run(sevenZip, ['l', archivePath, NO_PROMPT_PASSWORD], work, { captureStdout: true });
        return parseSevenZipListTotal(result && result.stdout);
    } catch (error) {
        if (/cancel/i.test(error && error.message || '')) throw error;
        return null;
    }
}

// Runs before extraction. Returns { ok: true } or { ok: false, message } explaining what to do.
async function checkArchivesBeforeExtract({ archives, destination, sevenZip, run, listRar = null, work = null, statfs, reserve }) {
    let total = 0;
    let totalKnown = true;
    for (const archive of archives) {
        if (work) await work.checkpoint();
        if (SEVEN_ZIP_TESTABLE.test(archive)) {
            const tested = await testArchive(sevenZip, archive, run, work);
            if (!tested.ok) {
                return {
                    ok: false, damaged: true,
                    message: `The downloaded archive ${path.basename(archive)} is damaged (it failed 7-Zip's integrity test${tested.detail ? ': ' + tested.detail : ''}), so Sail didn't extract it. Use Retry to download it again, or try another host.`
                };
            }
        }
        const bytes = await unpackedBytes(sevenZip, archive, run, work, listRar);
        if (Number.isFinite(bytes) && bytes >= 0) total += bytes; else totalKnown = false;
    }
    if (total > 0) {
        try {
            ensureFreeSpace(destination, total, 'to extract this game', { statfs, reserve });
        } catch (error) {
            return { ok: false, diskSpace: true, message: error.message.replace('then use Retry.', 'then extract the archive from the game folder.') };
        }
    }
    return { ok: true, unpackedBytes: totalKnown ? total : null };
}

module.exports = {
    RESERVE_BYTES,
    checkArchivesBeforeExtract,
    ensureFreeSpace,
    formatSpace,
    freeBytes,
    notEnoughSpaceError,
    parseSevenZipListTotal,
    testArchive
};
