'use strict';

const crypto = require('crypto');
const path = require('path');

const ARCHIVE_COMMANDS = Object.freeze({
    compress: [
        "$ErrorActionPreference = 'Stop'",
        // Forward slashes in the zip, so a save also unpacks on Linux.
        "[AppContext]::SetSwitch('Switch.System.IO.Compression.ZipFile.UseBackslash', $false)",
        'Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem',
        "$source = [Environment]::GetEnvironmentVariable('SAIL_ARCHIVE_SOURCE')",
        "$destination = [Environment]::GetEnvironmentVariable('SAIL_ARCHIVE_DESTINATION')",
        '$sourceItem = Get-Item -LiteralPath $source -Force',
        "if ($sourceItem.PSIsContainer -and @(Get-ChildItem -LiteralPath $source -Force).Count -eq 0) { throw 'The approved source is empty.' }",
        'if (Test-Path -LiteralPath $destination) { Remove-Item -LiteralPath $destination -Force }',
        // Not Compress-Archive: it leaves hidden files in subfolders out and fails on one directly in the folder.
        'try { if ($sourceItem.PSIsContainer) { [IO.Compression.ZipFile]::CreateFromDirectory($source, $destination) } '
            + "else { $zip = [IO.Compression.ZipFile]::Open($destination, 'Create'); "
            + 'try { [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $source, $sourceItem.Name) } finally { $zip.Dispose() } } } '
            + 'catch { if (Test-Path -LiteralPath $destination) { Remove-Item -LiteralPath $destination -Force }; throw }'
    ].join('; '),
    expand: [
        "$ErrorActionPreference = 'Stop'",
        "Import-Module (Join-Path $env:WINDIR 'System32\\WindowsPowerShell\\v1.0\\Modules\\Microsoft.PowerShell.Archive\\Microsoft.PowerShell.Archive.psd1') -Force",
        "$source = [Environment]::GetEnvironmentVariable('SAIL_ARCHIVE_SOURCE')",
        "$destination = [Environment]::GetEnvironmentVariable('SAIL_ARCHIVE_DESTINATION')",
        'Expand-Archive -LiteralPath $source -DestinationPath $destination -Force'
    ].join('; ')
});

function absoluteValue(value, label) {
    if (typeof value !== 'string' || !path.isAbsolute(value) || /[\u0000\r\n]/.test(value)) {
        throw new TypeError(`${label} must be an absolute local path.`);
    }
    return path.normalize(value);
}

function createArchivePowerShellInvocation(action, sourcePath, destinationPath, baseEnvironment = process.env) {
    const command = ARCHIVE_COMMANDS[action];
    if (!command) throw new TypeError('Unsupported archive data binding action.');
    const source = absoluteValue(sourcePath, 'Archive source');
    const destination = absoluteValue(destinationPath, 'Archive destination');
    return {
        file: 'powershell.exe',
        args: ['-NoProfile', '-NonInteractive', '-Command', command],
        options: {
            windowsHide: true,
            env: {
                ...baseEnvironment,
                SAIL_ARCHIVE_SOURCE: source,
                SAIL_ARCHIVE_DESTINATION: destination
            }
        }
    };
}

// Linux: the bundled 7-Zip. It runs inside the source folder and adds "." so entries stay relative; -spd
// keeps * and ? in file names literal, and every path comes after "--" so a name is never read as a switch.
// For "expand", a list file limits extraction to the entries named in it (one per line, UTF-8).
function createArchiveSevenZipInvocation(action, sourcePath, destinationPath, binaryPath, options = {}) {
    const source = absoluteValue(sourcePath, 'Archive source');
    const destination = absoluteValue(destinationPath, 'Archive destination');
    if (typeof binaryPath !== 'string' || !path.isAbsolute(binaryPath)) throw new TypeError('The bundled 7-Zip is unavailable.');
    if (action === 'compress') {
        return { file: binaryPath, args: ['a', '-tzip', '-mx=5', '-y', '-spd', '--', destination, '.'], options: { cwd: source, stdio: 'ignore' } };
    }
    if (action === 'expand') {
        const listFile = options.listFile ? [`@${absoluteValue(options.listFile, 'Archive list file')}`] : [];
        return { file: binaryPath, args: ['x', '-y', '-aoa', '-spd', '-scsUTF-8', `-o${destination}`, '--', source, ...listFile], options: { stdio: 'ignore' } };
    }
    throw new TypeError('Unsupported archive data binding action.');
}

function scopedArtifactStem(scope = {}) {
    const components = ['profileId', 'libraryId', 'gameId'].map(key => {
        const value = String(scope[key] || '');
        if (!value || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) {
            throw new TypeError(`Archive scope ${key} is invalid.`);
        }
        return value;
    });
    return `sail-${crypto.createHash('sha256').update(components.join('\u0000')).digest('hex').slice(0, 24)}`;
}

function legacyLocalArtifactStem(value) {
    if (typeof value !== 'string' || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) return null;
    const stem = value.replace(/[<>:"/\\|?*]+/g, '');
    if (!stem || stem.length > 220 || stem.startsWith('.') || stem.trim() !== stem || stem.endsWith('.')) return null;
    if (path.basename(stem) !== stem || /[\\/]/.test(stem)) return null;
    return stem;
}

function scopedArtifactStems(scope, legacyValue = '') {
    const primary = scopedArtifactStem(scope);
    const legacy = legacyLocalArtifactStem(legacyValue);
    return legacy && legacy !== primary ? [primary, legacy] : [primary];
}

module.exports = {
    createArchivePowerShellInvocation,
    createArchiveSevenZipInvocation,
    legacyLocalArtifactStem,
    scopedArtifactStem,
    scopedArtifactStems
};
