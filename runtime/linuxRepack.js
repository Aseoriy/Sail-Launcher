'use strict';
// FitGirl repacks on Linux: their setup runs silently in the game's own Proton environment, as it does on Windows.
const fs = require('node:fs'), path = require('node:path');
const { runOwnedWorker } = require('./ownedWorker');
const WORKER = path.join(__dirname, 'downloadPreparationWorker.js');

// Only a setup made with Inno Setup knows the silent switches, and only a repack has its data in fg-*.bin files.
function isRepackSetup(file) {
    if (!fs.readdirSync(path.dirname(file)).some(name => /^fg-.+\.bin$/i.test(name))) return false;
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW), bytes = Buffer.alloc(1024 * 1024);
    // The Unicode edition, which repacks use, has its own name in two bytes per letter.
    try { const start = bytes.subarray(0, fs.readSync(fd, bytes, 0, bytes.length, 0)); return ['latin1', 'utf16le'].some(kind => ['InnoSetup', 'Inno Setup'].some(name => start.includes(Buffer.from(name, kind)))); } finally { fs.closeSync(fd); }
}
// A new folder of its own, so a broken install can be removed without touching the download.
function createTarget(folder) {
    for (let index = 1; index < 100; index++) {
        const target = path.join(folder, index === 1 ? '_game' : `_game-${index}`);
        try { fs.mkdirSync(target, { mode: 0o700 }); return target; } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    throw Error('Too many unfinished installs in this download folder.');
}
const work = { setStop: async () => {} };
const run = (operation, dir, extra = {}, onProgress = null) => runOwnedWorker(WORKER, { operation, dir, ...extra }, work, { onProgress });
const share = (done, total) => total > 0 ? Math.max(0, Math.min(99, Math.floor(done * 100 / total))) : null;

async function unpackedBytes(target) { return Number((await run('directory-size', target)).bytes) || 0; }
// Compares the game with the list the repack brings, then finds its program.
async function check(target, gameName, onProgress = () => {}) {
    const result = await run('verify-install', target, {}, onProgress);
    const wrong = [...result.damaged, ...result.missing.filter(name => /\.(?:exe|dll)$/i.test(name))];
    if (wrong.length) throw Error(`${wrong.length === 1 ? 'a game file is' : wrong.length + ' game files are'} damaged or missing: ${wrong.slice(0, 3).join(', ')}`);
    const { exePath } = await run('scan-payload', target, { gameName });
    if (!exePath) throw Error('no game program was found afterwards');
    return exePath;
}
const cleanSource = (folder, keepDir) => run('clean-repack-source', folder, { keepDir });
module.exports = { isRepackSetup, createTarget, unpackedBytes, check, cleanSource, share };
