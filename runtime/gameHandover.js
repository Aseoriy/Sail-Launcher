'use strict';

// Some games start with a small launcher that opens the real game and closes, or are opened a second time by Steam or
// Epic. The play session then goes on with the program that took over, instead of ending with the launcher.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { gameFolderOf } = require('./folderSize');

const NOT_A_GAME = /unins|setup|install|redist|crash|report|updat|patch|dotnet|directx|easyanticheat|battleye|beservice|service|helper|overlay|server|editor|config|settings|webview/i;
const MAX_ENTRIES = 20000;
const MAX_DEPTH = 6;
const SHORT_SESSION_MS = 3 * 60 * 1000;

/** The programs in a game's folder that can be the game, the biggest first. Nearest folders are read first. */
async function gamePrograms(folder) {
    const found = new Map();
    let level = [folder], entries = 0;
    for (let depth = 0; level.length && depth < MAX_DEPTH; depth += 1) {
        const next = [];
        for (const directory of level) {
            let items;
            try { items = await fs.promises.readdir(directory, { withFileTypes: true }); } catch (_) { continue; }
            entries += items.length;
            for (const item of items) {
                const full = path.join(directory, item.name), name = item.name.toLowerCase();
                if (item.isDirectory()) next.push(full);
                else if (item.isFile() && name.endsWith('.exe') && !NOT_A_GAME.test(name)) {
                    try { found.set(name, Math.max(found.get(name) || 0, (await fs.promises.lstat(full)).size)); } catch (_) { /* Gone meanwhile. */ }
                }
            }
            if (entries > MAX_ENTRIES) { next.length = 0; break; }
        }
        level = next;
    }
    return [...found].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

/** Where these processes come from and when they started. Windows hides the path of some protected games. */
function processDetails(pids) {
    const command = `Get-CimInstance Win32_Process -Filter "${pids.map(pid => `ProcessId=${Number(pid)}`).join(' OR ')}" | ForEach-Object { "$($_.ProcessId)|$(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds())|$($_.ExecutablePath)" }`;
    return new Promise(resolve => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${command}`],
        { windowsHide: true, timeout: 15000 }, (_error, stdout) => resolve(String(stdout || '').split(/\r?\n/).flatMap(line => {
            const match = /^(\d+)\|(\d+)\|(.*)$/.exec(line);
            return match ? [{ pid: Number(match[1]), startedAt: Number(match[2]), executablePath: match[3].trim() }] : [];
        }))));
}

const inside = (file, folder) => path.resolve(file).toLowerCase().startsWith(path.resolve(folder).toLowerCase() + path.sep);

/**
 * The program that went on with a play session whose own program closed, or null when the game is over. Only a start
 * that just happened is worth waiting for: after a real play session the answer comes at once.
 * @param {object} options processes gives the running processes by id; store says a store may open the game again
 */
async function nextProgram({ executablePath, startedAt, closedAt, store = false, programSince = 0, homeDirectory = '' }, { processes, details = processDetails, programs = gamePrograms,
    wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, stopped = () => false }) {
    const folder = gameFolderOf(executablePath, homeDirectory);
    const own = path.basename(executablePath).toLowerCase();
    const others = (await programs(folder)).filter(name => name !== own);
    const names = [...others, own];
    // The program that took over can be opened once more too (Rocket League restarts itself), which goes quicker.
    const waitMs = closedAt - (programSince || startedAt) > SHORT_SESSION_MS ? 0 : programSince ? 20000 : others.length ? 45000 : store ? 20000 : 0;
    for (;;) {
        const running = [...(await processes()).byPid].filter(([, name]) => names.includes(name)).sort((a, b) => names.indexOf(a[1]) - names.indexOf(b[1]));
        if (running.length) {
            const known = new Map((await details(running.map(([pid]) => pid))).map(item => [item.pid, item]));
            const next = running.find(([pid]) => {
                const item = known.get(pid);
                return item && item.startedAt >= startedAt - 5000 && (!item.executablePath || inside(item.executablePath, folder));
            });
            if (next) return { pid: next[0], exeName: next[1] };
        }
        if (now() - closedAt >= waitMs || stopped()) return null;
        await wait(3000);
    }
}

/** Calls back once when a process Sail did not start itself has closed. */
function whenClosed(pid, closed, { everyMs = 2000, signal = process.kill } = {}) {
    const timer = setInterval(() => {
        try { signal(pid, 0); }
        catch (error) {
            if (error.code !== 'ESRCH') return; // It runs, but Sail may not touch it.
            clearInterval(timer);
            closed();
        }
    }, everyMs);
    if (timer.unref) timer.unref();
}

module.exports = { whenClosed, gamePrograms, nextProgram, processDetails };
