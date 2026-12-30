'use strict';

const { LOCAL_DIALOG_CHANNELS } = require('./localDesktop');
const { IMAGE_LINK_CHANNEL } = require('./imageLinks');
const { COVER_SEARCH_CHANNEL } = require('./steamGridDb');

const NATIVE_SCRIPT_UNAVAILABLE_REASON = 'Native script launchers are unavailable until the installed supervisor supports script-relative execution. Choose a native ELF executable if the game provides one. Existing local setup has not been changed.';

const LOCAL_HANDLES = new Set([
    'platform-get-support', 'get-user-data', 'get-common-paths', 'get-displays',
    'get-system-specs', 'get-auto-launch', 'desktop-protocol-ready', 'desktop-protocol-ack', 'account-get-state',
    'profiles-bootstrap', 'profiles-get-state', 'profiles-load-active',
    'profiles-capture-active', 'profiles-remove-game', 'profiles-find-removed-game', 'profiles-restore-removed-game', 'profiles-create',
    'profiles-update', 'profiles-delete', 'profiles-unlock', 'profiles-switch',
    'profiles-create-library', 'profiles-switch-library', 'profiles-create-preset',
    'profiles-switch-preset', 'authority-get-game-status',
    'downloaded-game-uninstall-status', 'authority-get-device-root-status', 'local-location', 'show-game-local-file', 'linux-storage-summary', 'linux-storage-open', 'linux-storage-clear-cache', 'activity-set-idle-minutes', 'onboarding-state', 'onboarding-finish', 'onboarding-hide-rerun', 'fun-spin-cat', 'problem-report-prepare', 'problem-report-send'
]);
const LOCAL_EVENTS = new Set([
    'set-exit-behavior', 'set-devtools-setting', 'window-min',
    'window-fullscreen-toggle', 'window-set-fullscreen', 'window-close', 'window-leave-finished',
    'move-to-display-fullscreen', 'exit-sync-completed', 'exit-sync-failed',
    'show-game-context', 'restart-app', 'set-ui-language'
]);

