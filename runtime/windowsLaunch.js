'use strict';

const childProcess = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

// Quotes one argument the way Windows programs read their command line.
function quoteWindowsArgument(value) {
    const text = String(value);
    if (text && !/[\s"]/.test(text)) return text;
    return `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

const isBatchFile = filePath => ['.bat', '.cmd'].includes(path.extname(String(filePath || '')).toLowerCase());

// cmd.exe needs one pair of quotes around the whole command and must get it untouched. Node's own quoting
// turns the inner quotes into \" and cmd.exe then finds no such file.
function batchCommand(filePath, args = []) {
    const command = [`"${filePath}"`, ...args.map(value => {
        const text = String(value);
        return /[\s&|<>^()"]/.test(text) || !text ? `"${text.replace(/"/g, '""')}"` : text;
    })].join(' ');
    return { file: 'cmd.exe', args: ['/d', '/s', '/c', `"${command}"`], options: { windowsVerbatimArguments: true } };
}

// Starts a program and waits until Windows has really created it, so a broken or missing file is an error the
// player sees instead of an endless "Running...".
function startProgram(filePath, args, options, { spawn = childProcess.spawn } = {}) {
    return new Promise((resolve, reject) => {
        let child;
        try {
            const command = isBatchFile(filePath) ? batchCommand(filePath, args) : { file: filePath, args, options: {} };
            child = spawn(command.file, command.args, { ...options, ...command.options });
        } catch (error) { reject(launchError(error, filePath)); return; }
        child.once('error', error => reject(launchError(error, filePath)));
        if (child.pid) resolve(child);
    });
}

function launchError(error, filePath) {
    const name = path.basename(String(filePath || 'The program'));
    const reason = {
        ENOENT: `${name} was not found.`,
        EACCES: `Windows did not allow ${name} to start.`,
        UNKNOWN: `${name} is not a program Windows can start. The file may be damaged or incomplete.`
    }[error && error.code];
    return Object.assign(new Error(reason || (error && error.message) || `${name} could not be started.`), { code: error && error.code });
}

// Start-Process refuses an empty argument list and joins several arguments without quotes, so it gets one
// ready-made string, or none. The values travel as environment variables, never as part of the command.
function startElevated({ executablePath, workingDirectory, argv = [] }, { spawn = childProcess.spawn, env = process.env } = {}) {
    const command = [
        "$ErrorActionPreference = 'Stop'",
        "$launch = @{ FilePath = [Environment]::GetEnvironmentVariable('SAIL_APPROVED_EXECUTABLE'); Verb = 'RunAs' }",
        "$approvedCwd = [Environment]::GetEnvironmentVariable('SAIL_APPROVED_WORKING_DIRECTORY')",
        "$approvedArguments = [Environment]::GetEnvironmentVariable('SAIL_APPROVED_ARGUMENTS')",
        // Start-Process reads [ and ] in this one as wildcards.
        'if ($approvedCwd) { $launch.WorkingDirectory = [Management.Automation.WildcardPattern]::Escape($approvedCwd) }',
        'if ($approvedArguments) { $launch.ArgumentList = $approvedArguments }',
        'try { Start-Process @launch } catch { exit 1 }'
    ].join('; ');
    return new Promise((resolve, reject) => {
        const failed = () => reject(new Error(`${path.basename(executablePath)} was not started as administrator. The Windows question may have been declined.`));
        let child;
        try {
            child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, stdio: 'ignore', env: {
                ...env,
                SAIL_APPROVED_EXECUTABLE: executablePath,
                SAIL_APPROVED_WORKING_DIRECTORY: workingDirectory || '',
                SAIL_APPROVED_ARGUMENTS: argv.map(quoteWindowsArgument).join(' ')
            } });
        } catch (_) { failed(); return; }
        child.once('error', failed);
        child.once('close', code => (code === 0 ? resolve() : failed()));
    });
}

// wmic, which did this before, is no longer part of Windows 11.
function raisePriority(pid, { setPriority = os.setPriority } = {}) {
    try { setPriority(pid, os.constants.priority.PRIORITY_HIGH); return true; } catch (_) { return false; }
}

// The graphics card from Electron's GPU information: the one in use, by its name in Windows.
function gpuName(info) {
    const devices = info && Array.isArray(info.gpuDevice) ? info.gpuDevice : [];
    const named = devices.filter(device => device && device.deviceString);
    const active = named.find(device => device.active) || named[0];
    if (active) return String(active.deviceString);
    const renderer = String(info && info.auxAttributes && info.auxAttributes.glRenderer || '');
    const match = /^ANGLE \([^,]+, (.+?)(?: \(0x[0-9A-F]+\))?(?: Direct3D|, |\))/i.exec(renderer);
    return match ? match[1] : 'Unknown GPU';
}

module.exports = { quoteWindowsArgument, batchCommand, isBatchFile, startProgram, startElevated, raisePriority, gpuName };
