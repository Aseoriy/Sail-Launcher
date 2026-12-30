'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runOwnedChildProcess } = require('./ownedChildProcess');

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Renames, also to another drive. A file that another program holds for a moment gets a few tries. */
async function move(from, to) {
    await fs.promises.mkdir(path.dirname(to), { recursive: true });
    for (let tries = 0; ; tries += 1) {
        try { return await fs.promises.rename(from, to); } catch (error) {
            if (error.code === 'EXDEV') {
                await fs.promises.cp(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
                return fs.promises.rm(from, { recursive: true, force: true });
            }
            if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || tries >= 4) throw error;
            await pause(250);
        }
    }
}

async function scratchBeside(folder) {
    try { return await fs.promises.mkdtemp(path.join(path.dirname(folder), 'sail-restore-')); }
    catch (_) { return fs.promises.mkdtemp(path.join(os.tmpdir(), 'sail-restore-')); }
}

/**
 * Unpacks a backup into a folder on Windows. Everything is unpacked elsewhere first, then file by file put in place.
 * When one file is in use, the files already replaced go back, so a failed restore leaves the folder as it was.
 * (Expand-Archive removed what it had written and could not bring back what was there before.)
 */
async function restoreArchive(archivePath, destination, binaryPath) {
    await fs.promises.mkdir(destination, { recursive: true });
    const root = await fs.promises.realpath(destination);
    const scratch = await scratchBeside(root), unpacked = path.join(scratch, 'new'), before = path.join(scratch, 'before');
    const done = [];
    let keepScratch = false;
    try {
        await fs.promises.mkdir(unpacked);
        await runOwnedChildProcess(binaryPath, ['x', '-y', '-spd', `-o${unpacked}`, '--', archivePath], null, { spawnOptions: { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true } });
        const place = async relative => {
            for (const entry of await fs.promises.readdir(path.join(unpacked, relative), { withFileTypes: true })) {
                const name = path.join(relative, entry.name), target = path.join(root, name);
                if (entry.isSymbolicLink()) throw new Error('The backup contains a link, which Sail does not restore.');
                const there = await fs.promises.lstat(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
                if (entry.isDirectory()) {
                    // A linked folder inside the game could point anywhere; never write through it.
                    if (there && there.isSymbolicLink()) throw new Error('The restore target leaves the game folder through a link.');
                    if (!there) await fs.promises.mkdir(target);
                    else if (!there.isDirectory()) throw new Error(`A file is where the folder ${name} belongs.`);
                    await place(name);
                    continue;
                }
                const step = { name, moved: false, placed: false };
                done.push(step);
                if (there) { await move(target, path.join(before, name)); step.moved = true; }
                await move(path.join(unpacked, name), target);
                step.placed = true;
            }
        };
        await place('');
    } catch (error) {
        for (const step of done.reverse()) {
            try {
                if (step.placed) await fs.promises.rm(path.join(root, step.name), { force: true });
                if (step.moved) await move(path.join(before, step.name), path.join(root, step.name));
            } catch (undoError) {
                keepScratch = true;
                console.error('Restore could not put a file back; it is kept in', before, undoError.message);
            }
        }
        throw error;
    } finally {
        if (!keepScratch) await fs.promises.rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
    return { restored: done.length };
}

module.exports = { restoreArchive };