function createPlatformSupport({ platform = process.platform, arch = process.arch,
    isolated = process.env.SAIL_DEV_ISOLATED === '1', mode = isolated ? process.env.SAIL_DEV_MODE || 'offline-preview' : 'normal',
    packaged = false, nativeReadiness = { available: false, reason: 'The native supervisor has not been checked.' } } = {}) {
    const preview = mode === 'offline-preview';
    const restricted = isolated || platform === 'linux';
    const features = {};
    features.nativeScripts = { available: false, reason: NATIVE_SCRIPT_UNAVAILABLE_REASON };
    features.protonSetup = { available: false, reason: 'Proton setup is unavailable without the Linux x64 native supervisor.' };
    features.standaloneProton = { available: false, reason: require('./proton/manager').LAUNCH_PENDING_REASON };
    features.localProfiles = { available: true, reason: '' };
    const localDesktop = !restricted || (platform === 'linux' && arch === 'x64' && mode === 'normal' && !isolated);
    features.localDialogs = { available: localDesktop, reason: localDesktop ? '' : 'Local file pickers are unavailable in this platform mode.' };
    features.externalLinks = { available: localDesktop, reason: localDesktop ? '' : 'Opening links in the default browser is unavailable in this platform mode.' };
    features.autostart = { available: localDesktop, reason: localDesktop ? '' : 'Start at login is unavailable in this platform mode.' };
    const steamDiscovery = platform === 'linux' && arch === 'x64' && mode === 'normal' && !isolated;
    features.steamMetadata = { available: steamDiscovery, reason: steamDiscovery ? '' : 'Online Steam metadata is unavailable in this platform mode.' };
    features.steamDiscovery = { available: steamDiscovery, reason: steamDiscovery ? '' : 'Local Steam library discovery is unavailable in this platform mode.' };
    features.desktopShortcuts = { available: !restricted, reason: restricted
        ? 'Desktop shortcuts are unavailable until a native Linux game is ready in normal mode.' : '' };
    const nativeRecovery = platform === 'linux' && arch === 'x64' && mode !== 'offline-preview';
    features.nativeRecovery = { available: nativeRecovery, reason: nativeRecovery ? '' : 'Native session recovery is unavailable in this platform mode.' };
    // Linux uses the English dictionaries bundled with Sail (runtime/nativeSessionPolicy.js) and never downloads any.
    features.spellcheck = { available: !isolated, reason: isolated
        ? 'Optional spellchecking is unavailable in isolated profiles to prevent dictionary downloads.' : '' };
    for (const [key, label] of Object.entries({
        nativeGames: 'Native Linux ELF game launching', steamProton: 'Steam-managed Proton',
        standaloneWine: 'Standalone Windows games through Wine', downloads: 'Downloads and installation',
        accounts: 'Accounts and protected credentials', cloudSync: 'Cloud synchronization',
        saveDiscovery: 'Save discovery and backup', achievements: 'Achievement discovery',
        plugins: 'Plugin execution', desktopIntegration: 'Protocol registration',
        remoteContent: 'Remote content and browser integrations', discord: 'Discord integration',
        workshop: 'Steam Workshop downloads', maintenance: 'The maintenance center'
    })) features[key] = { available: !restricted, reason: restricted ? (isolated ? `${label} is unavailable in this offline Linux boot milestone.` : `${label} is not available on Linux yet.`) : '' };
    // The normal Linux app trusts remote content the same way the Windows app does; only isolated development modes stay offline.
    if (platform === 'linux' && arch === 'x64' && mode === 'normal' && !isolated) {
        features.remoteContent = { available: true, reason: '' };
        features.discord = { available: true, reason: '' };
        features.plugins = { available: true, reason: '' };
        features.workshop = { available: true, reason: '' };
        features.achievements = { available: true, reason: '' };
        features.saveDiscovery = { available: true, reason: '' };
        // Google Drive, OneDrive, Dropbox and MediaFire; main narrows this to a real keyring at startup.
        features.cloudSync = { available: true, reason: '' };
    }
    if (!features.selfUpdate) features.selfUpdate = { available: !restricted, reason: restricted ? 'Installing launcher updates is unavailable in this platform mode.' : '' };
    features.emulation = { available: !restricted, reason: restricted ? 'Emulator and ROM games are unavailable on Linux for now.' : '' };
    if (platform === 'linux') {
        features.downloads = { available: localDesktop, reason: localDesktop ? '' : 'Linux downloads and archive import are unavailable in this platform mode.' };
        const available = localDesktop && packaged;
        features.desktopIntegration = { available, reason: available ? ''
            : 'Sail link registration is unavailable in this mode. Use a packaged Linux build.' };
        features.selfUpdate = { available, reason: available ? ''
            : 'Installing launcher updates is unavailable in this mode. Use a packaged Linux build.' };
    }
    for (const name of ['steamProton', 'standaloneWine']) {
        features[name] = { available: false, reason: 'This compatibility path is unavailable; it is a required later Linux milestone.' };
    }
    if (platform === 'linux' && arch === 'x64' && mode !== 'offline-preview') {
        features.nativeGames = { ...nativeReadiness };
        features.protonSetup = { available: !!nativeReadiness.available, reason: nativeReadiness.available ? '' : nativeReadiness.reason };
        features.nativeScripts = { available: !!nativeReadiness.available && nativeReadiness.scriptsAvailable === true,
            reason: nativeReadiness.available && nativeReadiness.scriptsAvailable === true ? '' : NATIVE_SCRIPT_UNAVAILABLE_REASON };
        features.desktopShortcuts.available = !isolated && !!nativeReadiness.available;
        // A ROM game is a native emulator launch with the ROM in its arguments.
        features.emulation = { available: !!nativeReadiness.available, reason: nativeReadiness.available ? '' : 'Emulator and ROM games need the Linux native launcher, which is unavailable.' };
        if (features.desktopShortcuts.available) features.desktopShortcuts.reason = '';
    }
    return { platform, arch, isolated, mode, preview, restricted, devProfile: isolated ? process.env.SAIL_DEV_PROFILE || 'default' : null, features };
}

