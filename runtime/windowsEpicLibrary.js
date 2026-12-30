'use strict';

const { exec } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const UNINSTALL_KEYS = ['HKCU', 'HKLM'].map(root => `${root}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall`);

// The older Epic launcher keeps one .item file per installed game.
function manifestRows(manifestDir, findBestExe) {
    let files = [];
    try { files = fs.readdirSync(manifestDir).filter(file => file.endsWith('.item')); } catch (_) { return []; }
    return files.flatMap(file => {
        try {
            const data = JSON.parse(fs.readFileSync(path.join(manifestDir, file), 'utf8'));
            if (!data.bIsApplication || !data.InstallLocation || !data.AppName || !data.DisplayName) return [];
            const executablePath = data.LaunchExecutable
                ? path.join(data.InstallLocation, data.LaunchExecutable) : findBestExe(data.InstallLocation, data.DisplayName);
            return [{ name: data.DisplayName, executablePath: executablePath || '', epicId: data.AppName, platform: 'epic' }];
        } catch (_) { return []; }
    });
}

// The newer launcher (installed per user) registers its games with Windows: "EpicAppId" is namespace:item:app name.
function registeredGames(regOutput) {
    return String(regOutput || '').split(/\r?\n(?=HKEY_)/).flatMap(block => {
        const values = Object.fromEntries([...block.matchAll(/^ {4}(\S+) {4}REG_\w+ {4}(.*?)\r?$/gm)].map(match => [match[1], match[2].trim()]));
        const epicId = String(values.EpicAppId || '').split(':').pop();
        if (!epicId || !values.DisplayName || !values.InstallLocation) return [];
        return [{ name: values.DisplayName, folder: values.InstallLocation, epicId, icon: String(values.DisplayIcon || '').replace(/,-?\d+$/, '').replace(/^"|"$/g, '') }];
    });
}

// Its own list has no names, but knows which program starts a game. Later lines replace earlier ones.
function installations(text) {
    const found = new Map();
    for (const line of String(text || '').split('\n')) {
        let entry;
        try { entry = JSON.parse(line); } catch (_) { continue; }
        if (entry && entry.installationId) found.set(entry.installationId, entry);
    }
    return [...found.values()].filter(entry => !entry.deleted && entry.artifactId);
}

function registeredRows(regOutput, installationText, findBestExe) {
    const known = installations(installationText);
    return registeredGames(regOutput).flatMap(game => {
        if (!fs.existsSync(game.folder)) return [];
        const entry = known.find(item => item.artifactId === game.epicId);
        // Still being downloaded for the first time.
        if (entry && entry.complete === false && !entry.version) return [];
        const executablePath = [entry && entry.launchExecutable && path.join(game.folder, entry.launchExecutable), /\.exe$/i.test(game.icon) && game.icon]
            .find(file => file && fs.existsSync(file)) || findBestExe(game.folder, game.name) || '';
        return [{ name: game.name, executablePath, epicId: game.epicId, platform: 'epic' }];
    });
}

function readRegistry(key) {
    // UTF-8, or names lose characters such as the ® in Rocket League®.
    return new Promise(resolve => exec(`chcp 65001>nul & reg query "${key}" /s`, { windowsHide: true, timeout: 15000, maxBuffer: 32 * 1024 * 1024 },
        (_error, stdout) => resolve(String(stdout || ''))));
}

const manifestFolder = env => path.join(env.PROGRAMDATA || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');

async function readEpicLibraryRows(findBestExe, { env = process.env, registry = readRegistry } = {}) {
    const rows = manifestRows(manifestFolder(env), findBestExe);
    let list = '';
    try { list = fs.readFileSync(path.join(env.LOCALAPPDATA || '', 'com.epicgames.eglv2', 'installations.jsonl'), 'utf8'); } catch (_) { /* Only the newer launcher has it. */ }
    const output = (await Promise.all(UNINSTALL_KEYS.map(registry))).join('\n');
    const seen = new Set(rows.map(row => row.epicId));
    for (const row of registeredRows(output, list, findBestExe)) {
        if (seen.has(row.epicId)) continue;
        seen.add(row.epicId);
        rows.push(row);
    }
    return rows;
}

/** The link that makes the Epic launcher uninstall one of its games, or '' when Epic has no such game on this PC. */
async function epicUninstallLink(epicId, { env = process.env, registry = readRegistry } = {}) {
    const wanted = String(epicId || '');
    if (!wanted) return '';
    let id = '';
    for (const key of UNINSTALL_KEYS) {
        for (const match of (await registry(key)).matchAll(/^ {4}EpicAppId {4}REG_SZ {4}(.*?)\r?$/gm)) {
            if (match[1].trim().split(':').pop() === wanted) id = match[1].trim();
        }
    }
    if (!id) {
        const folder = manifestFolder(env);
        let files = [];
        try { files = fs.readdirSync(folder).filter(file => file.endsWith('.item')); } catch (_) { /* Only the older launcher has it. */ }
        for (const file of files) {
            try {
                const data = JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8'));
                if (data.AppName === wanted) id = [data.CatalogNamespace, data.CatalogItemId, data.AppName].join(':');
            } catch (_) { /* Skip a file that cannot be read. */ }
        }
    }
    return /^[\w.-]+:[\w.-]+:[\w.-]+$/.test(id) ? `com.epicgames.launcher://apps/${id}?action=uninstall` : '';
}

module.exports = { epicUninstallLink, readEpicLibraryRows };
