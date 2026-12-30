'use strict';

// Many Steam games close by themselves right after they start when Steam isn't open. Sail starts the game's own
// program, so it opens Steam first, the way Steam's own shortcuts do.

const { execFile } = require('node:child_process');
const path = require('node:path');
const { startProgram } = require('./windowsLaunch');

const STEAM_KEY = 'HKCU\\Software\\Valve\\Steam';
const waits = new Map(); // game id -> its start, still waiting for Steam

function readKey(key) {
    return new Promise(resolve => execFile('reg.exe', ['query', key], { windowsHide: true, timeout: 5000 }, (_error, stdout) => resolve(String(stdout || ''))));
}
const number = (text, name) => Number((new RegExp(`^\\s+${name}\\s+REG_DWORD\\s+(0x[0-9a-f]+)`, 'im').exec(text) || [])[1] || 0);

/** Steam's own folder of installed games, so not a copy someone keeps elsewhere. */
const isSteamInstall = executablePath => /[\\/]steamapps[\\/]common[\\/]/i.test(String(executablePath || ''));

/** 'closed', 'starting' (open, nobody signed in yet) or 'ready'. Steam leaves its old values behind when it is closed. */
async function steamState({ processes, read = readKey }) {
    const { byPid } = await processes();
    if (![...byPid.values()].includes('steam.exe')) return 'closed';
    const active = await read(`${STEAM_KEY}\\ActiveProcess`);
    return byPid.get(number(active, 'pid')) === 'steam.exe' && number(active, 'ActiveUser') ? 'ready' : 'starting';
}

async function openSteam({ processes, read = readKey, start = startProgram, onStart = () => {}, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), limitMs = 60000, now = Date.now }) {
    if (await steamState({ processes, read }) !== 'closed') return false;
    const program = path.normalize((/^\s+SteamExe\s+REG_SZ\s+(.+?)\s*$/im.exec(await read(STEAM_KEY)) || [])[1] || '');
    if (!path.isAbsolute(program) || path.basename(program).toLowerCase() !== 'steam.exe') return false;
    const child = await start(program, ['-silent'], { cwd: path.dirname(program), detached: true, stdio: 'ignore' });
    if (child && child.unref) child.unref();
    onStart();
    const until = now() + limitMs;
    while (now() < until) {
        await wait(1000);
        if (await steamState({ processes, read }) !== 'ready') continue;
        await wait(2000); // signed in a moment ago: let it finish opening
        return true;
    }
    return true; // Some games run without it, so the start goes on.
}

/** Opens Steam when it is closed and waits until it can be used. A second start of the same game is refused meanwhile. */
async function ensureSteamOpen(gameId, options) {
    if (waits.has(gameId)) throw new Error('This game is already starting.');
    waits.set(gameId, true);
    try { return await openSteam(options); }
    catch (error) { console.warn('Steam could not be opened first:', error.message); return false; }
    finally { waits.delete(gameId); }
}

module.exports = { ensureSteamOpen, isSteamInstall, steamState };
