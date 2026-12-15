'use strict';

// This Sail install as Sail Cloud sees it: a random install id that never leaves the PC, a key derived
// from it (what the server stores), and a name the user can change. Kept in sail-device.json in the
// profile folder, apart from the launcher profile, so it survives profile resets and imports.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const NAME_MAX = 64;

function cleanDeviceName(value) {
    return String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
}

function defaultDeviceName(hostname = os.hostname()) {
    return cleanDeviceName(hostname) || 'Sail device';
}

// 32 hex characters, unique per install and not reversible to the install id.
function deviceKeyFor(installId) {
    return crypto.createHash('sha256').update(`sail-device:${installId}`).digest('hex').slice(0, 32);
}

function platformName(platform = process.platform) {
    return platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macos' : platform === 'linux' ? 'linux' : '';
}

class DeviceIdentity {
    constructor({ directory, appVersion = '', platform = process.platform, hostname = os.hostname() }) {
        this.filePath = path.join(directory, 'sail-device.json');
        this.appVersion = String(appVersion || '').slice(0, 32);
        this.platform = platformName(platform);
        this.hostname = hostname;
        this.data = null;
    }

    load() {
        if (this.data) return this.data;
        let stored = {};
        try { stored = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) || {}; } catch (_) { stored = {}; }
        const installId = /^[a-f0-9]{32}$/.test(String(stored.installId || '')) ? stored.installId : crypto.randomBytes(16).toString('hex');
        const name = cleanDeviceName(stored.name) || defaultDeviceName(this.hostname);
        this.data = { installId, name };
        if (stored.installId !== installId || stored.name !== name) this.save();
        return this.data;
    }

    save() {
        try {
            fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
            const temporary = `${this.filePath}.${process.pid}.tmp`;
            fs.writeFileSync(temporary, `${JSON.stringify({ schemaVersion: 1, installId: this.data.installId, name: this.data.name }, null, 2)}\n`);
            fs.renameSync(temporary, this.filePath);
        } catch (error) {
            console.warn('Could not save the device name:', error && error.message || error);
        }
    }

    // What uploads and the devices list send. Never the install id itself.
    describe() {
        const { installId, name } = this.load();
        return { key: deviceKeyFor(installId), name, platform: this.platform, appVersion: this.appVersion };
    }

    rename(value) {
        const name = cleanDeviceName(value);
        if (!name) throw new Error('Give this PC a name (up to 64 characters).');
        this.load();
        this.data.name = name;
        this.save();
        return this.describe();
    }
}

module.exports = { DeviceIdentity, cleanDeviceName, defaultDeviceName, deviceKeyFor, platformName };
