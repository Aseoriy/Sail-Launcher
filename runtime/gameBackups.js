'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { gameFolderOf } = require('./folderSize');

const inside = (folder, target) => { const relative = path.relative(folder, target); return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative); };

/**
 * Where a game's own folder and its backup zips are. Works from the saved places alone, so a backup can also be found
 * and restored when the game's files are gone. `older`: where Sail before 6.6.0 put them, when that is another place.
 */
function backupPlaces({ program, installRoot = '' }) {
    const own = path.dirname(program);
    // Unreal's real program lies three folders deep: Game/Project/Binaries/Win64. Only two deep it is the folder of all
    // games, so while the files are there they decide; the guess is for finding the backup of a game that is gone.
    const gameDir = installRoot && inside(installRoot, program) ? installRoot
        : fs.existsSync(own) ? gameFolderOf(program, os.homedir())
        : /[\\/]Binaries[\\/](Win64|Win32|WinGDK|Linux)$/i.test(own) ? path.resolve(own, '..', '..', '..') : own;
    const place = folder => ({ gameDir: folder, backupDir: path.dirname(folder) });
    return { ...place(gameDir), older: gameDir === own ? null : place(own) };
}

/** A folder that holds more than one game, or the person's own files, is not a game's folder. */
function assertOneGameFolder(gameDir, home = os.homedir(), action = 'backed up') {
    const at = path.resolve(gameDir).toLowerCase();
    const shared = [path.parse(gameDir).root, ...['', 'Desktop', 'Downloads', 'Documents', 'Games', 'Applications', '.local/bin', 'bin'].map(name => path.join(home, name)),
        '/usr', '/usr/bin', '/usr/local/bin', '/usr/games', '/opt', '/bin'];
    if (shared.some(folder => path.resolve(folder).toLowerCase() === at) || inside(path.resolve(gameDir), path.resolve(home))) {
        throw new Error(`This game's program is directly in ${gameDir}, together with other things. Move the game into a folder of its own first, so only the game is ${action}.`);
    }
}

/** Moves a file, also to another drive. */
function moveFile(from, to) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try { fs.renameSync(from, to); } catch (error) {
        if (error.code !== 'EXDEV') throw error;
        fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
        fs.unlinkSync(from);
    }
}

/** Windows: the hidden files in a folder, relative. Fails when they can't be listed. */
function hiddenFiles(root) {
    return new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
        "$ErrorActionPreference = 'Stop'", '[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false',
        'Get-ChildItem -LiteralPath $env:SAIL_HIDDEN_ROOT -Recurse -Force -File | Where-Object { $_.Attributes -band [IO.FileAttributes]::Hidden } | ForEach-Object { $_.FullName }'
    ].join('; ')], { windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, SAIL_HIDDEN_ROOT: root } },
    (error, output) => error ? reject(error) : resolve(output.split(/\r?\n/).filter(Boolean).map(file => path.relative(root, file)))));
}

/**
 * Puts files that are not part of the restored save in a folder of Sail's, so the save is exactly the chosen version
 * and nothing is deleted. `names`: the files of the version, relative. Returns how many files were moved.
 * `hidden`: files that stay, because zips made on Windows before 6.6.0 left hidden files out.
 */
function setAsideOtherFiles(root, names, asideRoot, { keep = [], hidden = [], platform = process.platform } = {}) {
    const fold = name => platform === 'win32' ? name.split(/[\\/]/).join('/').toLowerCase() : name;
    const known = new Set(names.map(fold)), stays = new Set(hidden.map(fold));
    // Every file of the version is there now. If one isn't, its name reads differently here, and nothing can be compared.
    if (!known.size || names.some(name => !fs.existsSync(path.join(root, name)))) return 0;
    // The game itself lies in this folder.
    if (keep.some(item => item && (path.resolve(item) === path.resolve(root) || inside(root, item)))) return 0;
    const others = [], folders = [];
    const walk = at => {
        for (const entry of fs.readdirSync(path.join(root, at), { withFileTypes: true })) {
            const name = at ? path.join(at, entry.name) : entry.name;
            if (entry.isDirectory()) { walk(name); folders.push(name); }
            else if (entry.isFile() && !known.has(fold(name)) && !stays.has(fold(name))) others.push(name);
        }
    };
    walk('');
    const touched = new Set();
    for (const name of others) {
        moveFile(path.join(root, name), path.join(asideRoot, name));
        for (let at = path.dirname(name); at !== '.'; at = path.dirname(at)) touched.add(at);
    }
    for (const folder of folders) if (touched.has(folder)) { try { fs.rmdirSync(path.join(root, folder)); } catch (_) { /* not empty */ } }
    return others.length;
}

/** Keeps the newest few of the folders `setAsideOtherFiles` filled. Their files are in the save backups too. */
function pruneSetAside(folder, keep = 5) {
    let names;
    try { names = fs.readdirSync(folder).filter(name => /^\d{4}-\d{2}-\d{2}T[\d-]+$/.test(name)).sort(); } catch (_) { return; }
    for (const name of names.slice(0, Math.max(0, names.length - keep))) fs.rmSync(path.join(folder, name), { recursive: true, force: true });
}

module.exports = { backupPlaces, assertOneGameFolder, hiddenFiles, setAsideOtherFiles, pruneSetAside };