function unsupportedError(channel, reason = '') {
    const error = new Error(`SAIL_PLATFORM_UNSUPPORTED: ${reason || `${channel} is unavailable in this platform mode. Local library and settings remain available.`}`);
    error.code = 'SAIL_PLATFORM_UNSUPPORTED';
    return error;
}

// Availability is an additional restriction; the existing sender and local
// execution-capability authorization still runs for supported operations.
function createSupportedIpcRegistrar(ipcMain, authorize, support) {
    if (!support.restricted) return ipcMain;
    const nativeHandles = new Set(['authority-get-native-setup', 'authority-select-executable', 'authority-select-working-directory', 'authority-configure-execution',
        'launch-game', 'proton-list-runtimes', 'proton-register-runtime', 'wine-register-runtime', 'proton-environment-status', 'proton-prepare-environment',
        'proton-save-status', 'proton-import-save', 'compatibility-status', 'compatibility-releases', 'compatibility-install',
        'compatibility-cancel', 'compatibility-remove', 'compatibility-default', 'compatibility-check', 'compatibility-setup',
        'compatibility-dismiss-setup', 'proton-launch-log', 'proton-installation-status', 'proton-prerequisites',
        'proton-run-installer', 'proton-installation-cancel', 'proton-check-online-prerequisites',
        'proton-install-online-prerequisites', 'proton-cancel-online-prerequisites', 'proton-first-launch-plan', 'proton-first-launch-begin',
        'game-exe-icon', 'game-mod-folder', 'game-install-size', 'game-local-locations', 'authority-configure-steam', 'steam-play-stop']);
    const downloadHandles = new Set(['download-game', 'download-queue-load', 'download-queue-save', 'cancel-download', 'pick-download-folder', 'linux-download-import', 'linux-download-list', 'linux-download-adopt', 'linux-download-status', 'linux-download-configure', 'linux-download-open', 'linux-download-resume', 'linux-download-discard', 'get-download-quarantine-summary', 'clear-download-quarantine', 'open-download-quarantine', 'pause-download', 'get-download-link-health', 'open-folder-capability', 'uninstall-downloaded-game', 'debrid-validate',
        // Download settings: the built-in browser's ad blocking and the resolver/browser cache work on Linux too.
        'set-adblock', 'get-download-cache-size', 'clear-cache']);
    // Debrid services (TorBox, Real-Debrid...) belong to downloads; their settings arrive as events.
    const downloadEvents = new Set(['set-debrid-config', 'set-debrid-cache-enabled', 'set-download-speed-limit', 'set-pixeldrain-proxies', 'set-downloads-held']);
    const discordHandles = new Set(['set-rpc-setting', 'update-rpc', 'discord-friends']);
    const achievementHandles = new Set(['achievements-import-steam', 'achievements-import-steam-schema', 'achievements-pick-source', 'achievements-read-artwork',
        'achievements-refresh-local', 'achievements-remove-source', 'achievements-review-source', 'achievements-set-library', 'achievements-set-preferences']);
    const workshopHandles = new Set(['search-steam-workshop', 'download-workshop-item', 'nexus-mods']);
    const pluginHandles = new Set(['hub-download-file', 'extract-zip', 'extract-rar', 'extract-7z', 'create-zip', 'open-file-dialog', 'save-file-dialog']);
    const accountHandles = new Set(['account-alert-admin-state', 'account-change-password', 'account-delete-remote-profile', 'account-list-remote',
        'account-password-verification', 'account-publish-alert', 'account-list-alerts', 'account-update-alert',
        'account-set-alert-active', 'account-delete-alert', 'account-delete-update-directive', 'account-publish-update-directive', 'account-list-update-directives',
        'account-set-update-directive-active','account-reset-password', 'account-sign-in', 'account-sign-out', 'account-sign-up',
        'account-request-verification', 'account-change-username', 'account-sign-out-everywhere', 'account-delete', 'account-export-data',
        'account-devices-list', 'account-device-rename', 'account-device-forget', 'account-dismiss-signed-out-notice',
        'account-upload-avatar', 'account-upsert-remote', 'account-cloud-delete-file', 'account-cloud-disconnect', 'account-cloud-download-file',
        'account-cloud-link-start', 'account-cloud-list-files', 'account-cloud-list-versions', 'account-cloud-storage-status', 'account-cloud-covers', 'account-cloud-upload-file',
        'account-cloud-sync-bases', 'account-cloud-adopt-sync-base', 'account-cloud-keep-this-pc',
        'profiles-clear-avatar', 'profiles-set-avatar', 'profiles-clear-protected-settings', 'profiles-export-control-plane', 'profiles-merge-control-plane',
        'profiles-export-local-backup-file', 'profiles-import-local-backup-file', 'profiles-export-portable-file', 'profiles-import-portable-file',
        'profiles-create-portable-download-transfer', 'profiles-create-portable-upload-transfer', 'profiles-import-portable-transfer',
        'profiles-compare-portable-transfer', 'profiles-cloud-import-backups', 'profiles-restore-cloud-import-backup']);
    const recoveryHandles = new Set(['kill-game-process', 'runtime-recovery-state', 'runtime-session-pending', 'runtime-session-acknowledge']);
    const saveHandles = new Set(['authority-select-filesystem', 'authority-configure-filesystem', 'authority-review-filesystem',
        'authority-filesystem-newest-mtime', 'detect-saves-ludusavi', 'detect-saves-auto', 'scan-game-saves', 'zip-save-to-drive',
        'list-save-versions', 'restore-save-version', 'open-save-versions-folder', 'check-backup-running', 'check-backup', 'backup-game',
        'cancel-backup', 'restore-backup', 'open-backup-folder', 'delete-backup', 'runtime-post-exit-begin', 'runtime-post-exit-update']);
    // Download staging is shared by Sail Cloud and provider restores.
    const cloudSaveHandles = new Set(['cloud-zip-folder', 'cloud-extract-zip', 'cloud-create-download-transfer']);
    const cloudProviderHandles = new Set(['cloud-link-account', 'cloud-cancel-link', 'cloud-mediafire-login', 'cloud-unlink-account', 'cloud-get-status',
        'cloud-upload-save', 'cloud-list-versions', 'cloud-download-save', 'cloud-covers']);
    // Scan-then-pick imports: the main process refuses Epic and GOG on Linux itself.
    const discoveryHandles = new Set(['import-steam-games', 'import-scan-games', 'import-selected-games', 'steam-play-data-scan', 'steam-play-data-import', 'uninstall-store-game']);
    const shortcutHandles = new Set(['create-shortcut']);
    const protocolHandles = new Set(['desktop-protocol-status', 'desktop-register-protocol']);
    const autostartHandles = new Set(['get-autostart', 'set-autostart']);
    const updateHandles = new Set(['linux-update-target', 'launcher-update-blocked', 'download-update-installer', 'run-update-installer', 'cleanup-update-folder']);
    const dialogHandles = new Set(LOCAL_DIALOG_CHANNELS);
    const allowed = channel => (support.features.downloads.available && downloadHandles.has(channel)) || LOCAL_HANDLES.has(channel) || (support.features.nativeGames.available && nativeHandles.has(channel))
        || (support.features.accounts.available && accountHandles.has(channel))
        || (support.features.discord.available && discordHandles.has(channel))
        || (support.features.plugins.available && pluginHandles.has(channel))
        || (support.features.workshop.available && workshopHandles.has(channel))
        || (support.features.achievements.available && achievementHandles.has(channel))
        || (support.features.saveDiscovery.available && saveHandles.has(channel))
        || (support.features.saveDiscovery.available && support.features.accounts.available && cloudSaveHandles.has(channel))
        || (support.features.cloudSync.available && cloudProviderHandles.has(channel))
        || (support.features.nativeRecovery.available && recoveryHandles.has(channel))
        || (support.features.steamDiscovery.available && discoveryHandles.has(channel))
        || (support.features.desktopShortcuts.available && shortcutHandles.has(channel))
        || (support.features.desktopIntegration.available && protocolHandles.has(channel))
        || (support.features.autostart.available && autostartHandles.has(channel))
        || (support.features.selfUpdate.available && updateHandles.has(channel))
        || (support.features.localDialogs.available && dialogHandles.has(channel))
        || (support.features.externalLinks.available && channel === 'open-url')
        // A cover or folder icon from a link, or found on SteamGridDB, goes with picking one from a file.
        || (support.features.localDialogs.available && channel === IMAGE_LINK_CHANNEL)
        || (support.features.localDialogs.available && channel === COVER_SEARCH_CHANNEL);
    const reason = channel => nativeHandles.has(channel) ? support.features.nativeGames.reason :
        accountHandles.has(channel) ? support.features.accounts.reason :
        discordHandles.has(channel) ? support.features.discord.reason :
        pluginHandles.has(channel) ? support.features.plugins.reason :
        workshopHandles.has(channel) ? support.features.workshop.reason :
        achievementHandles.has(channel) ? support.features.achievements.reason :
        saveHandles.has(channel) ? support.features.saveDiscovery.reason :
        cloudSaveHandles.has(channel) ? (support.features.saveDiscovery.reason || support.features.accounts.reason) :
        cloudProviderHandles.has(channel) ? support.features.cloudSync.reason :
        discoveryHandles.has(channel) ? support.features.steamDiscovery.reason :
        shortcutHandles.has(channel) ? support.features.desktopShortcuts.reason :
        protocolHandles.has(channel) ? support.features.desktopIntegration.reason :
        autostartHandles.has(channel) ? support.features.autostart.reason :
        updateHandles.has(channel) ? support.features.selfUpdate.reason :
        dialogHandles.has(channel) || channel === IMAGE_LINK_CHANNEL ? support.features.localDialogs.reason :
        channel === 'open-url' ? support.features.externalLinks.reason :
        /steam|import/.test(channel) ? support.features.steamProton.reason : '';
    return {
        handle(channel, handler) {
            ipcMain.handle(channel, (event, ...args) => {
                authorize(event, channel);
                const steamMetadata = channel === 'remote-data' && support.features.steamMetadata?.available
                    && ['steam.searchApps', 'steam.storeSearch', 'steam.appDetails', 'steam.storeItems'].includes(args[0]?.operation);
                const sourceMetadata = channel === 'remote-data' && support.features.downloads.available
                    && ['source.prepare', 'source.latest', 'source.search', 'source.detail', 'source.fitgirlCovers'].includes(args[0]?.operation);
                if (!allowed(channel) && !steamMetadata && !sourceMetadata) throw unsupportedError(channel, reason(channel));
                return handler(event, ...args);
            });
        },
        on(channel, handler) {
            ipcMain.on(channel, (event, ...args) => {
                try { authorize(event, channel); } catch (_) { return; }
                if (!LOCAL_EVENTS.has(channel) && !(support.features.discord.available && discordHandles.has(channel))
                    && !(support.features.downloads.available && downloadEvents.has(channel))) {
                    event.sender.send('platform-operation-unavailable', unsupportedError(channel).message);
                    return;
                }
                handler(event, ...args);
            });
        }
    };
}

module.exports = { NATIVE_SCRIPT_UNAVAILABLE_REASON, createPlatformSupport, createSupportedIpcRegistrar, unsupportedError };
