'use strict';

// What kind of game something is, read from the files it came with, for games nobody wrote rules for.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { exists, existsIn } = require('./store');

const ANTI_CHEAT = [[/^easyanticheat(_eos)?$/i, 'Easy Anti-Cheat'], [/^battleye$/i, 'BattlEye'], [/^anticheatexpert$/i, 'Anti-Cheat Expert'], [/^(gameguard|nprotect)$/i, 'GameGuard'], [/^xigncode$/i, 'XIGNCODE']];

const folders = async at => (await fs.promises.readdir(at, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory()).map(entry => entry.name);

async function unity(at) {
    if (!await exists(path.join(at, 'UnityPlayer.dll'))) {
        const data = (await folders(at)).filter(name => /_Data$/i.test(name));
        let found = false;
        for (const name of data) if (await exists(path.join(at, name, 'globalgamemanagers')) || await exists(path.join(at, name, 'data.unity3d'))) found = true;
        if (!found) return null;
    }
    return { engine: 'unity', root: at, il2cpp: await exists(path.join(at, 'GameAssembly.dll')) };
}
async function unreal(at) {
    for (const name of await folders(at)) if (name.toLowerCase() !== 'engine' && await existsIn(at, `${name}/Content/Paks`)) return { engine: 'unreal', root: at, project: name };
    return null;
}

/** { engine: 'unity' | 'unreal' | 'other', root, il2cpp, project } or null when it is not known where the game is. */
async function inspect({ folder, executable }) {
    const own = executable ? path.dirname(executable) : '';
    const near = [...new Set([own, folder].filter(Boolean))];
    for (const at of near) { const found = await unity(at) || await unreal(at); if (found) return found; }
    // Unreal's real program lies three folders deep: Game/Binaries/Win64.
    if (own && /[\\/]Binaries[\\/]Win(64|GDK|32)$/i.test(own)) { const found = await unreal(path.resolve(own, '..', '..', '..')); if (found) return found; }
    // Some come with a folder around them.
    if (folder) for (const name of await folders(folder)) { const at = path.join(folder, name); const found = await unity(at) || await unreal(at); if (found) return found; }
    const root = folder || own;
    if (!root) return null;
    const shared = [os.homedir(), path.join(os.homedir(), 'Desktop'), path.join(os.homedir(), 'Downloads'), path.parse(root).root].map(at => path.resolve(at).toLowerCase());
    if (shared.includes(path.resolve(root).toLowerCase())) return null;
    return { engine: 'other', root };
}

/** Is this the Linux version of a Unity game? Mods and their loaders are made for the Windows one. */
async function linuxUnity(places) {
    if (process.platform !== 'linux') return false;
    for (const at of places) {
        const names = await fs.promises.readdir(at).catch(() => []);
        if (names.some(name => /^unityplayer\.dll$/i.test(name) || /\.exe$/i.test(name))) return false;
        if (names.includes('UnityPlayer.so') || names.some(name => /\.x86(_64)?$/.test(name)) && names.some(name => /_Data$/.test(name))) return true;
    }
    return false;
}

/** The name of the anti-cheat a game comes with, or ''. */
async function antiCheat(root) {
    const names = await folders(root);
    for (const name of [...names]) names.push(...await folders(path.join(root, name)));
    for (const [pattern, title] of ANTI_CHEAT) if (names.some(name => pattern.test(name))) return title;
    return '';
}

/** 'x64' or 'x86', from the header of the game's program. */
async function machineOf(root, executable) {
    const programs = (await fs.promises.readdir(root)).filter(name => /\.exe$/i.test(name) && !/^unitycrashhandler/i.test(name)).map(name => path.join(root, name));
    const player = path.join(root, 'UnityPlayer.dll');
    for (const file of [await exists(player) ? player : '', executable, ...programs].filter(Boolean)) {
        const handle = await fs.promises.open(file, 'r');
        try {
            const head = Buffer.alloc(4096);
            const { bytesRead } = await handle.read(head, 0, head.length, 0);
            const at = bytesRead > 64 ? head.readUInt32LE(60) : bytesRead;
            if (at + 6 <= bytesRead && head.toString('latin1', at, at + 2) === 'PE') return head.readUInt16LE(at + 4) === 0x14c ? 'x86' : 'x64';
        } finally { await handle.close(); }
    }
    return 'x64';
}

/** Which loaders the .dll files of a mod were made for: names of other libraries are plain text in them. */
async function loadersOf(files) {
    const found = { bepinex: false, melon: false, il2cpp: false };
    for (const file of files) {
        if (!/\.dll$/i.test(file) || (await fs.promises.stat(file)).size > 64 * 1024 * 1024) continue;
        const bytes = await fs.promises.readFile(file);
        if (bytes.includes('BepInEx')) found.bepinex = true;
        if (bytes.includes('MelonLoader')) found.melon = true;
        if (bytes.includes('IL2CPP') || bytes.includes('Il2Cpp')) found.il2cpp = true;
    }
    return found;
}

module.exports = { inspect, linuxUnity, antiCheat, machineOf, loadersOf };
