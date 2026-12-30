const { app, BrowserWindow, ipcMain: electronIpcMain, dialog, shell, screen, Tray, Menu, session, safeStorage, Notification, net, powerMonitor } = require('electron');
// Native dialogs and menus follow the launcher language (see runtime/mainI18n.js).
const mainI18n = require('./runtime/mainI18n').createMainTranslator();
mainI18n.install({ dialog, Menu });
const { createPlatformSupport, createSupportedIpcRegistrar, unsupportedError } = require('./runtime/platformSupport');
const nativeContext = require('./runtime/native/context').initializeNativeContext(app);
const platformSupport = createPlatformSupport({ mode: nativeContext.mode, packaged: app.isPackaged && process.env.SAIL_ALLOW_MULTI_INSTANCE !== '1' });
const { createLauncherLog, recordMainProcess, recordRenderer } = require('./runtime/launcherLog');
const launcherLog = createLauncherLog({ directory: require('path').join(app.getPath('userData'), 'logs') });
recordMainProcess(launcherLog, { app });
launcherLog.write('INFO', 'main', `Sail ${app.getVersion()} started`);
// On Linux, Electron waits for the file manager to close before shell.openPath resolves; hand the path to xdg-open and move on.
if (process.platform === 'linux') {
    shell.openPath = target => new Promise(resolve => {
        if (typeof target !== 'string' || !path.isAbsolute(target)) return resolve('Invalid path.');
        try {
            const child = spawn('xdg-open', [target], { detached: true, stdio: 'ignore' });
            child.once('error', error => resolve(error.message));
            child.once('spawn', () => { child.unref(); resolve(''); });
        } catch (error) { resolve(error.message); }
    });
}
require('./runtime/nativeSessionPolicy').installNativeSessionPolicy({ app }, platformSupport);
if (platformSupport.isolated && !require('./runtime/offlineNetwork').isInstalled()) {
    console.error('Linux Milestone 1 uses private data: run npm run dev:linux with Node 22.23.2.');
    app.exit(1);
}
if (!platformSupport.isolated) require('./runtime/fastLookup').installFastLookup();
const { exec, execFile, spawn } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const dnsPromises = require('node:dns').promises;
const nodeNet = require('node:net');
const unrar = require('node-unrar-js');
const _7z = require('7zip-min');
try {
    const pathTo7zip = _7z.getConfig().binaryPath.replace('app.asar', 'app.asar.unpacked');
    _7z.config({ binaryPath: pathTo7zip });
} catch (e) {
    console.error('Failed to configure 7zip-min path:', e);
}
const cloudSync = require('./cloudSync');
const { registerMaintenanceIpc } = require('./maintenance/ipc');
const { detectLudusaviSaveCandidates, loadLudusaviManifest } = require('./maintenance/ludusavi');
const { scanSaveCandidates } = require('./maintenance/saveScanner');
// Sail's own data folder (downloads, Windows environments) is never offered as a game's save folder.
require('./maintenance/saveScanner').setExcludedRoots([app.getPath('userData')]);
const { nativeCommonSaveRoots, windowsCommonSaveRoots, windowsSaveEnvironments, xdgFolders } = require('./runtime/linuxSaveLocations');
const { registerAccountIpc } = require('./accounts/ipc');
const { registerAchievementIpc } = require('./achievements/ipc');
const { batchCommand, startProgram, startElevated, raisePriority, gpuName } = require('./runtime/windowsLaunch');
const { findSteamRoot, prepareSteamRoot, resolveInstalledSteamApp } = require('./achievements/achievementDiscovery');
prepareSteamRoot();
const { discoverSteamLibraries, steamAppInstallFolder } = require('./runtime/steamDiscovery');
const { readSteamLibraryRows, steamLibraryHasApp } = require('./runtime/windowsSteamLibraries');
const { nextProgram, whenClosed } = require('./runtime/gameHandover');
const { ensureSteamOpen, isSteamInstall } = require('./runtime/windowsSteamClient');
const { epicUninstallLink, readEpicLibraryRows } = require('./runtime/windowsEpicLibrary');
const { createFullscreenGameYield } = require('./runtime/fullscreenGameYield');
const { IMPORT_SOURCES, createImportScanRegistry } = require('./runtime/gameImportScans');
const { createLinuxGameShortcut } = require('./runtime/linuxDesktopShortcut');
const { exeIcon } = require('./runtime/exeIcon');
const { registerAutostartIpc } = require('./runtime/linuxAutostart');
const { registerLinuxProtocolIpc, DESKTOP_ID } = require('./runtime/linuxProtocol');
const { registerLocalDesktopIpc } = require('./runtime/localDesktop');
const { registerImageLinkIpc } = require('./runtime/imageLinks');
const { createSteamGridDb, registerCoverSearchIpc } = require('./runtime/steamGridDb');
const { registerProblemReportIpc } = require('./runtime/problemReport');
const { SAIL_SUPABASE_URL, SAIL_SUPABASE_PUBLISHABLE_KEY } = require('./accounts/accountService');
const launcherUpdate = require('./runtime/launcherUpdate');
const { RecoveryJournal } = require('./runtime/recoveryJournal');
const { ActivityMonitor } = require('./runtime/activityMonitor');
const { createControllerActivity } = require('./runtime/controllerActivity');
const { DownloadJobDirectoryRegistry } = require('./runtime/downloadJobCleanup');
const { registerDownloadCancellationIpc } = require('./runtime/downloadIpc');
const linuxTorrents = require('./runtime/linuxTorrentTransfer');
const { Aria2DaemonPool, ARIA2_EXE_SHA256, ARIA2_ZIP_SHA256, runDownload: runAria2RpcDownload } = require('./runtime/aria2Rpc');
const { DownloadQueueStore } = require('./runtime/downloadQueueStore');
const { checkArchivesBeforeExtract, ensureFreeSpace, freeBytes } = require('./runtime/downloadPreflight');
const { BrowserDownloadIntentRegistry, createBrowserWillDownloadHandler, createPrepareBrowserDownloadHandler } = require('./runtime/browserDownloadIntents');
const {
    ManagedVerificationCoordinator,
    mergeRefreshedDownload,
    shouldPreservePartialForRetry
} = require('./runtime/downloadResolutionLifecycle');
const { createDownloadWorkCoordinator } = require('./runtime/downloadWorkCoordinator');
const { createDebridTorrentResolver, isTorrentDownload } = require('./runtime/debridTorrents');
const { torrentDownloadTarget } = require('./runtime/debridTorrentFiles');
const { runOwnedChildProcess } = require('./runtime/ownedChildProcess');
const { runOwnedWorker } = require('./runtime/ownedWorker');
const { DownloadQuarantineCatalog, registerDownloadQuarantineIpc } = require('./runtime/downloadQuarantine');
const { removeOwnedInstallDirectory, strictChildPath } = require('./runtime/gameUninstall');
const {
    AKIRABOX_HOST_RE,
    BUZZHEAVIER_HOST_RE,
    DATANODES_BROWSER_TRANSFER_AUTHORITY,
    DATANODES_HOST_RE,
    FILEDITCH_HOST_RE,
    FILEKEEPER_HOST_RE,
    FUCKINGFAST_HOST_RE,
    PIXELDRAIN_HOST_RE,
    ROOTZ_HOST_RE,
    VIKINGFILE_HOST_RE,
    X1337_HOST_RE,
    credentialFreeHttpsUrl,
    extractDataNodesBrowserDownload,
    extractFuckingFastBrowserDownload,
    fileKeeperDownloadUrl,
    gofileDirectDownloadUrl,
    gofileShareDetails,
    managedHostTransferRequest,
    resolve1337xUrl,
    resolveAkiraBoxUrl,
    resolveBuzzHeavierUrl,
    resolveDataNodesUrl,
    resolveFileDitchUrl,
    resolveFileKeeperUrl,
    resolveGofileUrl,
    resolveMegaDbUrl,
    resolvePixeldrainUrl,
    resolveRootzUrl,
    resolveVikingFileUrl,
    validateDataNodesBrowserTransfer,
    validateGofileTransfer,
    debridHostLink
} = require('./runtime/downloadHostResolvers');
const {
    FILECRYPT_CHALLENGE_EXPRESSION,
    fileCryptLinkCandidates,
    fileCryptNavigationExpression,
    fileCryptPageAllowed,
    fileCryptResolutionError,
    normalizeFileCryptContainerUrl
} = require('./runtime/fileCryptResolver');
const {
    HEALTH_STATES,
    classifyFileCryptResponse,
    createDownloadLinkHealthChecker,
    isHealthTargetAllowed
} = require('./runtime/downloadLinkHealth');
const {
    DEFAULT_VERIFICATION_RESOURCE_HOSTS,
    findSystemChromiumExecutable,
    resolveWithSystemChromium,
    verificationNeedsAttention
} = require('./runtime/systemBrowserResolver');
const { downloadInSystemBrowser } = require('./runtime/systemBrowserDownload');
const { createOnboardingState } = require('./runtime/onboardingState');
const DownloadSourceLogic = require('./ui/downloadSourceLogic');
const DownloadSizeLogic = require('./ui/downloadSizeLogic');
const { DebridRetryLinkStore, debridRetryRequestKey } = require('./runtime/debridRetryLinks');
const { isSailHubFileUrl } = require('./security/navigationPolicy');
const { limitWebPermissions } = require('./runtime/webPermissions');
app.on('session-created', created => limitWebPermissions(created, false));
const ARCHIVE_EXTRACT_WORKER = path.join(__dirname, 'runtime', 'archiveExtractWorker.js');
const DOWNLOAD_PREPARATION_WORKER = path.join(__dirname, 'runtime', 'downloadPreparationWorker.js');
const { createAuthorizedIpcRegistrar, createTrustedFrameAuthorizer } = require('./security/ipcAuthorization');
const { createSpinCatOverlay } = require('./runtime/spinCatOverlay');
const { createArchivePowerShellInvocation, createArchiveSevenZipInvocation, scopedArtifactStems } = require('./security/archiveDataBinding');
const { createExecutionPhaseAuthority } = require('./security/executionPhaseAuthority');
const { LegacyCloudReferenceStore } = require('./security/legacyCloudReferences');
const { registerLaunchStatusIpc } = require('./security/launchStatusIpc');
const { createRemoteDataService, registerRemoteDataIpc } = require('./security/remoteData');
const { checkTorrentHealth } = require('./runtime/torrentHealth');
const { canonicalPortableBytes } = require('./sync/portableArtifactV3');
const {
    SOURCES_PARTITION,
    installMainNavigationPolicy,
    installWebviewAttachmentPolicy,
    openExternalWebUrl
} = require('./security/navigationPolicy');
const args = process.argv;
if (args.includes('--sail-ui-probe')) {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-gpu');
    app.commandLine.appendSwitch('disable-gpu-compositing');
    app.commandLine.appendSwitch('disable-gpu-sandbox');
    app.commandLine.appendSwitch('use-angle', 'swiftshader');
    app.commandLine.appendSwitch('use-gl', 'angle');
    app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
}
// Chosen before the app is ready; see runtime/passwordStore.js for why a desktop Chromium does not know needs it.
{ const passwordStore = require('./runtime/passwordStore').choosePasswordStore({ desktop: process.env.XDG_CURRENT_DESKTOP, argv: args }); if (passwordStore) app.commandLine.appendSwitch('password-store', passwordStore); }
const desktopActivation = require('./runtime/desktopActivation').createDesktopActivation({
    initialArguments: args, getWindow: () => mainWindow,
    // Opening Sail while it is still saving to close (the window is hidden then) cancels the close.
    onShow: () => { cancelDeferredQuit(); return exitCoordinator.abandon() || windowLeave.cancel(); }
});

const protocolActivation = require('./runtime/protocolActivation').createProtocolActivation({
    getWindow: () => mainWindow, focus: () => desktopActivation.focus(), getSupport: () => platformSupport
});
const startHidden = args.includes('--hidden');
let activeBackupProcess = null;
let backingUpZipPath = null;
const uninstallingGameIds = new Set();
let tray = null;
let maintenanceService = null;
let accountServices = null;
let achievementService = null;
let mainWindow = null;
let hostTransferProbeStarted = false;
const fullscreenControllers = new WeakMap();
const fullscreenStates = new WeakMap();
const sailHubGuestContents = new Set();
let runtimeRecovery = null;
let activityMonitor = null;
let nativeProvider = null;
let steamPlayWatcher = null;
let protonManager = null;
let linuxDownloads = null;
let protonProvider = null;
let nativeQuitPrompt = false;
const acknowledgedUnknownSessions = new Set();
let runtimeMonitorTimer = null;
let runtimeMonitorBusy = false;
let deferredQuitRequested = false;
let deferredQuitSyncDeadline = 0;
let deferredQuitTimer = null;
const runtimeProcessMisses = new Map();
let isQuitting = false;
let exitSynced = false;
let relaunchAfterSave = false;
let trayAvailable = false;

let exitWhenClosedSetting = false;
let devToolsEnabled = false;
const windowLeave = require('./runtime/windowLeave').createWindowLeave();
// Files downloading in a browser window of Sail stop when Sail closes. Ask first.
const browserFileDownloads = require('./runtime/browserFileDownloads').createBrowserFileDownloads({
    emit: (channel, data) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data); },
    setProgress: value => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setProgressBar(value); }
});
let browserFilesMayStop = false;
function keepOpenForBrowserFiles() {
    if (browserFilesMayStop || !browserFileDownloads.size) return false;
    const choice = dialog.showMessageBoxSync(mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, { type: 'question',
        message: browserFileDownloads.size === 1 ? 'A file is still downloading.' : `${browserFileDownloads.size} files are still downloading.`,
        detail: 'Closing Sail stops the download, and it has to start over.', buttons: ['Keep Sail open', 'Close Sail'], defaultId: 0, cancelId: 0 });
    browserFilesMayStop = choice === 1;
    return !browserFilesMayStop;
}
const exitCoordinator = require('./runtime/exitCoordinator').createExitCoordinator({
    // Saving before exit includes uploading the library to the cloud, which can take well over 5 seconds on an
    // ordinary connection; that cancelled every close. Allow 30 seconds. The page shows its closing screen for a
    // moment and then the window is hidden, even if saving takes longer. If saving fails or runs out of time,
    // cancel() shows the window again with the reason.
    timeoutMs: 30000,
    request: id => {
        const announce = token => mainWindow.webContents.send('exit-sync-request', id,
            { closingScreen: windowLeave.onScreen(mainWindow), restart: relaunchAfterSave, token });
        // On Linux the window is not hidden; the closing screen stays until Sail has quit.
        if (process.platform === 'linux') announce(0);
        else windowLeave.start(mainWindow, 4500, announce);
    },
    cancel: (id, message) => {
        isQuitting = false;
        exitSynced = false;
        relaunchAfterSave = false;
        acknowledgedUnknownSessions.clear();
        windowLeave.cancel();
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('exit-sync-cancelled', id, message);
            mainWindow.show();
        }
    },
    complete: restart => {
        relaunchAfterSave = false;
        exitSynced = true;
        isQuitting = true;
        if (restart && !launcherUpdate.relaunchAppImage()) app.relaunch();
        app.quit();
    }
});
// The Steam app a Proton launch belongs to: the game's Steam app ID and that app's install folder. The Proton manager
// uses the ID only when the approved executable is inside the folder.
async function protonSteamApp(game) {
    const appId = String(game?.steamAppId || '');
    if (!/^[1-9]\d{0,9}$/.test(appId)) return null;
    try {
        const folder = await steamAppInstallFolder(appId);
        return folder ? { appId, folder } : null;
    } catch (_) { return null; }
}

function resolveLocallyInstalledSteamAppId(appId) {
    return resolveInstalledSteamApp(appId);
}

// Linux Steam games can live in any Steam library folder, not only the main one.
async function steamAppInstalledHere(appId) {
    if (process.platform === 'linux') {
        try { return !!await steamAppInstallFolder(appId); } catch (_) { return false; }
    }
    return isLocallyInstalledSteamAppId(appId) || steamLibraryHasApp(findSteamRoot(), appId);
}

function isLocallyInstalledSteamAppId(appId) {
    return !!resolveLocallyInstalledSteamAppId(appId);
}
const trustedEntryPath = path.join(__dirname, 'index.html');
const authorizeIpcEvent = createTrustedFrameAuthorizer({
    getMainWindow: () => mainWindow,
    trustedEntryPath
});
const supportedIpcMain = createSupportedIpcRegistrar(electronIpcMain, authorizeIpcEvent, platformSupport);
const ipcMain = createAuthorizedIpcRegistrar(supportedIpcMain, authorizeIpcEvent);
ipcMain.handle('platform-get-support', () => ({ ...platformSupport, trayAvailable }));
ipcMain.on('set-exit-behavior', (e, val) => exitWhenClosedSetting = val);
ipcMain.on('set-ui-language', (e, language) => mainI18n.setLanguage(typeof language === 'string' ? language : 'english'));
ipcMain.on('set-devtools-setting', (e, val) => devToolsEnabled = val);

function getRunningProcessSnapshot() {
    return new Promise(resolve => {
        execFile('tasklist.exe', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
            if (error) return resolve({ names: new Set(), pids: new Set(), byPid: new Map() });
            const names = new Set();
            const pids = new Set();
            const byPid = new Map();
            for (const line of String(stdout || '').split(/\r?\n/)) {
                const match = line.match(/^"([^"]*)","(\d+)"/);
                if (!match) continue;
                const name = match[1].toLowerCase();
                const pid = Number(match[2]);
                names.add(name);
                pids.add(pid);
                byPid.set(pid, name);
            }
            resolve({ names, pids, byPid });
        });
    });
}

function runtimeStateSnapshot() {
    const snapshot = nativeProvider ? nativeProvider.snapshot() : runtimeRecovery ? runtimeRecovery.snapshot() : { activeSessions: {}, completedSessions: [], postExitJobs: [] };
    return { ...snapshot, steamPlay: steamPlayWatcher ? steamPlayWatcher.state() : [] };
}

function sendRuntimeState() {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('native-runtime-state', runtimeStateSnapshot());
    refreshDiscordPresence().catch(() => {});
}

function sendRuntimeSessionEnded(event) {
    if (!event) return;
    setImmediate(() => refreshDiscordPresence().catch(() => {}));
    for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('runtime-session-ended', event);
        fullscreenControllers.get(win)?.gameYield.gameEnded(event.gameId);
    }
}

function finishRuntimeSession(payload) {
    if (!runtimeRecovery) return null;
    const event = runtimeRecovery.finishSession(payload);
    if (event) sendRuntimeSessionEnded(event);
    evaluateDeferredQuit();
    return event;
}

// Session id -> the game's program and whether it belongs to a store, for the sessions started since Sail opened.
const sessionPrograms = new Map();
const sessionsChangingProgram = new Set();

/** Ends a play session whose program closed, unless another program of the same game goes on with it. */
async function endOrFollowSession(session, end) {
    const program = sessionPrograms.get(session.sessionId);
    if (!program) { finishRuntimeSession(end); return; }
    if (sessionsChangingProgram.has(session.sessionId)) return;
    sessionsChangingProgram.add(session.sessionId);
    const active = () => Object.values(runtimeRecovery.snapshot().activeSessions || {}).some(item => item.sessionId === session.sessionId);
    let next = null;
    try {
        next = await nextProgram({ ...program, startedAt: session.startedAt, closedAt: end.endedAt, homeDirectory: os.homedir() },
            { processes: getRunningProcessSnapshot, stopped: () => !active() });
    } catch (error) { console.warn('Looking for the rest of the game failed:', error.message); }
    finally { sessionsChangingProgram.delete(session.sessionId); }
    if (!active()) { sessionPrograms.delete(session.sessionId); return; }
    if (next) {
        program.programSince = Date.now();
        whenClosed(next.pid, () => { if (active()) endOrFollowSession(session, { ...end, endedAt: Date.now(), reason: 'process-exited' }); });
        runtimeProcessMisses.delete(session.sessionId);
        runtimeRecovery.touchSession({ gameId: session.gameId, libraryKey: session.libraryKey, sessionId: session.sessionId, observedAt: Date.now(), ...next });
        return;
    }
    sessionPrograms.delete(session.sessionId);
    finishRuntimeSession(end);
}

async function monitorRuntimeSessions() {
    if (process.platform === 'linux' || !runtimeRecovery || runtimeMonitorBusy) return;
    runtimeMonitorBusy = true;
    try {
        const snapshot = runtimeRecovery.snapshot();
        const sessions = Object.values(snapshot.activeSessions || {});
        if (!sessions.length) {
            evaluateDeferredQuit();
            return;
        }
        const running = await getRunningProcessSnapshot();
        const now = Date.now();
        for (const session of sessions) {
            if (sessionsChangingProgram.has(session.sessionId)) continue;
            const expectedName = String(session.exeName || '').toLowerCase();
            const detectedByName = expectedName && running.names.has(expectedName);
            const detectedByPid = session.pid && running.pids.has(Number(session.pid))
                && (!expectedName || running.byPid.get(Number(session.pid)) === expectedName);
            const detected = detectedByName || detectedByPid;
            if (detected) {
                runtimeProcessMisses.delete(session.sessionId);
                runtimeRecovery.touchSession({ gameId: session.gameId, libraryKey: session.libraryKey, sessionId: session.sessionId, observedAt: now });
                continue;
            }
            const misses = (runtimeProcessMisses.get(session.sessionId) || 0) + 1;
            runtimeProcessMisses.set(session.sessionId, misses);
            const staleRecoveredSession = session.recovered && now - session.lastHeartbeatAt > 15000;
            const launchGraceExpired = session.processConfirmed || now - session.startedAt > 45000;
            if (!staleRecoveredSession && (!launchGraceExpired || misses < 3)) continue;
            if (staleRecoveredSession && misses < 3) continue;
            runtimeProcessMisses.delete(session.sessionId);
            endOrFollowSession(session, {
                gameId: session.gameId,
                libraryKey: session.libraryKey,
                sessionId: session.sessionId,
                // Noticed a few checks late, so the time it was last seen counts.
                endedAt: session.recovered || sessionPrograms.get(session.sessionId)?.programSince ? session.lastHeartbeatAt : now,
                reason: session.recovered ? 'launcher-recovered-session' : 'process-exited'
            });
        }
    } finally {
        runtimeMonitorBusy = false;
    }
}

function startRuntimeMonitor() {
    clearInterval(runtimeMonitorTimer);
    runtimeMonitorTimer = setInterval(() => monitorRuntimeSessions().catch(() => {}), 10000);
    if (runtimeMonitorTimer.unref) runtimeMonitorTimer.unref();
    monitorRuntimeSessions().catch(() => {});
}

// For updates: work that already failed once, or has made no progress for staleAfterMs, is picked up
// again on the next start, so it need not hold the update.
function postExitWorkStillRunning(snapshot, { ignoreRetries = false, staleAfterMs = 0 } = {}) {
    const now = Date.now();
    return (snapshot.postExitJobs || []).some(job => [job.save, job.config].some(operation =>
        operation && operation.required && ['pending', 'running'].includes(operation.status)
            && !(ignoreRetries && operation.retrying)
            && !(staleAfterMs && Number(job.updatedAt) > 0 && now - Number(job.updatedAt) > staleAfterMs)
    ));
}

// Opening Sail again while it waits for a game or download to end means it should stay.
function cancelDeferredQuit() {
    if (!deferredQuitRequested || isQuitting) return;
    deferredQuitRequested = false;
    relaunchAfterSave = false;
    clearTimeout(deferredQuitTimer);
    deferredQuitTimer = null;
}

function evaluateDeferredQuit() {
    if (!deferredQuitRequested || !runtimeRecovery) return;
    const snapshot = runtimeRecovery.snapshot();
    if (Object.keys(snapshot.activeSessions || {}).length || protonManager?.installations?.pendingBindings().length || linuxDownloads?.pendingBindings().length) {
        clearTimeout(deferredQuitTimer); deferredQuitTimer = setTimeout(evaluateDeferredQuit, 1000); return;
    }
    if (!deferredQuitSyncDeadline) deferredQuitSyncDeadline = Date.now() + 120000;
    if (postExitWorkStillRunning(snapshot) && Date.now() < deferredQuitSyncDeadline) {
        clearTimeout(deferredQuitTimer);
        deferredQuitTimer = setTimeout(evaluateDeferredQuit, 1000);
        return;
    }
    deferredQuitRequested = false;
    clearTimeout(deferredQuitTimer);
    deferredQuitTimer = null;
    isQuitting = true;
    app.quit();
}

function refuseNativeQuitWhileActive(sessions) {
    if (process.platform !== 'linux' || !sessions.length) return false;
    const active = sessions.filter(session => session.provider === 'linux-native');
    if (!active.length) return false;
    const unknown = active.filter(session => ['tracking-lost', 'cleanup-failed'].includes(session.native.phase));
    const requestedRestart = relaunchAfterSave;
    deferredQuitRequested = false;
    clearTimeout(deferredQuitTimer);
    deferredQuitTimer = null;
    if (unknown.length === active.length && active.every(session => acknowledgedUnknownSessions.has(session.sessionId))) return false;
    relaunchAfterSave = false;
    isQuitting = false;
    if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); }
    if (unknown.length !== active.length) {
        const cleanupOnly = active.every(session => session.native.receipt && session.native.receipt.scriptView && session.native.receipt.scriptView.gameFinished);
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('platform-operation-unavailable',
            cleanupOnly ? 'Script cleanup is still unresolved. Wait for cleanup, then explicitly Close or Restart Sail. Playtime is frozen and this exit request was cancelled.'
                : 'A native game is still active. Stop or wait for the game, then explicitly Close or Restart Sail. This exit request was cancelled.');
        return true;
    }
    if (!nativeQuitPrompt) {
        nativeQuitPrompt = true;
        const cleanupOnly = active.every(session => session.native.receipt && session.native.receipt.scriptView && session.native.receipt.scriptView.gameFinished);
        dialog.showMessageBox(mainWindow, { type: 'warning', buttons: ['Keep Sail open', requestedRestart ? 'Restart with tracking unresolved' : 'Exit with tracking unresolved'],
            defaultId: 0, cancelId: 0, message: cleanupOnly ? 'Script cleanup remains unresolved.' : 'The game may still be running.',
            detail: cleanupOnly ? 'Sail cannot verify successful script cleanup. Leaving does not remove the file view or mark the session completed. Frozen playtime and the unresolved session will be kept for recovery. Local library changes must still save successfully.'
                : 'Sail lost verified process ownership. Leaving does not stop the game or mark it completed. The last measured duration and unresolved session will be kept for recovery. Local library changes must still save successfully.'
        }).then(async decision => {
            if (decision.response !== 1) return;
            const ids = active.map(session => session.sessionId);
            await nativeProvider.acknowledgeUnresolvedExit(ids);
            ids.forEach(id => acknowledgedUnknownSessions.add(id));
            relaunchAfterSave = requestedRestart;
            requestApplicationQuit();
        }).catch(error => {
            acknowledgedUnknownSessions.clear(); relaunchAfterSave = false;
            if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('platform-operation-unavailable',
                `Sail stayed open: the unresolved session could not be saved (${error.message}). Retry closing.`);
        }).finally(() => { nativeQuitPrompt = false; });
    }
    return true;
}

function deferQuitForRuntimeWork() {
    // isQuitting means the runtime wait already finished (or hit its deadline).
    // before-quit and repeated Close/Restart must advance that same decision.
    if (!isQuitting && keepOpenForBrowserFiles()) return true;
    if (isQuitting || !runtimeRecovery) return false;
    const nativeSessions = Object.values(runtimeRecovery.snapshot().activeSessions || {});
    if (refuseNativeQuitWhileActive(nativeSessions)) return true;
    if (process.platform === 'linux' && nativeSessions.length && nativeSessions.every(session =>
        session.provider === 'linux-native' && ['tracking-lost', 'cleanup-failed'].includes(session.native.phase) && acknowledgedUnknownSessions.has(session.sessionId))) return false;
    if (deferredQuitRequested) return true;
    const snapshot = runtimeRecovery.snapshot();
    const hasActiveGame = Object.keys(snapshot.activeSessions || {}).length > 0 || !!protonManager?.installations?.pendingBindings().length || !!linuxDownloads?.pendingBindings().length;
    const hasActiveSaveWork = postExitWorkStillRunning(snapshot);
    if (!hasActiveGame && !hasActiveSaveWork) return false;
    deferredQuitRequested = true;
    deferredQuitSyncDeadline = hasActiveGame ? 0 : Date.now() + 120000;
    for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.hide();
    }
    try {
        if (tray && typeof tray.displayBalloon === 'function') {
            tray.displayBalloon({
                title: 'Sail is protecting this session',
                content: hasActiveGame
                    ? 'Sail will stay in the tray until the game closes and its save work finishes.'
                    : 'Sail will finish the current save operation before closing.'
            });
        }
    } catch (_) {}
    evaluateDeferredQuit();
    return true;
}

function hideToTray(win) {
    if (!win) return;
    if (platformSupport.isolated) win.minimize();
    else if (process.platform === 'linux') win.hide();
    else windowLeave.start(win, 900, token => { if (token) win.webContents.send('window-leave', token); });
}

function requestApplicationQuit() {
    if (deferQuitForRuntimeWork()) return false;
    isQuitting = true;
    app.quit();
    return true;
}

let currentInstallerMute = true;
// The running installer reads this file, so the setting also works in the middle of an install.
ipcMain.on('set-installer-low-priority', (e, on) => {
    try { fs.writeFileSync(path.join(app.getPath('userData'), '.installer_low_priority'), on ? '1' : '0'); }
    catch (error) { console.error('Installer priority setting could not be saved:', error.message); }
});
ipcMain.on('toggle-installer-mute', (e, state) => {
    currentInstallerMute = !!state;
    try { require('fs').writeFileSync(require('path').join(app.getPath('userData'), '.installer_mute'), state ? '1' : '0'); } catch(e) {}
});

// --- DISCORD RPC ENGINE (WITH RETRY SYSTEM) ---
const clientId = '1486922616701849700';
const SAIL_WEBSITE_URL = 'https://sail-launcher.sailhub.fyi';
const SAIL_HUB_MODS_ORIGIN = SAIL_WEBSITE_URL;
const SAIL_HUB_MODS_PARTITION = 'persist:sailhub-mods';
const SAIL_HUB_PLACEHOLDER_REFRESH_TOKEN = 'sail-launcher-managed';
let sailHubAuthRefreshTimer = null;

function isSailHubModsUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) return false;
    try {
        const parsed = new URL(rawUrl);
        return parsed.origin === SAIL_HUB_MODS_ORIGIN && parsed.pathname === '/plugins';
    } catch (_) {
        return false;
    }
}

async function syncSailHubGuestAuth(guestContents) {
    if (!guestContents || typeof guestContents.getURL !== 'function'
        || (typeof guestContents.isDestroyed === 'function' && guestContents.isDestroyed())
        || !isSailHubModsUrl(guestContents.getURL())) return;

    let session = null;
    try {
        session = accountServices && accountServices.accountService
            ? await accountServices.accountService.sessionForWebsite()
            : null;
    } catch (error) {
        console.error('Sail Hub account session restore failed:', error && error.message || error);
        return;
    }

    // supabase-js needs a refresh token to accept a session; the website gets a placeholder so it can never
    // rotate (and revoke) the launcher's. The launcher hands over a new access token before this one runs out.
    const handoff = session
        ? { access_token: session.access_token, refresh_token: SAIL_HUB_PLACEHOLDER_REFRESH_TOKEN }
        : null;
    scheduleSailHubGuestAuthRefresh(session);
    const serialized = JSON.stringify(handoff);
    if (accountServices && accountServices.accountService && typeof accountServices.accountService.recordAuth === 'function') accountServices.accountService.recordAuth(handoff ? 'Sail Hub tab: launcher session handed to the website' : 'Sail Hub tab: no launcher session, website signed out');
    const script = `(async (launcherSession) => {
        let client = window.sailSupabase;
        for (let attempt = 0; !client?.auth && attempt < 20; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 100));
            client = window.sailSupabase;
        }
        if (!client?.auth) return;
        if (launcherSession) {
            const result = await client.auth.setSession(launcherSession);
            if (result && result.error) throw result.error;
        } else {
            await client.auth.signOut({ scope: 'local' });
        }
        if (typeof window.refreshAuth === 'function') await window.refreshAuth();
    })(${serialized})`;

    try {
        await guestContents.executeJavaScript(script, true);
    } catch (error) {
        console.error('Sail Hub account session restore failed:', error && error.message || error);
    }
}

function registerSailHubGuestContents(guestContents) {
    if (!guestContents || guestContents.session !== session.fromPartition(SAIL_HUB_MODS_PARTITION)) return;
    sailHubGuestContents.add(guestContents);
    const sync = () => { syncSailHubGuestAuth(guestContents).catch(() => {}); };
    guestContents.on('did-finish-load', sync);
    guestContents.once('destroyed', () => sailHubGuestContents.delete(guestContents));
    sync();
}

function notifySailHubGuestAuthChange() {
    for (const guestContents of sailHubGuestContents) {
        syncSailHubGuestAuth(guestContents).catch(() => {});
    }
}

// Re-sync shortly before the handed-over access token runs out; sessionForWebsite refreshes it at that point.
function scheduleSailHubGuestAuthRefresh(session) {
    clearTimeout(sailHubAuthRefreshTimer);
    sailHubAuthRefreshTimer = null;
    if (!session || !Number.isFinite(Number(session.expires_at)) || sailHubGuestContents.size === 0) return;
    const delayMs = Math.max(60, Number(session.expires_at) - Date.now() / 1000 - 240) * 1000;
    sailHubAuthRefreshTimer = setTimeout(notifySailHubGuestAuthChange, Math.min(delayMs, 2 ** 31 - 1));
}

let rpc = null;
let rpcEnabled = true;
let rpcRetryInterval = null;

const discordGamePresence = require('./runtime/discordGamePresence');
const discordGameClient = discordGamePresence.createGameClientPresence({ createClient: () => new (require('discord-rpc').Client)({ transport: 'ipc' }),
    log: message => console.log(message), onLost: () => discordGameLost() });
let discordGameLookup = null;
let discordGameDrops = { key: '', count: 0 };
let discordGameRetry = null;

// Discord can close the game's connection (for example while its own game list changes). Show it again shortly; a
// game Discord keeps closing stays on Sail's own activity until the game is started again.
function discordGameLost() {
    if (discordGameDrops.key !== discordPresenceKey) discordGameDrops = { key: discordPresenceKey, count: 0 };
    discordGameDrops.count++;
    if (discordGameRetry) clearTimeout(discordGameRetry);
    discordGameRetry = setTimeout(() => { discordGameRetry = null; refreshDiscordPresence(true).catch(() => {}); }, discordGameDrops.count === 1 ? 2000 : 15000);
    discordGameRetry.unref?.();
}
let windowsPlayingGame = null;
let discordPresenceKey = null;
let discordPresenceRun = 0;

// The game being played right now. On Linux this comes from the play sessions Sail tracks itself (Sail's Proton
// and native games once the game is confirmed, Steam games while Steam runs them); on Windows from the renderer.
function discordPlayingGame() {
    if (process.platform !== 'linux') return windowsPlayingGame;
    let sessions = [];
    try { sessions = Object.values(runtimeStateSnapshot().activeSessions || {}); } catch (_) { return null; }
    for (const session of sessions.sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0))) {
        if (session.provider === 'linux-native') {
            const runtime = session.native && session.native.runtime;
            if (runtime && runtime.activity !== 'game') continue;
            if (runtime && ['proton-umu', 'wine'].includes(runtime.backend) && !session.native.gameConfirmed) continue;
            if (!['running', 'root-exited-descendants-running'].includes(session.native && session.native.phase)) continue;
        } else if (!String(session.exeName || '').startsWith('steam-app-')) continue;
        let game = null;
        try { game = gateAProfileStore().activeGameMetadata(session.gameId); } catch (_) { /* another library */ }
        if (game && `${game.profileId}:${game.libraryId}` !== session.libraryKey) game = null;
        return { gameId: String(session.gameId), name: game && game.name || session.gameName, steamAppId: game && game.steamAppId || '',
            startedAt: session.startedAt };
    }
    return null;
}

async function refreshDiscordPresence(force = false) {
    const playing = rpcEnabled ? discordPlayingGame() : null;
    const key = playing ? `${playing.gameId}|${playing.name}|${playing.startedAt}` : '';
    if (!force && key === discordPresenceKey) return;
    discordPresenceKey = key;
    const run = ++discordPresenceRun;
    if (!playing) { await discordGameClient.close(); if (run === discordPresenceRun) setActivity(null); return; }
    let match = null;
    try {
        discordGameLookup = discordGameLookup || discordGamePresence.createDetectableLookup({ cacheFile: path.join(app.getPath('userData'), 'runtime', 'discord-games.json') });
        match = await discordGameLookup.find(playing);
    } catch (_) { /* fall back to Sail's own activity */ }
    if (run !== discordPresenceRun) return;
    // Shown as the game itself, like Discord's own detection; Sail's activity steps aside so only the game shows.
    const dropped = discordGameDrops.key === key && discordGameDrops.count >= 3;
    if (match && !dropped && await discordGameClient.show(match.id, playing)) {
        if (run !== discordPresenceRun) return;
        if (rpc) rpc.clearActivity().catch(() => {});
        return;
    }
    if (run !== discordPresenceRun) return;
    await discordGameClient.close();
    setActivity(playing);
}

function setActivity(playing) {
    if (!rpc || !rpcEnabled) {
        console.log(`RPC skip: rpc=${!!rpc}, enabled=${rpcEnabled}`);
        return;
    }
    try {
        if (playing) {
            const activity = discordGamePresence.sailGameActivity(playing, SAIL_WEBSITE_URL);
            console.log('Updating Discord Activity:', activity.details);
            rpc.request('SET_ACTIVITY', { pid: process.pid, activity }).catch(err => console.error('RPC setActivity Error:', err));
            return;
        }
        const activity = {
            details: 'Browsing Library',
            state: 'Looking for something to play',
            buttons: [{ label: 'Sail Launcher', url: SAIL_WEBSITE_URL }],
            instance: false,
        };
        
        console.log("Updating Discord Activity:", activity.state || "Idle");
        rpc.setActivity(activity).catch(err => console.error("RPC setActivity Error:", err));
    } catch (e) {
        console.error("RPC setActivity Exception:", e);
    }
}

function findBestExe(folderPath, gameName = "") {
    let bestExe = null;
    let maxRes = -1;
    const cleanGameName = gameName ? gameName.toLowerCase().replace(/[^a-z0-9]/g, '') : "";

    function scan(dir) {
        if (!fs.existsSync(dir)) return;
        let files;
        try { files = fs.readdirSync(dir); } catch(e) { return; }
        
        for (const file of files) {
            const full = path.join(dir, file);
            let stat;
            try { stat = fs.lstatSync(full); } catch(e) { continue; }
            // Maintenance and executable discovery must never traverse links/junctions outside
            // the installation that the user selected.
            if (stat.isSymbolicLink()) continue;
            
            if (stat.isDirectory()) {
                const lowerDir = file.toLowerCase();
                if (lowerDir.includes('redist') || lowerDir.includes('engine') || lowerDir.includes('extra') || lowerDir.includes('commonredist') || lowerDir.includes('__installer')) continue;
                scan(full);
            } else if (file.toLowerCase().endsWith('.exe')) {
                const lowerFile = file.toLowerCase();
                if (lowerFile.includes('unins') || lowerFile.includes('crash') || lowerFile.includes('helper') || lowerFile.includes('setup') || lowerFile.includes('reporter') || lowerFile.includes('overlay')) continue;
                
                let score = stat.size;
                // Boost score if the file name contains the game name
                if (cleanGameName && lowerFile.replace(/[^a-z0-9]/g, '').includes(cleanGameName)) {
                    score += 1000000000; // Big boost for name matching
                }

                if (score > maxRes) {
                    maxRes = score;
                    bestExe = full;
                }
            }
        }
    }
    scan(folderPath);
    return bestExe;
}

function connectRPC() {
    if (!rpcEnabled) return;
    if (rpc) {
        console.log("RPC already connected.");
        return;
    }
    
    console.log("Attempting to connect to Discord RPC with Client ID:", clientId);
    const tempRpc = new (require('discord-rpc').Client)({ transport: 'ipc' });

    tempRpc.on('ready', () => {
        console.log("Discord RPC Connected Successfully! (ready event)");
        rpc = tempRpc;
        if (rpcRetryInterval) { clearInterval(rpcRetryInterval); rpcRetryInterval = null; }
        refreshDiscordPresence(true).catch(() => {});
    });

    tempRpc.on('error', (err) => {
        console.error("Discord RPC Client Error:", err.message);
        rpc = null;
    });

    tempRpc.on('disconnected', () => {
        console.log("Discord RPC Disconnected event.");
        rpc = null;
        if (rpcEnabled && !rpcRetryInterval) {
            rpcRetryInterval = setInterval(connectRPC, 15000);
        }
    });

    tempRpc.login({ clientId }).then(() => {
        console.log("RPC Login promise resolved.");
    }).catch(err => {
        console.log("Discord RPC Login Failed (promise catch):", err.message);
        rpc = null;
        if (!rpcRetryInterval && rpcEnabled) {
            rpcRetryInterval = setInterval(connectRPC, 15000);
        }
    });
}

ipcMain.on('set-rpc-setting', (e, disableRpc) => {
    rpcEnabled = !disableRpc;
    if (rpcEnabled && !rpc) {
        connectRPC();
    } else if (!rpcEnabled) {
        if (rpcRetryInterval) { clearInterval(rpcRetryInterval); rpcRetryInterval = null; }
        discordPresenceKey = null; discordPresenceRun++;
        discordGameClient.close().catch(() => {});
        if (rpc) {
            rpc.clearActivity().catch(console.error);
            rpc.destroy().catch(console.error);
            rpc = null;
        }
    }
});

ipcMain.on('update-rpc', (e, gameName) => {
    // Linux follows Sail's own play sessions; the renderer's message only matters on Windows.
    if (process.platform !== 'linux') {
        let game = null;
        if (typeof gameName === 'string' && gameName) {
            try { game = gateAProfileStore().loadActiveSnapshot().myGames.find(item => item.name === gameName) || null; } catch (_) { /* name only */ }
        }
        windowsPlayingGame = typeof gameName === 'string' && gameName
            ? { gameId: game ? String(game.id) : gameName, name: gameName, steamAppId: game && game.steamAppId || '', startedAt: Date.now() } : null;
    }
    refreshDiscordPresence().catch(() => {});
});

// --- LAUNCH STATUS ---
registerLaunchStatusIpc(ipcMain, {
    resolveGameMetadata: gameId => gateAProfileStore().activeGameMetadata(gameId)
});

function hostTransferProbePayload(job) {
    if (!job) return { totalBytes: 0, files: [] };
    const roots = [...new Set([job.directory, job.quarantinePath, job.finalDirectory]
        .filter(value => typeof value === 'string' && value))];
    const files = [];
    const walk = (directory, depth = 0) => {
        if (depth > 8 || files.length >= 1000) return;
        let entries;
        try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch (_) { return; }
        for (const entry of entries) {
            if (files.length >= 1000) break;
            const fullPath = path.join(directory, entry.name);
            let stats;
            try { stats = fs.lstatSync(fullPath); } catch (_) { continue; }
            if (stats.isSymbolicLink()) continue;
            if (stats.isDirectory()) {
                walk(fullPath, depth + 1);
                continue;
            }
            if (!stats.isFile() || !stats.size || entry.name.endsWith('.aria2')
                || entry.name.startsWith('_cover') || entry.name.startsWith('.')) continue;
            files.push({ name: entry.name.slice(0, 240), bytes: stats.size });
        }
    };
    roots.forEach(root => walk(root));
    return {
        totalBytes: files.reduce((total, file) => total + file.bytes, 0),
        files: files.slice(0, 20)
    };
}

async function runHostTransferProbe(win) {
    const fixtures = [
        {
            label: 'Sail FileDitch transfer probe',
            url: process.env.SAIL_FILEDITCH_TRANSFER_PROBE_URL || '',
            expectedHost: 'fileditchfiles.me'
        },
        {
            label: 'Sail BuzzHeavier transfer probe',
            url: process.env.SAIL_BUZZHEAVIER_TRANSFER_PROBE_URL || '',
            expectedHost: 'buzzheavier.com'
        }
    ];
    const report = { startedAt: new Date().toISOString(), fixtures: [] };
    const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

    for (const fixture of fixtures) {
        const row = { label: fixture.label, sourceUrl: fixture.url, expectedHost: fixture.expectedHost };
        let job = null;
        try {
            const start = await win.webContents.executeJavaScript(
                `window.__sailStartHostTransferProbe(${JSON.stringify(fixture)})`, true
            );
            Object.assign(row, { id: start && start.id || '', host: start && start.host || '', buttonText: start && start.buttonText || '' });
            if (!row.id) throw new Error(start && start.error || 'The launcher did not create a download job.');

            const deadline = Date.now() + 120000;
            while (Date.now() < deadline) {
                job = downloadJobDirectories.get(row.id) || job;
                const payload = hostTransferProbePayload(job);
                const state = await win.webContents.executeJavaScript(
                    `window.__sailGetHostTransferProbeState(${JSON.stringify(row.id)})`, true
                );
                row.rendererState = state;
                row.jobState = job && job.state || '';
                row.payload = payload;
                if (payload.totalBytes > 0 && state && (state.sawProcessing || state.completed)) {
                    row.transferComplete = true;
                    break;
                }
                if (state && state.error && !state.sawProcessing) {
                    row.error = state.error;
                    break;
                }
                await pause(200);
            }
            if (!row.transferComplete && !row.error) row.error = 'Timed out before a complete payload transfer was observed.';
        } catch (error) {
            row.error = error && error.message || String(error);
        } finally {
            if (row.id) {
                try {
                    row.cancellation = await win.webContents.executeJavaScript(
                        `window.__sailCancelHostTransferProbe(${JSON.stringify(row.id)})`, true
                    );
                } catch (_) {}
                await pause(500);
                row.payload = hostTransferProbePayload(job);
            }
        }
        row.passed = row.transferComplete === true
            && row.payload && row.payload.totalBytes > 0
            && row.host === row.expectedHost
            && /^⬇️ Download/.test(row.buttonText || '');
        report.fixtures.push(row);
    }

    report.finishedAt = new Date().toISOString();
    report.passed = report.fixtures.length === fixtures.length && report.fixtures.every(row => row.passed);
    const reportPath = path.join(app.getPath('userData'), 'sail-host-transfer-probe.json');
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    app.exit(report.passed ? 0 : 4);
}

function createWindow() {
    const windowStatePath = path.join(app.getPath('userData'), 'window-state.json');
    let state = { width: 1300, height: 850 };
    try { if (fs.existsSync(windowStatePath)) state = JSON.parse(fs.readFileSync(windowStatePath, 'utf8')); } catch (e) { }

    const win = new BrowserWindow({
        width: state.width, height: state.height, x: state.x, y: state.y, frame: false, titleBarStyle: 'hidden', transparent: true,
        icon: path.join(__dirname, process.platform === 'linux' ? 'icon.png' : 'icon.ico'),
        show: false,
        webPreferences: { nodeIntegration: true, contextIsolation: false, webSecurity: true, webviewTag: true,
            ...(platformSupport.isolated ? { preload: path.join(__dirname, 'runtime', 'devPreload.cjs') } : {}),
            ...(platformSupport.isolated ? { spellcheck: false } : {}) }
    });
    mainWindow = win;
    recordRenderer(launcherLog, win.webContents);
    desktopActivation.resetRenderer();
    protocolActivation.resetRenderer();
    win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) {
            desktopActivation.resetRenderer();
            protocolActivation.resetRenderer();
        }
    });
    win.once('closed', () => {
        if (mainWindow === win) mainWindow = null;
    });

    win.once('ready-to-show', () => {
        if ((!startHidden || ((process.platform === 'linux' || platformSupport.isolated) && !trayAvailable)) && !win.isDestroyed()) win.show();
    });

    const saveBounds = () => {
        if (!win.isMaximized() && !win.isMinimized() && !isWindowFullscreen(win)) {
            try { fs.writeFileSync(windowStatePath, JSON.stringify(win.getBounds())); } catch (e) { }
        }
    };
    let saveBoundsTimeout;
    const debouncedSaveBounds = () => {
        clearTimeout(saveBoundsTimeout);
        saveBoundsTimeout = setTimeout(saveBounds, 500);
    };

    win.on('close', saveBounds);
    win.on('resized', debouncedSaveBounds);
    win.on('moved', debouncedSaveBounds);
    let restoreNormalWindowLevelAfterFullscreen = false;
    let normalWindowStateBeforeFullscreen = null;
    let fullscreenDisplayTransferPending = false;
    let restoreNormalWindowStateTimeout = null;
    const sendFullscreenState = (active = win.isFullScreen()) => {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
            win.webContents.send('window-fullscreen-changed', active === true);
        }
    };
    const rememberNormalWindowState = () => {
        if (normalWindowStateBeforeFullscreen || win.isDestroyed()) return;
        const wasMaximized = win.isMaximized();
        normalWindowStateBeforeFullscreen = {
            bounds: wasMaximized ? win.getNormalBounds() : win.getBounds(),
            wasMaximized
        };
    };
    const restoreNormalWindowState = (attempt = 0) => {
        if (!normalWindowStateBeforeFullscreen || fullscreenDisplayTransferPending || win.isDestroyed()) return;
        clearTimeout(restoreNormalWindowStateTimeout);
        restoreNormalWindowStateTimeout = setTimeout(() => {
            if (!normalWindowStateBeforeFullscreen || fullscreenDisplayTransferPending || win.isDestroyed() || isWindowFullscreen(win)) return;
            if (win.isFullScreen()) {
                if (attempt < 20) restoreNormalWindowState(attempt + 1);
                return;
            }

            const previousState = normalWindowStateBeforeFullscreen;
            normalWindowStateBeforeFullscreen = null;
            if (previousState.wasMaximized) {
                win.setBounds(previousState.bounds);
                win.maximize();
            } else {
                if (win.isMaximized()) win.unmaximize();
                win.setBounds(previousState.bounds);
            }
        }, attempt === 0 ? 0 : 16);
    };
    const raiseFullscreenWindowLevel = () => {
        // Fullscreen docks such as MyDockFinder can stay above an ordinary
        // Electron fullscreen window. Raise Sail only for the fullscreen
        // session so the desktop chrome hides and the exit control stays usable.
        if (gameYield.mayRaise() && !win.isAlwaysOnTop()) {
            restoreNormalWindowLevelAfterFullscreen = true;
            win.setAlwaysOnTop(true, 'screen-saver');
        }
    };
    const restoreNormalWindowLevel = () => {
        if (restoreNormalWindowLevelAfterFullscreen) {
            restoreNormalWindowLevelAfterFullscreen = false;
            win.setAlwaysOnTop(false);
        }
    };
    const gameYield = createFullscreenGameYield({
        isFullscreen: () => !win.isDestroyed() && isWindowFullscreen(win),
        isFocused: () => !win.isDestroyed() && win.isFocused(),
        raise: raiseFullscreenWindowLevel,
        lower: () => { if (!win.isDestroyed()) restoreNormalWindowLevel(); },
        minimize: () => win.minimize(),
        comeBack: () => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); raiseFullscreenWindowLevel(); },
        // A Linux compositor may not let Sail come back by itself after being minimized.
        canMinimize: process.platform === 'win32'
    });
    win.on('blur', () => gameYield.blurred());
    win.on('focus', () => gameYield.focused());
    const setNativeFullscreen = active => {
        const enabled = active === true;
        if (enabled) rememberNormalWindowState();
        fullscreenStates.set(win, enabled);
        if (enabled) raiseFullscreenWindowLevel();
        win.setFullScreen(enabled);
        if (!enabled) {
            restoreNormalWindowLevel();
            restoreNormalWindowState();
        }
        // Windows can resize synchronously without emitting the macOS-style
        // transition event, so update the renderer immediately as well.
        sendFullscreenState(enabled);
    };
    fullscreenControllers.set(win, {
        setFullscreen: setNativeFullscreen,
        gameYield,
        rememberNormalWindowState,
        beginDisplayTransfer: () => { fullscreenDisplayTransferPending = true; },
        finishDisplayTransfer: () => { fullscreenDisplayTransferPending = false; }
    });
    win.on('enter-full-screen', () => {
        fullscreenStates.set(win, true);
        raiseFullscreenWindowLevel();
        sendFullscreenState(true);
    });
    win.on('leave-full-screen', () => {
        fullscreenStates.set(win, false);
        restoreNormalWindowLevel();
        restoreNormalWindowState();
        sendFullscreenState(false);
    });
    win.on('will-move', (event, newBounds) => {
        if (!isWindowFullscreen(win)) return;
        if (normalWindowStateBeforeFullscreen && newBounds) {
            const fullscreenBounds = win.getBounds();
            normalWindowStateBeforeFullscreen.bounds = {
                ...normalWindowStateBeforeFullscreen.bounds,
                x: normalWindowStateBeforeFullscreen.bounds.x + newBounds.x - fullscreenBounds.x,
                y: normalWindowStateBeforeFullscreen.bounds.y + newBounds.y - fullscreenBounds.y
            };
        }
        event.preventDefault();
        setNativeFullscreen(false);
    });
    win.webContents.once('did-finish-load', sendFullscreenState);

    installMainNavigationPolicy(win.webContents, { shell, trustedEntryPath });
    installWebviewAttachmentPolicy(win.webContents, {
        shell,
        session,
        onSailLauncherProtocol: handleProtocolUrl
    });
    if (!platformSupport.features.remoteContent.available) win.webContents.on('will-attach-webview', event => event.preventDefault());
    win.webContents.on('did-attach-webview', (_event, guestContents) => {
        registerSailHubGuestContents(guestContents);
    });

    // Setup Ad Blocker for Webview and Main Window
    const adBlockList = [
        'doubleclick.net', 'google-analytics.com', 'googlesyndication.com',
        'googleadservices.com', 'googletagservices.com', 'adservice.google.com',
        'adsystem.com', 'popads.net', 'propellerads.com', 'exoclick.com',
        'adnxs.com', 'adroll.com', 'adskeeper.co.uk', 'adsterra.com',
        'mgid.com', 'outbrain.com', 'taboola.com', 'criteo.com',
        'amazon-adsystem.com', 'carbonads.net', 'buysellads.com',
        'adcolony.com', 'unityads', 'applovin.com', 'ironsrc.com',
        'trafficjunky.com', 'a.orstatic.com', 'onclickads.net',
        'onclickperformance.com', 'juicyads.com', 'ero-advertising.com',
        'exosrv.com', 'ad-delivery.net', 'nativeads.com', 'adzerk.net',
        'smartadserver.com', 'onclickgo.com', 'onclickalgo.com', 'ad-revenue.com',
        'ad-delivery', 'adcontent', 'analytics'
    ];

    const patchSailhubHeaders = (details, callback) => {
        const h = details.requestHeaders;
        const uaKey = Object.keys(h).find(k => k.toLowerCase() === 'user-agent');
        if (uaKey) h[uaKey] = h[uaKey].replace(/\s*Electron\/[\d.]+/g, '').trim();
        const chuaKey = Object.keys(h).find(k => k.toLowerCase() === 'sec-ch-ua');
        if (chuaKey) h[chuaKey] = h[chuaKey].replace(/"Electron";v="[^"]*",?\s*/g, '').replace(/,\s*$/, '').trim();
        const refKey = Object.keys(h).find(k => k.toLowerCase() === 'referer');
        if (refKey && h[refKey].startsWith('file://')) delete h[refKey];
        callback({ requestHeaders: h });
    };
    const sailhubHeaderUrls = ['https://sailhub.fyi/*', 'https://*.sailhub.fyi/*'];
    win.webContents.session.webRequest.onBeforeSendHeaders({ urls: sailhubHeaderUrls }, patchSailhubHeaders);
    session.fromPartition('persist:sailhub-mods').webRequest.onBeforeSendHeaders({ urls: sailhubHeaderUrls }, patchSailhubHeaders);


    win.webContents.session.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
        if (!platformSupport.features.remoteContent.available && !require('./runtime/steamArtworkPolicy').allowsSteamArtwork(details, platformSupport)) return require('./runtime/offlineNetwork').blockElectronRequest(details, callback);
        const url = details.url.toLowerCase();
        const shouldBlock = adBlockList.some(domain => url.includes(domain));
        if (shouldBlock) {
            callback({ cancel: true });
        } else {
            callback({ cancel: false });
        }
    });

    const handleSessionDownload = createBrowserWillDownloadHandler({
        intents: browserDownloadIntents,
        isCaptureEnabled: () => browserDownloadCapture.enabled,
        isRegistered: webContentsId => browserDownloadWebContents.has(webContentsId),
        capture: (item, webContentsId, intent) => captureBrowserDownload(win.webContents, item, webContentsId, intent),
        fallback(event, item, downloadWebContents) {
        if (downloadWebContents && managedResolverWebContents.has(downloadWebContents.id)) return;
        item.pause();
        const filename = item.getFilename();
        dialog.showSaveDialog(win, {
            defaultPath: path.join(app.getPath('downloads'), filename),
            title: 'Choose Download Location'
        }).then(result => {
            if (result.canceled || !result.filePath) {
                item.cancel();
            } else {
                item.setSavePath(result.filePath);
                browserFileDownloads.track(item, path.basename(result.filePath));
                item.resume();
            }
        });
        }
    });
    const downloadSessions = new Set([
        win.webContents.session,
        session.fromPartition('persist:sailhub-mods'),
        session.fromPartition(SOURCES_PARTITION)
    ]);
    for (const downloadSession of downloadSessions) downloadSession.on('will-download', handleSessionDownload);

    win.webContents.on('context-menu', (e, props) => {
        const template = require('./runtime/spellcheckMenu').spellingMenuTemplate(props, {
            replace: suggestion => win.webContents.replaceMisspelling(suggestion),
            addToDictionary: word => win.webContents.session.addWordToSpellCheckerDictionary(word)
        });
        if (devToolsEnabled) {
            if (template.length) template.push({ type: 'separator' });
            template.push({ label: 'Inspect Element', click: () => win.webContents.inspectElement(props.x, props.y) });
        }
        if (template.length) Menu.buildFromTemplate(template).popup({ window: win });
    });

    win.webContents.on('before-input-event', (event, input) => {
        if (!devToolsEnabled && input.type === 'keyDown' && ((input.control && input.shift && input.key.toLowerCase() === 'i') || input.key === 'F12')) {
            event.preventDefault();
        }
    });

    let rendererRecoveryAttempts = 0;
    let rendererRecoveryResetTimer = null;
    win.webContents.on('did-finish-load', () => {
        clearTimeout(rendererRecoveryResetTimer);
        rendererRecoveryResetTimer = setTimeout(() => { rendererRecoveryAttempts = 0; }, 30000);
        if (process.argv.includes('--sail-ui-probe')) {
            setTimeout(async () => {
                try {
                    const result = await win.webContents.executeJavaScript(`(async () => {
                        const page = document.getElementById('gamePageView');
                        const layout = document.getElementById('gpContentLayout');
                        const panel = document.getElementById('gpAchievementsPanel');
                        const browse = document.getElementById('achievementBrowseList');
                        const recent = document.getElementById('achievementRecentList');
                        const sample = document.createElement('div');
                        sample.className = 'achievement-row is-openable';
                        sample.setAttribute('data-achievement-open', '0');
                        if (recent) recent.appendChild(sample);
                        const clicked = [];
                        const previous = window.achievementOpenGame;
                        window.achievementOpenGame = index => clicked.push(index);
                        if (sample) sample.click();
                        if (recent) recent.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                        window.achievementOpenGame = previous;
                        if (sample && sample.parentNode) sample.parentNode.removeChild(sample);
                        page.classList.add('compact-game-page');
                        layout.style.display = 'none';
                        panel.hidden = false;
                        const compactLayoutDisplay = getComputedStyle(layout).display;
                        const compactPanelDisplay = getComputedStyle(panel).display;
                        page.classList.remove('compact-game-page');
                        layout.style.display = '';
                        const quarantineSummary = await window.refreshDownloadQuarantine();
                        const refusedQuarantinePath = await require('electron').ipcRenderer.invoke('open-download-quarantine', 'C:\\\\not-a-quarantine-token');
                        const retainedCopy = require('./ui/downloadQuarantine').cancellationMessage({ status: 'cancelled_quarantined', retained: true });
                        const quarantinePanel = document.getElementById('downloadQuarantinePanel');
                        const quarantineSummaryText = document.getElementById('downloadQuarantineSummary');
                        const quarantinePanelStateCorrect = quarantineSummary.itemCount > 0
                            ? getComputedStyle(quarantinePanel).display !== 'none'
                                && quarantineSummaryText.textContent.includes(String(quarantineSummary.itemCount))
                                && !!document.querySelector('#downloadQuarantineRoots button')
                            : getComputedStyle(quarantinePanel).display === 'none';
                        const hostProbe = typeof window.__sailProbeDownloadHostButtons === 'function'
                            ? window.__sailProbeDownloadHostButtons()
                            : { buttons: [], clicks: [], browserOpens: [] };
                        const sourceWebview = document.getElementById('sourceWebview');
                        let sourceBrowserLoad = null;
                        if (sourceWebview && typeof sourceWebview.loadURL === 'function') {
                            const originalLoadURL = sourceWebview.loadURL;
                            sourceWebview.loadURL = (url, options) => {
                                sourceBrowserLoad = { url, options };
                                return Promise.resolve();
                            };
                            window.openSourcesBrowser(
                                'https://megadb.net/referrer-probe',
                                false,
                                { referrer: 'https://steamrip.com/referrer-probe/' }
                            );
                            sourceWebview.loadURL = originalLoadURL;
                        }
                        return {
                            panelInsideContentLayout: !!(layout && panel && layout.contains(panel)),
                            hasBrowseList: !!browse,
                            hasRecentList: !!recent,
                            hasBrowseMore: !!document.getElementById('achievementBrowseMore'),
                            hasHubViewToggle: !!document.querySelector('[data-hub-view="browse"]'),
                            hasHubPanes: !!document.querySelector('.achievement-hub-panes'),
                            compactLayoutDisplay,
                            compactPanelDisplay,
                            recentClickOpened: clicked.includes(0),
                            hasQuarantinePanel: !!document.getElementById('downloadQuarantinePanel'),
                            hasQuarantineRefresh: typeof window.refreshDownloadQuarantine === 'function',
                            quarantineSummaryShape: !!quarantineSummary && Array.isArray(quarantineSummary.roots),
                            quarantineItemCount: quarantineSummary.itemCount,
                            quarantinePanelStateCorrect,
                            rendererPathOpenRefused: refusedQuarantinePath && refusedQuarantinePath.status === 'open_refused',
                            retainedCopyTruthful: retainedCopy === 'Download cancelled. Temporary files were retained in quarantine for safety.',
                            hostProbeButtons: hostProbe.buttons,
                            hostProbeClicks: hostProbe.clicks,
                            hostProbeBrowserOpens: hostProbe.browserOpens,
                            directHostButtons: hostProbe.buttons.length === 9
                                && hostProbe.buttons.filter(row => row.host !== 'akirabox.to').every(row => /^⬇️ Download/.test(row.text))
                                && hostProbe.buttons.some(row => row.host === 'akirabox.to' && /^🌐 Open in Browser/.test(row.text)),
                            directHostClicks: hostProbe.clicks.map(row => row.host).sort().join(',')
                                === '1337x.to,bzzhr.to,datanodes.to,fileditchfiles.me,fuckingfast,gofile.io,rootz.so,vikingfile.com'
                                && hostProbe.clicks.some(row => row.host === 'fuckingfast' && row.partCount === 2)
                                && hostProbe.browserOpens.length === 1
                                && hostProbe.browserOpens[0].url === 'https://akirabox.to/probe-file/game.rar'
                                && hostProbe.browserOpens[0].system === true,
                            sourceBrowserReferrerForwarded: sourceBrowserLoad
                                && sourceBrowserLoad.url === 'https://megadb.net/referrer-probe'
                                && sourceBrowserLoad.options
                                && sourceBrowserLoad.options.httpReferrer === 'https://steamrip.com/referrer-probe/',
                            lessAnimationsNukesAll: !![...document.styleSheets].some(sheet => {
                                try {
                                    return [...sheet.cssRules].some(rule => String(rule.selectorText || '').includes('body.less-animations *:not(.spin-icon)'));
                                } catch (_) { return false; }
                            })
                        };
                    })()`);
                    const reportPath = require('path').join(app.getPath('userData'), 'sail-ui-probe.json');
                    require('fs').mkdirSync(require('path').dirname(reportPath), { recursive: true });
                    require('fs').writeFileSync(reportPath, `${JSON.stringify(result, null, 2)}\n`);
                    app.exit(result.panelInsideContentLayout || !result.hasBrowseList || !result.hasRecentList
                        || result.compactPanelDisplay === 'none' || !result.recentClickOpened || result.lessAnimationsNukesAll
                        || !result.hasQuarantinePanel || !result.hasQuarantineRefresh || !result.quarantineSummaryShape
                        || !result.quarantinePanelStateCorrect || !result.rendererPathOpenRefused || !result.retainedCopyTruthful
                        || !result.directHostButtons || !result.directHostClicks
                        || !result.sourceBrowserReferrerForwarded ? 2 : 0);
                } catch (error) {
                    console.error(error);
                    app.exit(3);
                }
            }, 1500);
        }
        if (process.argv.includes('--sail-host-transfer-probe') && !hostTransferProbeStarted) {
            hostTransferProbeStarted = true;
            setTimeout(() => {
                runHostTransferProbe(win).catch(error => {
                    const reportPath = path.join(app.getPath('userData'), 'sail-host-transfer-probe.json');
                    try {
                        fs.writeFileSync(reportPath, `${JSON.stringify({
                            startedAt: new Date().toISOString(),
                            passed: false,
                            error: error && error.message || String(error)
                        }, null, 2)}\n`);
                    } catch (_) {}
                    app.exit(5);
                });
            }, 1500);
        }
    });
    win.webContents.on('render-process-gone', (_event, details) => {
        if (isQuitting || win.isDestroyed() || details.reason === 'clean-exit') return;
        if (rendererRecoveryAttempts >= 2) return;
        rendererRecoveryAttempts += 1;
        setTimeout(() => {
            if (!isQuitting && !win.isDestroyed()) win.reload();
        }, 800);
    });

    win.on('close', (event) => {
        // On Linux a close from outside Sail (taskbar, Alt+F4, a logout) quits like any other app; only
        // Sail's own close button minimizes. Minimizing here left the window in the taskbar looking stuck.
        if (!isQuitting && !exitWhenClosedSetting && process.platform !== 'linux' && (!platformSupport.isolated || trayAvailable)) {
            event.preventDefault();
            hideToTray(win);
            return;
        }

        if (!isQuitting && deferQuitForRuntimeWork()) {
            event.preventDefault();
            if (process.platform !== 'linux') win.hide();
            return;
        }

        if (!exitSynced) {
            event.preventDefault();
            exitCoordinator.request(relaunchAfterSave);
        }
    });

    // Register every lifecycle/download/probe listener before navigation. Packaged ASAR
    // loads are fast enough to finish before late listeners are attached otherwise.
    win.loadFile('index.html');
}

// Restart App Hook
ipcMain.on('restart-app', () => {
    relaunchAfterSave = true;
    requestApplicationQuit();
});

ipcMain.handle('get-user-data', () => app.getPath('userData'));
ipcMain.handle('get-auto-launch', () => desktopActivation.rendererReady());

// First-run setup. The result is remembered per device, outside the synced settings.
const onboardingState = createOnboardingState({
    file: path.join(app.getPath('userData'), 'runtime', 'onboarding.json'),
    force: args.includes('--onboarding') || process.env.SAIL_ONBOARDING === '1',
    // Launcher data from before the setup existed means this is not a new install.
    existingInstall: () => ['SailProfiles/state.json', 'sail_library.json'].some(name => fs.existsSync(path.join(app.getPath('userData'), name)))
});
try { onboardingState.initialize(); } catch (error) { console.error('Setup state could not be prepared:', error.message); }
ipcMain.handle('onboarding-state', () => onboardingState.status());
ipcMain.handle('onboarding-hide-rerun', () => onboardingState.hideRerun());
ipcMain.handle('onboarding-finish', (_event, payload) => {
    const input = exactGateAPayload(payload, ['skipped'], 'Setup result');
    if (typeof input.skipped !== 'boolean') throw new Error('The setup result is invalid.');
    return onboardingState.finish({ skipped: input.skipped });
});

// Settings > Experimental > "don't press this": a spinning cat on the desktop itself, not inside Sail's window.
const spinCatOverlay = createSpinCatOverlay({ BrowserWindow, screen, imageDir: path.join(__dirname, 'ui', 'assets'), getAnchorWindow: () => mainWindow });
ipcMain.handle('fun-spin-cat', (_event, payload) => {
    const input = exactGateAPayload(payload, ['reduceMotion'], 'Spin cat request');
    return spinCatOverlay.show({ reduceMotion: input.reduceMotion === true });
});

ipcMain.handle('search-steam-workshop', async (e, payload) => {
    const input = exactGateAPayload(payload, ['gameId', 'steamAppId', 'query', 'page'], 'Steam Workshop search');
    const game = gateAProfileStore().activeGameMetadata(input.gameId);
    const appId = String(input.steamAppId || '');
    const query = typeof input.query === 'string' ? input.query.slice(0, 256) : '';
    const page = Number.isSafeInteger(input.page) && input.page >= 1 && input.page <= 100 ? input.page : 1;
    if (!/^\d{1,12}$/.test(appId) || String(game.steamAppId || '') !== appId) {
        throw new Error('Steam Workshop search does not match the active game.');
    }
    return new Promise((resolve, reject) => {
        const unreachable = () => reject(new Error('Steam could not be reached. Check your connection and try again.'));
        const https = require('https');
        const url = `https://steamcommunity.com/workshop/browse/?appid=${appId}&searchtext=${encodeURIComponent(query)}&browsesort=trend&section=readytouseitems&p=${page}`;
        
        const options = {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept-Encoding': 'gzip, deflate'
            }
        };
        
        https.get(url, options, (res) => {
            if (res.statusCode >= 400) { res.resume(); unreachable(); return; }
            res.on('error', unreachable);
            const chunks = [];
            let total = 0;
            res.on('data', (chunk) => {
                total += chunk.length;
                if (total > 2 * 1024 * 1024) {
                    res.destroy(new Error('Steam Workshop response exceeded the allowed size.'));
                    return;
                }
                chunks.push(chunk);
            });
            res.on('end', () => {
                try {
                    const buffer = Buffer.concat(chunks);
                    const encoding = res.headers['content-encoding'];
                    let html = '';
                    const zlib = require('zlib');
                    
                    if (encoding === 'gzip') {
                        html = zlib.gunzipSync(buffer).toString('utf8');
                    } else if (encoding === 'deflate') {
                        html = zlib.inflateSync(buffer).toString('utf8');
                    } else {
                        html = buffer.toString('utf8');
                    }
                    
                    // Steam updated to React SSR/hydration. Parse DOM structure.
                    let matches = [...html.matchAll(/href="https:\/\/steamcommunity\.com\/sharedfiles\/filedetails\/\?id=(\d+)"[^>]*>\s*<img src="([^"]+)"[^>]*alt="([^"]*)"/g)];
                    let items = matches.map(m => ({ id: m[1], previewUrl: m[2], title: m[3] }));
                    
                    // Fallback to legacy parser
                    if (items.length === 0) {
                        const legacyMatches = [...html.matchAll(/data-publishedfileid="(\d+)".*?src="(.*?)".*?class="workshopItemTitle.*?>(.*?)</gs)];
                        items = legacyMatches.map(m => ({ id: m[1], previewUrl: m[2], title: m[3] }));
                    }
                    resolve(items.slice(0, 60).map(item => ({
                        id: /^\d{1,20}$/.test(String(item.id || '')) ? String(item.id) : '',
                        previewUrl: String(item.previewUrl || '').slice(0, 4096),
                        // Decode after the tags are gone, so a title that really contains "<b>" keeps it as text.
                        title: DownloadSourceLogic.decodeHtmlEntities(String(item.title || '').replace(/<[^>]*>/g, '')).slice(0, 512)
                    })).filter(item => item.id));
                } catch(e) {
                    console.error('Error decoding/parsing workshop search:', e);
                    unreachable();
                }
            });
        }).on('error', (err) => {
            console.error('HTTPS error searching workshop:', err);
            unreachable();
        });
    });
});

ipcMain.handle('download-workshop-item', async (e, payload) => {
    const input = exactGateAPayload(payload, ['gameId', 'steamAppId', 'itemId'], 'Steam Workshop download');
    const game = gateAProfileStore().activeGameMetadata(input.gameId);
    const appId = String(input.steamAppId || '');
    const itemId = String(input.itemId || '');
    if (!/^\d{1,12}$/.test(appId) || !/^\d{1,20}$/.test(itemId) || String(game.steamAppId || '') !== appId) {
        throw new Error('Steam Workshop download does not match the active game.');
    }
    if (process.platform === 'linux') {
        try {
            const folder = await require('./runtime/linuxSteamCmd').downloadWorkshopItem({
                directory: path.join(app.getPath('userData'), 'steamcmd'), appId, itemId, home: app.getPath('home') });
            return { success: true, location: gateAProfileStore().createDirectoryCapability(input.gameId, folder, 'folder-open') };
        } catch (error) { return { success: false, error: error.message }; }
    }
    return new Promise((resolve) => {
        const steamCmdDir = path.join(app.getPath('userData'), 'steamcmd');
        const steamCmdExe = path.join(steamCmdDir, 'steamcmd.exe');
        
        if (!fs.existsSync(steamCmdDir)) fs.mkdirSync(steamCmdDir, { recursive: true });

        const runSteamCmd = () => {
            const child = spawn(steamCmdExe, ['+login', 'anonymous', '+workshop_download_item', appId, itemId, '+quit']);
            
            child.on('close', (code) => {
                if (code === 0 || code === 7) { // 7 is usually a success code in steamcmd indicating it needs a restart or finished with minor warnings
                    const downloadPath = path.join(steamCmdDir, 'steamapps', 'workshop', 'content', appId, itemId);
                    try {
                        const location = gateAProfileStore().createDirectoryCapability(input.gameId, downloadPath, 'folder-open');
                        resolve({ success: true, location });
                    } catch (error) {
                        resolve({ success: false, error: error.message });
                    }
                } else {
                    resolve({ success: false, error: `SteamCMD exited with code ${code}` });
                }
            });
            child.on('error', (err) => {
                resolve({ success: false, error: err.message });
            });
        };

        if (fs.existsSync(steamCmdExe)) {
            runSteamCmd();
        } else {
            const zipPath = path.join(steamCmdDir, 'steamcmd.zip');
            const file = fs.createWriteStream(zipPath);
            https.get('https://steamcdn-a.akamaihd.net/client/installer/steamcmd.zip', (response) => {
                response.pipe(file);
                file.on('finish', () => {
                    file.close();
                    exec(`powershell -Command "Expand-Archive -Path '${zipPath}' -DestinationPath '${steamCmdDir}' -Force"`, { windowsHide: true }, (err) => {
                        fs.unlinkSync(zipPath);
                        if (err) return resolve({ success: false, error: "Failed to extract SteamCMD" });
                        runSteamCmd();
                    });
                });
            }).on('error', (err) => {
                fs.unlink(zipPath, () => {});
                resolve({ success: false, error: "Failed to download SteamCMD" });
            });
        }
    });
});

let linuxDownloadRoot = null;
function linuxDefaultDownloadRoot() {
    return linuxDownloadRoot || (linuxDownloadRoot = require('./runtime/linuxDownloads').defaultDownloadRoot({ userData: app.getPath('userData'), home: app.getPath('home') }));
}
function linuxStorageOptions() {
    let configured = '';
    try { configured = gateAProfileStore().deviceRootPath('download-root'); } catch (_) { /* Profiles still opening. */ }
    return { userData: app.getPath('userData'), protonRoot: path.join(app.getPath('userData'), 'runtime', 'proton'),
        downloadRoots: [linuxDefaultDownloadRoot(), configured] };
}
ipcMain.handle('linux-storage-summary', () => {
    if (process.platform !== 'linux') throw new Error('Storage details are shown on Linux only.');
    return require('./runtime/linuxStorage').storageSummary(linuxStorageOptions());
});
ipcMain.handle('linux-storage-open', async (_event, key) => {
    if (process.platform !== 'linux') throw new Error('Storage details are shown on Linux only.');
    const failure = await shell.openPath(require('./runtime/linuxStorage').storageFolder(linuxStorageOptions(), String(key || '')));
    if (failure) throw new Error(failure);
    return true;
});
ipcMain.handle('linux-storage-clear-cache', async () => {
    if (process.platform !== 'linux') throw new Error('Storage details are shown on Linux only.');
    for (const target of [session.defaultSession, session.fromPartition(SOURCES_PARTITION), session.fromPartition(SAIL_HUB_MODS_PARTITION)]) {
        await target.clearCache();
        await target.clearCodeCaches({});
    }
    return true;
});
ipcMain.handle('get-common-paths', () => {
    return { appData: app.getPath('appData'), localAppData: process.env.LOCALAPPDATA || app.getPath('appData'), documents: app.getPath('documents'),
        ...(process.platform === 'linux' ? { downloadRoot: linuxDefaultDownloadRoot() } : {}) };
});

const autostartIpc = registerAutostartIpc({ ipcMain, app });
const linuxProtocolIpc = process.platform === 'linux' ? registerLinuxProtocolIpc({ ipcMain, app }) : null;
// Older AppImage builds pointed start-at-login and Sail links at the AppImage's
// temporary mount, which is gone after a restart. Point Sail's own entries at this copy.
if (process.platform === 'linux' && app.isPackaged) app.whenReady().then(() => {
    if (platformSupport.features.autostart.available) autostartIpc.repair().catch(error => console.warn('Start-at-login repair failed:', error.message));
    if (platformSupport.features.desktopIntegration.available) linuxProtocolIpc.repair().catch(error => console.warn('Sail link repair failed:', error.message));
});
ipcMain.handle('desktop-protocol-ready', () => protocolActivation.rendererReady());
ipcMain.handle('desktop-protocol-ack', (_event, id) => protocolActivation.acknowledge(id));

ipcMain.handle('create-shortcut', async (e, payload) => {
    const input = exactGateAPayload(payload, ['gameId', 'capabilityId', 'expectedRevision'], 'Game shortcut');
    const store = gateAProfileStore();
    const resolved = store.resolveExecutionCapability({
        capabilityId: input.capabilityId,
        expectedRevision: input.expectedRevision,
        gameId: input.gameId,
        operation: 'shortcut'
    });
    const metadata = store.activeGameMetadata(input.gameId);
    if (process.platform === 'linux') {
        if (!platformSupport.features.nativeGames.available || !resolved.details.executablePath) {
            throw new Error('A ready native game setup is required for a Linux desktop shortcut.');
        }
        return createLinuxGameShortcut({
            desktopPath: app.getPath('desktop'),
            executablePath: process.execPath,
            sourcePath: process.defaultApp ? path.resolve(process.argv[1]) : null,
            gameId: metadata.id,
            gameName: metadata.name
        });
    }
    const safeName = metadata.name.replace(/[<>:"/\\|?*]+/g, '').slice(0, 120) || 'Game';
    const shortcutPath = path.join(app.getPath('desktop'), `${safeName}.lnk`);
    const gameExePath = resolved.details.executablePath || '';
    const ext = path.extname(gameExePath).toLowerCase();
    const iconToUse = !gameExePath || ['.bat', '.cmd', '.lnk'].includes(ext) ? process.execPath : gameExePath;
    shell.writeShortcutLink(shortcutPath, 'create', {
        target: process.execPath,
        args: `--launch-game-id="${metadata.id}"`,
        description: `Launch ${metadata.name}`,
        icon: iconToUse,
        iconIndex: 0
    });
    return true;
});

ipcMain.on('show-game-context', (e, index) => {
    const menu = Menu.buildFromTemplate([
        { label: '▶️ Play Game', click: () => e.sender.send('context-play-game', index) },
        { type: 'separator' },
        { label: '✏️ Edit Game', click: () => e.sender.send('context-edit-game', index) },
        { label: '🗑️ Remove Game from Library', click: () => e.sender.send('context-delete-game', index) }
    ]);
    menu.popup(BrowserWindow.fromWebContents(e.sender));
});

ipcMain.handle('runtime-recovery-state', async () => {
    await monitorRuntimeSessions();
    return runtimeStateSnapshot();
});
ipcMain.handle('runtime-session-start', (_event, payload) => runtimeRecovery ? runtimeRecovery.startSession(payload) : null);
ipcMain.handle('runtime-session-observed', (_event, payload) => runtimeRecovery ? runtimeRecovery.touchSession(payload) : null);
ipcMain.handle('runtime-session-finish', (_event, payload) => finishRuntimeSession(payload));
ipcMain.handle('runtime-session-pending', (_event, eventId) => {
    const pending = runtimeRecovery && runtimeRecovery.snapshot().completedSessions.find(item => item.id === eventId);
    if (!pending) return null;
    const metadata = gateAProfileStore().activeGameMetadata(pending.gameId);
    if (`${metadata.profileId}:${metadata.libraryId}` !== pending.libraryKey) throw new Error('This completion belongs to another profile or library.');
    if (pending.creditPlaytime === false || !activityMonitor) return pending;
    return { ...pending, idleSeconds: Math.min(Math.max(0, Number(pending.durationSeconds) || 0), activityMonitor.idleSecondsFor(pending.sessionId)) };
});
ipcMain.handle('runtime-session-acknowledge', (_event, eventId) => {
    if (!runtimeRecovery) return false;
    const pending = runtimeRecovery.snapshot().completedSessions.find(item => item.id === eventId);
    if (pending && pending.provider === 'linux-native') {
        // activeGameMetadata reads the actual durable library, not renderer state.
        const metadata = gateAProfileStore().activeGameMetadata(pending.gameId);
        if (`${metadata.profileId}:${metadata.libraryId}` !== pending.libraryKey
            || !(metadata.playtimeSessionIds || []).includes(pending.id)) throw new Error('Playtime has not been saved to this game’s durable local profile. Retry saving before acknowledgement.');
        const acknowledged = runtimeRecovery.acknowledgeSession(eventId, { durableProfileVerified: true });
        if (activityMonitor) activityMonitor.forget(pending.sessionId);
        return acknowledged;
    }
    const acknowledged = runtimeRecovery.acknowledgeSession(eventId);
    if (pending && activityMonitor) activityMonitor.forget(pending.sessionId);
    return acknowledged;
});
ipcMain.handle('activity-set-idle-minutes', (_event, minutes) => activityMonitor ? activityMonitor.setIdleMinutes(minutes) : null);
ipcMain.handle('runtime-post-exit-begin', (_event, payload) => runtimeRecovery ? runtimeRecovery.ensurePostExitJob(payload) : null);
ipcMain.handle('runtime-post-exit-update', (_event, payload) => {
    const result = runtimeRecovery ? runtimeRecovery.updatePostExitJob(payload) : null;
    evaluateDeferredQuit();
    return result;
});

function matchingRuntimeGame(item, gameId, libraryKey) {
    return item && item.gameId === gameId && (!libraryKey || item.libraryKey === libraryKey);
}

function removeSailManagedGameFiles(store, gameId, executablePath, installRoot = '') {
    const scope = store.authorityScope(gameId);
    const legacyAlias = store.legacyStorageAlias(gameId);
    const [safeName, legacyName = null] = scopedArtifactStems(scope, legacyAlias && legacyAlias.stem || '');
    let removed = 0;
    let failed = 0;
    const places = executablePath ? require('./runtime/gameBackups').backupPlaces({ program: executablePath, installRoot }) : null;
    // A game whose program was changed to another copy can also have backups next to the installed folder.
    for (const backupDir of new Set([places?.backupDir, places?.older?.backupDir, installRoot && path.dirname(installRoot)].filter(Boolean))) {
        if (fs.existsSync(backupDir)) {
            let filenames = [];
            try { filenames = fs.readdirSync(backupDir); } catch (_) { failed += 1; }
            for (const filename of filenames) {
                const owned = [safeName, legacyName].filter(Boolean).some(stem =>
                    filename === `${stem} backup.zip`
                    || filename.startsWith(`${stem}_backup_`) && filename.endsWith('.zip')
                );
                if (!owned) continue;
                const candidate = path.join(backupDir, filename);
                try {
                    const stat = fs.lstatSync(candidate);
                    if (!stat.isFile() || stat.isSymbolicLink()) continue;
                    fs.unlinkSync(candidate);
                    removed += 1;
                } catch (_) { failed += 1; }
            }
        }
    }
    const saveRoot = path.join(os.homedir(), 'SailLauncherSaves');
    for (const stem of [safeName, legacyName].filter(Boolean)) {
        const candidate = path.join(saveRoot, stem);
        if (!strictChildPath(saveRoot, candidate) || !fs.existsSync(candidate)) continue;
        try {
            const stat = fs.lstatSync(candidate);
            if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
            fs.rmSync(candidate, { recursive: true, force: false, maxRetries: 3, retryDelay: 100 });
            removed += 1;
        } catch (_) { failed += 1; }
    }
    return {
        removed,
        warning: failed ? 'Some Sail-managed local backups could not be removed.' : ''
    };
}

async function removeSailCloudGameArtifacts(gameId) {
    if (!accountServices || !accountServices.accountService) return { removed: 0, warning: '' };
    try {
        const account = await accountServices.accountService.state();
        if (!account || !account.signedIn) return { removed: 0, warning: '' };
        const files = await accountServices.accountService.listCloudFiles();
        const prefix = `game-config:${gameId}:`;
        const owned = files.filter(file => file.logical_key === `game-save:${gameId}`
            || file.artifact_type === 'game-config' && file.logical_key.startsWith(prefix));
        for (const file of owned) await accountServices.accountService.deleteCloudFile(file.id);
        return { removed: owned.length, warning: '' };
    } catch (error) {
        return {
            removed: 0,
            warning: `The game was uninstalled, but Sail Cloud cleanup did not finish: ${String(error && error.message || 'unknown error').slice(0, 240)}`
        };
    }
}

// Linux: forget the game's retained download record, and with "remove Sail data" also its Windows
// environment (Proton/Wine prefix), which holds the saves of Windows games. Otherwise the prefix is kept.
async function removeLinuxGameEnvironment(gameId, scope, removeSailData) {
    const warnings = [];
    try { getLinuxDownloads().forgetGame(gameId); }
    catch (error) { warnings.push(`The download record could not be cleared: ${String(error && error.message || error).slice(0, 200)}`); }
    if (removeSailData) {
        const protonRoot = path.join(app.getPath('userData'), 'runtime', 'proton');
        const key = require('./runtime/proton/manager').scopeKey({ profileId: scope.profileId, libraryId: scope.libraryId, gameId: String(gameId) });
        for (const folder of ['prefixes', 'wine-prefixes']) {
            const prefix = path.join(protonRoot, folder, key);
            if (!fs.existsSync(prefix)) continue;
            try { await removeOwnedInstallDirectory(prefix, { protectedRoots: [app.getPath('userData'), protonRoot, os.homedir()] }); }
            catch (error) { warnings.push('The game’s Windows environment could not be removed.'); }
        }
    }
    return { warning: warnings.join(' ') };
}

// Where a game is on this PC, for the Edit window to show. The page never keeps it: a library can go to other PCs.
ipcMain.handle('game-local-locations', async (_event, payload) => {
    const input = exactGateAPayload(payload, ['gameId'], 'Game locations');
    const store = gateAProfileStore();
    const { details } = store.localExecutionSetup(input.gameId);
    const save = store.capabilityStore.latest('filesystem', store.authorityScope(input.gameId), item => item.state === 'active' && item.details && item.details.kind === 'save');
    let program = String(details.executablePath || '');
    if (!program && details.steamAppId && process.platform === 'linux') {
        try { program = String(await steamAppInstallFolder(String(details.steamAppId)) || ''); } catch (_) {}
    }
    const { savedRom, romTemplate } = require('./security/launchArguments');
    return { program, rom: savedRom(details.argv), romArgs: romTemplate(details.argv), save: String(save && save.details.rootPath || '') };
});

// Game page stats strip: size on disk. Main picks the folder from the library itself (the Sail
// install folder for downloaded games, otherwise the executable's folder); the page only names the game.
const installSizeCache = new Map();
ipcMain.handle('game-install-size', async (_event, payload) => {
    const input = exactGateAPayload(payload, ['gameId'], 'Install size');
    const store = gateAProfileStore();
    const scope = store.authorityScope(input.gameId);
    const install = store.capabilityStore.latest('filesystem', scope, item => item.details && item.details.kind === 'game-install');
    let executablePath = '';
    try { executablePath = String(store.localExecutionSetup(input.gameId).details.executablePath || ''); } catch (_) {}
    const { measureFolder, sizeRootFor } = require('./runtime/folderSize');
    const target = sizeRootFor({ installRoot: install && install.details && install.details.rootPath || '', executablePath, homeDirectory: os.homedir() });
    if (!target) return { available: false };
    const resolved = target.root;
    const kind = target.kind;
    const cached = installSizeCache.get(resolved);
    if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.result;
    try {
        const measured = await measureFolder(resolved);
        const result = { available: true, kind, bytes: measured.bytes, partial: measured.partial };
        installSizeCache.set(resolved, { at: Date.now(), result });
        if (installSizeCache.size > 200) installSizeCache.delete(installSizeCache.keys().next().value);
        return result;
    } catch (_) {
        return { available: false };
    }
});

ipcMain.handle('uninstall-downloaded-game', async (_event, payload) => {
    const input = exactGateAPayload(payload, [
        'gameId', 'capabilityId', 'expectedRevision', 'removeSailData', 'keepSailData'
    ], 'Downloaded game uninstall');
    if (typeof input.removeSailData !== 'boolean' || typeof input.keepSailData !== 'boolean'
        || input.removeSailData && input.keepSailData) {
        throw new Error('The uninstall data choices are invalid.');
    }
    const uninstallGameId = String(input.gameId || '');
    if (uninstallingGameIds.has(uninstallGameId)) throw new Error('This game is already being uninstalled.');
    uninstallingGameIds.add(uninstallGameId);
    try {
        const store = gateAProfileStore();
        const metadata = store.activeGameMetadata(input.gameId);
        if (metadata.source !== 'sail-download') throw new Error('Only games installed by Sail can be uninstalled here.');
        const scope = store.authorityScope(input.gameId);
        const libraryKey = `${scope.profileId}:${scope.libraryId}`;
        const install = store.validateFilesystemCapability({
            gameId: input.gameId,
            capabilityId: input.capabilityId,
            expectedRevision: input.expectedRevision,
            operation: 'install-delete'
        });
        const runtimeState = runtimeRecovery ? runtimeRecovery.snapshot() : { activeSessions: {}, postExitJobs: [] };
        if (Object.values(runtimeState.activeSessions || {}).some(item => matchingRuntimeGame(item, input.gameId, libraryKey))) {
            throw new Error('Close the game before uninstalling it.');
        }
        if ((runtimeState.postExitJobs || []).some(item => matchingRuntimeGame(item, input.gameId, libraryKey)
            && [item.save, item.config].some(operation => operation && operation.status === 'running'))) {
            throw new Error('Wait for the game’s current sync operation to finish before uninstalling it.');
        }
        if (activeBackupProcess !== null) throw new Error('Wait for the current game backup to finish before uninstalling.');
        if (process.platform === 'linux') {
            getLinuxDownloads().assertIdleForGame(input.gameId);
            protonManager?.installations?.assertIdle({ profileId: scope.profileId, libraryId: scope.libraryId, gameId: String(input.gameId) });
        }

        // Which program it has now; it can be another copy of the game, which stays, or be gone already.
        let executablePath = String(store.localExecutionSetup(input.gameId).details.executablePath || '');
        const authority = store.authorityStatus(input.gameId);
        if (authority.execution && authority.execution.state === 'active') {
            try {
                const execution = store.validateExecutionCapability({
                    gameId: input.gameId,
                    capabilityId: authority.execution.capabilityId,
                    expectedRevision: authority.execution.revision,
                    operation: 'reveal'
                });
                executablePath = execution.details.executablePath || executablePath;
                if (executablePath) {
                    const running = await getRunningProcessSnapshot();
                    if (running.names.has(path.basename(executablePath).toLowerCase())) {
                        throw new Error('Close the game before uninstalling it.');
                    }
                }
            } catch (error) {
                if (/close the game/i.test(String(error && error.message || ''))) throw error;
            }
        }

        const resumeAchievementTracking = achievementService
            && typeof achievementService.suspendGame === 'function'
            && achievementService.suspendGame(input.gameId);
        try {
            await removeOwnedInstallDirectory(install.details.rootPath, {
                protectedRoots: [app.getPath('userData'), app.getAppPath(), os.homedir()]
            });
        } catch (error) {
            if (resumeAchievementTracking && achievementService
                && typeof achievementService.resumeGame === 'function') {
                achievementService.resumeGame(input.gameId);
            }
            throw error;
        }
        if (achievementService && typeof achievementService.forgetGame === 'function') {
            achievementService.forgetGame(input.gameId);
        }
        const linuxCleanup = process.platform === 'linux'
            ? await removeLinuxGameEnvironment(input.gameId, scope, input.removeSailData)
            : { warning: '' };
        const runtimeRemoved = runtimeRecovery
            ? runtimeRecovery.purgeGame({ gameId: input.gameId, libraryKey })
            : { completedSessions: 0, postExitJobs: 0 };
        const managed = input.removeSailData
            ? removeSailManagedGameFiles(store, input.gameId, executablePath, install.details.rootPath)
            : { removed: 0, warning: '' };
        const profileResult = store.removeGameFromActiveLibrary(input.gameId, { keepSailData: input.keepSailData, keepIdentity: !input.removeSailData });
        const cloud = input.removeSailData
            ? await removeSailCloudGameArtifacts(input.gameId)
            : { removed: 0, warning: '' };
        return {
            success: true,
            gameName: metadata.name,
            removeSailData: input.removeSailData,
            keepSailData: input.keepSailData,
            runtimeRemoved,
            managedFilesRemoved: managed.removed,
            cloudFilesRemoved: cloud.removed,
            warning: [linuxCleanup.warning, managed.warning, cloud.warning].filter(Boolean).join(' '),
            state: profileResult.state,
            snapshot: profileResult.snapshot
        };
    } finally {
        uninstallingGameIds.delete(uninstallGameId);
    }
});

// Steam and Epic remove their own games: Sail only opens their uninstall, and deletes nothing itself.
ipcMain.handle('uninstall-store-game', async (_event, payload) => {
    const input = exactGateAPayload(payload, ['gameId'], 'Store game uninstall');
    const game = gateAProfileStore().activeGameMetadata(input.gameId);
    let link = '';
    if (game.source === 'sail-download') link = '';
    else if (game.platform === 'steam' && /^[1-9]\d{0,9}$/.test(String(game.steamAppId || ''))) {
        if (await steamAppInstalledHere(String(game.steamAppId))) link = `steam://uninstall/${game.steamAppId}`;
    } else if (game.platform === 'epic' && process.platform === 'win32') link = await epicUninstallLink(game.epicId);
    if (!link) return { opened: false };
    await shell.openExternal(link);
    return { opened: true };
});

ipcMain.handle('check-backup-running', () => activeBackupProcess !== null);

function resolveGameBackupLayout(payload, operation) {
    const input = exactGateAPayload(payload, ['gameId', 'capabilityId', 'expectedRevision'], `Game backup ${operation}`);
    const store = gateAProfileStore();
    const approved = store.authorityStatus(input.gameId).execution;
    if (approved.state !== 'active' || approved.capabilityId !== input.capabilityId || approved.revision !== input.expectedRevision) {
        throw new Error('This game’s local setup changed. Open its settings again.');
    }
    // The saved place, not the file: backups are needed most when the game's files are gone.
    const exePath = String(store.localExecutionSetup(input.gameId).details.executablePath || '');
    if (!exePath) throw new Error('This game does not have a locally approved executable backup root.');
    const install = store.capabilityStore.latest('filesystem', store.authorityScope(input.gameId), item => item.state === 'active' && item.details && item.details.kind === 'game-install');
    const { gameDir, backupDir, older } = require('./runtime/gameBackups').backupPlaces({ program: exePath, installRoot: install && install.details.rootPath || '' });
    const legacyAlias = store.legacyStorageAlias(input.gameId);
    const [safeName, legacyName = null] = scopedArtifactStems(
        store.authorityScope(input.gameId),
        legacyAlias && legacyAlias.stem || ''
    );
    return { input, store, exePath, gameDir, backupDir, older, safeName, legacyName };
}

function spawnBoundArchive(action, sourcePath, destinationPath) {
    if (process.platform !== 'linux') {
        const invocation = createArchivePowerShellInvocation(action, sourcePath, destinationPath);
        return spawn(invocation.file, invocation.args, invocation.options);
    }
    // Like Compress-Archive, refuse an empty folder so an empty archive never replaces a real backup.
    if (action === 'compress' && fs.readdirSync(sourcePath).length === 0) throw new Error('The approved source is empty.');
    const invocation = createArchiveSevenZipInvocation(action, sourcePath, destinationPath, _7z.getConfig().binaryPath);
    return spawn(invocation.file, invocation.args, invocation.options);
}

// Resolves true when the backup is back in place. Linux writes back only the files that differ, so an
// unchanged game executable keeps its approval.
function expandBoundArchive(zipPath, destinationPath) {
    if (process.platform === 'linux') {
        return require('./runtime/linuxArchiveRestore').restoreChangedEntries(zipPath, destinationPath, _7z.getConfig().binaryPath)
            .then(() => true, error => { console.error('Backup restore failed:', error && error.message || error); return false; });
    }
    return require('./runtime/windowsArchiveRestore').restoreArchive(zipPath, destinationPath, _7z.getConfig().binaryPath)
        .then(() => true, error => { console.error('Backup restore failed:', error && error.message || error); return false; });
}

ipcMain.handle('check-backup', (e, payload) => {
    if (activeBackupProcess !== null) return [];
    try {
        const { input, store, backupDir: newestPlace, older, safeName, legacyName } = resolveGameBackupLayout(payload, 'backup-list');
        const stems = [safeName, legacyName].filter(Boolean);

        const backups = [];
        for (const backupDir of [newestPlace, older && older.backupDir].filter(place => place && fs.existsSync(place))) {
            const seen = new Set();
            for (const f of fs.readdirSync(backupDir)) {
                const stem = stems.find(candidate => f.startsWith(`${candidate}_backup_`) && f.endsWith('.zip'));
                if (!stem || seen.has(f)) continue;
                try {
                    const backupPath = path.join(backupDir, f);
                    const stat = fs.lstatSync(backupPath);
                    if (!stat.isFile() || stat.isSymbolicLink()) continue;
                    const prefix = `${stem}_backup_`;
                    let dateStr = f.slice(prefix.length, -4);
                    let parsedDate = null;
                    if (dateStr.length === 19) {
                        parsedDate = require('./runtime/saveVersionTime').localSaveVersionTime(dateStr);
                    }
                    const capability = store.createBackupFileCapability(input.gameId, backupPath);
                    backups.push({ filename: f, date: parsedDate || dateStr, capabilityId: capability.capabilityId, revision: capability.revision });
                    seen.add(f);
                } catch (_) {}
            }
            for (const stem of stems) {
                const filename = `${stem} backup.zip`;
                const oldZipPath = path.join(backupDir, filename);
                if (!fs.existsSync(oldZipPath) || seen.has(filename)) continue;
                try {
                    const stat = fs.lstatSync(oldZipPath);
                    if (!stat.isFile() || stat.isSymbolicLink()) continue;
                    const capability = store.createBackupFileCapability(input.gameId, oldZipPath);
                    backups.push({ filename, date: 'Legacy Backup', capabilityId: capability.capabilityId, revision: capability.revision });
                    seen.add(filename);
                } catch (_) {}
            }
        }
        const undated = backup => backup.date === 'Legacy Backup' ? 1 : 0;
        return backups.sort((a, b) => undated(a) - undated(b) || b.filename.localeCompare(a.filename)); // newest first
    } catch (err) { return []; }
});

ipcMain.handle('backup-game', async (e, payload) => {
    const { gameDir, backupDir, safeName } = resolveGameBackupLayout(payload, 'backup-create');
    if (activeBackupProcess !== null) return { success: false, error: 'Another game is being backed up. Try again when it is done.' };
    require('./runtime/gameBackups').assertOneGameFolder(gameDir);
    if (!fs.existsSync(gameDir)) return { success: false, error: 'The game’s folder is not there.' };
    return new Promise((resolve) => {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
        backingUpZipPath = path.join(backupDir, `${safeName}_backup_${timestamp}.zip`);

        if (fs.existsSync(backingUpZipPath)) fs.unlinkSync(backingUpZipPath);
        const zipPath = backingUpZipPath;
        activeBackupProcess = spawnBoundArchive('compress', gameDir, zipPath);
        activeBackupProcess.on('error', error => { activeBackupProcess = null; resolve({ success: false, error: error.message }); });
        activeBackupProcess.on('close', (code) => {
            activeBackupProcess = null;
            // Half a zip (a full drive, a file that can't be read) must not be listed as a backup.
            if (code !== 0) { try { fs.unlinkSync(zipPath); } catch (_) { /* never written */ } }

            if (code === 0) {
                try {
                    const prefix = `${safeName}_backup_`;
                    let existing = fs.readdirSync(backupDir)
                        .filter(f => f.startsWith(prefix) && f.endsWith('.zip'))
                        .map(f => path.join(backupDir, f))
                        .sort();

                    while (existing.length > 3) {
                        try { fs.unlinkSync(existing.shift()); } catch (e) { }
                    }
                } catch (e) { }
            }

            resolve({ success: code === 0 });
        });
    });
});

ipcMain.handle('cancel-backup', () => {
    if (activeBackupProcess) {
        if (process.platform === 'linux') activeBackupProcess.kill();
        else exec(`taskkill /F /T /PID ${activeBackupProcess.pid}`);
        activeBackupProcess = null;
        if (backingUpZipPath && fs.existsSync(backingUpZipPath)) {
            try { fs.unlinkSync(backingUpZipPath); } catch (err) { }
        }
        return true;
    }
    return false;
});

ipcMain.handle('restore-backup', async (e, payload) => {
    const input = exactGateAPayload(payload, [
        'gameId', 'capabilityId', 'expectedRevision',
        'backupCapabilityId', 'backupExpectedRevision'
    ], 'Game backup restore');
    const { store, gameDir, older } = resolveGameBackupLayout({
        gameId: input.gameId,
        capabilityId: input.capabilityId,
        expectedRevision: input.expectedRevision
    }, 'backup-restore');
    const backup = store.resolveTransferCapability({
        gameId: input.gameId,
        capabilityId: input.backupCapabilityId,
        expectedRevision: input.backupExpectedRevision,
        operation: 'backup-read'
    });
    const zipPath = backup.details.targetPath;
    if (!fs.existsSync(zipPath)) return false;
    // A zip made before 6.6.0 holds only the folder the program is in.
    const target = older && path.dirname(zipPath) === older.backupDir ? older.gameDir : gameDir;
    require('./runtime/gameBackups').assertOneGameFolder(target, undefined, 'restored');
    fs.mkdirSync(target, { recursive: true });
    return expandBoundArchive(zipPath, target);
});

ipcMain.handle('open-backup-folder', (e, payload) => {
    try {
        const { backupDir, older, safeName, legacyName } = resolveGameBackupLayout(payload, 'backup-open');
        const places = [backupDir, older && older.backupDir].filter(place => place && fs.existsSync(place));
        const holds = place => fs.readdirSync(place).some(name => name.endsWith('.zip') && [safeName, legacyName].some(stem => stem && name.startsWith(stem)));
        const place = places.find(holds) || places[0];
        if (place) {
            shell.openPath(place);
            return true;
        }
    } catch (err) { }
    return false;
});

ipcMain.handle('delete-backup', (e, payload) => {
    try {
        const input = exactGateAPayload(payload, [
            'gameId', 'backupCapabilityId', 'backupExpectedRevision'
        ], 'Game backup deletion');
        const backup = gateAProfileStore().resolveTransferCapability({
            gameId: input.gameId,
            capabilityId: input.backupCapabilityId,
            expectedRevision: input.backupExpectedRevision,
            operation: 'backup-delete'
        });
        const zipPath = backup.details.targetPath;
        if (fs.existsSync(zipPath)) { fs.unlinkSync(zipPath); return true; }
    } catch (err) { }
    return false;
});

// --- SAVE VERSIONING (Google Drive sync) ---
function localSaveVersionLayout(gameId) {
    const store = gateAProfileStore();
    const root = path.join(os.homedir(), 'SailLauncherSaves');
    const legacyAlias = store.legacyStorageAlias(gameId);
    const [cleanName, legacyName = null] = scopedArtifactStems(
        store.authorityScope(gameId),
        legacyAlias && legacyAlias.stem || ''
    );
    const savesDir = path.join(root, cleanName, 'Saves');
    const legacySavesDir = legacyName ? path.join(root, legacyName, 'Saves') : null;
    return { store, cleanName, legacyName, root, savesDir, legacySavesDir };
}

// A save folder that was deleted is made again where it was, so a backup can go back into it.
function recreateSaveFolder(store, gameId) {
    const folder = store.capabilityStore.saveFolderPath(store.authorityScope(gameId));
    if (folder && !fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });
}

// After a restore the save folder is exactly the chosen version. Files it does not have go to a folder of Sail's, or
// the game would mix two saves (a slot made later, a newer backup of its own).
async function setAsideFilesNotInSave(store, gameId, zipPath, saveFolder) {
    try {
        const backups = require('./runtime/gameBackups');
        const names = await require('./runtime/linuxArchiveRestore').archiveFileNames(zipPath, _7z.getConfig().binaryPath);
        const aside = path.join(path.dirname(localSaveVersionLayout(gameId).savesDir), 'Replaced');
        const install = store.capabilityStore.latest('filesystem', store.authorityScope(gameId), item => item.state === 'active' && item.details && item.details.kind === 'game-install');
        const hidden = process.platform === 'win32' ? await backups.hiddenFiles(fs.realpathSync(saveFolder)) : [];
        const moved = backups.setAsideOtherFiles(fs.realpathSync(saveFolder), names, path.join(aside, new Date().toISOString().replace(/[:.]/g, '-')), {
            hidden, keep: [String(store.localExecutionSetup(gameId).details.executablePath || ''), install && install.details.rootPath || ''] });
        if (moved) backups.pruneSetAside(aside);
        return moved;
    } catch (error) {
        console.warn('Files that are not part of the restored save were left in place:', error && error.message || error);
        return 0;
    }
}

ipcMain.handle('zip-save-to-drive', async (e, payload) => {
    const input = exactGateAPayload(payload, ['gameId', 'capabilityId', 'expectedRevision', 'maxVersions'], 'Local save backup');
    const { store, cleanName, savesDir } = localSaveVersionLayout(input.gameId);
    const source = store.resolveFilesystemCapability({
        gameId: input.gameId,
        capabilityId: input.capabilityId,
        expectedRevision: input.expectedRevision,
        operation: 'backup-read'
    });
    const localSavePath = source.details.rootPath;
    const maxVersions = Number.isSafeInteger(input.maxVersions) ? Math.max(1, Math.min(50, input.maxVersions)) : 3;
    return new Promise((resolve) => {
        try {
            if (!fs.existsSync(savesDir)) fs.mkdirSync(savesDir, { recursive: true });

            // Two backups within one second must not share a name, or the second would replace the first.
            let at = Date.now(), zipName, zipPath;
            do {
                zipName = `${cleanName}_save_${new Date(at).toISOString().replace(/[:.]/g, '-').substring(0, 19)}.zip`;
                zipPath = path.join(savesDir, zipName);
                at += 1000;
            } while (fs.existsSync(zipPath));
            const partialPrefix = `.${cleanName}_save_`;
            for (const fileName of fs.readdirSync(savesDir)) {
                if (!fileName.startsWith(partialPrefix) || !fileName.endsWith('.partial.zip')) continue;
                try { fs.unlinkSync(path.join(savesDir, fileName)); } catch (_) {}
            }
            const partialZipPath = path.join(savesDir, `.${zipName}.partial.zip`);

            const child = spawnBoundArchive('compress', localSavePath, partialZipPath);
            let settled = false;
            const finish = success => {
                if (settled) return;
                settled = true;
                if (!success) {
                    try { fs.unlinkSync(partialZipPath); } catch (_) {}
                }
                resolve(success);
            };
            child.on('error', () => finish(false));
            child.on('close', (code) => {
                let succeeded = false;
                if (code === 0 && fs.existsSync(partialZipPath)) {
                    try {
                        if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
                        fs.renameSync(partialZipPath, zipPath);
                        succeeded = true;
                    } catch (_) {}
                }
                if (succeeded && maxVersions > 0) {
                    try {
                        const prefix = `${cleanName}_save_`;
                        let existing = fs.readdirSync(savesDir)
                            .filter(f => f.startsWith(prefix) && f.endsWith('.zip'))
                            .sort();
                        while (existing.length > maxVersions) {
                            try { fs.unlinkSync(path.join(savesDir, existing.shift())); } catch (e) { }
                        }
                    } catch (e) { }
                }
                finish(succeeded);
            });
        } catch (err) { resolve(false); }
    });
});

ipcMain.handle('list-save-versions', (e, payload) => {
    try {
        const input = exactGateAPayload(payload, ['gameId'], 'Local save backup list');
        // By game, not by save folder: these backups are Sail's own, and are needed most when that folder is gone.
        const { store, cleanName, legacyName, savesDir, legacySavesDir } = localSaveVersionLayout(input.gameId);
        store.activeGameMetadata(input.gameId);
        const locations = [{ stem: cleanName, directory: savesDir }];
        if (legacyName && legacySavesDir) locations.push({ stem: legacyName, directory: legacySavesDir });
        const versions = [];
        const seen = new Set();
        for (const location of locations) {
            if (!fs.existsSync(location.directory)) continue;
            const prefix = `${location.stem}_save_`;
            for (const f of fs.readdirSync(location.directory)) {
                const identity = `${location.directory.toLocaleLowerCase('en-US')}\u0000${f.toLocaleLowerCase('en-US')}`;
                if (!f.startsWith(prefix) || !f.endsWith('.zip') || seen.has(identity)) continue;
                try {
                    const backupPath = path.join(location.directory, f);
                    const stat = fs.lstatSync(backupPath);
                    if (!stat.isFile() || stat.isSymbolicLink()) continue;
                    let dateStr = f.slice(prefix.length, -4);
                    let parsedDate = null;
                    if (dateStr.length === 19) {
                        parsedDate = require('./runtime/saveVersionTime').localSaveVersionTime(dateStr);
                    }
                    const capability = store.createBackupFileCapability(input.gameId, backupPath);
                    versions.push({ filename: f, date: parsedDate || dateStr, capabilityId: capability.capabilityId, revision: capability.revision });
                    seen.add(identity);
                } catch (_) {}
            }
        }
        return versions.sort((a, b) => b.filename.localeCompare(a.filename)); // newest first
    } catch (err) { return []; }
});

ipcMain.handle('restore-save-version', async (e, payload) => {
    const input = exactGateAPayload(payload, [
        'gameId', 'destinationCapabilityId', 'destinationExpectedRevision',
        'backupCapabilityId', 'backupExpectedRevision'
    ], 'Local save backup restore');
    const store = gateAProfileStore();
    recreateSaveFolder(store, input.gameId);
    const destination = store.resolveFilesystemCapability({
        gameId: input.gameId,
        capabilityId: input.destinationCapabilityId,
        expectedRevision: input.destinationExpectedRevision,
        operation: 'backup-write'
    });
    const backup = store.resolveTransferCapability({
        gameId: input.gameId,
        capabilityId: input.backupCapabilityId,
        expectedRevision: input.backupExpectedRevision,
        operation: 'backup-read'
    });
    const zipPath = backup.details.targetPath;
    const localSavePath = destination.details.rootPath;
    if (!zipPath || !fs.existsSync(zipPath)) return false;
    if (!await expandBoundArchive(zipPath, localSavePath)) return false;
    await setAsideFilesNotInSave(store, input.gameId, zipPath, localSavePath);
    return true;
});

ipcMain.handle('open-save-versions-folder', (e, payload) => {
    try {
        const input = exactGateAPayload(payload, ['gameId'], 'Local save backup folder');
        const { store, root, savesDir, legacySavesDir } = localSaveVersionLayout(input.gameId);
        store.activeGameMetadata(input.gameId);
        const existing = [savesDir, legacySavesDir].filter(directory => directory && fs.existsSync(directory));
        if (existing.length > 1 && fs.existsSync(root)) { shell.openPath(root); return true; }
        if (existing.length === 1) { shell.openPath(existing[0]); return true; }
    } catch (err) { }
    return false;
});

// --- CLOUD SYNC IPC HANDLERS ---
ipcMain.handle('cloud-link-account', async (e, { provider, customCreds }) => {
    if (!customCreds && accountServices && ['google', 'dropbox'].includes(provider)) {
        try {
                const account = await accountServices.accountService.state();
                if (account.signedIn) {
                    const pending = await accountServices.accountService.startCloudOAuth(provider);
                    if (!openExternalWebUrl(shell, pending.url)) throw new Error('Cloud authorization URL was rejected.');
                    return { success: true, pending: true, email: account.user.email };
                }
        } catch (error) {
            return { success: false, error: error.message };
        }
    }

    const service = { google: cloudSync.googleDrive, onedrive: cloudSync.oneDrive, dropbox: cloudSync.dropbox }[provider];
    if (!service) return { success: false, error: 'Unknown provider' };
    const label = { google: 'Google Drive', onedrive: 'OneDrive', dropbox: 'Dropbox' }[provider];
    if (!cloudSync.clientConfigured(provider, customCreds)) {
        return { success: false, error: `${label} has no built-in app in this version of Sail. Sign in to Sail${provider === 'onedrive' ? '' : ' to connect it through your account'}, or turn on custom keys and add your own app ID.` };
    }
    const oauthState = crypto.randomBytes(32).toString('hex');
    const pkce = cloudSync.createPkcePair();
    let authUrl = service.getAuthUrl(customCreds, pkce);
    authUrl = cloudSync.appendOauthState(authUrl, oauthState);

    // Providers block sign-in inside embedded windows, so it happens in the user's own browser
    // and comes back to Sail's one-time local listener.
    const serverPromise = cloudSync.startOauthServer(oauthState);
    if (!openExternalWebUrl(shell, authUrl)) {
        cloudSync.stopOauthServer(new Error('Sail could not open your browser for sign-in.'));
    }

    try {
        const code = await serverPromise;
        const profile = await service.exchangeCode(code, customCreds, pkce);
        return { success: true, email: profile.email };
    } catch(err) {
        return { success: false, error: err.message };
    }
});

// Stops waiting for a browser sign-in the user abandoned.
ipcMain.handle('cloud-cancel-link', () => {
    cloudSync.stopOauthServer(new Error('Sign-in was cancelled.'));
    return true;
});

ipcMain.handle('cloud-mediafire-login', async (e, { email, password, appId, apiKey }) => {
    try {
        const profile = await cloudSync.mediaFire.connect(email, password, appId, apiKey);
        return { success: true, email: profile.email };
    } catch(err) {
        return { success: false, error: err.message };
    }
});

ipcMain.handle('cloud-unlink-account', async (e, provider) => {
    cloudSync.deleteTokens(provider);
    if (accountServices && ['google', 'dropbox'].includes(provider)) {
        try {
            const account = await accountServices.accountService.state();
            if (account.signedIn) await accountServices.accountService.disconnectPortableCloud(provider);
        } catch (_) {}
    }
    return true;
});

ipcMain.handle('cloud-get-status', async () => {
    try {
        const tokens = cloudSync.loadAllTokens();
        const status = {};
        for (const provider in tokens) {
            status[provider] = {
                linked: !!tokens[provider].access_token || !!tokens[provider].session_token,
                email: tokens[provider].email || ''
            };
        }
        if (accountServices) {
            try {
                const account = await accountServices.accountService.state();
                if (account.signedIn) {
                    const remote = await accountServices.accountService.listRemoteControlPlane();
                    for (const connection of remote.connections || []) {
                        status[connection.provider] = {
                            linked: connection.status === 'connected',
                            portable: true,
                            email: connection.provider_account_label || status[connection.provider] && status[connection.provider].email || ''
                        };
                    }
                }
            } catch (_) {}
        }
        return status;
    } catch(e) {
        return {};
    }
});

async function hydratePortableCloudToken(provider, customCreds) {
    if (customCreds || !accountServices || !['google', 'dropbox'].includes(provider)) return;
    const account = await accountServices.accountService.state();
    if (!account.signedIn) return;
    // A provider linked only on this PC has no account connection, so it keeps its local token.
    const remote = await accountServices.accountService.listRemoteControlPlane();
    const connection = (remote.connections || []).find(item => item.provider === provider && item.status === 'connected');
    if (!connection) return;
    const token = await accountServices.accountService.portableCloudAccess(provider);
    if (!token || !token.access_token) return;
    cloudSync.saveTokens(provider, {
        access_token: token.access_token,
        email: connection && connection.provider_account_label || `${provider} account`
    });
}

function gateAProfileStore() {
    if (!accountServices || !accountServices.profileStore) throw new Error('Local filesystem authority is not ready.');
    return accountServices.profileStore;
}

function gateATransferPath(extension = '.zip') {
    const root = path.join(app.getPath('userData'), 'SailGateATransfers');
    fs.mkdirSync(root, { recursive: true });
    return path.join(root, `${crypto.randomUUID()}${extension}`);
}

function safeRemoteFolder(value) {
    const text = String(value || '').trim();
    if (!text) return undefined;
    if (text.length > 200 || text.includes('..') || /[\u0000-\u001f\\]/.test(text)) throw new Error('The remote folder name is invalid.');
    return text;
}

const legacyCloudReferences = new LegacyCloudReferenceStore(() => gateAProfileStore(), {
    saveNames: new (require('./security/cloudSaveNames').CloudSaveNames)(path.join(app.getPath('userData'), 'runtime', 'cloud-save-names.json')),
    launcherNames: new (require('./security/launcherCopyNames').LauncherCopyNames)(path.join(app.getPath('userData'), 'runtime', 'cloud-profile-names.json'))
});

function newestApprovedMtime(rootPath) {
    let newest = 0;
    let visited = 0;
    let files = 0;
    const visit = (targetPath, depth) => {
        if (depth > 20 || ++visited > 100000) return;
        let stat;
        try { stat = fs.lstatSync(targetPath); } catch (_) { return; }
        if (stat.isSymbolicLink()) return;
        newest = Math.max(newest, stat.mtimeMs || 0);
        if (!stat.isDirectory()) { files += 1; return; }
        let names;
        try { names = fs.readdirSync(targetPath); } catch (_) { return; }
        for (const name of names) visit(path.join(targetPath, name), depth + 1);
    };
    visit(rootPath, 0);
    return files ? newest : 0; // a folder without files holds no save, however new it is
}

ipcMain.handle('authority-filesystem-newest-mtime', async (e, payload) => {
    const input = exactGateAPayload(payload, [
        'gameId', 'capabilityId', 'expectedRevision', 'kind'
    ], 'Local filesystem timestamp');
    if (!['save', 'config'].includes(input.kind)) throw new Error('Unsupported local data kind.');
    if (input.kind === 'save') {
        const store = gateAProfileStore(), folder = store.capabilityStore.saveFolderPath(store.authorityScope(input.gameId));
        if (folder && !fs.existsSync(folder)) return 0; // deleted: there is no save on this PC
    }
    const resolved = gateAProfileStore().resolveFilesystemCapability({
        gameId: input.gameId,
        capabilityId: input.capabilityId,
        expectedRevision: input.expectedRevision,
        operation: input.kind === 'save' ? 'save-read' : 'config-read'
    });
    return newestApprovedMtime(resolved.details.rootPath);
});

ipcMain.handle('cloud-upload-save', async (e, payload) => {
    try {
        const input = exactGateAPayload(payload, [
            'provider', 'gameId', 'capabilityId', 'expectedRevision',
            'maxVersions', 'customCreds', 'artifactType', 'configEntryId'
        ], 'Cloud upload');
        const provider = String(input.provider || '');
        if (!['google', 'onedrive', 'dropbox', 'mediafire'].includes(provider)) return { success: false, error: 'Unknown provider' };
        if (!Number.isSafeInteger(input.maxVersions) || input.maxVersions < 1 || input.maxVersions > 50) {
            throw new Error('The cloud version count is outside its allowed range.');
        }
        const store = gateAProfileStore();
        const artifactScope = legacyCloudReferences.scope(input);
        const resolved = store.resolveTransferCapability({
            capabilityId: input.capabilityId,
            expectedRevision: input.expectedRevision,
            gameId: input.gameId,
            operation: 'transfer-read'
        });
        if (artifactScope.artifactType === 'launcher-config') {
            const canonical = canonicalPortableBytes(fs.readFileSync(resolved.details.targetPath), {
                kindHint: 'launcher-snapshot',
                expectedKind: 'launcher-snapshot'
            });
            fs.writeFileSync(resolved.details.targetPath, canonical.bytes);
            const verified = canonicalPortableBytes(fs.readFileSync(resolved.details.targetPath), {
                kindHint: 'launcher-snapshot',
                expectedKind: 'launcher-snapshot'
            });
            if (!canonical.bytes.equals(verified.bytes)) throw new Error('The portable upload failed independent V3 readback verification.');
        }
        await hydratePortableCloudToken(provider, input.customCreds);
        try {
            if (provider === 'google') await cloudSync.googleDrive.uploadFile(input.customCreds, artifactScope.gameName, resolved.details.targetPath, input.maxVersions, artifactScope.subFolder);
            else if (provider === 'onedrive') await cloudSync.oneDrive.uploadFile(input.customCreds, artifactScope.gameName, resolved.details.targetPath, input.maxVersions, artifactScope.subFolder);
            else if (provider === 'dropbox') await cloudSync.dropbox.uploadFile(input.customCreds, artifactScope.gameName, resolved.details.targetPath, input.maxVersions, artifactScope.subFolder);
            else if (provider === 'mediafire') await cloudSync.mediaFire.uploadFile(artifactScope.gameName, resolved.details.targetPath);
            legacyCloudReferences.useLauncherName(artifactScope);
        } finally {
            try { fs.unlinkSync(resolved.details.targetPath); } catch (_) {}
        }
        return { success: true };
    } catch(err) {
        return { success: false, error: err.message };
    }
});

ipcMain.handle('cloud-list-versions', async (e, payload) => {
    try {
        const input = exactGateAPayload(payload, [
            'provider', 'gameId', 'artifactType', 'configEntryId', 'customCreds'
        ], 'Cloud version list');
        const provider = String(input.provider || '');
        if (!['google', 'onedrive', 'dropbox', 'mediafire'].includes(provider)) return { success: false, error: 'Unknown provider' };
        const scope = legacyCloudReferences.scope(input);
        await hydratePortableCloudToken(provider, input.customCreds);
        const service = { google: cloudSync.googleDrive, onedrive: cloudSync.oneDrive, dropbox: cloudSync.dropbox }[provider];
        const versions = await legacyCloudReferences.listVersions(scope, (gameName, subFolder) => service
            ? service.listFiles(input.customCreds, gameName, subFolder) : cloudSync.mediaFire.listFiles(gameName), { byPrefix: !!service });
        return { success: true, versions: legacyCloudReferences.issue(scope, provider, versions) };
    } catch(err) {
        return { success: false, error: err.message };
    }
});

// Covers in full quality on a linked drive. For a Sail account see account-cloud-covers in accounts/ipc.js.
ipcMain.handle('cloud-covers', async (e, payload) => {
    try {
        const input = exactGateAPayload(payload, ['provider', 'action', 'key', 'bytes', 'customCreds'], 'Cover sync');
        const service = { google: cloudSync.googleDrive, onedrive: cloudSync.oneDrive, dropbox: cloudSync.dropbox, mediafire: cloudSync.mediaFire }[String(input.provider || '')];
        if (!service) return { success: false, error: 'Unknown provider' };
        await hydratePortableCloudToken(input.provider, input.customCreds);
        const covers = require('./accounts/fullCovers').createDriveCovers({ service, customCreds: input.customCreds,
            folder: path.join(app.getPath('userData'), require('./runtime/imageLinks').IMAGE_FOLDER) });
        if (input.action === 'list') return { success: true, data: await covers.list() };
        if (input.action === 'download') return { success: true, data: await covers.download(input.key) };
        if (input.action === 'upload' && ArrayBuffer.isView(input.bytes)) return { success: true, data: await covers.upload(input.key, input.bytes) };
        throw new Error('That cover request is not known.');
    } catch(err) {
        return { success: false, error: err.message };
    }
});

ipcMain.handle('cloud-create-download-transfer', async (e, payload) => {
    const input = exactGateAPayload(payload, ['gameId', 'extension'], 'Cloud download preparation');
    const extension = input.extension === '.json' ? '.json' : '.zip';
    const targetPath = gateATransferPath(extension);
    return input.gameId === 'launcher-portable'
        ? gateAProfileStore().createLauncherTransferCapability(targetPath, 'transfer-write')
        : gateAProfileStore().createTransferCapability(input.gameId, targetPath, 'transfer-write');
});

ipcMain.handle('cloud-download-save', async (e, payload) => {
    try {
        const input = exactGateAPayload(payload, [
            'provider', 'reference', 'gameId', 'artifactType', 'configEntryId',
            'capabilityId', 'expectedRevision', 'customCreds'
        ], 'Cloud download');
        const provider = String(input.provider || '');
        if (!['google', 'onedrive', 'dropbox', 'mediafire'].includes(provider)) return { success: false, error: 'Unknown provider' };
        const remote = legacyCloudReferences.resolve(input, provider);
        const store = gateAProfileStore();
        const resolved = store.resolveTransferCapability({
            capabilityId: input.capabilityId,
            expectedRevision: input.expectedRevision,
            gameId: input.gameId,
            operation: 'transfer-write'
        });
        await hydratePortableCloudToken(provider, input.customCreds);
        if (provider === 'google') await cloudSync.googleDrive.downloadFile(input.customCreds, remote.fileId, resolved.details.targetPath);
        else if (provider === 'onedrive') await cloudSync.oneDrive.downloadFile(input.customCreds, remote.fileId, resolved.details.targetPath);
        else if (provider === 'dropbox') await cloudSync.dropbox.downloadFile(input.customCreds, remote.fileId, resolved.details.targetPath);
        else if (provider === 'mediafire') await cloudSync.mediaFire.downloadFile(remote.fileId, resolved.details.targetPath);
        // Picked for this profile, so it keeps syncing with that file.
        if (remote.copyName) legacyCloudReferences.useLauncherName(remote, remote.copyName);
        const transfer = input.gameId === 'launcher-portable'
            ? store.createLauncherTransferCapability(resolved.details.targetPath, 'transfer-read')
            : store.createTransferCapability(input.gameId, resolved.details.targetPath, 'transfer-read');
        return { success: true, transfer };
    } catch(err) {
        return { success: false, error: err.message };
    }
});

function createCloudZipWithPowerShell(localSavePath, zipPath) {
    return new Promise(resolve => {
        const finish = success => resolve(success && fs.existsSync(zipPath));
        try {
            const child = spawnBoundArchive('compress', localSavePath, zipPath);
            child.on('error', () => finish(false));
            child.on('close', code => finish(code === 0));
        } catch (_) { finish(false); }
    });
}

ipcMain.handle('cloud-zip-folder', async (e, payload) => {
    try {
        const input = exactGateAPayload(payload, [
            'gameId', 'capabilityId', 'expectedRevision', 'kind'
        ], 'Cloud archive preparation');
        if (!['save', 'config'].includes(input.kind)) throw new Error('Unsupported local data kind.');
        const store = gateAProfileStore();
        const resolved = store.resolveFilesystemCapability({
            capabilityId: input.capabilityId,
            expectedRevision: input.expectedRevision,
            gameId: input.gameId,
            operation: input.kind === 'save' ? 'save-read' : 'config-read'
        });
        const localSavePath = resolved.details.rootPath;
        const zipPath = gateATransferPath('.zip');
        if (!localSavePath || !fs.existsSync(localSavePath)) return { success: false };
        if (!newestApprovedMtime(localSavePath)) return { success: false, empty: true, error: 'This folder has no files, so there is nothing to upload.' };
        fs.mkdirSync(path.dirname(zipPath), { recursive: true });
        if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);

        // Use the same compressor as local save backups first. Bundled 7-Zip
        // can return warning code 1 when a game has just released a file,
        // even though the archive may have been created successfully.
        if (process.platform !== 'linux' && await createCloudZipWithPowerShell(localSavePath, zipPath)) {
            return { success: true, transfer: store.createTransferCapability(input.gameId, zipPath, 'transfer-read') };
        }
        try { if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath); } catch (_) {}

        let sevenZipError = null;
        try {
            await new Promise((resolve, reject) => {
                _7z.cmd(
                    ['a', '-tzip', '-mx=5', zipPath, path.join(localSavePath, '*')],
                    (error) => error ? reject(error) : resolve()
                );
            });
            if (fs.existsSync(zipPath)) {
                return { success: true, transfer: store.createTransferCapability(input.gameId, zipPath, 'transfer-read') };
            }
        } catch (error) {
            sevenZipError = error;
        }

        try { if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath); } catch (_) {}
        if (sevenZipError) {
            const detail = [sevenZipError.message, sevenZipError.stderr].filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, 400);
            console.error('Cloud archive creation failed with PowerShell and 7-Zip:', detail);
        }
        return { success: false };
    } catch (error) {
        console.error('Cloud archive creation failed:', error);
        return { success: false, error: error && error.message || 'Cloud archive creation failed.' };
    }
});

ipcMain.handle('cloud-extract-zip', async (e, payload) => {
    try {
        const input = exactGateAPayload(payload, [
            'gameId', 'transferCapabilityId', 'transferExpectedRevision',
            'destinationCapabilityId', 'destinationExpectedRevision', 'kind'
        ], 'Cloud archive extraction');
        if (!['save', 'config'].includes(input.kind)) throw new Error('Unsupported local data kind.');
        const store = gateAProfileStore();
        if (input.kind === 'save') recreateSaveFolder(store, input.gameId);
        const archive = store.resolveTransferCapability({
            capabilityId: input.transferCapabilityId,
            expectedRevision: input.transferExpectedRevision,
            gameId: input.gameId,
            operation: 'transfer-read'
        });
        const destination = store.resolveFilesystemCapability({
            capabilityId: input.destinationCapabilityId,
            expectedRevision: input.destinationExpectedRevision,
            gameId: input.gameId,
            operation: input.kind === 'save' ? 'save-write' : 'config-write'
        });
        const zipPath = archive.details.targetPath;
        const localSavePath = destination.details.rootPath;
        if (!zipPath || !localSavePath || !fs.existsSync(zipPath)) return { success: false };
        const destinationIsFile = destination.details.rootIdentity && destination.details.rootIdentity.kind === 'file';
        const extractionPath = destinationIsFile ? path.dirname(localSavePath) : localSavePath;
        if (input.kind === 'config' && fs.existsSync(localSavePath)) {
            const backupPath = `${localSavePath}.sail-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`;
            fs.cpSync(localSavePath, backupPath, { recursive: true, errorOnExist: true });
        }
        fs.mkdirSync(extractionPath, { recursive: true });
        try {
            if (process.platform === 'win32') await require('./runtime/windowsArchiveRestore').restoreArchive(zipPath, extractionPath, _7z.getConfig().binaryPath);
            else await _7z.unpack(zipPath, extractionPath);
            if (input.kind === 'save' && !destinationIsFile) await setAsideFilesNotInSave(store, input.gameId, zipPath, extractionPath);
            accountServices?.cloudArchiveApplied?.(input.transferCapabilityId);
            return { success: true };
        } finally {
            try { fs.unlinkSync(zipPath); } catch (_) {}
        }
    } catch (error) {
        console.error('Cloud archive extraction failed:', error);
        return { success: false, error: error && error.message || 'Cloud archive extraction failed.' };
    }
});

function setWindowFullscreen(win, enabled) {
    if (!win || win.isDestroyed()) return;
    const controller = fullscreenControllers.get(win);
    if (controller) controller.setFullscreen(enabled === true);
    else win.setFullScreen(enabled === true);
}

function isWindowFullscreen(win) {
    if (!win || win.isDestroyed()) return false;
    return fullscreenStates.has(win) ? fullscreenStates.get(win) === true : win.isFullScreen();
}

// The controller only works in the active window, and Big Picture can open by itself when Sail starts.
function activateForBigPicture(win) {
    if (win.isVisible() && !win.isFocused()) win.focus();
}

ipcMain.on('window-min', (e) => BrowserWindow.fromWebContents(e.sender)?.minimize());
ipcMain.on('window-fullscreen-toggle', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win) setWindowFullscreen(win, !isWindowFullscreen(win));
});
ipcMain.on('window-set-fullscreen', (e, enabled) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win) return;
    setWindowFullscreen(win, enabled === true);
    if (enabled === true) activateForBigPicture(win);
});
ipcMain.on('window-close', (e, exitWhenClosed) => {
    if (exitWhenClosed || ((process.platform === 'linux' || platformSupport.isolated) && !trayAvailable)) requestApplicationQuit();
    else {
        // Hide to the tray like on Windows; minimizing left Sail in the Linux taskbar as if the X did nothing.
        // The tray icon, or opening Sail again from the app menu, brings the window back.
        hideToTray(BrowserWindow.fromWebContents(e.sender));
    }
});
ipcMain.on('window-leave-finished', (_event, token) => {
    windowLeave.finish(token);
});

ipcMain.on('exit-sync-failed', (_event, id, message) => {
    if (!exitCoordinator.isPending(id)) return;
    // Without a way out, a PC whose disk is full or locked could only end Sail in the task manager.
    const leave = dialog.showMessageBoxSync({ type: 'warning', title: 'Sail Launcher', message: 'Your latest changes could not be saved.',
        detail: typeof message === 'string' ? message.slice(0, 600) : '', buttons: ['Keep Sail open', 'Close without saving'], defaultId: 0, cancelId: 0, noLink: true });
    if (leave === 1) exitCoordinator.succeed(id);
    else exitCoordinator.fail(id, typeof message === 'string' ? message : undefined);
});
ipcMain.on('exit-sync-completed', (_event, id) => {
    exitCoordinator.succeed(id);
});

ipcMain.handle('get-displays', () => {
    return screen.getAllDisplays().map(d => ({
        id: d.id,
        bounds: d.bounds,
        scaleFactor: d.scaleFactor,
        isPrimary: d.bounds.x === 0 && d.bounds.y === 0
    }));
});

ipcMain.on('move-to-display-fullscreen', (e, displayId) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win) return;

    const display = displayId ? screen.getAllDisplays().find(d => d.id == displayId) : null;
    const controller = fullscreenControllers.get(win);
    const enterFullscreen = () => {
        if (controller) controller.finishDisplayTransfer();
        if (display) win.setBounds(display.bounds);
        setWindowFullscreen(win, true);
        activateForBigPicture(win);
    };
    if (isWindowFullscreen(win)) {
        if (controller) controller.beginDisplayTransfer();
        win.once('leave-full-screen', enterFullscreen);
        setWindowFullscreen(win, false);
    } else {
        if (controller) controller.rememberNormalWindowState();
        enterFullscreen();
    }
});

registerLocalDesktopIpc({ ipcMain, dialog, shell, BrowserWindow });
registerImageLinkIpc({ ipcMain, net, app });
registerProblemReportIpc({ ipcMain, app, log: launcherLog, fetch: (url, options) => net.fetch(url, options),
    endpoint: `${SAIL_SUPABASE_URL}/functions/v1/report-problem`, publishableKey: SAIL_SUPABASE_PUBLISHABLE_KEY });

// --- Plugin Manager IPC Handlers ---
// Archives the person just chose in the file picker may be unpacked even though they live outside Sail's folders.
const pickedArchives = new Map();
ipcMain.handle('open-file-dialog', async (e, opts) => {
    const r = await dialog.showOpenDialog({ title: opts.title, properties: ['openFile'], filters: opts.filters || [] });
    if (r.canceled) return null;
    try { pickedArchives.set(fs.realpathSync(r.filePaths[0]), Date.now() + 10 * 60 * 1000); } catch (_) { /* Not remembered; it simply cannot be unpacked. */ }
    return r.filePaths[0];
});
ipcMain.handle('save-file-dialog', async (e, opts) => {
    const r = await dialog.showSaveDialog({ title: opts.title, defaultPath: opts.defaultPath, filters: opts.filters || [] });
    return r.canceled ? null : r.filePath;
});
// On Linux the renderer-facing archive tools only touch Sail's own data and temp folders (plugins, themes, imports).
function assertSailArchivePath(...targets) {
    if (process.platform !== 'linux') return;
    const roots = [app.getPath('userData'), app.getPath('temp')].map(root => fs.realpathSync(root));
    for (const target of targets) {
        const resolved = path.resolve(String(target || ''));
        const parent = fs.realpathSync(fs.existsSync(resolved) ? resolved : path.dirname(resolved));
        if (!roots.some(root => parent === root || parent.startsWith(root + path.sep))) throw new Error('Archives can only be handled inside Sail\'s own folders.');
    }
}
// The archive itself may be one the person picked; wherever it is unpacked must stay inside Sail's folders.
function assertArchiveSource(source) {
    if (process.platform !== 'linux') return;
    try {
        const real = fs.realpathSync(path.resolve(String(source || '')));
        if ((pickedArchives.get(real) || 0) > Date.now()) return;
    } catch (_) { /* Falls through to the folder check. */ }
    assertSailArchivePath(source);
}
ipcMain.handle('extract-zip', async (e, { zipPath, destPath }) => {
    assertArchiveSource(zipPath);
    assertSailArchivePath(destPath);
    await extractArchive(zipPath, destPath);
    return true;
});

ipcMain.handle('extract-rar', async (e, { rarPath, destPath }) => {
    assertArchiveSource(rarPath);
    assertSailArchivePath(destPath);
    try {
        if (!fs.existsSync(destPath)) {
            fs.mkdirSync(destPath, { recursive: true });
        }
        const extractor = await require('./runtime/rarNames').openSafely(unrar, rarPath, destPath);
        const extracted = extractor.extract({});
        for (const file of extracted.files) { } // Exhaust iterator to extract
        return true;
    } catch (err) {
        console.error('Error extracting RAR:', err);
        throw err;
    }
});

ipcMain.handle('extract-7z', async (e, { archivePath, destPath }) => {
    assertArchiveSource(archivePath);
    assertSailArchivePath(destPath);
    return new Promise((resolve, reject) => {
        _7z.unpack(archivePath, destPath, (err) => {
            if (err) reject(err);
            else resolve(true);
        });
    });
});
ipcMain.handle('create-zip', async (e, { sourceDir, destPath }) => {
    if (process.platform === 'linux') {
        // Plugin export: the bundled 7-Zip builds the archive; no shell is involved.
        assertSailArchivePath(sourceDir);
        const source = path.resolve(String(sourceDir || '')), target = path.resolve(String(destPath || ''));
        if (!/\.zip$/i.test(target)) throw new Error('Choose a .zip file name.');
        fs.rmSync(target, { force: true });
        await runOwnedChildProcess(_7z.getConfig().binaryPath, ['a', '-tzip', target, path.join(source, '*')], null);
        return true;
    }
    return new Promise((resolve, reject) => {
        const cmd = `powershell -Command "Compress-Archive -Path '${sourceDir}\\*' -DestinationPath '${destPath}' -Force"`;
        exec(cmd, { windowsHide: true }, (err) => { if (err) reject(err); else resolve(true); });
    });
});

ipcMain.handle('show-game-local-file', (e, payload) => {
    const input = exactGateAPayload(payload, ['gameId', 'capabilityId', 'expectedRevision'], 'Reveal game file');
    const resolved = gateAProfileStore().resolveExecutionCapability({
        capabilityId: input.capabilityId,
        expectedRevision: input.expectedRevision,
        gameId: input.gameId,
        operation: 'reveal'
    });
    if (!resolved.details.executablePath) return false;
    shell.showItemInFolder(resolved.details.executablePath);
    return true;
});
// The game's own icon, for games with no banner or Steam art. '' when there is none.
ipcMain.handle('game-exe-icon', async (e, payload) => {
    const input = exactGateAPayload(payload, ['gameId', 'capabilityId', 'expectedRevision'], 'Read game icon');
    const resolved = gateAProfileStore().resolveExecutionCapability({
        capabilityId: input.capabilityId,
        expectedRevision: input.expectedRevision,
        gameId: input.gameId,
        operation: 'reveal'
    });
    const file = resolved.details.executablePath;
    if (!file || !fs.existsSync(file)) return '';
    if (path.extname(file).toLowerCase() === '.exe') {
        const icon = exeIcon(file);
        if (icon) return `data:image/x-icon;base64,${icon.toString('base64')}`;
    }
    // Windows can still find an icon for .lnk/.bat targets or an exe without resources.
    if (process.platform !== 'win32') return '';
    try {
        const image = await app.getFileIcon(file, { size: 'large' });
        return image.isEmpty() ? '' : image.toDataURL();
    } catch (_) {
        return '';
    }
});
// Where a game's files are, for plugins that install mods into it. A Steam game's own folder when Steam has it here and
// the program Sail starts (if one is set) is inside it; otherwise the folder of that program.
ipcMain.handle('game-mod-folder', async (e, payload) => {
    const input = exactGateAPayload(payload, ['gameId', 'capabilityId', 'expectedRevision'], 'Find game folder');
    const game = gateAProfileStore().activeGameMetadata(input.gameId);
    let executable = '';
    if (input.capabilityId) {
        // Only a look: several of these may run at once, and none may use up the permission to start the game.
        const resolved = gateAProfileStore().validateExecutionCapability({
            capabilityId: input.capabilityId,
            expectedRevision: input.expectedRevision,
            gameId: input.gameId,
            operation: 'reveal'
        });
        executable = String(resolved.details.executablePath || '');
    }
    const appId = String(game.steamAppId || '');
    let folder = '';
    if (/^\d{1,12}$/.test(appId)) folder = await steamAppInstallFolder(appId).catch(() => null) || '';
    const inside = folder && executable && !path.relative(folder, executable).startsWith('..') && !path.isAbsolute(path.relative(folder, executable));
    if (executable && !inside) folder = path.dirname(executable);
    return { folder: folder && fs.existsSync(folder) ? folder : '', executable, downloads: app.getPath('downloads') };
});
ipcMain.handle('open-folder-capability', async (e, payload) => {
    const input = exactGateAPayload(payload, ['gameId', 'capabilityId', 'expectedRevision'], 'Open local folder');
    const store = gateAProfileStore();
    // Completed downloads that still need local setup are intentionally scoped to
    // the launcher device rather than an active library game. Keep resolving the
    // opaque, main-minted capability through the launcher scope in that case.
    const resolved = (input.gameId === 'launcher-device' ? store.resolveTransferCapability : store.resolveFilesystemCapability).call(store, {
        capabilityId: input.capabilityId,
        expectedRevision: input.expectedRevision,
        gameId: input.gameId,
        operation: 'folder-open'
    });
    const target = resolved.details && resolved.details.rootPath;
    if (!target) throw new Error('The approved folder is unavailable.');
    const result = await shell.openPath(target);
    if (result) throw new Error(result);
    return { success: true, capability: resolved.replacement };
});

// Auto-updater. Windows: download the installer to %LOCALAPPDATA%\sail-launcher-update
// (not -updater, electron-builder uses that one) and run it with /S --force-run, which
// installs silently and reopens Sail. Same installer as the normal download.
// Linux: the AppImage gets replaced in place, .deb/.rpm go through pkexec.
const UPDATER_DIR = process.platform === 'linux'
    ? path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'sail-launcher-updater')
    : path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), launcherUpdate.WINDOWS_UPDATE_FOLDER);
const UPDATER_EXE = path.join(UPDATER_DIR, 'installer.exe');
let pendingLinuxUpdate = null; // { kind, file, target, force }

// Installing an update restarts Sail, and a running game, its save work or an active download
// would hold that restart (Sail would sit on the new files until they finish). Refuse instead.
function launcherUpdateBlockedReason() {
    const snapshot = runtimeRecovery ? runtimeRecovery.snapshot() : null;
    if (snapshot && Object.keys(snapshot.activeSessions || {}).length) return 'Close your game before updating Sail.';
    if (snapshot && postExitWorkStillRunning(snapshot, { ignoreRetries: true, staleAfterMs: 120000 })) return 'Sail is still saving your game. Update once it has finished.';
    if (protonManager?.installations?.pendingBindings().length) return 'Wait for the game installation to finish, then update Sail.';
    if (linuxDownloads?.pendingBindings().length || [...activeDownloads.values()].some(item => item && !item.paused && !item.cancelled)) {
        return 'Wait for your downloads to finish (or pause them), then update Sail.';
    }
    return '';
}
ipcMain.handle('launcher-update-blocked', () => launcherUpdateBlockedReason());

ipcMain.handle('linux-update-target', async () => {
    const target = await launcherUpdate.detectLinuxInstall({ packaged: app.isPackaged });
    return { kind: target.kind, reason: target.reason || '' };
});

// Windows: `request` is the GitHub release .exe asset URL. Linux: it is the
// { asset, force } chosen by the renderer; the asset is checked again here and
// its published sha256 must match before anything is installed.
ipcMain.handle('download-update-installer', async (e, request) => {
    const blocked = launcherUpdateBlockedReason();
    if (blocked) throw new Error(blocked);
    const wc = e.sender;
    const onProgress = progress => wc.send('update-download-progress', progress);
    // Wipe any stale folder/installer first so we never launch an old build.
    try { fs.rmSync(UPDATER_DIR, { recursive: true, force: true }); } catch (_) {}
    fs.mkdirSync(UPDATER_DIR, { recursive: true });
    if (process.platform !== 'linux') {
        await launcherUpdate.downloadReleaseFile(request, UPDATER_EXE, { onProgress });
        return UPDATER_EXE;
    }
    pendingLinuxUpdate = null;
    const target = await launcherUpdate.detectLinuxInstall({ packaged: app.isPackaged });
    if (!target.kind) throw new Error(target.reason);
    const supplied = request && request.asset;
    const asset = supplied && launcherUpdate.linuxUpdateAsset([{ name: supplied.name, browser_download_url: supplied.url, digest: `sha256:${supplied.sha256}`, size: supplied.size }], target.kind);
    if (!asset) throw new Error(`This release has no verified ${target.kind === 'appimage' ? 'AppImage' : '.' + target.kind} download.`);
    const file = target.kind === 'appimage' ? launcherUpdate.appImageUpdatePath(target.path) : path.join(UPDATER_DIR, path.basename(asset.name));
    await launcherUpdate.downloadReleaseFile(asset.url, file, { onProgress, sha256: asset.sha256, mode: target.kind === 'appimage' ? 0o755 : undefined });
    if (target.kind === 'appimage') fs.chmodSync(file, 0o755);
    pendingLinuxUpdate = { kind: target.kind, file, target, force: !!(request && request.force) };
    return file;
});

// Run the freshly-downloaded installer silently, then quit so it can replace our
// files. "--force-run" tells electron-builder's NSIS installer to relaunch the
// app after a silent install (the same flags electron-updater itself uses).
ipcMain.handle('run-update-installer', async () => {
    const blocked = launcherUpdateBlockedReason();
    if (blocked) throw new Error(blocked);
    if (process.platform === 'linux') {
        const update = pendingLinuxUpdate;
        if (!update || !fs.existsSync(update.file)) throw new Error('The update was not downloaded — download it first.');
        if (update.kind === 'appimage') {
            // The running AppImage keeps its open (old) file; the same path now holds the new build.
            fs.renameSync(update.file, update.target.path);
        } else {
            const command = launcherUpdate.linuxInstallCommand(update.kind, update.file, { force: update.force });
            if (!command) throw new Error(`No package manager was found to install the .${update.kind} update.`);
            await launcherUpdate.runPrivileged(command);
        }
        pendingLinuxUpdate = null;
        relaunchAfterSave = true;
        requestApplicationQuit();
        return true;
    }
    if (!fs.existsSync(UPDATER_EXE)) throw new Error('Installer not found — download it first.');
    const command = launcherUpdate.windowsInstallerCommand(UPDATER_EXE, app.getPath('exe'));
    const child = spawn(command.file, command.args, command.options);
    child.unref();
    // Give the installer a beat to spin up before we release our file locks.
    setTimeout(() => { isQuitting = true; app.quit(); }, 1500);
    return true;
});

// Best-effort removal of the updater folder (called on startup once an update
// has been applied - the installer is no longer running so the exe is unlocked).
ipcMain.handle('cleanup-update-folder', async () => {
    if (process.env.APPIMAGE) {
        try { fs.rmSync(launcherUpdate.appImageUpdatePath(process.env.APPIMAGE), { force: true }); } catch (_) {}
    }
    try { fs.rmSync(UPDATER_DIR, { recursive: true, force: true }); return true; } catch (_) { return false; }
});

ipcMain.handle('steam-play-stop', (_event, payload) => {
    const input = exactGateAPayload(payload, ['gameId', 'capabilityId', 'expectedRevision'], 'Stop Steam game');
    if (!steamPlayWatcher) throw new Error('Steam play tracking is unavailable.');
    const store = gateAProfileStore(), game = store.activeGameMetadata(input.gameId);
    const resolved = store.resolveExecutionCapability({ capabilityId: input.capabilityId, expectedRevision: input.expectedRevision,
        gameId: input.gameId, operation: 'terminate' });
    if (!resolved.details.steamAppId || resolved.details.executablePath) throw new Error('This game is not played through Steam.');
    return { ...steamPlayWatcher.stop(`${game.profileId}:${game.libraryId}`, String(game.id)), capability: resolved.replacement };
});

ipcMain.handle('kill-game-process', (e, payload) => {
    const input = exactGateAPayload(payload, ['gameId', 'capabilityId', 'expectedRevision', ...(process.platform === 'linux' ? ['sessionId'] : [])], 'Stop game process');
    if (process.platform === 'linux') {
        if (!nativeProvider) throw new Error('Native execution is unavailable.');
        const scope = gateAProfileStore().authorityScope(input.gameId);
        return nativeProvider.stop({ sessionId: input.sessionId, gameId: scope.gameId, libraryKey: `${scope.profileId}:${scope.libraryId}`,
            authorize: session => {
                authorizeIpcEvent(e);
                return gateAProfileStore().resolveNativeSessionTermination(input, session);
            } });
    }
    const resolved = gateAProfileStore().resolveExecutionCapability({
        capabilityId: input.capabilityId,
        expectedRevision: input.expectedRevision,
        gameId: input.gameId,
        operation: 'terminate'
    });
    const target = resolved.details.playDetectionPath || resolved.details.executablePath;
    if (!target) return false;
    // The game may have gone on with another of its programs than the one Sail started.
    const session = runtimeRecovery && Object.values(runtimeRecovery.snapshot().activeSessions || {}).find(item => item.gameId === String(input.gameId) && sessionPrograms.has(item.sessionId));
    const imageNames = [...new Set([path.basename(target), session && session.exeName].filter(Boolean).map(name => name.toLowerCase()))]
        .filter(name => /^[^<>:"/\\|?*\u0000-\u001f]{1,255}\.exe$/i.test(name));
    for (const imageName of imageNames) execFile('taskkill.exe', ['/F', '/T', '/IM', imageName], { windowsHide: true }, () => {});
    return imageNames.length > 0;
});

// A folder Sail found can be chosen without opening the picker again: main hands out a one-time
// selection ID for it (offerSaveSelection), never a way for the renderer to approve a path itself.
function offerSaveCandidates(event, gameId, candidates) {
    const offer = accountServices && accountServices.offerSaveSelection;
    return candidates.map((candidate, index) => {
        if (!offer || index >= 12) return candidate;
        let selectionId = '';
        try { selectionId = offer(event, { gameId: gameId ? String(gameId) : '', folder: candidate.path }); } catch (_) {}
        return selectionId ? { ...candidate, selectionId } : candidate;
    });
}

// Linux: where a game's saves can be. A game ID must be in the active library. What is found only suggests
// a folder; the person still approves the save folder in the picker.
async function linuxSaveSearch({ gameId = '', steamAppId = '' } = {}) {
    const store = gateAProfileStore();
    let scope = null;
    let installFolder = '';
    if (gameId) {
        const metadata = store.activeGameMetadata(String(gameId));
        scope = { profileId: metadata.profileId, libraryId: metadata.libraryId, gameId: String(metadata.id) };
        steamAppId = steamAppId || metadata.steamAppId || '';
        const executable = store.localExecutionSetup(String(gameId)).details.executablePath;
        if (typeof executable === 'string' && path.isAbsolute(executable)) installFolder = path.dirname(executable);
    }
    const appId = /^[1-9]\d{0,9}$/.test(String(steamAppId || '')) ? String(steamAppId) : '';
    const steamLibraries = appId ? (await require('./runtime/steamDiscovery').discoverSteamInstallations()).libraries : [];
    const environments = windowsSaveEnvironments({
        protonRoot: path.join(app.getPath('userData'), 'runtime', 'proton'), scope, steamAppId: appId, steamLibraries
    });
    const label = candidatePath => {
        for (const environment of environments) {
            const driveC = path.dirname(path.dirname(environment.env.USERPROFILE));
            if (candidatePath.startsWith(driveC + path.sep)) return `${environment.label}: C:\\${path.relative(driveC, candidatePath).split(path.sep).join('\\')}`;
        }
        const home = app.getPath('home');
        return candidatePath.startsWith(home + path.sep) ? `~/${path.relative(home, candidatePath)}` : candidatePath;
    };
    const commonRoots = [...environments.flatMap(windowsCommonSaveRoots), ...nativeCommonSaveRoots({ home: app.getPath('home') })];
    return { environments, installFolder, steamAppId: appId, commonRoots, label };
}

ipcMain.handle('detect-saves-ludusavi', async (event, request) => {
    const input = typeof request === 'string' ? { gameName: request } : Object.assign({}, request || {});
    const sendStatus = status => {
        try {
            if (!event.sender.isDestroyed()) event.sender.send('save-detection-status', {
                scanId: input.scanId || '',
                phase: status.phase,
                message: status.message
            });
        } catch (_) {}
    };
    try {
        const loaded = await loadLudusaviManifest({
            cachePath: path.join(app.getPath('userData'), 'ludusavi_manifest.yaml'),
            fetchImpl: globalThis.fetch,
            onStatus: sendStatus
        });
        sendStatus({ phase: 'matching', message: 'Checking known Ludusavi save locations…' });
        const steamRoot = findSteamRoot();
        if (process.platform === 'linux') {
            let search;
            try { search = await linuxSaveSearch({ gameId: input.gameId, steamAppId: input.steamAppId }); }
            catch (error) { return { success: false, paths: [], candidates: [], error: error && error.message || 'This game is not in the active library.' }; }
            const lookup = { gameName: input.gameName, steamAppId: search.steamAppId || input.steamAppId, installFolder: search.installFolder };
            const xdg = xdgFolders({ home: app.getPath('home') });
            const passes = [
                ...search.environments.map(environment => ({ env: environment.env, homePath: environment.homePath,
                    documentsPath: environment.documentsPath, savedGamesPath: environment.savedGamesPath, caseInsensitive: true })),
                { osName: 'linux', env: process.env, homePath: app.getPath('home'), xdgDataPath: xdg.data, xdgConfigPath: xdg.config }
            ];
            const candidates = [];
            const seen = new Set();
            let matchedGame = null;
            for (const pass of passes) {
                const result = detectLudusaviSaveCandidates(loaded.manifest, lookup, { ...pass, steamRoot });
                matchedGame = matchedGame || result.matchedGame;
                for (const candidate of result.candidates) {
                    if (seen.has(candidate.path)) continue;
                    seen.add(candidate.path);
                    candidates.push({ ...candidate, label: search.label(candidate.path) });
                }
            }
            candidates.sort((left, right) => right.score - left.score);
            return { success: true, paths: candidates.map(candidate => candidate.path), candidates: offerSaveCandidates(event, input.gameId, candidates), matchedGame,
                stale: loaded.stale, warning: loaded.warning || null };
        }
        const result = detectLudusaviSaveCandidates(loaded.manifest, input, {
            documentsPath: app.getPath('documents'),
            homePath: app.getPath('home'),
            steamRoot
        });
        return {
            success: true,
            paths: result.candidates.map(candidate => candidate.path),
            candidates: offerSaveCandidates(event, input.gameId, result.candidates),
            matchedGame: result.matchedGame,
            stale: loaded.stale,
            warning: loaded.warning || null
        };
    } catch (error) {
        console.error('Ludusavi save detection failed:', error && error.message || error);
        return { success: false, paths: [], candidates: [], error: 'Failed to load the Ludusavi save database.' };
    }
});

ipcMain.handle('detect-saves-auto', async (e, request) => {
    if (process.platform === 'linux') {
        const input = typeof request === 'string' ? { gameName: request } : Object.assign({}, request || {});
        const search = await linuxSaveSearch({ gameId: input.gameId, steamAppId: input.steamAppId });
        const candidates = await scanSaveCandidates({
            gameName: input.gameName, installRoot: search.installFolder, includeInstallRoot: !!search.installFolder, commonRoots: search.commonRoots
        });
        return { success: true, paths: candidates.map(candidate => candidate.path),
            candidates: offerSaveCandidates(e, input.gameId, candidates.map(candidate => ({ ...candidate, label: search.label(candidate.path) }))) };
    }
    const gameName = String(typeof request === 'string' ? request : request && request.gameName || '');
    const gameId = typeof request === 'object' && request ? request.gameId : '';
    const searchDirs = [
        path.join(process.env.APPDATA || ''),
        path.join(process.env.LOCALAPPDATA || ''),
        path.join(process.env.LOCALAPPDATA || '', 'Low'),
        path.join(process.env.USERPROFILE || '', 'Documents'),
        path.join(process.env.USERPROFILE || '', 'Documents', 'My Games'),
        path.join(process.env.USERPROFILE || '', 'Saved Games')
    ].filter(Boolean);
    
    const results = [];
    const normalizedTarget = gameName.toLowerCase().replace(/[^a-z0-9]/g, '');
    
    // Very simple heuristic folder scanner
    for (const baseDir of searchDirs) {
        try {
            if (!fs.existsSync(baseDir)) continue;
            const items = fs.readdirSync(baseDir, { withFileTypes: true });
            for (const item of items) {
                if (!item.isDirectory()) continue;
                const dirNameNorm = item.name.toLowerCase().replace(/[^a-z0-9]/g, '');
                
                // If folder name closely matches game name
                if (dirNameNorm && (normalizedTarget.includes(dirNameNorm) || dirNameNorm.includes(normalizedTarget))) {
                    results.push(path.join(baseDir, item.name));
                }
            }
        } catch (err) {
            // Ignore access denied errors
        }
    }
    
    return { success: true, paths: results, candidates: offerSaveCandidates(e, gameId, results.map(folder => ({
        path: folder, source: 'auto', reason: 'Suggested by the selected detection provider.', score: 40
    }))) };
});

function runScript(scriptPath, wait = true) {
    if (!scriptPath || !fs.existsSync(scriptPath)) return Promise.resolve();
    return new Promise((resolve) => {
        try {
            const ext = path.extname(scriptPath).toLowerCase();
            let child;
            if (ext === '.ps1') {
                child = spawn('powershell.exe', ['-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath], { windowsHide: true, detached: !wait });
            } else if (ext === '.bat' || ext === '.cmd') {
                const command = batchCommand(scriptPath);
                child = spawn(command.file, command.args, { windowsHide: true, detached: !wait, cwd: path.dirname(scriptPath), ...command.options });
            } else {
                child = spawn(scriptPath, [], { windowsHide: true, detached: !wait });
            }

            if (wait) {
                child.on('close', resolve);
                child.on('error', resolve);
            } else {
                child.on('error', error => console.warn('Launch script could not start:', error.message));
                child.unref();
                resolve();
            }
        } catch (err) { resolve(); }
    });
}

function exactGateAPayload(value, allowed, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        const error = new Error(`${label} must be an object.`);
        error.code = 'SAIL_GATE_A_INVALID_PAYLOAD';
        throw error;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
        const error = new Error(`${label} has an unsupported prototype.`);
        error.code = 'SAIL_GATE_A_INVALID_PAYLOAD';
        throw error;
    }
    for (const key of Object.keys(value)) {
        if (!allowed.includes(key) || ['__proto__', 'prototype', 'constructor'].includes(key)) {
            const error = new Error(`${label}.${key} is not allowed.`);
            error.code = 'SAIL_GATE_A_INVALID_PAYLOAD';
            throw error;
        }
    }
    return value;
}

ipcMain.handle('launch-game', async (e, payload) => {
    const gameYield = fullscreenControllers.get(BrowserWindow.fromWebContents(e.sender))?.gameYield;
    gameYield?.gameLaunching();
    let result = null;
    try {
        result = await launchGame(e, payload);
        return result;
    } finally {
        if (result && !result.setupRequired) gameYield?.gameLaunched(payload.gameId, !result.untrackable); else gameYield?.launchCancelled();
    }
});

async function launchGame(e, payload) {
    const input = exactGateAPayload(payload, [
        'capabilityId', 'expectedRevision', 'gameId',
        'needsSaveSync', 'needsGameConfigSync'
    ], 'Launch request');
    if (uninstallingGameIds.has(String(input.gameId || ''))) throw new Error('This game is currently being uninstalled.');
    if (!accountServices || !accountServices.profileStore) throw new Error('Local game authority is not ready.');
    if (process.platform === 'linux' && (deferredQuitRequested || isQuitting)) throw Error('Sail is closing. Click Play after reopening to launch the game.');
    const gameMetadata = accountServices.profileStore.activeGameMetadata(input.gameId);
    linuxDownloads?.assertPlayable(String(input.gameId));
    protonManager?.installations?.assertIdle({ profileId: gameMetadata.profileId, libraryId: gameMetadata.libraryId, gameId: String(gameMetadata.id) });
    if (process.platform === 'linux') {
        const first = protonFirstLaunchPlan(gameMetadata, accountServices.profileStore.localExecutionSetup(input.gameId).details);
        if (first?.reviewRequired) return { success: true, setupRequired: true, firstLaunch: first };
    }
    const resolved = accountServices.profileStore.resolveExecutionCapability({
        capabilityId: input.capabilityId,
        expectedRevision: input.expectedRevision,
        gameId: input.gameId,
        operation: 'launch'
    });
    const phaseAuthority = createExecutionPhaseAuthority({
        profileStore: accountServices.profileStore,
        gameId: input.gameId,
        resolvedCapability: resolved
    });
    if (process.platform === 'linux') {
        if (!nativeProvider) throw new Error('Native execution is unavailable.');
        if (input.needsSaveSync || input.needsGameConfigSync) throw new Error('Native cloud/save integrations are unavailable in this milestone.');
        if (resolved.details.steamAppId && !resolved.details.executablePath) {
            // Played through Steam: Steam's own Proton, prefix, saves, shader cache and video codecs.
            const details = phaseAuthority.resolve('launch');
            const appId = String(details.steamAppId || '');
            if (!/^[1-9]\d{0,9}$/.test(appId) || details.executablePath || !await steamAppInstalledHere(appId)) throw new Error('This Steam game is not installed in a Steam library on this PC.');
            if (!steamPlayWatcher) throw new Error('Steam play tracking is unavailable.');
            await shell.openExternal(`steam://rungameid/${appId}`);
            const steam = steamPlayWatcher.watch({ gameId: String(gameMetadata.id), gameName: gameMetadata.name,
                libraryKey: `${gameMetadata.profileId}:${gameMetadata.libraryId}`, appId });
            return { success: true, steam, capability: resolved.replacement };
        }
        if (require('./runtime/proton/wine').windowsBackend(resolved.details.linuxRuntime?.backend)) {
            if (!protonProvider) throw new Error('Proton execution is unavailable.');
            const steamApp = await protonSteamApp(gameMetadata);
            const result = await protonProvider.launch({ scope: { profileId: gameMetadata.profileId, libraryId: gameMetadata.libraryId, gameId: gameMetadata.id },
                gameName: gameMetadata.name, steamApp, resolve: () => {
                    const details = phaseAuthority.resolve('launch');
                    if (protonFirstLaunchPlan(gameMetadata, details)?.reviewRequired) throw Error('Review first-launch setup before playing this game.');
                    return details;
                } });
            return { success: true, ...result, capability: resolved.replacement };
        }
        const result = await nativeProvider.launch({ gameId: gameMetadata.id, gameName: gameMetadata.name,
            libraryKey: `${gameMetadata.profileId}:${gameMetadata.libraryId}`, resolve: () => phaseAuthority.resolve('launch') });
        return { success: true, ...result, capability: resolved.replacement };
    }
    const {
        executablePath: exePath,
        steamAppId,
        playDetectionPath
    } = resolved.details;
    if (!exePath && !steamAppId) throw new Error('Local game setup is incomplete.');
    const gameId = gameMetadata.id;
    const gameName = gameMetadata.name;
    const libraryKey = `${gameMetadata.profileId}:${gameMetadata.libraryId}`;
    const needsSaveSync = input.needsSaveSync === true;
    const needsGameConfigSync = input.needsGameConfigSync === true;
    const exeName = exePath ? path.basename(exePath).toLowerCase() : 'steam.exe';
    const trackedExeName = path.basename(playDetectionPath || exePath || 'steam.exe').toLowerCase();
    const startTrackedSession = pid => {
        if (!runtimeRecovery || !gameId) return null;
        return runtimeRecovery.startSession({
            gameId,
            gameName,
            libraryKey,
            pid,
            exeName: trackedExeName,
            processConfirmed: !!pid && trackedExeName === exeName,
            startedAt: Date.now(),
            needsSaveSync,
            needsGameConfigSync
        });
    };

    if (gameMetadata.platform === 'steam' && gameMetadata.source !== 'sail-download' && isSteamInstall(exePath)) {
        await ensureSteamOpen(gameId, { processes: getRunningProcessSnapshot,
            onStart: () => { if (!e.sender.isDestroyed()) e.sender.send('steam-opens-first', gameName); } });
    }
    const beforePreLaunch = phaseAuthority.resolve('pre-script');
    if (beforePreLaunch.preLaunchScript) await runScript(beforePreLaunch.preLaunchScript, true);
    const beforeCompanion = phaseAuthority.resolve('companion');
    if (beforeCompanion.companionPath) {
        try {
            if (beforeCompanion.companionPath.toLowerCase().endsWith('.exe')) {
                const comp = spawn(beforeCompanion.companionPath, [], { cwd: path.dirname(beforeCompanion.companionPath), detached: true, stdio: 'ignore' });
                comp.on('error', error => console.log('Companion launch failed', error.message));
                comp.unref();
            } else { shell.openPath(beforeCompanion.companionPath); }
        } catch (err) { console.log("Companion launch failed", err); }
    }
    const launchDetails = phaseAuthority.resolve('launch');

    return (async () => {
        const launchExePath = launchDetails.executablePath;
        const launchSteamAppId = launchDetails.steamAppId;
        const launchWorkingDirectory = launchDetails.workingDirectory;
        const launchArgv = Array.isArray(launchDetails.argv) ? launchDetails.argv : [];
        const launchPlayDetectionPath = launchDetails.playDetectionPath;
        const launchExt = launchExePath ? path.extname(launchExePath).toLowerCase() : '';
        const launchExeName = launchExePath ? path.basename(launchExePath).toLowerCase() : 'steam.exe';
        if (launchSteamAppId && !launchExePath) {
            await shell.openExternal(`steam://run/${launchSteamAppId}`);
            const session = launchPlayDetectionPath ? startTrackedSession(null) : null;
            return { pid: null, exeName: 'steam.exe', runAsAdmin: false, untrackable: !launchPlayDetectionPath, sessionId: session && session.sessionId, startedAt: session && session.startedAt };
        }
        const launchAsAdmin = async () => {
            await startElevated({ executablePath: launchExePath, workingDirectory: launchWorkingDirectory, argv: launchArgv });
            const trackable = launchExt === '.exe' || !!launchPlayDetectionPath;
            const session = trackable ? startTrackedSession(null) : null;
            return { pid: null, exeName: launchExeName, runAsAdmin: true, untrackable: !trackable, sessionId: session && session.sessionId, startedAt: session && session.startedAt };
        };
        if (launchDetails.runAsAdmin) {
            return launchAsAdmin();
        } else if (launchExt === '.lnk' || ((launchExt === '.bat' || launchExt === '.cmd') && launchArgv.length === 0)) {
            const openError = await shell.openPath(launchExePath);
            if (openError) throw new Error(openError);
            const session = launchPlayDetectionPath ? startTrackedSession(null) : null;
            return { pid: null, exeName: launchExeName, runAsAdmin: false, untrackable: !launchPlayDetectionPath, sessionId: session && session.sessionId, startedAt: session && session.startedAt };
        } else {
            let gameProcess;
            try {
                gameProcess = await startProgram(launchExePath, launchArgv, { cwd: launchWorkingDirectory, stdio: 'ignore' });
            } catch (error) {
                // Some games only start as administrator. Windows then asks, as it does when they are opened by hand.
                if (error.code === 'EACCES') return launchAsAdmin();
                throw error;
            }
            gameProcess.on('error', error => console.error('Game process error:', error.message));
            if (launchDetails.highPriority) raisePriority(gameProcess.pid);

            const session = startTrackedSession(gameProcess.pid);
            if (session && launchExt === '.exe' && !launchPlayDetectionPath) {
                sessionPrograms.set(session.sessionId, { executablePath: launchExePath, store: ['steam', 'epic', 'gog'].includes(gameMetadata.platform) });
            }
            gameProcess.on('close', () => {
                try {
                    const afterClose = phaseAuthority.resolve('post-script');
                    if (afterClose.postLaunchScript) runScript(afterClose.postLaunchScript, false);
                } catch (_) {
                    console.warn('Post-launch script skipped because its local capability is no longer current.');
                }
                if (session && (!launchPlayDetectionPath || trackedExeName === launchExeName)) {
                    endOrFollowSession(session, {
                        gameId,
                        libraryKey,
                        sessionId: session.sessionId,
                        endedAt: Date.now(),
                        reason: 'process-close-event'
                    });
                }
                if (!e.sender.isDestroyed()) e.sender.send('game-closed', gameProcess.pid);
            });
            return { pid: gameProcess.pid, exeName: exeName, runAsAdmin: false, sessionId: session && session.sessionId, startedAt: session && session.startedAt };
        }
    })();
}

ipcMain.handle('proton-prepare-environment', async (_event, payload) => {
    const input = exactGateAPayload(payload, ['capabilityId', 'expectedRevision', 'gameId'], 'Windows environment preparation');
    if (!protonProvider || !protonManager) throw new Error('Windows environment preparation is unavailable.');
    // Refuse before consuming permission or creating a prefix when the runtime
    // preparation lifecycle has not been accepted for this build.
    protonManager.assertPreparationReady();
    if (uninstallingGameIds.has(String(input.gameId || ''))) throw new Error('This game is currently being uninstalled.');
    const profileStore = gateAProfileStore();
    const game = profileStore.activeGameMetadata(input.gameId);
    const resolved = profileStore.resolveExecutionCapability({ ...input, operation: 'launch' });
    const phaseAuthority = createExecutionPhaseAuthority({ profileStore, gameId: game.id, resolvedCapability: resolved });
    const result = await protonProvider.prepareEnvironment({
        scope: { profileId: game.profileId, libraryId: game.libraryId, gameId: game.id },
        gameName: game.name, resolve: () => phaseAuthority.resolve('launch') });
    return { success: true, ...result, capability: resolved.replacement };
});

function protonFirstLaunchRoots(gameId) {
    const record = linuxDownloads?.forGame(String(gameId));
    if (!record?.published) return [];
    linuxDownloads.sameScope(record); linuxDownloads.validateFolder(record);
    return [record.folder];
}
function protonFirstLaunchPlan(game, details) {
    if (!require('./runtime/proton/wine').windowsBackend(details.linuxRuntime?.backend) || !protonManager?.firstLaunch?.enabled) return null;
    return protonManager.firstLaunch.plan({ scope: { profileId: game.profileId, libraryId: game.libraryId, gameId: String(game.id) },
        details, roots: protonFirstLaunchRoots(game.id) });
}
function resolveInstallationExecution(input) {
    const store = gateAProfileStore(), game = store.activeGameMetadata(input.gameId);
    const resolved = store.resolveExecutionCapability({ gameId: input.gameId, capabilityId: input.capabilityId,
        expectedRevision: input.expectedRevision, operation: 'launch' });
    const authority = createExecutionPhaseAuthority({ profileStore: store, gameId: game.id, resolvedCapability: resolved });
    return { scope: { profileId: game.profileId, libraryId: game.libraryId, gameId: String(game.id) }, gameName: game.name,
        resolve: () => authority.resolve('launch'), capability: resolved.replacement };
}
require('./runtime/proton/installationIpc').registerWindowsInstallationIpc({
    ipcMain, dialog, authorize: authorizeIpcEvent, exactPayload: exactGateAPayload,
    getStore: () => gateAProfileStore(), getInstallations: () => protonManager?.installations,
    isUninstalling: gameId => uninstallingGameIds.has(String(gameId)),
    resolveExecution: resolveInstallationExecution, getGameRoots: protonFirstLaunchRoots, isExiting: () => deferredQuitRequested || isQuitting
});

ipcMain.handle('get-system-specs', async () => {
    if (process.platform === 'linux' || platformSupport.isolated) {
        const display = screen.getPrimaryDisplay();
        return { os: `${os.type()} ${os.release()}`, cpu: os.cpus()[0]?.model || 'Unavailable',
            ram: Math.round(os.totalmem() / 1024 ** 3), gpu: 'Unavailable in Linux boot preview',
            resolution: `${display.size.width}x${display.size.height}` };
    }
    let gpu = 'Unknown GPU';
    try { gpu = gpuName(await app.getGPUInfo('complete')); } catch (_) { /* The other details are still useful. */ }
    const display = screen.getPrimaryDisplay();
    return {
        os: `${os.type()} ${os.release()}`, cpu: os.cpus()[0].model,
        ram: Math.round(os.totalmem() / 1024 / 1024 / 1024), gpu,
        resolution: `${Math.round(display.size.width * display.scaleFactor)}x${Math.round(display.size.height * display.scaleFactor)}`
    };
});

// --- SAIL HUB: Custom Protocol Handler ---
function handleProtocolUrl(url) {
    return protocolActivation.receive(url);
}

// Download a Sail Hub item without exposing partial files or allowing an encoded
// filename to escape the per-user themes/plugins directory.
function downloadHubFile(fileUrl, targetDir, redirects = 0) {
    if (redirects > 6) return Promise.reject(new Error('Too many redirects'));

    let parsed;
    try { parsed = new URL(fileUrl); } catch (_) { return Promise.reject(new Error('Invalid download URL')); }
    // Also after a redirect: Sail Hub's own files only.
    if (!isSailHubFileUrl(parsed.href)) return Promise.reject(new Error('This file is not from Sail Hub, so it was not downloaded.'));

    let fileName;
    try { fileName = decodeURIComponent(path.posix.basename(parsed.pathname)); }
    catch (_) { return Promise.reject(new Error('Invalid download filename')); }
    if (!fileName || fileName === '.' || fileName === '..' || path.basename(fileName) !== fileName) {
        return Promise.reject(new Error('Invalid download filename'));
    }

    return new Promise((resolve, reject) => {
        const client = parsed.protocol === 'https:' ? https : http;
        const request = client.get(parsed, (response) => {
            if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
                response.resume();
                let redirectUrl;
                try { redirectUrl = new URL(response.headers.location, parsed).href; }
                catch (_) { reject(new Error('Invalid redirect URL')); return; }
                downloadHubFile(redirectUrl, targetDir, redirects + 1).then(resolve, reject);
                return;
            }
            if (response.statusCode !== 200) {
                response.resume();
                reject(new Error(`Download failed with HTTP ${response.statusCode || 'error'}`));
                return;
            }

            fs.mkdirSync(targetDir, { recursive: true });
            const filePath = path.join(targetDir, fileName);
            const partialPath = `${filePath}.${process.pid}.${Date.now()}.part`;
            const file = fs.createWriteStream(partialPath);
            let settled = false;
            const fail = (error) => {
                if (settled) return;
                settled = true;
                try { file.destroy(); } catch (_) {}
                fs.rm(partialPath, { force: true }, () => reject(error instanceof Error ? error : new Error(String(error))));
            };

            response.on('error', fail);
            file.on('error', fail);
            file.on('finish', () => {
                file.close((error) => {
                    if (error) return fail(error);
                    try {
                        fs.rmSync(filePath, { force: true });
                        fs.renameSync(partialPath, filePath);
                        settled = true;
                        resolve({ success: true, path: filePath, fileName });
                    } catch (moveError) {
                        fail(moveError);
                    }
                });
            });
            response.pipe(file);
        });
        request.setTimeout(30000, () => request.destroy(new Error('Download timed out')));
        request.on('error', reject);
    });
}

// IPC handler to download a file from a URL to the user's themes/plugins folder.
ipcMain.handle('hub-download-file', async (e, { fileUrl, type }) => {
    if (type !== 'theme' && type !== 'plugin') throw new Error('Invalid Sail Hub item type');
    const targetDir = path.join(app.getPath('userData'), type === 'theme' ? 'themes' : 'plugins');
    return downloadHubFile(fileUrl, targetDir);
});

const remoteDataService = createRemoteDataService();
registerRemoteDataIpc(ipcMain, remoteDataService);

async function resolveSteamMetadataForDownload(gameName, sourceId) {
    if (!DownloadSourceLogic.isSteamCatalogDownloadSource(sourceId) && sourceId !== 'archive-import') return null;
    const cleanName = DownloadSourceLogic.cleanDownloadedGameName(gameName);
    if (!cleanName) return null;
    try {
        return await DownloadSourceLogic.findDownloadedGameOnSteam(cleanName, async query =>
            (await remoteDataService.execute({ operation: 'steam.storeSearch', query }))?.data);
    } catch (_) {
        return null;
    }
}

// ============================================================
//  Game Download Engine - aria2 + link resolver + post-process
// ============================================================
const ARIA2_DL_URL = 'https://github.com/aria2/aria2/releases/download/release-1.37.0/aria2-1.37.0-win-64bit-build1.zip';
const DL_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
let aria2BinPath = null;
// One shared aria2 daemon (plus rare lanes for global-only options) for every Windows download.
let aria2Pool = null;
// Download speed limit in KiB/s from Downloads settings; null until the renderer sends it.
let downloadSpeedLimitKiB = null;
// True while a game is running and "Pause downloads while playing" is on (sent by the renderer).
let downloadsHeldForGame = false;
const activeDownloads = new Map(); // id -> { proc, dir, meta }
const debridRetryLinks = new DebridRetryLinkStore();
const downloadQuarantineCatalog = new DownloadQuarantineCatalog({
    catalogPath: path.join(app.getPath('userData'), 'download-quarantine-roots.json')
});
const downloadJobDirectories = new DownloadJobDirectoryRegistry({ quarantineCatalog: downloadQuarantineCatalog });
const downloadWork = createDownloadWorkCoordinator(downloadJobDirectories);
// The download queue survives a restart (renderer owns the list; main owns staging folders).
const downloadQueueStore = new DownloadQueueStore({ filePath: path.join(app.getPath('userData'), 'download-queue.json') });
// Windows: a download that was running or paused when Sail closed continues in its own staging
// folder, with its partial files and aria2 control files. The folder must be the exact one
// recorded by main (same identity), or the download starts fresh. Linux keeps its own records.
function restoreSavedDownloadJob(id) {
    if (process.platform !== 'win32' || downloadJobDirectories.get(id)) return false;
    const saved = downloadQueueStore.folderFor(id);
    if (!saved) return false;
    const { fileIdentity, identityMatches } = require('./security/capabilityStore');
    try {
        downloadJobDirectories.restore(id, {
            gameName: saved.gameName, installDir: saved.installDir,
            defaultRoot: path.join(app.getPath('userData'), 'SailDownloads'),
            directory: saved.folder,
            matchesIdentity: folder => folder === saved.folder && identityMatches(saved.identity, fileIdentity(folder, 'directory'))
        });
        return true;
    } catch (error) {
        console.warn('[downloads] a saved download could not continue in its folder:', error && error.message);
        downloadQueueStore.forgetFolder(id);
        return false;
    }
}
ipcMain.handle('download-queue-load', () => downloadQueueStore.load());
ipcMain.handle('download-queue-save', (e, entries) => downloadQueueStore.save(entries));
function getLinuxDownloads() {
    if (process.platform !== 'linux' || !platformSupport.features.downloads.available) throw Error('Linux downloads are unavailable in this platform mode.');
    if (!linuxDownloads) linuxDownloads = new (require('./runtime/linuxDownloads').LinuxDownloads)({
        root: path.join(app.getPath('userData'), 'runtime', 'linux-downloads'), defaultRoot: linuxDefaultDownloadRoot(),
        getStore: () => gateAProfileStore(), getManager: () => protonManager, registry: downloadJobDirectories, work: downloadWork,
        activeDownloads, dialog, authorize: authorizeIpcEvent, resolveExecution: resolveInstallationExecution, metadata: resolveSteamMetadataForDownload,
        emit: (channel, data) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data); },
        // Installed Chromium first, then a hidden window of Sail's own browser engine, so no separate browser is needed.
        browserResolve: (pageUrl, sourceReferer) => resolveBuzzheavierWithBrowser(pageUrl, 40000, sourceReferer),
        resolveDirect: async (url, opts) => { const files = await resolveDirectUrl(url, opts); if (!files || !files.length) throw buildUnresolvedError(url); return files; },
        // Shared with every torrent: the speed limit and the pause while a game runs apply to them as well.
        torrentPool: () => {
            const engine = linuxTorrents.enginePath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath });
            return fs.existsSync(engine) ? getAria2Pool(engine, linuxTorrents.engineArgs({ cacheDirectory: app.getPath('userData') })) : null;
        },
        browserDownload: async args => {
            try {
                return await downloadInSystemBrowser({
                    url: args.url, referer: args.referer, directory: args.directory, fallbackName: args.fallbackName, signal: args.signal, onProgress: args.onProgress,
                    executablePath: findSystemChromiumExecutable(), tempRoot: path.join(app.getPath('temp'), 'SailLauncherVerificationBrowser'),
                    parentBounds: mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : null,
                    blockedHosts: adBlockEnabled ? AD_BLOCK_HOSTS : [], allowedResourceHosts: [...HUMAN_VERIFICATION_RESOURCE_HOSTS],
                    isAllowedUrl: parsed => managedHostPageAllowed(args.provider, parsed, args.url)
                });
            } catch (error) {
                // Hosts bounce the tab back to the linking site once a file has expired; stop instead of re-running the check.
                if (error && error.redirectedAway) throw buildLinkDownError(args.url, (args.provider || 'host') + '-redirected-away');
                throw error;
            }
        },
        trash: folder => shell.trashItem(folder),
        removeDirectory: folder => removeOwnedInstallDirectory(folder, { protectedRoots: [app.getPath('userData'), app.getAppPath(), os.homedir()] })
    });
    linuxDownloads.initialize(); return linuxDownloads;
}
function registerLinuxDownloadHandle(channel, handler) {
    ipcMain.handle(channel, async (event, payload) => {
        try { return { success: true, data: await handler(event, payload) }; }
        catch (error) { return { success: false, error: String(error.message || error).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 500) }; }
    });
}
registerLinuxDownloadHandle('linux-download-list', () => getLinuxDownloads().list());
registerLinuxDownloadHandle('linux-download-adopt', (event, payload) => {
    const input = exactGateAPayload(payload, ['id'], 'Finish saved download'); return getLinuxDownloads().adopt(event, input);
});
registerLinuxDownloadHandle('linux-download-status', (_event, payload) => {
    const input = exactGateAPayload(payload, ['gameId'], 'Linux download status'); return getLinuxDownloads().status(String(input.gameId));
});
registerLinuxDownloadHandle('linux-download-configure', (event, payload) => {
    const input = exactGateAPayload(payload, ['gameId', 'runtimeId', 'includePrerequisites', 'afterInstallation'], 'Downloaded game setup');
    if (input.afterInstallation !== undefined && typeof input.afterInstallation !== 'boolean') throw Error('Invalid installation review.');
    if (input.includePrerequisites !== undefined && typeof input.includePrerequisites !== 'boolean') throw Error('Invalid prerequisites selection.');
    if (uninstallingGameIds.has(String(input.gameId))) throw Error('This game is being uninstalled.');
    return getLinuxDownloads().configure(event, input);
});
registerLinuxDownloadHandle('linux-download-import', async (event, payload) => {
    const input = exactGateAPayload(payload, ['id', 'gameName', 'rootCapabilityId', 'rootExpectedRevision'], 'Archive import');
    const downloads = getLinuxDownloads(), before = downloads.scope();
    const options = normalizeDownloadRequest({ ...input, sourceId: 'archive-import', url: 'https://archive.invalid/local', autoExtract: true, autoAdd: true, autoInstall: true });
    const picked = await dialog.showOpenDialog({ title: 'Import a game archive (select every split volume)', properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Game archives and split volumes', extensions: ['zip', 'rar', '7z', '001', '002', '003', 'r00', 'r01'] }, { name: 'All files', extensions: ['*'] }] });
    if (picked.canceled || !picked.filePaths?.length) return { canceled: true };
    if (picked.filePaths.length > 32) throw Error('Choose no more than 32 archive volumes.');
    authorizeIpcEvent(event);
    if (!require('node:util').isDeepStrictEqual(before, downloads.scope())) throw Error('The profile or library changed during archive selection.');
    const imports = picked.filePaths.map(file => {
        const canonical = fs.realpathSync(file);
        if (canonical !== path.resolve(file)) throw Error('Choose the archive itself rather than a symbolic link.');
        return { file: canonical, identity: require('./security/capabilityStore').fileIdentity(canonical, 'file') };
    });
    if (!imports.some(item => require('./runtime/linuxGameDiscovery').archiveKind(item.file))) throw Error('Choose a ZIP, RAR, or 7z archive and its split volumes.');
    if (imports.reduce((total, item) => total + fs.statSync(item.file).size, 0) > 512 * 1024 ** 3) throw Error('These archives exceed the import size limit.');
    return downloads.run(event, options, imports);
});
registerLinuxDownloadHandle('linux-download-resume', (event, payload) => {
    const input = exactGateAPayload(payload, ['id'], 'Resume paused download');
    if (typeof input.id !== 'string') throw Error('Invalid download.');
    return getLinuxDownloads().resume(event, input.id);
});
registerLinuxDownloadHandle('linux-download-discard', (event, payload) => {
    const input = exactGateAPayload(payload, ['id', 'deleteFiles'], 'Remove unfinished download');
    if (typeof input.id !== 'string' || (input.deleteFiles !== undefined && typeof input.deleteFiles !== 'boolean')) throw Error('Invalid download.');
    return getLinuxDownloads().discard(event, input);
});
registerLinuxDownloadHandle('linux-download-open', async (_event, payload) => {
    const input = exactGateAPayload(payload, ['id'], 'Open retained download'), downloads = getLinuxDownloads();
    const record = downloads.records.get(input.id); if (!record) throw Error('This download is no longer available.');
    downloads.sameScope(record); downloads.validateFolder(record); const error = await shell.openPath(record.folder); if (error) throw Error(error); return true;
});
let browserDownloadCapture = { enabled: false, defaults: {} };
const browserDownloadWebContents = new Set();
const managedResolverWebContents = new Set();
const pendingBrowserDownloads = new Map();
const browserDownloadIntents = new BrowserDownloadIntentRegistry({ beginJob: beginDownloadJob });
const managedVerificationCoordinator = new ManagedVerificationCoordinator();

const AD_BLOCK_HOSTS = [
    'a-ads.com', 'ad.a-ads.com', 'aads.com', 'hilltopads.net', 'hilltopads.com', 'clickadu.com',
    'adcash.com', 'revcontent.com', 'mgid.com', 'adskeeper.com', 'admaven.com', 'galaksion.com',
    'onclickalgo.com', 'onclickperformance.com', 'clickaine.com', 'realsrv.com', 'tsyndicate.com',
    'vidoomy.com', 'smartadserver.com', 'yieldmo.com', 'admixer.net', 'bidvertiser.com',
    'adsterra.net', 'highperformanceformat.com', 'pushwhy.com', 'push-ad.com', 'propu.sh',
    'adservetx.media', 'adsco.re', 'monetag.com', 'pushpushgo.com', 'partners.adxbid.info',
    'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'google-analytics.com',
    'adservice.google.com', 'adnxs.com', 'popads.net', 'propellerads.com', 'poptm.com', 'popcash.net',
    'taboola.com', 'outbrain.com', 'exoclick.com', 'exosrv.com', 'juicyads.com', 'adsterra.com',
    'a-ads.com', 'clickadu.com', 'hilltopads.com', 'mgid.com', 'revcontent.com', 'bidvertiser.com',
    'adcash.com', 'onclickads.net', 'highperformanceformat.com', 'effectivecreativeformats.com',
    'propu.sh', 'onclicksuper.com', 'admaven.com', 'popunder', 'trafficjunky.com', 'ero-advertising.com',
    'plugrush.com', 'adsterra', 'pushwhy', 'amazon-adsystem.com', 'media.net', 'criteo.com'
];
let adBlockEnabled = true;
const HUMAN_VERIFICATION_RESOURCE_HOSTS = new Set(DEFAULT_VERIFICATION_RESOURCE_HOSTS);
// hosts that are legitimate download targets - never treat these as ads
const DL_HOST_ALLOW = /(gofile|pixeldrain|datanodes|fuckingfast|1fichier|mediafire|mega\.nz|megadb|qiwi|multiup|bowfile|hexload|vikingfile|rootz|akirabox|filekeeper|fileditch(?:files)?|buzzheavier|bzzhr|steamrip|fitgirl|rutor\.info|1337x)/i;
function isAdHost(url) {
    try {
        const h = new URL(url).hostname.toLowerCase();
        if (HUMAN_VERIFICATION_RESOURCE_HOSTS.has(h)) return false;
        if (DL_HOST_ALLOW.test(h)) return false;
        if (AD_BLOCK_HOSTS.some(d => h.includes(d))) return true;
        // generic ad/popunder subdomains (ad., ads., adserver., banner., popunder., popads.)
        if (/(^|\.)(ads?|adserver|adserv|adservice|banner|banners|popunder|popads|popcash)\./.test(h)) return true;
        return false;
    } catch (e) { return false; }
}
function applyAdBlock(sess) {
    if (!platformSupport.features.remoteContent.available && sess) {
        sess.webRequest.onBeforeRequest((details, callback) => {
            if (sess === session.defaultSession && require('./runtime/steamArtworkPolicy').allowsSteamArtwork(details, platformSupport)) return callback({ cancel: false });
            require('./runtime/offlineNetwork').blockElectronRequest(details, callback);
        });
        return;
    }
    if (!sess || sess.__sailAdBlock) return;
    sess.__sailAdBlock = true;
    sess.webRequest.onBeforeRequest((details, cb) => {
        if (adBlockEnabled && details.url && isAdHost(details.url)) return cb({ cancel: true });
        cb({});
    });
}
ipcMain.handle('set-adblock', (e, enabled) => { adBlockEnabled = !!enabled; return adBlockEnabled; });

function dlHttpToFile(url, dest, redirects = 0) {
    return new Promise((resolve, reject) => {
        if (redirects > 6) return reject(new Error('Too many redirects'));
        const client = url.startsWith('https') ? https : http;
        const file = fs.createWriteStream(dest);
        client.get(url, { headers: { 'User-Agent': DL_UA } }, (response) => {
            if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
                file.close(); fs.unlink(dest, () => {});
                let loc = response.headers.location;
                try { loc = new URL(loc, url).href; } catch (e) {}
                return resolve(dlHttpToFile(loc, dest, redirects + 1));
            }
            if (response.statusCode !== 200) { file.close(); fs.unlink(dest, () => {}); return reject(new Error('HTTP ' + response.statusCode)); }
            response.pipe(file);
            file.on('finish', () => file.close(() => resolve(dest)));
        }).on('error', (err) => { file.close(); fs.unlink(dest, () => {}); reject(err); });
    });
}

function findFileRecursive(dir, fileName, depth = 0) {
    if (depth > 8) return null;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return null; }
    for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isFile() && ent.name.toLowerCase() === fileName.toLowerCase()) return full;
        if (ent.isDirectory()) { const r = findFileRecursive(full, fileName, depth + 1); if (r) return r; }
    }
    return null;
}

function sha256OfFile(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function ensureAria2(wc) {
    if (aria2BinPath && fs.existsSync(aria2BinPath)) return aria2BinPath;
    const binDir = path.join(app.getPath('userData'), 'bin');
    const target = path.join(binDir, 'aria2c.exe');
    if (fs.existsSync(target)) {
        // Only the pinned aria2 build runs. A changed or different copy is replaced.
        if (sha256OfFile(target) === ARIA2_EXE_SHA256) { aria2BinPath = target; return target; }
        if (aria2Pool) { await aria2Pool.shutdown(); aria2Pool = null; }
        fs.unlinkSync(target);
    }
    if (!fs.existsSync(binDir)) fs.mkdirSync(binDir, { recursive: true });
    if (wc) wc.send('download-engine-status', { state: 'installing', label: 'Setting up download engine (first run)...' });
    const zipPath = path.join(binDir, 'aria2.zip');
    const extractDir = path.join(binDir, '_aria2_extract');
    const integrityError = () => new Error('The download engine failed its integrity check, so Sail did not use it. Check your connection and try again.');
    try {
        await dlHttpToFile(ARIA2_DL_URL, zipPath);
        if (sha256OfFile(zipPath) !== ARIA2_ZIP_SHA256) throw integrityError();
        await new Promise((res, rej) => _7z.unpack(zipPath, extractDir, (err) => err ? rej(err) : res()));
        const found = findFileRecursive(extractDir, 'aria2c.exe');
        if (!found) throw new Error('aria2c.exe missing after extraction');
        if (sha256OfFile(found) !== ARIA2_EXE_SHA256) throw integrityError();
        fs.copyFileSync(found, target);
    } finally {
        try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch (e) {}
        try { fs.unlinkSync(zipPath); } catch (e) {}
    }
    aria2BinPath = target;
    return target;
}

function beginDownloadJob(id, opts) {
    return downloadJobDirectories.begin(id, {
        gameName: opts && opts.gameName,
        installDir: opts && opts.installDir,
        defaultRoot: path.join(app.getPath('userData'), 'SailDownloads')
    });
}

async function finishDownloadJob(jobRef, result, steamMetadataPromise = null) {
    const job = jobRef && jobRef.job ? jobRef.job : jobRef;
    if (!job || job.cancelled) throw new Error('The cancelled download cannot be completed.');
    const publication = await downloadJobDirectories.publish(jobRef);
    const publishedResult = downloadJobDirectories.mapPublishedResult(result, publication);
    downloadJobDirectories.forget(job);
    let adopted = null;
    let location = null;
    let warning = String(publishedResult.warning || '').slice(0, 2000);
    const steamMetadata = await Promise.resolve(
        steamMetadataPromise || resolveSteamMetadataForDownload(publishedResult.gameName, publishedResult.sourceId)
    ).catch(() => null);
    try {
        const canRegisterGame = publishedResult.autoAdd !== false
            && publishedResult.usable === true
            && publishedResult.needsInstall !== true
            && publishedResult.installFailed !== true
            && !!publishedResult.exePath
            && fs.existsSync(publishedResult.exePath);
        if (canRegisterGame) {
            adopted = gateAProfileStore().registerDownloadedGameProposal({
                gameName: publishedResult.gameName,
                executablePath: publishedResult.exePath,
                folderPath: publishedResult.folder,
                coverPath: publishedResult.cover,
                sourceId: publishedResult.sourceId,
                steamAppId: steamMetadata && steamMetadata.steamAppId
            });
            location = adopted.location;
        } else if (publishedResult.folder) {
            location = gateAProfileStore().createLauncherDirectoryCapability(publishedResult.folder);
            if (publishedResult.autoAdd !== false && !warning) {
                warning = 'The files were saved, but Sail did not add the game because setup has not produced a playable executable yet.';
            }
        }
    } catch (error) {
        warning = `${warning ? `${warning} ` : ''}The files were saved, but local setup still needs to be completed.`;
    }
    return {
        gameName: String(publishedResult.gameName || 'Download').slice(0, 240),
        usable: publishedResult.usable === true,
        installFailed: publishedResult.installFailed === true,
        filesDamaged: publishedResult.filesDamaged === true,
        warning,
        gameId: adopted ? adopted.gameId : 'launcher-device',
        execution: adopted && adopted.execution || null,
        localSetupStatus: adopted && adopted.execution ? 'active' : 'local-setup-required',
        location,
        state: adopted && adopted.state || null,
        snapshot: adopted && adopted.snapshot || null
    };
}

function installerTargetForDownload(downloadDir, installerPath) {
    const extractedPayload = path.resolve(downloadDir, '_game');
    const resolvedInstaller = path.resolve(String(installerPath || ''));
    const relative = path.relative(extractedPayload, resolvedInstaller);
    const installerIsInsideExtractedPayload = relative === ''
        || (!!relative && !relative.startsWith('..') && !path.isAbsolute(relative));
    return path.join(downloadDir, installerIsInsideExtractedPayload ? 'i' : '_game');
}

// Which installed files are not as they should be. Left-out languages and extras are missing on purpose, so
// a missing file only counts when it is a program file, which is what an antivirus takes away.
function installedFileProblem(result) {
    const check = result && result.fileCheck;
    if (!check) return '';
    const list = names => names.slice(0, 3).join(', ') + (names.length > 3 ? ', …' : '');
    const gone = (check.missing || []).filter(name => /\.(?:exe|dll)$/i.test(name));
    if (check.damaged && check.damaged.length) return 'Installed, but some game files are damaged (' + list(check.damaged)
        + '), so the game may not work. The setup is kept in the folder: run it again, or download the game again.';
    if (gone.length) return 'Installed, but some game files are gone (' + list(gone)
        + '). An antivirus may have removed them. Allow the game there, then run the setup in the folder again.';
    return '';
}

function applyInstallerCompletionPolicy(result, opts) {
    const problem = result && result.installed ? installedFileProblem(result) : '';
    if (problem) { result.warning = problem; result.filesDamaged = true; }
    if (!result || (result.needsInstall !== true && result.installFailed !== true)) return result;
    result.autoAdd = false;
    result.exePath = '';
    if (result.installFailed) {
        const reason = String(result.installError || 'no game file was found afterwards');
        const check = result.installCheck;
        const damaged = check && check.damaged && check.damaged.length ? check.damaged : null;
        const intact = check && check.checked > 0 && !damaged;
        result.warning = damaged
            ? 'The download is damaged (' + damaged.slice(0, 3).join(', ') + (damaged.length > 3 ? ', …' : '') + '), so the game could not be installed. Download it again or pick another mirror.'
            : intact && result.unpackFailed
            ? 'The download is complete, but the installer could not unpack it (' + reason + '). An antivirus may have blocked it, or the PC ran low on memory. Open the folder, run setup.exe manually and tick the option that limits it to 2 GB of RAM.'
            : intact
            ? 'The installer stopped before the game was ready (' + reason + '). The downloaded files are fine. Open the folder and run setup.exe manually.'
            : /prompt was declined/i.test(reason)
            ? 'Windows asked for permission and it was declined, so nothing was installed. Open the folder and run setup.exe manually.'
            : 'The installer stopped before the game was ready (' + reason + '). Open the folder and run setup.exe manually. If it shows an error again, the download may be damaged, so download it again or pick another mirror.';
    } else if (opts && opts.autoInstall === false) {
        result.warning = 'Downloaded, but automatic setup is turned off. Open the folder and run setup.exe manually.';
    } else {
        result.warning = 'Downloaded, but setup could not be started. Open the folder and run setup.exe manually.';
    }
    return result;
}

// Finds out whether the download itself is to blame, with the checksums that come with the repack.
async function checkFailedInstall(jobRef, setupPath, result, error, notify) {
    if (error) {
        result.installError = error.message;
        result.unpackFailed = error.unpackFailed === true;
        if (/prompt was declined/i.test(error.message)) return;
    }
    notify('The install failed. Checking the downloaded files…');
    try {
        result.installCheck = await downloadWork.run(jobRef, { type: 'repack-check', state: 'post_processing' },
            work => runDownloadPreparation('verify-repack', path.dirname(setupPath), work));
    } catch (checkError) {
        if (/cancelled/i.test(checkError.message)) throw checkError;
        console.error('The repack files could not be checked:', checkError.message);
    }
}

async function retainDownloadJobError(jobRef) {
    const job = jobRef && jobRef.job ? jobRef.job : jobRef;
    if (job && !job.cancelled) await downloadJobDirectories.setState(jobRef, 'error');
}

// --- Host scrapers (plain HTTP, ported from Black-Pearl). Turn a host page into a direct
// download link without a browser, so no ads. Return [{ url, kind, headers?, name? }] or null.

// Generic HTTP request with optional body and redirect control. Returns
// { status, headers, body }. follow:false lets callers read 3xx Location headers.
function dlRequest(method, url, { headers, body, follow = true, timeoutMs = 25000, headersOnly = false, metadataOnly = false, maxBodyBytes, responseType, signal } = {}, _depth = 0) {
    return new Promise((resolve, reject) => {
        if (_depth > 6) return reject(new Error('Too many redirects'));
        let u; try { u = new URL(url); } catch (e) { return reject(e); }
        if (responseType === 'buffer' && (!/^https?:$/.test(u.protocol) || u.username || u.password)) {
            return reject(new Error('Invalid torrent metadata URL'));
        }
        const client = u.protocol === 'https:' ? https : http;
        const requestTimeoutMs = Math.max(1000, Math.min(180000, Number(timeoutMs) || 25000));
        // setTimeout alone applies after connection; the request option also
        // overrides the agent's shorter timeout during DNS/TCP setup.
        const opts = { method, signal, timeout: requestTimeoutMs, headers: Object.assign({ 'User-Agent': DL_UA, 'Accept': '*/*' }, headers || {}) };
        const req = client.request(u, opts, (res) => {
            if (follow && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                let loc = res.headers.location; try { loc = new URL(loc, url).href; } catch (e) {}
                // Torrent metadata can redirect to storage on another host. Do not
                // carry browser credentials across that origin boundary.
                let nextHeaders = headers;
                if (responseType === 'buffer') {
                    let nextUrl;
                    try { nextUrl = new URL(loc); } catch (_) { res.resume(); return reject(new Error('Invalid torrent metadata redirect')); }
                    if (nextUrl.origin !== u.origin) {
                        nextHeaders = Object.fromEntries(Object.entries(headers || {}).filter(([name]) => !/^(cookie|authorization|proxy-authorization)$/i.test(name)));
                    }
                }
                res.resume(); return resolve(dlRequest(method, loc, { headers: nextHeaders, body, follow, timeoutMs, headersOnly, metadataOnly, maxBodyBytes, responseType, signal }, _depth + 1));
            }
            const contentType = String(res.headers['content-type'] || '');
            if (headersOnly || metadataOnly && (!/^(?:text\/|application\/(?:json|[^;]+\+json|xhtml\+xml|javascript))/i.test(contentType)
                || /\battachment\b/i.test(String(res.headers['content-disposition'] || '')))) {
                const result = { status: res.statusCode, headers: res.headers, body: '' };
                res.on('error', () => {});
                res.destroy();
                return resolve(result);
            }
            const bodyLimit = Number.isSafeInteger(maxBodyBytes) && maxBodyBytes > 0
                ? maxBodyBytes : metadataOnly ? 512 * 1024 : Infinity;
            let receivedBytes = 0;
            const binary = responseType === 'buffer';
            let data = binary ? [] : '';
            if (!binary) res.setEncoding('utf8');
            res.on('error', reject);
            res.on('data', c => {
                receivedBytes += Buffer.byteLength(c, 'utf8');
                if (receivedBytes > bodyLimit) {
                    res.destroy();
                    reject(new Error('Metadata response exceeded the size limit'));
                    return;
                }
                if (binary) data.push(Buffer.from(c));
                else data += c;
            });
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: binary ? Buffer.concat(data) : data }));
        });
        req.on('error', reject);
        req.setTimeout(requestTimeoutMs, () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
        if (body) req.write(body);
        req.end();
    });
}

async function dlElectronRequest(method, url, { headers, body, follow = false, timeoutMs = 25000, signal } = {}) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal) {
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
    }
    const timeout = setTimeout(() => controller.abort(), Math.max(1000, Math.min(30000, Number(timeoutMs) || 25000)));
    try {
        const requestHeaders = Object.assign({ 'User-Agent': DL_UA, 'Accept': '*/*' }, headers || {});
        delete requestHeaders['Content-Length'];
        delete requestHeaders['content-length'];
        const response = await net.fetch(url, {
            method,
            headers: requestHeaders,
            body: body || undefined,
            redirect: follow ? 'follow' : 'manual',
            signal: controller.signal
        });
        const outputHeaders = {};
        for (const [name, value] of response.headers.entries()) outputHeaders[name.toLowerCase()] = value;
        if (typeof response.headers.getSetCookie === 'function') outputHeaders['set-cookie'] = response.headers.getSetCookie();
        return { status: response.status, headers: outputHeaders, body: await response.text() };
    } finally {
        clearTimeout(timeout);
        if (signal) signal.removeEventListener('abort', abort);
    }
}
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const GOFILE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36 Edg/147.0.0.0';

// GoFile: the host rotates its website-token generator. The resolver discovers
// the current same-origin script, caches one guest account, and walks folders.
async function scrapeGofile(rawUrl, options = {}) {
    return resolveGofileUrl(rawUrl, {
        request: dlElectronRequest,
        refreshAccount: options.refreshAccount === true,
        signal: options.signal,
        userAgent: GOFILE_UA
    });
}

async function prepareGofileDownload(file, options = {}) {
    const dependencies = { request: dlRequest, signal: options.signal };
    try {
        return await validateGofileTransfer(file, dependencies);
    } catch (error) {
        if (!error || error.name === 'AbortError' || !error.gofileRefreshEligible) throw error;
    }
    if (typeof options.onProgress === 'function') options.onProgress('Refreshing GoFile’s download link…');
    try {
        const contentId = String(file.gofileContentId || '');
        const source = /^[A-Za-z0-9_-]{4,128}$/.test(contentId)
            ? 'https://gofile.io/contents/' + encodeURIComponent(contentId) : file.url;
        const refreshed = await scrapeGofile(source, { refreshAccount: true, signal: options.signal });
        const replacement = (refreshed || []).find(candidate => contentId
            ? candidate.gofileContentId === contentId : candidate.url === file.url);
        if (!replacement) throw new Error('GoFile did not return the same file after refreshing.');
        return await validateGofileTransfer({ ...file, ...replacement }, dependencies);
    } catch (error) {
        if (error && (error.name === 'AbortError' || error.gofileTransferInvalid)) throw error;
        throw Object.assign(new Error('GoFile could not refresh the file download. Retry or choose another mirror.'), {
            gofileTransferInvalid: true
        });
    }
}

function mergeDownloadCookies(current, setCookie) {
    const rows = Array.isArray(setCookie) ? setCookie : (setCookie ? [setCookie] : []);
    const cookies = new Map(String(current || '').split(/;\s*/).filter(Boolean).map(value => {
        const split = value.indexOf('=');
        return split > 0 ? [value.slice(0, split), value.slice(split + 1)] : ['', ''];
    }).filter(row => row[0]));
    for (const row of rows) {
        const pair = String(row || '').split(';')[0];
        const split = pair.indexOf('=');
        if (split > 0) cookies.set(pair.slice(0, split), pair.slice(split + 1));
    }
    return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
}

async function scrapeSteamRipGofileContainer(rawUrl, referer, onGofileShare, options = {}) {
    const containerUrl = normalizeFileCryptContainerUrl(rawUrl);
    if (!containerUrl || !/^https:\/\/steamrip\.com\//i.test(String(referer || ''))) return null;
    const resolveGofileShare = typeof onGofileShare === 'function' ? onGofileShare : scrapeGofile;
    const executablePath = findSystemChromiumExecutable();
    if (!executablePath) throw fileCryptResolutionError('browser-unavailable');
    const isGofileShare = value => !!(gofileShareDetails(value) || {}).contentId;
    const reportProgress = label => {
        try { if (typeof options.onProgress === 'function') options.onProgress(label); } catch (_) {}
    };
    let parentBounds = null;
    try { if (mainWindow && !mainWindow.isDestroyed()) parentBounds = mainWindow.getBounds(); } catch (_) {}
    let sawLinks = false;
    let browserResult;
    reportProgress('Waiting for the FileCrypt verification window…');
    try {
        browserResult = await managedVerificationCoordinator.run(`filecrypt:${containerUrl}`, async signal => {
            const visited = new Set();
            reportProgress('Complete the FileCrypt check in the verification window to continue…');
            return resolveWithSystemChromium(containerUrl, FILECRYPT_CHALLENGE_EXPRESSION, {
                executablePath,
                timeoutMs: 6 * 60 * 1000,
                tempRoot: path.join(app.getPath('temp'), 'sail-filecrypt-resolver'),
                visible: true,
                appMode: true,
                parentBounds,
                navigationReferrer: referer,
                blockedHosts: adBlockEnabled ? AD_BLOCK_HOSTS : [],
                allowedResourceHosts: [...HUMAN_VERIFICATION_RESOURCE_HOSTS, 'filecrypt.cc', 'www.filecrypt.cc'],
                captureDownloads: true,
                interceptTransferRequests: true,
                isAllowedUrl: parsed => fileCryptPageAllowed(parsed.href, containerUrl) || isGofileShare(parsed.href),
                captureRequestUrl: isGofileShare,
                acceptDownloadUrl: isGofileShare,
                // Keep FileCrypt's own verification and redirects in this session,
                // including HttpOnly cookies. Capture only the revealed GoFile share.
                handleValue: value => {
                    if (!fileCryptPageAllowed(value.location, containerUrl)) return null;
                    const health = classifyFileCryptResponse({
                        status: 200,
                        headers: { 'content-type': 'text/html' },
                        body: String(value.statusText || '')
                    });
                    if (health.status === HEALTH_STATES.DOWN) return { value: { linkHealth: health.status, reason: health.reason } };
                    if (value.stage !== 'container') return null;
                    const links = Array.isArray(value.links) ? value.links.slice(0, 256) : [];
                    const share = links.find(link => isGofileShare(link && link.href));
                    if (share) return { value: { url: share.href } };
                    const pageContainer = new URL(containerUrl);
                    pageContainer.hostname = new URL(value.location).hostname;
                    const candidates = fileCryptLinkCandidates(links, pageContainer.href);
                    if (candidates.length) sawLinks = true;
                    const next = candidates.find(url => !visited.has(url) && url !== value.location);
                    if (!next || visited.size >= 16) return null;
                    visited.add(next);
                    reportProgress('FileCrypt verification finished — opening the GoFile link…');
                    return { expression: fileCryptNavigationExpression(value.location, next, containerUrl) };
                },
                acceptResult: () => false,
                signal
            });
        }, { signal: options.signal });
    } catch (error) {
        if (error && error.name === 'AbortError') throw error;
        throw fileCryptResolutionError('browser-failed');
    }
    if (browserResult && browserResult.linkHealth === HEALTH_STATES.DOWN) {
        throw buildLinkDownError(containerUrl, browserResult.reason);
    }
    if (!browserResult || !isGofileShare(browserResult.url)) {
        throw fileCryptResolutionError(sawLinks ? 'link-missing' : 'verification-incomplete');
    }
    reportProgress('GoFile link found — preparing the download…');
    try {
        const files = await resolveGofileShare(browserResult.url);
        if (!files || !files.length) throw fileCryptResolutionError('gofile-empty');
        return files;
    } catch (error) {
        if (error && (error.name === 'AbortError' || error.debridResolutionFatal || error.providerRateLimited
            || error.fileCryptStage || error.linkHealth === HEALTH_STATES.DOWN)) throw error;
        if (/^error-(?:notFound|contentNotFound|deleted)$/i.test(String(error && error.gofileStatus || ''))) {
            throw buildLinkDownError(browserResult.url, error.gofileStatus);
        }
        throw fileCryptResolutionError('gofile-failed');
    }
}
async function scrapePixeldrain(rawUrl, referer) {
    return resolvePixeldrainUrl(rawUrl, {
        request: dlElectronRequest,
        userAgent: CHROME_UA,
        referer,
        proxyUrls: pixeldrainProxies
    });
}
async function scrapeDatanodes(rawUrl, referer) {
    return resolveDataNodesUrl(rawUrl, {
        request: dlRequest,
        userAgent: CHROME_UA,
        referer,
        acceptDirectUrl: url => !isAdHost(url)
    });
}
const BUZZHEAVIER_BROWSER_RESOLVE_JS = `(async function () {
    var text = String(document.body && document.body.innerText || '').replace(/\\s+/g, ' ');
    if (/whatever lived here has returned to the void/i.test(text)
        || /every file is given time.{0,160}this one(?:'s| has) ran out/i.test(text)) {
        return { linkHealth: 'down', healthReason: 'buzzheavier-page-reports-down' };
    }
    var controls = [].slice.call(document.querySelectorAll('[hx-get]'));
    var control = controls.find(function (node) { return /\\/download\\?t=/i.test(node.getAttribute('hx-get') || ''); });
    if (!control) return null;
    var endpoint = new URL(control.getAttribute('hx-get'), location.href);
    endpoint.searchParams.delete('alt');
    if (window.__sailBuzzHeavierEndpoint === endpoint.href) return null;
    window.__sailBuzzHeavierEndpoint = endpoint.href;
    try {
        var response = await fetch(endpoint.href, {
            method: 'GET',
            credentials: 'include',
            redirect: 'manual',
            headers: { 'HX-Current-URL': location.href, 'HX-Request': 'true' }
        });
        return {
            url: response.headers.get('HX-Redirect') || response.headers.get('Location') || '',
            pageUrl: location.origin + location.pathname.replace(/\\/$/, ''),
            userAgent: navigator.userAgent
        };
    } catch (error) { return null; }
})();`;

const BUZZHEAVIER_BROWSER_HEALTH_JS = `(function () {
    var text = String(document.body && document.body.innerText || '').replace(/\\s+/g, ' ');
    if (/whatever lived here has returned to the void/i.test(text)
        || /every file is given time.{0,160}this one(?:'s| has) ran out/i.test(text)) {
        return { status: 'down', reason: 'buzzheavier-page-reports-down' };
    }
    var control = [].slice.call(document.querySelectorAll('[hx-get]')).find(function (node) {
        return /\\/download\\?t=/i.test(node.getAttribute('hx-get') || '');
    });
    var size = text.match(/\\bDownload\\s+File\\s+([0-9][0-9,.]*\\s*(?:[KMGT]?i?B))\\b/i);
    return control ? { status: 'available', reason: 'buzzheavier-token-available', sizeLabel: size ? size[1] : '' } : null;
})();`;

async function checkBuzzheavierWithSystemBrowser(rawUrl, timeoutMs = 8000, sourceReferer = '') {
    const executablePath = findSystemChromiumExecutable();
    if (!executablePath) return null;
    try {
        return await resolveWithSystemChromium(rawUrl, BUZZHEAVIER_BROWSER_HEALTH_JS, {
            executablePath,
            tempRoot: path.join(app.getPath('temp'), 'SailLauncherHostHealth'),
            timeoutMs,
            navigationReferrer: sourceReferer,
            isAllowedUrl: parsed => BUZZHEAVIER_HOST_RE.test(parsed.hostname),
            acceptResult: value => value && [HEALTH_STATES.AVAILABLE, HEALTH_STATES.DOWN].includes(value.status)
        });
    } catch (_) {
        return null;
    }
}

const DATANODES_BROWSER_HEALTH_JS = `(function () {
    var text = String(document.body && document.body.innerText || '').replace(/\\s+/g, ' ');
    if (/\\bfile not found\\b/i.test(text)
        && /the file you were looking for could not be found|the file expired|the file was deleted/i.test(text)) {
        return { status: 'down', reason: 'datanodes-page-reports-down' };
    }
    var active = document.querySelector('download-countdown,#downloadForm,form[action*="/download"]');
    var metadata = document.querySelector('meta[property="og:title"]');
    var title = metadata && typeof metadata.getAttribute === 'function' ? metadata.getAttribute('content') || '' : '';
    var size = title.match(/\\(\\s*([0-9][0-9,]*(?:\\.[0-9]+)?\\s*(?:[KMGT]?i?B))\\s*\\)\\s*$/i);
    return active ? { status: 'available', reason: 'datanodes-download-page-active', sizeLabel: size ? size[1] : '' } : null;
})();`;

async function checkDatanodesWithSystemBrowser(rawUrl, timeoutMs = 8000, sourceReferer = '') {
    const executablePath = findSystemChromiumExecutable();
    if (!executablePath) return null;
    try {
        return await resolveWithSystemChromium(rawUrl, DATANODES_BROWSER_HEALTH_JS, {
            executablePath,
            tempRoot: path.join(app.getPath('temp'), 'SailLauncherHostHealth'),
            timeoutMs,
            navigationReferrer: sourceReferer,
            isAllowedUrl: parsed => DATANODES_HOST_RE.test(parsed.hostname),
            acceptResult: value => value && [HEALTH_STATES.AVAILABLE, HEALTH_STATES.DOWN].includes(value.status)
        });
    } catch (_) {
        return null;
    }
}

async function resolveBuzzheavierWithSystemBrowser(rawUrl, timeoutMs = 20000, sourceReferer = '') {
    const executablePath = findSystemChromiumExecutable();
    if (!executablePath) return null;
    try {
        const result = await resolveWithSystemChromium(rawUrl, BUZZHEAVIER_BROWSER_RESOLVE_JS, {
            executablePath,
            tempRoot: path.join(app.getPath('temp'), 'SailLauncherHostBrowser'),
            timeoutMs,
            navigationReferrer: sourceReferer,
            isAllowedUrl: parsed => BUZZHEAVIER_HOST_RE.test(parsed.hostname),
            acceptResult: value => value && (value.linkHealth === HEALTH_STATES.DOWN
                || typeof value.url === 'string' && /^https:\/\//i.test(value.url))
        });
        if (result && result.linkHealth === HEALTH_STATES.DOWN) {
            return { linkHealth: HEALTH_STATES.DOWN, healthReason: result.healthReason || 'buzzheavier-page-reports-down' };
        }
        if (!result || !result.url) return null;
        let pageUrl = rawUrl;
        try {
            const parsedPage = new URL(result.pageUrl || rawUrl);
            if (parsedPage.protocol === 'https:' && !parsedPage.username && !parsedPage.password
                && BUZZHEAVIER_HOST_RE.test(parsedPage.hostname)) pageUrl = parsedPage.href;
        } catch (_) {}
        const browserUserAgent = String(result.userAgent || CHROME_UA)
            .replace(/[\r\n]/g, '')
            .slice(0, 512);
        return {
            url: result.url,
            pageUrl,
            headers: ['Referer: ' + pageUrl, 'User-Agent: ' + browserUserAgent]
        };
    } catch (error) {
        if (process.argv.includes('--sail-host-transfer-probe')) {
            console.error('BUZZ_SYSTEM_BROWSER_PROBE=' + JSON.stringify({ message: error.message }));
        }
        return null;
    }
}

function resolveBuzzheavierWithElectronBrowser(rawUrl, timeoutMs = 15000, sourceReferer = '') {
    return new Promise((resolve) => {
        let done = false, win = null, poller = null, sess = null, downloadHandler = null, browserUserAgent = CHROME_UA;
        const finish = (value) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (poller) clearInterval(poller);
            try { if (sess && downloadHandler) sess.removeListener('will-download', downloadHandler); } catch (_) {}
            try { if (win && win.webContents) managedResolverWebContents.delete(win.webContents.id); } catch (_) {}
            try { if (win && !win.isDestroyed()) win.destroy(); } catch (_) {}
            resolve(value || null);
        };
        const timer = setTimeout(async () => {
            if (process.argv.includes('--sail-host-transfer-probe') && win && !win.isDestroyed()) {
                try {
                    const diagnostic = await win.webContents.executeJavaScript(`({
                        url: location.href,
                        title: document.title,
                        text: String(document.body && document.body.innerText || '').slice(0, 800),
                        userAgent: navigator.userAgent,
                        webdriver: navigator.webdriver,
                        hasDownloadControl: !!document.querySelector('[hx-get*="/download"]')
                    })`, true);
                    const cookies = await win.webContents.session.cookies.get({ url: rawUrl });
                    diagnostic.cookieNames = cookies.map(cookie => cookie.name);
                    console.error('BUZZ_TRANSFER_PROBE_DIAGNOSTIC=' + JSON.stringify(diagnostic));
                } catch (_) {}
            }
            finish(null);
        }, timeoutMs);
        try {
            win = new BrowserWindow({
                show: false,
                width: 1100,
                height: 760,
                webPreferences: {
                    nodeIntegration: false,
                    contextIsolation: true,
                    sandbox: true,
                    webSecurity: true,
                    backgroundThrottling: false
                }
            });
        } catch (_) { return finish(null); }
        managedResolverWebContents.add(win.webContents.id);

        sess = win.webContents.session;
        applyAdBlock(sess);
        // Cloudflare validates browser client hints against the browser's real Chromium
        // version. A hard-coded Chrome UA can disagree with Electron's hints and keep the
        // managed check in a loop, so retain the runtime UA and remove only Electron's tag.
        browserUserAgent = win.webContents.getUserAgent()
            .replace(/\s(?:Electron|SailLauncher)\/[\d.]+/gi, '')
            .trim();
        win.webContents.setUserAgent(browserUserAgent);
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        const keepOnProvider = (event, target) => {
            try {
                if (!BUZZHEAVIER_HOST_RE.test(new URL(target).hostname)) event.preventDefault();
            } catch (_) { event.preventDefault(); }
        };
        win.webContents.on('will-navigate', keepOnProvider);
        win.webContents.on('will-redirect', keepOnProvider);

        const browserHeaders = async pageUrl => {
            const headers = [`Referer: ${pageUrl}`, `User-Agent: ${browserUserAgent}`];
            try {
                const cookies = await sess.cookies.get({ url: pageUrl });
                const cookieHeader = cookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; ');
                if (cookieHeader) headers.push(`Cookie: ${cookieHeader}`);
            } catch (_) {}
            return headers;
        };
        downloadHandler = (event, item, downloadWebContents) => {
            if (downloadWebContents !== win.webContents) return;
            const fileUrl = item.getURL();
            let name = '';
            try { name = item.getFilename() || ''; } catch (_) {}
            try { item.cancel(); } catch (_) {}
            browserHeaders(rawUrl).then(headers => finish({
                url: fileUrl,
                name,
                pageUrl: rawUrl,
                headers,
                capturedDownload: true
            })).catch(() => finish(null));
        };
        sess.on('will-download', downloadHandler);

        const inspect = () => {
            if (done || !win || win.isDestroyed() || win.webContents.isLoadingMainFrame()) return;
            win.webContents.executeJavaScript(BUZZHEAVIER_BROWSER_RESOLVE_JS, true)
                .then(async result => {
                    if (result && result.linkHealth === HEALTH_STATES.DOWN) {
                        finish({ linkHealth: HEALTH_STATES.DOWN, healthReason: result.healthReason || 'buzzheavier-page-reports-down' });
                        return;
                    }
                    if (result && result.url) {
                        result.headers = await browserHeaders(result.pageUrl || rawUrl);
                        finish(result);
                    }
                })
                .catch(() => {});
        };
        win.webContents.on('did-finish-load', inspect);
        poller = setInterval(inspect, 1200);
        const loadOptions = sourceReferer ? { httpReferrer: sourceReferer } : undefined;
        win.loadURL(rawUrl, loadOptions).catch(() => finish(null));
    });
}

async function resolveBuzzheavierWithBrowser(rawUrl, timeoutMs = 35000, sourceReferer = '') {
    const systemResult = await resolveBuzzheavierWithSystemBrowser(rawUrl, Math.min(timeoutMs, 20000), sourceReferer);
    if (systemResult) return systemResult;
    return resolveBuzzheavierWithElectronBrowser(rawUrl, Math.min(timeoutMs, 15000), sourceReferer);
}

const BUZZHEAVIER_TRANSFER_HOST_RE = /(^|\.)(?:buzzheavier\.com|bzzhr\.(?:to|co)|fuckingfast\.net)$/i;
const BUZZHEAVIER_FALLBACK_DNS = Object.freeze(['1.1.1.1', '8.8.8.8']);

function usableSystemDnsAddress(value) {
    const address = String(value || '').toLowerCase();
    if (!nodeNet.isIP(address) || address === '0.0.0.0' || address === '::' || address === '::1') return false;
    return !address.startsWith('127.');
}

async function managedTransferNeedsDnsFallback(rawUrl) {
    let host;
    try { host = new URL(rawUrl).hostname; } catch (_) { return false; }
    if (!BUZZHEAVIER_TRANSFER_HOST_RE.test(host) && !FUCKINGFAST_HOST_RE.test(host)) return false;
    try {
        const addresses = await dnsPromises.lookup(host, { all: true, verbatim: true });
        return !addresses.some(entry => usableSystemDnsAddress(entry && entry.address));
    } catch (_) { return true; }
}

async function scrapeBuzzheavier(rawUrl, referer) {
    const resolved = await resolveBuzzHeavierUrl(rawUrl, {
        request: dlRequest,
        userAgent: CHROME_UA,
        referer,
        acceptDirectUrl: url => !isAdHost(url),
        // Give ordinary BuzzHeavier pages one short invisible pass first. Pages
        // that really need a human challenge still fall through to the visible,
        // provider-scoped verification handoff below.
        browserResolve: (pageUrl, sourceReferer) => resolveBuzzheavierWithSystemBrowser(
            pageUrl,
            8000,
            sourceReferer
        )
    });
    if (!resolved || !resolved.length) return resolved;
    return Promise.all(resolved.map(async file => {
        if (!await managedTransferNeedsDnsFallback(file.url)) return file;
        return Object.assign({}, file, { dnsServers: BUZZHEAVIER_FALLBACK_DNS.slice() });
    }));
}

async function scrapeFileditch(rawUrl) {
    return resolveFileDitchUrl(rawUrl, {
        request: dlRequest,
        userAgent: CHROME_UA,
        acceptDirectUrl: url => !isAdHost(url)
    });
}
async function scrapeFuckingfast(rawUrl) {
    const u = new URL(rawUrl);
    if (!FUCKINGFAST_HOST_RE.test(u.hostname)) return null;
    const parts = u.pathname.split('/').filter(Boolean);
    const id = parts[0] && parts[0].toLowerCase() === 'f' ? parts[1] : parts[0];
    if (!/^[A-Za-z0-9_-]{4,128}$/.test(id || '')) return null;
    const pageUrl = u.origin + u.pathname.replace(/\/$/, '');
    const goUrl = `${u.origin}/f/${encodeURIComponent(id)}/go`;
    try {
        const page = await dlElectronRequest('GET', pageUrl, {
            headers: { 'User-Agent': CHROME_UA, Referer: u.origin + '/' },
            follow: false,
            timeoutMs: 10000
        });
        if (!page || page.status < 200 || page.status >= 400) return null;
        const cookie = mergeDownloadCookies('', page.headers && page.headers['set-cookie']);
        const headers = {
            'User-Agent': CHROME_UA,
            Accept: '*/*',
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'HX-Current-URL': pageUrl,
            'HX-Request': 'true',
            Origin: u.origin,
            Referer: pageUrl
        };
        if (cookie) headers.Cookie = cookie;
        const response = await dlElectronRequest('POST', goUrl, {
            headers,
            body: '',
            follow: false,
            timeoutMs: 10000
        });
        const captured = extractFuckingFastBrowserDownload({
            status: response && response.status,
            headers: response && response.headers,
            body: response && response.body,
            url: goUrl
        }, rawUrl);
        if (captured) return [{
            url: captured.url,
            kind: 'http',
            maxConn: 1,
            disableIpv6: true,
            ...(await managedTransferNeedsDnsFallback(captured.url)
                ? { dnsServers: BUZZHEAVIER_FALLBACK_DNS.slice() }
                : {}),
            name: captured.name || ''
        }];
    } catch (_) {}
    return null;
}
async function scrapeMediafire(rawUrl) {
    const res = await dlRequest('GET', rawUrl, { headers: { 'User-Agent': CHROME_UA } });
    let m = res.body.match(/href="([^"]+mediafire\.com\/(?:file|view|download)\/[^"]+\?dkey=[^"]+)"/);
    if (m) return [{ url: m[1].startsWith('//') ? 'https:' + m[1] : m[1], kind: 'http' }];
    m = res.body.match(/href="(https?:\/\/download\d+\.mediafire\.com\/[^"]+)"/);
    if (m) return [{ url: m[1], kind: 'http' }];
    return null;
}
// FileKeeper: XFileSharing-style, but the download2 POST redirects to a CDN link with no
// extension, so scrapeXFS rejects it. File code = first path part, name = last.
async function scrapeFilekeeper(rawUrl) {
    return resolveFileKeeperUrl(rawUrl, {
        request: dlRequest,
        userAgent: CHROME_UA
    });
}

async function scrapeAkiraBox(rawUrl) {
    return resolveAkiraBoxUrl(rawUrl, {
        request: dlRequest,
        userAgent: CHROME_UA
    });
}

async function scrape1337x(rawUrl) {
    return resolve1337xUrl(rawUrl, {
        request: dlRequest,
        userAgent: CHROME_UA
    });
}
const X1337_SYSTEM_BROWSER_RESOLVE_JS = [
    '(function(){',
    "if(document.readyState!=='complete'||/just a moment/i.test(document.title||''))return null;",
    "var links=[].slice.call(document.querySelectorAll('a[href]'));",
    "var magnet=links.find(function(link){return /^magnet:\\?xt=urn:btih:[A-Za-z0-9]{32,64}(?:&|$)/i.test(link.href||'');});",
    "if(magnet)return {url:magnet.href,name:(document.title||'Torrent download').slice(0,240),pageUrl:location.href,userAgent:navigator.userAgent};",
    "var torrent=links.find(function(link){try{var parsed=new URL(link.href,location.href);return parsed.protocol==='https:'&&/(^|\\.)1337x\\.(?:to|st|gd|is|tw|ws)$/i.test(parsed.hostname)&&/\\.torrent$/i.test(parsed.pathname);}catch(e){return false;}});",
    "return torrent?{url:torrent.href,name:(document.title||'Torrent download').slice(0,240),pageUrl:location.href,userAgent:navigator.userAgent}:null;",
    '})()'
].join('');

async function resolve1337xWithSystemBrowser(rawUrl, timeoutMs = 20000, sourceReferer = '', signal = null) {
    const executablePath = findSystemChromiumExecutable();
    if (!executablePath) return null;
    try {
        const result = await resolveWithSystemChromium(rawUrl, X1337_SYSTEM_BROWSER_RESOLVE_JS, {
            executablePath,
            tempRoot: path.join(app.getPath('temp'), 'SailLauncherHostBrowser'),
            timeoutMs,
            navigationReferrer: sourceReferer,
            isAllowedUrl: parsed => X1337_HOST_RE.test(parsed.hostname),
            acceptResult: value => value && managedHostUrlAllowed('1337x', value.url, rawUrl),
            signal
        });
        if (!result || !managedHostUrlAllowed('1337x', result.url, rawUrl)) return null;
        if (/^magnet:/i.test(result.url)) {
            return [{ url: result.url, name: result.name || 'Torrent download', kind: 'magnet', maxConn: 1 }];
        }
        const pageUrl = managedHostPageAllowed('1337x', new URL(result.pageUrl || rawUrl), rawUrl)
            ? result.pageUrl || rawUrl
            : rawUrl;
        const browserUserAgent = String(result.userAgent || CHROME_UA).replace(/[\r\n]/g, '').slice(0, 512);
        return [{
            url: result.url,
            name: result.name || 'Torrent download',
            kind: 'http',
            maxConn: 1,
            headers: ['Referer: ' + pageUrl, 'User-Agent: ' + browserUserAgent]
        }];
    } catch (_) {
        return null;
    }
}
// MegaDB requires both the approved source referrer and its short on-page timer.
// Keep that handshake in the testable host resolver rather than downloading the
// referrer-error HTML page as though it were a game archive.
async function scrapeXFS(rawUrl, referer) {
    return resolveMegaDbUrl(rawUrl, {
        request: dlRequest,
        userAgent: CHROME_UA,
        referer
    });
}

// rutor.info - Russian torrent tracker. Fetch the torrent page, pull the magnet link
// (preferred, works without downloading a .torrent file), or fall back to the direct
// torrent download URL. Direct /download/{id} links are returned as-is.
async function scrapeRutor(rawUrl) {
    if (/(?:d\.)?rutor\.info\/download\/\d+/i.test(rawUrl)) return [{ url: rawUrl, kind: 'http' }];
    const res = await dlRequest('GET', rawUrl, { headers: { 'User-Agent': CHROME_UA } });
    if (!res || !res.body) return null;
    const magnet = res.body.match(/href="(magnet:\?[^"]+)"/i);
    if (magnet) return [{ url: magnet[1].replace(/&amp;/gi, '&'), kind: 'magnet' }];
    const dl = res.body.match(/href="((?:https?:\/\/d\.rutor\.info)?\/download\/\d+[^"]*)"/i);
    if (dl) {
        const u = dl[1].startsWith('http') ? dl[1] : 'http://d.rutor.info' + dl[1];
        return [{ url: u, kind: 'http' }];
    }
    return null;
}

// Rootz exposes file metadata behind a short-lived page token. Keep that handshake in
// the strict resolver so deleted files are reported before any browser is opened.
async function scrapeRootz(rawUrl) {
    return resolveRootzUrl(rawUrl, {
        request: dlRequest,
        userAgent: CHROME_UA
    });
}

// VikingFile redirects its public domain to vik1ngfile.site. The strict resolver only
// follows those two provider domains and never treats Telegram/support links as files.
async function scrapeVikingfile(rawUrl) {
    return resolveVikingFileUrl(rawUrl, {
        request: dlRequest,
        userAgent: CHROME_UA
    });
}

// Turn a link into files aria2 can download. Returns [{ url, kind, headers?, name? }] or null.
// Scrapers first, browser last. Hosts with their own scraper don't fall through to the
// direct-archive check or the browser when they fail (that grabs the HTML page or hangs on captchas).
const DL_KNOWN_HOST = /gofile|pixeldrain\.(com|net|in|nl|biz|tech|dev)|datanodes|fuckingfast\.(co|com|net)|mediafire|megadb|filekeeper|fileditch(?:files)?|buzzheavier|bzzhr|akirabox\.(com|to)|multiup\.(?:io|org)|1337x\.|rootz\.so|vikingfile\.com|vik1ngfile\.site/i;
const DL_MANAGED_RETRY_HOST = /datanodes|fuckingfast\.(?:co|com|net)|filekeeper|fileditch(?:files)?|buzzheavier|bzzhr|akirabox\.(?:com|to)|multiup\.(?:io|org)|1337x\.|rootz\.so|vikingfile\.com|vik1ngfile\.site/i;

// Per-source Referer to spoof when a host applies hotlink protection.
const SOURCE_REFERER = {
    steamgg: 'https://steamgg.net/',
    fitgirl: 'https://fitgirl-repacks.site/',
    steamrip: 'https://steamrip.com/'
};

const downloadLinkHealthChecker = createDownloadLinkHealthChecker({
    request: (method, url, options = {}) => dlRequest(method, url, {
        ...options, metadataOnly: true, maxBodyBytes: options.maxBodyBytes || 512 * 1024
    }),
    metadataOnly: true,
    ttlMs: 60 * 1000,
    buzzHeavierBrowserCheck: (url, options = {}) => checkBuzzheavierWithSystemBrowser(
        url,
        8000,
        options.referer || ''
    ),
    dataNodesBrowserCheck: (url, options = {}) => checkDatanodesWithSystemBrowser(
        url,
        8000,
        options.referer || ''
    )
});

// Node looks up only four names at a time, so a few dead trackers would hold up the working ones.
function lookupTracker(host, _options, done) {
    net.resolveHost(host, { queryType: 'A' }).then(
        result => done(null, result.endpoints[0] && result.endpoints[0].address), error => done(error));
}

async function inspectDownloadLinkHealth(rawUrl, sourceId) {
    if (/^magnet:/i.test(rawUrl)) return checkTorrentHealth(rawUrl, { lookup: lookupTracker });
    const normalizedSource = String(sourceId || '').toLowerCase();
    if (!isHealthTargetAllowed(rawUrl, normalizedSource)) {
        return { status: HEALTH_STATES.UNKNOWN, reason: 'unsupported-health-target', httpStatus: 0 };
    }
    const referer = SOURCE_REFERER[normalizedSource] || '';
    const value = await downloadLinkHealthChecker(rawUrl, {
        sourceId: normalizedSource,
        referer,
        headers: {
            'User-Agent': CHROME_UA,
            ...(referer ? { Referer: referer } : {})
        }
    });
    return {
        status: Object.values(HEALTH_STATES).includes(value && value.status) ? value.status : HEALTH_STATES.UNKNOWN,
        reason: String(value && value.reason || 'unknown').slice(0, 160),
        httpStatus: Number.isInteger(value && value.httpStatus) ? value.httpStatus : 0,
        sizeBytes: value && value.status !== HEALTH_STATES.DOWN && Number.isSafeInteger(value.sizeBytes) && value.sizeBytes > 0
            ? value.sizeBytes : null,
        sizeLabel: value && value.status !== HEALTH_STATES.DOWN && DownloadSizeLogic.parseSize(value.sizeLabel)
            ? DownloadSizeLogic.parseSize(value.sizeLabel).label.slice(0, 64) : ''
    };
}

ipcMain.handle('get-download-link-health', async (_event, payload) => {
    const input = exactGateAPayload(payload, ['url', 'sourceId'], 'Download link health');
    const url = typeof input.url === 'string' && input.url.length <= 8192 ? input.url : '';
    const sourceId = typeof input.sourceId === 'string' && input.sourceId.length <= 32 ? input.sourceId : '';
    return inspectDownloadLinkHealth(url, sourceId);
});

// PixelDrain Worker proxies + debrid services (config comes from the renderer).
// The old public Worker pool is dead (PixelDrain blocks it as hotlinking), so only
// user-added Workers are used and the old defaults never come back from old settings.
const RETIRED_PIXELDRAIN_PROXIES = new Set([
    'https://saillauncher.alissatorz.workers.dev',
    'https://saillauncher2.alissatorz.workers.dev',
    'https://saillauncher3.alissatorz.workers.dev',
    'https://saillauncher4.alissatorz.workers.dev',
]);
let pixeldrainProxies = []; // optional custom Worker base URLs, e.g. https://xyz.workers.dev
ipcMain.on('set-pixeldrain-proxies', (e, list) => {
    const cleaned = Array.isArray(list)
        ? [...new Set(list.map(value => {
            const safe = credentialFreeHttpsUrl(value);
            if (!safe) return '';
            const parsed = new URL(safe);
            if (parsed.search) return '';
            const normalized = parsed.href.replace(/\/$/, '');
            return RETIRED_PIXELDRAIN_PROXIES.has(normalized) ? '' : normalized;
        }).filter(Boolean))]
        : [];
    pixeldrainProxies = cleaned;
});

// Debrid services. Each: validate(key) -> {ok, user?} ; unrestrict(key, link) -> {url, name?} | null
const DEBRID = {
    realdebrid: {
        name: 'Real-Debrid',
        async validate(key) {
            const r = await dlRequest('GET', 'https://api.real-debrid.com/rest/1.0/user', { headers: { Authorization: 'Bearer ' + key } });
            if (r.status === 200) { try { const j = JSON.parse(r.body); return { ok: true, user: j.username || '' }; } catch (e) {} }
            return { ok: false };
        },
        async unrestrict(key, link) {
            const r = await dlRequest('POST', 'https://api.real-debrid.com/rest/1.0/unrestrict/link', { headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'link=' + encodeURIComponent(link) });
            try { const j = JSON.parse(r.body); if (j && j.download) return { url: j.download, name: j.filename || '' }; } catch (e) {}
            return null;
        }
    },
    alldebrid: {
        name: 'AllDebrid',
        async validate(key) {
            const r = await dlRequest('GET', 'https://api.alldebrid.com/v4/user?agent=SailLauncher&apikey=' + encodeURIComponent(key));
            try { const j = JSON.parse(r.body); if (j.status === 'success') return { ok: true, user: (j.data && j.data.user && j.data.user.username) || '' }; } catch (e) {}
            return { ok: false };
        },
        async unrestrict(key, link) {
            const r = await dlRequest('GET', 'https://api.alldebrid.com/v4/link/unlock?agent=SailLauncher&apikey=' + encodeURIComponent(key) + '&link=' + encodeURIComponent(link));
            try { const j = JSON.parse(r.body); if (j.status === 'success' && j.data && j.data.link) return { url: j.data.link, name: j.data.filename || '' }; } catch (e) {}
            return null;
        }
    },
    premiumize: {
        name: 'Premiumize',
        async validate(key) {
            const r = await dlRequest('GET', 'https://www.premiumize.me/api/account/info?apikey=' + encodeURIComponent(key));
            try { const j = JSON.parse(r.body); if (j.status === 'success') return { ok: true, user: j.customer_id ? String(j.customer_id) : '' }; } catch (e) {}
            return { ok: false };
        },
        async unrestrict(key, link) {
            const r = await dlRequest('POST', 'https://www.premiumize.me/api/transfer/directdl?apikey=' + encodeURIComponent(key), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'src=' + encodeURIComponent(link) });
            try {
                const j = JSON.parse(r.body);
                if (j.status === 'success') {
                    if (j.location) return { url: j.location, name: j.filename || '' };
                    if (Array.isArray(j.content) && j.content[0] && j.content[0].link) return { url: j.content[0].link, name: j.content[0].path || '' };
                }
            } catch (e) {}
            return null;
        }
    },
    debridlink: {
        name: 'Debrid-Link',
        async validate(key) {
            const r = await dlRequest('GET', 'https://debrid-link.com/api/v2/account/infos', { headers: { Authorization: 'Bearer ' + key } });
            try { const j = JSON.parse(r.body); if (j.success && j.value) return { ok: true, user: j.value.username || j.value.email || '' }; } catch (e) {}
            return { ok: false };
        },
        async unrestrict(key, link) {
            const r = await dlRequest('POST', 'https://debrid-link.com/api/v2/downloader/add', { headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'url=' + encodeURIComponent(link) });
            try { const j = JSON.parse(r.body); if (j.success && j.value && j.value.downloadUrl) return { url: j.value.downloadUrl, name: j.value.name || '' }; } catch (e) {}
            return null;
        }
    },
    torbox: {
        name: 'TorBox',
        pendingDownloads: new Map(),
        async validate(key) {
            const r = await dlRequest('GET', 'https://api.torbox.app/v1/api/user/me', { headers: { Authorization: 'Bearer ' + key } });
            try { const j = JSON.parse(r.body); if (j.success) return { ok: true, user: (j.data && (j.data.email || j.data.username)) || '' }; } catch (e) {}
            return { ok: false };
        },
        async unrestrict(key, link, options = {}) {
            // TorBox web-downloads are async. Do not request the CDN URL until TorBox
            // has fully fetched the source; otherwise aria2 can nearly finish the
            // still-growing CDN response while TorBox itself is only partway done.
            const auth = { Authorization: 'Bearer ' + key };
            const reportProgress = label => {
                try { if (typeof options.onProgress === 'function') options.onProgress(label); } catch (e) {}
            };
            const safeTorboxText = value => String(value == null ? '' : value)
                .replace(/[\u0000-\u001f\u007f]/g, ' ')
                .replace(/https?:\/\/\S+/gi, '[link]')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 240);
            const torboxId = value => {
                const text = String(value == null ? '' : value).trim();
                return /^\d+$/.test(text) ? text : '';
            };
            const torboxFlag = value => value === true || value === 1 || String(value).toLowerCase() === 'true';
            const throwIfCancelled = () => {
                if (options.signal && options.signal.aborted) {
                    throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
                }
            };
            const waitForNextPoll = (delayMs = 5000) => new Promise((resolve, reject) => {
                throwIfCancelled();
                let settled = false;
                const finish = () => {
                    if (settled) return;
                    settled = true;
                    if (options.signal) options.signal.removeEventListener('abort', cancel);
                    resolve();
                };
                const cancel = () => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
                };
                const timer = setTimeout(finish, Math.max(1000, Math.min(60000, Number(delayMs) || 5000)));
                if (options.signal) options.signal.addEventListener('abort', cancel, { once: true });
            });
            const torboxError = (message, code = '', debridRejected = false) => Object.assign(new Error(message), {
                debridResolutionFatal: true,
                debridRejected,
                torboxCode: safeTorboxText(code).toUpperCase()
            });
            const torboxTransientError = (message, retryDelayMs = 5000, code = '', debridRejected = false) => Object.assign(new Error(message), {
                torboxTransient: true,
                debridRejected,
                retryDelayMs,
                torboxCode: safeTorboxText(code).toUpperCase()
            });
            const retryDelayFor = response => {
                const raw = response && response.headers && (response.headers['retry-after'] || response.headers['Retry-After']);
                if (!raw) return 5000;
                const seconds = Number(raw);
                if (Number.isFinite(seconds) && seconds >= 0) return Math.min(60000, Math.max(1000, seconds * 1000));
                const dateDelay = Date.parse(String(raw)) - Date.now();
                return Number.isFinite(dateDelay) && dateDelay > 0
                    ? Math.min(60000, Math.max(1000, dateDelay))
                    : 5000;
            };
            const readTorboxResponse = (response, action, { itemNotFoundIsPending = false } = {}) => {
                const status = Number(response && response.status) || 0;
                let payload = null;
                try { payload = JSON.parse(response && response.body || ''); } catch (e) {}
                if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
                    throw torboxTransientError(
                        'TorBox returned an unreadable response while trying to ' + action + '.',
                        retryDelayFor(response)
                    );
                }
                const code = safeTorboxText(payload.error).toUpperCase();
                const detail = safeTorboxText(payload.detail);
                const failed = status < 200 || status >= 300 || payload.success === false;
                if (!failed) return { payload, code, detail, pending: false };
                if (itemNotFoundIsPending && code === 'ITEM_NOT_FOUND') {
                    return { payload, code, detail, pending: true };
                }
                const reason = detail || (code
                    ? code.replace(/_/g, ' ').toLowerCase()
                    : (status ? 'HTTP ' + status : 'unknown response'));
                if (status === 401 || status === 403 || /^(?:AUTH_ERROR|BAD_TOKEN|NO_AUTH)$/.test(code)) {
                    throw torboxError('TorBox rejected the connected API key. Reconnect it in Download settings and try again.', code, true);
                }
                const message = 'TorBox could not ' + action + ': ' + reason + (/[.!?]$/.test(reason) ? '' : '.');
                if (status === 408 || status === 425 || status === 429 || status >= 500
                    && /^(?:|DATABASE_ERROR|UNKNOWN_ERROR|DOWNLOAD_SERVER_ERROR|TEMPORARILY_DISABLED|TOO_MANY_REQUESTS|RATE_LIMITED)$/.test(code)) {
                    throw torboxTransientError(
                        message,
                        retryDelayFor(response),
                        code,
                        true
                    );
                }
                throw torboxError(message, code, true);
            };
            // Keep the original hoster link so Retry continues an accepted job.
            const pendingKey = String(link);
            const retained = this.pendingDownloads.get(pendingKey);
            let id = retained && Date.now() - retained.createdAt < 6 * 60 * 60 * 1000
                ? torboxId(retained.id)
                : '';
            if (!id) {
                this.pendingDownloads.delete(pendingKey);
                try {
                    throwIfCancelled();
                    reportProgress('TorBox is checking the source link…');
                    // Hoster extraction can outlast the ordinary 25-second HTTP timeout.
                    // Keep the ID-returning request open; an async acknowledgement does
                    // not prove that TorBox was able to create a download.
                    const c = await dlRequest('POST', 'https://api.torbox.app/v1/api/webdl/createwebdownload', {
                        headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, auth),
                        body: 'link=' + encodeURIComponent(link),
                        timeoutMs: 180000,
                        follow: false,
                        signal: options.signal
                    });
                    const created = readTorboxResponse(c, 'accept this file');
                    const data = created.payload.data;
                    id = torboxId(data && (data.webdownload_id ?? data.webdownloadId ?? data.web_id ?? data.id));
                    if (!id) throw torboxError('TorBox did not return a web download ID. No download could be confirmed. Check the TorBox dashboard before retrying.');
                    this.pendingDownloads.set(pendingKey, { id, createdAt: Date.now() });
                } catch (e) {
                    if (e && (e.name === 'AbortError' || e.debridResolutionFatal)) throw e;
                    if (e && e.torboxTransient) throw torboxError(e.message, e.torboxCode, e.debridRejected === true);
                    const reason = safeTorboxText(e && e.message);
                    if (e && e.code === 'ETIMEDOUT' || reason === 'timeout') {
                        throw torboxError('The connection to TorBox timed out before it returned a download ID. Check the TorBox dashboard before retrying.');
                    }
                    throw torboxError('TorBox could not accept this file' + (reason ? ': ' + reason : '') + '.');
                }
                reportProgress('TorBox accepted the file — preparing it…');
            } else {
                reportProgress('Continuing the existing TorBox preparation…');
            }
            let consecutiveFailures = 0;
            let missingTargetPolls = 0;
            while (true) {
                throwIfCancelled();
                let nextPollDelayMs = 5000;
                try {
                    const listUrl = 'https://api.torbox.app/v1/api/webdl/mylist?id=' + encodeURIComponent(id) + '&bypass_cache=true';
                    const l = await dlRequest('GET', listUrl, { headers: auth, follow: false, signal: options.signal });
                    const listed = readTorboxResponse(l, 'check this file', { itemNotFoundIsPending: true });
                    const data = listed.payload.data;
                    const items = Array.isArray(data) ? data : (data && typeof data === 'object' ? [data] : []);
                    const item = items.find(candidate => candidate && torboxId(
                        candidate.id ?? candidate.webdownload_id ?? candidate.webdownloadId
                    ) === id) || null;
                    if (listed.pending || !item) {
                        missingTargetPolls += 1;
                        consecutiveFailures = 0;
                        reportProgress('TorBox accepted the file — waiting for its job to appear…');
                        if (missingTargetPolls >= 60) {
                            this.pendingDownloads.delete(pendingKey);
                            throw torboxError('TorBox accepted the file, but its download job did not appear after five minutes. Try again or check the TorBox dashboard.');
                        }
                        await waitForNextPoll();
                        continue;
                    }
                    missingTargetPolls = 0;
                    const state = safeTorboxText(item.download_state ?? item.downloadState);
                    const itemError = safeTorboxText(item.error);
                    if (itemError || /failed|expired|missing/i.test(state)) {
                        this.pendingDownloads.delete(pendingKey);
                        throw torboxError('TorBox could not finish preparing this file'
                            + (itemError ? ': ' + itemError : (state ? ' (' + state + ')' : ''))
                            + '. Try another mirror or remove the failed item from TorBox and retry.');
                    }
                    const ready = torboxFlag(item.download_finished ?? item.downloadFinished)
                        && torboxFlag(item.download_present ?? item.downloadPresent);
                    const rawProgress = Number(item.progress);
                    if (Number.isFinite(rawProgress)) {
                        const percent = Math.round(Math.max(0, Math.min(100, rawProgress <= 1 ? rawProgress * 100 : rawProgress)));
                        reportProgress(!ready && percent >= 100
                            ? 'TorBox finished fetching the file — finalizing it…'
                            : 'TorBox is preparing the file… ' + percent + '%');
                    } else {
                        reportProgress('TorBox is preparing the file…');
                    }
                    if (ready) {
                        const files = Array.isArray(item.files) ? item.files : [];
                        const file = files.find(candidate => candidate && torboxId(candidate.id));
                        if (!file) {
                            consecutiveFailures = 0;
                            reportProgress('TorBox finished fetching the file — finalizing it…');
                            await waitForNextPoll();
                            continue;
                        }
                        const fileId = torboxId(file.id);
                        reportProgress('TorBox is ready — starting the download…');
                        const dl = await dlRequest('GET', 'https://api.torbox.app/v1/api/webdl/requestdl?token=' + encodeURIComponent(key) + '&web_id=' + encodeURIComponent(id) + '&file_id=' + encodeURIComponent(fileId), { headers: auth, follow: false, signal: options.signal });
                        const direct = readTorboxResponse(dl, 'create the download link');
                        const directData = direct.payload.data;
                        const url = typeof directData === 'string'
                            ? directData
                            : (directData && typeof directData.url === 'string' ? directData.url : '');
                        if (/^https?:\/\//i.test(url)) {
                            this.pendingDownloads.delete(pendingKey);
                            return { url, name: file.name || item.name || '',
                                ...(Number.isSafeInteger(file.size) && file.size > 0 ? { sizeBytes: file.size } : {}) };
                        }
                        consecutiveFailures = 0;
                        reportProgress('TorBox finished fetching the file — finalizing its download link…');
                    }
                    consecutiveFailures = 0;
                } catch (e) {
                    if (e && (e.name === 'AbortError' || e.debridResolutionFatal)) throw e;
                    consecutiveFailures += 1;
                    nextPollDelayMs = (e && e.torboxTransient && e.retryDelayMs) || 5000;
                    const reason = safeTorboxText(e && e.message);
                    reportProgress('TorBox had a temporary API problem — retrying…');
                    if (consecutiveFailures >= 12) {
                        throw torboxError('TorBox could not be reached after repeated attempts'
                            + (reason ? ': ' + reason : '')
                            + ' Retry to continue the existing TorBox job.');
                    }
                }
                await waitForNextPoll(nextPollDelayMs);
            }
        }
    }
};
let debridService = '', debridKey = '';
// Capture only the failing provider input, without adding private URLs to errors or IPC.
const failedDebridSourceLinks = new WeakMap();
function debridActive() { return !!(debridService && debridKey && DEBRID[debridService]); }
function debridServiceName() { return (debridService && DEBRID[debridService] && DEBRID[debridService].name) || ''; }

// Debrid link cache, keyed by service + original URL. Entries expire after 24h since
// debrid links go stale. Memory only, so a restart resolves again.
const DEBRID_CACHE_TTL = 24 * 60 * 60 * 1000;
const debridCache = new Map(); // key -> { url, name, ts }
let debridCacheEnabled = true;  // user toggle (Download settings) - off skips get + put
function debridCacheKey(link) { return debridService + '\n' + link; }
function debridCacheGet(link) {
    if (!debridCacheEnabled) return null;
    const key = debridCacheKey(link);
    const hit = debridCache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.ts > DEBRID_CACHE_TTL) { debridCache.delete(key); return null; }
    return { url: hit.url, name: hit.name || '', cached: true,
        ...(Number.isSafeInteger(hit.sizeBytes) && hit.sizeBytes > 0 ? { sizeBytes: hit.sizeBytes } : {}) };
}
function debridCachePut(link, res) {
    if (!debridCacheEnabled) return;
    if (res && res.url) debridCache.set(debridCacheKey(link), { url: res.url, name: res.name || '', ts: Date.now(),
        ...(Number.isSafeInteger(res.sizeBytes) && res.sizeBytes > 0 ? { sizeBytes: res.sizeBytes } : {}) });
}
// True when this source link already has a fresh cached direct URL (i.e. it'll resolve
// instantly). Used to flag a download as "cached" in the UI before resolution starts.
function debridCacheHas(link) { return !!debridCacheGet(link); }
async function debridUnrestrict(link, options) {
    if (options && options.skipDebrid === true) return null;
    if (!debridActive()) return null;
    options = options || {};
    const serviceId = debridService;
    const serviceName = debridServiceName();
    const cacheLink = String(link);
    const cached = debridCacheGet(cacheLink);
    if (cached) return Object.assign(cached, { debridService: serviceName, debridServiceId: serviceId });
    try {
        const r = await DEBRID[serviceId].unrestrict(debridKey, debridHostLink(link), options);
        if (r && r.url) debridCachePut(cacheLink, r);
        return r && r.url ? Object.assign({}, r, {
            cached: false,
            debridService: serviceName,
            debridServiceId: serviceId
        }) : r;
    } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        if (e && e.debridResolutionFatal) {
            e.debridFailure = true;
            e.failedDebridService = serviceName;
            failedDebridSourceLinks.set(e, cacheLink);
            throw e;
        }
        return null;
    }
}
ipcMain.on('set-debrid-cache-enabled', (e, on) => {
    debridCacheEnabled = (on !== false);
    if (!debridCacheEnabled) debridCache.clear();
});
// Downloads settings → speed limit (KiB/s, 0 = unlimited). One limit covers every transfer.
// A game started or stopped: Windows transfers pause in place (nothing is resolved again) and continue after.
ipcMain.on('set-downloads-held', (e, held) => {
    downloadsHeldForGame = held === true;
    if (aria2Pool) aria2Pool.setHeld(downloadsHeldForGame).catch(() => {});
});
ipcMain.on('set-download-speed-limit', (e, kib) => {
    const value = Number(kib);
    downloadSpeedLimitKiB = Number.isFinite(value) && value > 0 ? Math.min(Math.round(value), 10 * 1024 * 1024) : 0;
    if (aria2Pool) aria2Pool.setSpeedLimit(downloadSpeedLimitKiB).catch(() => {});
});
ipcMain.on('set-debrid-config', (e, cfg) => {
    cfg = cfg || {};
    debridService = (cfg.service && DEBRID[cfg.service]) ? cfg.service : '';
    debridKey = (debridService && cfg.key) ? String(cfg.key) : '';
});
ipcMain.handle('debrid-validate', async (e, payload) => {
    const input = exactGateAPayload(payload, ['service', 'key'], 'Debrid validation');
    const service = String(input.service || '');
    const key = typeof input.key === 'string' && input.key.length <= 8192 && !/[\u0000\r\n]/.test(input.key) ? input.key : '';
    if (!service || !key || !DEBRID[service]) return { ok: false, error: 'Unknown service' };
    const displayText = (value, fallback = '') => {
        const text = String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 256);
        return text || fallback;
    };
    try {
        const result = await DEBRID[service].validate(key);
        return result && result.ok === true
            ? { ok: true, user: displayText(result.user) }
            : { ok: false, error: displayText(result && result.error, 'Invalid key') };
    } catch (err) {
        return { ok: false, error: displayText(err && err.message || err, 'Request failed') };
    }
});

const resolveDebridTorrent = createDebridTorrentResolver({ request: dlRequest });

async function resolveTorrentDownloads(files, options) {
    if (options && options.skipDebrid === true) return files;
    if (!files || !files.length || !debridActive()) return files;
    const serviceId = debridService;
    const serviceKey = debridKey;
    const serviceName = debridServiceName();
    const resolved = [];
    for (const file of files) {
        if (!isTorrentDownload(file.url, file.name)) {
            resolved.push(file);
            continue;
        }
        const torrents = await resolveDebridTorrent(serviceId, serviceKey, file.url, {
            ...options, torrentHeaders: file.headers
        });
        if (!Array.isArray(torrents) || !torrents.length) {
            throw Object.assign(new Error(serviceName + ' did not return any torrent files. Retry or check the service dashboard.'), { debridResolutionFatal: true });
        }
        resolved.push(...torrents.map(item => ({
            ...item, debridService: serviceName, debridServiceId: serviceId, debridCached: false, debridTorrent: true
        })));
    }
    return resolved;
}

async function resolveDirectUrl(rawUrl, opts) {
    opts = opts || {};
    const throwIfCancelled = () => {
        if (opts.signal && opts.signal.aborted) {
            throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
        }
    };
    throwIfCancelled();
    const referer = opts.referer || SOURCE_REFERER[opts.sourceId] || '';
    const forceManagedBrowser = opts.forceManagedBrowser === true;
    if (!rawUrl) return null;
    if (isTorrentDownload(rawUrl, opts.name)) return resolveTorrentDownloads([{
        url: rawUrl, name: opts.name || '', kind: /^magnet:/i.test(rawUrl) ? 'magnet' : 'http'
    }], opts);
    const torrentPage = /^https?:\/\/(?:www\.)?(?:1337x\.(?:to|st|gd|is|tw|ws)|(?:d\.)?rutor\.info)(?:\/|$)/i.test(rawUrl);
    const gofileContainer = normalizeFileCryptContainerUrl(rawUrl);
    if (gofileContainer) {
        if (opts.sourceId !== 'steamrip') return null;
        const health = await inspectDownloadLinkHealth(gofileContainer, opts.sourceId);
        if (health.status === HEALTH_STATES.DOWN) throw buildLinkDownError(gofileContainer, health.reason);
        return scrapeSteamRipGofileContainer(gofileContainer, referer, async gofileUrl => {
            // The catalog labels this as GoFile, but its stored URL is a FileCrypt
            // container. TorBox needs the revealed GoFile share, not the container.
            if (opts.skipDebrid !== true && debridActive()) {
                const dr = await debridUnrestrict(gofileUrl, opts);
                if (dr && dr.url) return [{
                    url: dr.url,
                    kind: 'http',
                    name: dr.name || '',
                    ...(Number.isSafeInteger(dr.sizeBytes) && dr.sizeBytes > 0 ? { sizeBytes: dr.sizeBytes } : {}),
                    debridService: dr.debridService || '',
                    debridServiceId: dr.debridServiceId || '',
                    debridCached: dr.cached === true
                }];
            }
            return scrapeGofile(gofileUrl);
        }, opts);
    }
    // Send the original hoster share to the connected provider. DataNodes' signed
    // storage URL is a different host and cannot select TorBox's DataNodes handler.
    // Fatal provider errors must surface instead of silently starting a direct transfer.
    if (!torrentPage && opts.skipDebrid !== true && debridActive() && /^https?:/i.test(rawUrl)) {
        const dr = await debridUnrestrict(rawUrl, opts);
        if (dr && dr.url) return [{
            url: dr.url,
            kind: 'http',
            name: dr.name || '',
            ...(Number.isSafeInteger(dr.sizeBytes) && dr.sizeBytes > 0 ? { sizeBytes: dr.sizeBytes } : {}),
            debridService: dr.debridService || '',
            debridServiceId: dr.debridServiceId || '',
            debridCached: dr.cached === true
        }];
    }
    if (DL_KNOWN_HOST.test(rawUrl)) {
        let r = null;
        if (!forceManagedBrowser) {
            try {
                if (/gofile/i.test(rawUrl)) r = await scrapeGofile(rawUrl);
                else if (/pixeldrain/i.test(rawUrl)) r = await scrapePixeldrain(rawUrl, referer);
                else if (/datanodes/i.test(rawUrl)) r = await scrapeDatanodes(rawUrl, referer);
                else if (/akirabox\.(com|to)/i.test(rawUrl)) r = await scrapeAkiraBox(rawUrl);
                else if (/1337x\./i.test(rawUrl)) r = await scrape1337x(rawUrl);
                else if (/buzzheavier|bzzhr/i.test(rawUrl)) r = await scrapeBuzzheavier(rawUrl, referer);
                else if (/fileditch(?:files)?/i.test(rawUrl)) r = await scrapeFileditch(rawUrl);
                else if (/fuckingfast\.(co|com|net)/i.test(rawUrl)) r = await scrapeFuckingfast(rawUrl);
                else if (/mediafire/i.test(rawUrl)) r = await scrapeMediafire(rawUrl);
                else if (/filekeeper/i.test(rawUrl)) r = await scrapeFilekeeper(rawUrl);
                else if (/megadb/i.test(rawUrl)) r = await scrapeXFS(rawUrl, referer);
                else if (/rootz\.so/i.test(rawUrl)) r = await scrapeRootz(rawUrl);
                else if (/vikingfile\.com|vik1ngfile\.site/i.test(rawUrl)) r = await scrapeVikingfile(rawUrl);
            } catch (e) {
                if (e && e.name === 'AbortError') throw e;
                if (e && e.linkHealth === HEALTH_STATES.DOWN) throw e;
                if (e && e.providerRateLimited) throw e;
                if (/gofile/i.test(rawUrl) && /^error-(?:notFound|contentNotFound|deleted)$/i.test(String(e && e.gofileStatus || ''))) {
                    throw buildLinkDownError(rawUrl, e.gofileStatus);
                }
                // All other failures continue into the provider-scoped visible handoff below.
            }
        }
        throwIfCancelled();
        if ((!r || !r.length) && /filekeeper/i.test(rawUrl)) {
            r = await resolveWithManagedHostBrowser(rawUrl, 'filekeeper', referer, opts.onProgress, opts.signal);
        } else if ((!r || !r.length) && /datanodes/i.test(rawUrl)) {
            r = await resolveWithManagedHostBrowser(rawUrl, 'datanodes', referer, opts.onProgress, opts.signal);
        } else if ((!r || !r.length) && /buzzheavier|bzzhr/i.test(rawUrl)) {
            r = await resolveWithManagedHostBrowser(rawUrl, 'buzzheavier', referer, opts.onProgress, opts.signal);
        } else if ((!r || !r.length) && /fileditch(?:files)?/i.test(rawUrl)) {
            r = await resolveWithManagedHostBrowser(rawUrl, 'fileditch', referer, opts.onProgress, opts.signal);
        } else if ((!r || !r.length) && /fuckingfast/i.test(rawUrl)) {
            r = await resolveWithManagedHostBrowser(rawUrl, 'fuckingfast', referer, opts.onProgress, opts.signal);
        } else if ((!r || !r.length) && /multiup\.(?:io|org)/i.test(rawUrl)) {
            r = await resolveWithManagedHostBrowser(rawUrl, 'multiup', referer, opts.onProgress, opts.signal);
        } else if ((!r || !r.length) && /1337x/i.test(rawUrl)) {
            r = await resolve1337xWithSystemBrowser(rawUrl, 20000, referer, opts.signal);
            if (!r || !r.length) r = await resolveWithManagedHostBrowser(rawUrl, '1337x', referer, opts.onProgress, opts.signal);
        } else if ((!r || !r.length) && /pixeldrain/i.test(rawUrl)) {
            r = await resolveWithManagedHostBrowser(rawUrl, 'pixeldrain', referer, opts.onProgress, opts.signal);
        } else if ((!r || !r.length) && /rootz\.so/i.test(rawUrl)) {
            r = await resolveWithManagedHostBrowser(rawUrl, 'rootz', referer, opts.onProgress, opts.signal);
        } else if ((!r || !r.length) && /vikingfile\.com|vik1ngfile\.site/i.test(rawUrl)) {
            r = await resolveWithManagedHostBrowser(rawUrl, 'vikingfile', referer, opts.onProgress, opts.signal);
        }
        return (r && r.length) ? resolveTorrentDownloads(r, opts) : null; // never fall through for a known host
    }
    // rutor.info - extract magnet/torrent link from the page. Falls through to the
    // browser interceptor if scraping fails.
    if (/rutor\.info/i.test(rawUrl)) {
        let r = null;
        try { r = await scrapeRutor(rawUrl); } catch (e) { if (e && e.name === 'AbortError') throw e; }
        throwIfCancelled();
        if (r && r.length) return resolveTorrentDownloads(r, opts);
    }
    // already a direct CDN archive / iso link
    if (/\.(zip|rar|7z|bin|iso)(\?|#|$)/i.test(rawUrl)) return [{ url: rawUrl, kind: 'http' }];
    // unknown host → last resort: load the page hidden and intercept the file download
    const intercepted = await interceptDownload(rawUrl, 55000, { signal: opts.signal });
    if (intercepted && intercepted.url) {
        const hdrs = (intercepted.headers && intercepted.headers.Cookie) ? ['Cookie: ' + intercepted.headers.Cookie] : null;
        return resolveTorrentDownloads([{ url: intercepted.url, kind: /^magnet:/i.test(intercepted.url) ? 'magnet' : 'http', headers: hdrs, name: intercepted.name }], opts);
    }
    return null;
}

// Build the user-facing "couldn't resolve" error for a host, with host-specific
// guidance.
function buildUnresolvedError(url) {
    let host = 'this host'; try { host = new URL(url).hostname.replace(/^www\./, ''); } catch (er) {}
    const exhaustedProtectedHandoff = /(?:gofile|pixeldrain|filecrypt|filekeeper|datanodes|akirabox|buzzheavier|bzzhr|fileditch|fuckingfast|multiup|1337x|rootz|vikingfile|vik1ngfile|megadb|mediafire)/i.test(host);
    let msg = 'Could not auto-resolve a direct link for ' + host + '. Use "Open game page" to download it manually.';
    if (/megadb/i.test(host)) msg = 'MegaDB did not return an approved signed download link. Retry once, or choose another mirror.';
    else if (/pixeldrain/i.test(host)) msg = 'PixelDrain did not return a usable file through the direct API or any trusted custom Worker. Try another mirror or add a Worker you trust in Download Settings.';
    else if (/gofile/i.test(host)) msg = 'Gofile\'s API is temporarily unavailable (their servers, not the launcher). Try again in a minute, or pick another host.';
    else if (/filecrypt/i.test(host)) msg = 'FileCrypt did not return a usable GoFile link. Retry and complete the check in the verification window.';
    else if (/filekeeper/i.test(host)) msg = 'FileKeeper did not return an approved provider download. Retry once, or choose another mirror.';
    else if (/fuckingfast/i.test(host)) msg = 'FuckingFast did not produce an approved file URL through Sail\'s protected verification. The ad blocker stayed enabled; choose another mirror.';
    else if (/datanodes/i.test(host)) msg = 'DataNodes did not produce an approved file URL through Sail\'s protected verification. The ad blocker stayed enabled; choose another mirror.';
    else if (/akirabox/i.test(host)) msg = 'AkiraBox\'s Cloudflare check only completes in your normal browser. Use "Open in Browser"; Sail will not disable your browser\'s ad blocker or loop the check.';
    else if (/buzzheavier|bzzhr/i.test(host)) msg = 'BuzzHeavier did not return an approved download token through Sail\'s protected handoff. Retry once, or choose another mirror.';
    else if (/fileditch/i.test(host)) msg = 'FileDitch did not return an approved file redirect through Sail\'s protected handoff. Retry once, or choose another mirror.';
    else if (/multiup/i.test(host)) msg = 'MultiUp did not return a file through any approved mirror in Sail\'s protected handoff. Choose another host.';
    else if (/1337x/i.test(host)) msg = '1337x did not expose an approved magnet or same-site torrent file. Try another mirror.';
    else if (/rootz/i.test(host)) msg = 'Rootz did not expose an active file through its status API. Retry once, or choose another mirror.';
    else if (/vikingfile|vik1ngfile/i.test(host)) msg = 'VikingFile did not expose an approved provider download. Choose another mirror.';
    else if (/mediafire/i.test(host)) msg = 'MediaFire did not return an approved direct download. Retry once, or choose another mirror.';
    return Object.assign(new Error(msg), { needsBrowser: /akirabox/i.test(host) || !exhaustedProtectedHandoff });
}

function buildLinkDownError(url, reason) {
    let host = 'This mirror';
    try { host = new URL(url).hostname.replace(/^www\./, ''); } catch (_) {}
    const error = new Error(host + ' reports that this download is offline or no longer exists. Choose another mirror.');
    error.needsBrowser = false;
    error.linkHealth = HEALTH_STATES.DOWN;
    error.downloadUrl = String(url || '');
    error.healthReason = String(reason || '').slice(0, 160);
    return error;
}

// Find the real download button and skip ad links: links to files/known hosts first,
// then buttons with download-ish text. Returns true if it clicked something.
const INTERCEPT_CLICK_JS = `(function(){
    var FILE=/\\.(zip|rar|7z|bin|iso|exe|torrent|part\\d+)(\\?|#|$)/i;
    var HOST=/gofile|pixeldrain|datanodes|fuckingfast|1fichier|mediafire|mega(\\.nz|db)|qiwi|multiup|bowfile|hexload|vikingfile|rootz|akirabox|buzzheavier|bzzhr|fileditch(files)?|store\\d+\\.gofile|1337x/i;
    var AD=/a-ads|doubleclick|googlesyndication|adnxs|popads|propeller|exoclick|juicyads|adsterra|hilltop|clickadu|adcash|monetag|onclick(algo|performance)|realsrv|tsyndicate|\\/ads?\\//i;
    function vis(el){ try{ return el.offsetParent!==null && el.getClientRects().length>0; }catch(e){ return false; } }
    // A premature or repeated download click can invalidate a pending provider
    // verification. Wait until the widget has produced a token; the user remains
    // in control of the challenge itself.
    var gate=document.querySelector('.cf-turnstile,iframe[src*="challenges.cloudflare.com"],.h-captcha,.g-recaptcha,[data-sitekey]');
    var token=document.querySelector('input[name="cf-turnstile-response"],textarea[name="cf-turnstile-response"],input[name="h-captcha-response"],textarea[name="h-captcha-response"],textarea[name="g-recaptcha-response"]');
    if(gate && !globalThis.__sailHumanVerificationComplete && (!token || !String(token.value||'').trim())) return false;
    // Repeated clicks can invalidate one-time host tokens. This script is polled,
    // so allow the page time to navigate or produce a download event.
    if(globalThis.__sailLastDownloadClickAt && Date.now()-globalThis.__sailLastDownloadClickAt<2500) return false;
    function activate(el){
        var now=Date.now(), attempts=Number(el.__sailDownloadClickAttempts||0), last=Number(el.__sailDownloadClickedAt||0);
        if(attempts>=3||(last&&now-last<8000)||el.disabled||(typeof el.matches==='function'&&el.matches('[disabled]'))||String(typeof el.getAttribute==='function'&&el.getAttribute('aria-disabled')||'').toLowerCase()==='true')return false;
        try{var style=getComputedStyle(el);if(style.pointerEvents==='none'||style.visibility==='hidden')return false;}catch(e){}
        el.__sailDownloadClickAttempts=attempts+1; el.__sailDownloadClickedAt=now; globalThis.__sailLastDownloadClickAt=now; el.click(); return true;
    }
    // 1) anchors to a real file or known host
    var as=[].slice.call(document.querySelectorAll('a[href]'));
    for(var i=0;i<as.length;i++){ var h=as[i].href||'', cross=false; try{ cross=new URL(h,location.href).origin!==location.origin; }catch(e){} if(AD.test(h)) continue; if(/^magnet:\\?xt=urn:btih:/i.test(h) && vis(as[i])) return h; if((FILE.test(h)||(HOST.test(h)&&cross)) && vis(as[i])) return activate(as[i]); }
    // 2) explicit download controls (id/class)
    var sels=['#download','#download-button','#downloadButton','#btndownload','#download-url','.download-btn','a.download','button.download','a#downloadB','.btn-download'];
    for(var j=0;j<sels.length;j++){ var el=document.querySelector(sels[j]); if(el && vis(el)) return activate(el); }
    // 3) buttons/links whose visible text is a download verb (not ads)
    var cand=[].slice.call(document.querySelectorAll('a,button,input[type=button],input[type=submit]'));
    for(var k=0;k<cand.length;k++){ var c=cand[k]; var t=((c.textContent||'')+' '+(c.value||'')).replace(/\\s+/g,' ').trim().toLowerCase(); var hh=c.href||''; if(AD.test(hh)) continue; if(/^(download|download now|start download|free download(?: (?:standard|slow) speed)?|скачать|создать ссылку|get link|continue)$/.test(t) && vis(c)) return activate(c); }
    return false;
})();`;

// Keep polling after ordinary clicks so DevTools can capture the browser's real
// file transfer. Magnet links are returned directly because they do not create a
// browser download event.
const MANAGED_SYSTEM_BROWSER_CLICK_JS = `(function(){
    var result=${INTERCEPT_CLICK_JS}
    if(typeof result==='string') return {url:result,pageUrl:location.href,userAgent:navigator.userAgent};
    if(result===true) return {postVerificationControlActivated:true};
    return null;
})()`;

// A Cloudflare interstitial can appear before FuckingFast's own Turnstile page.
// Only the provider page's verified /go control is the completed handoff.
const FUCKINGFAST_VERIFICATION_STATE_JS = `(function(){
    var control=document.querySelector('[hx-post*="/go"]');
    var token=document.querySelector('input[name="cf-turnstile-response"],textarea[name="cf-turnstile-response"],input[name="h-captcha-response"],textarea[name="h-captcha-response"],textarea[name="g-recaptcha-response"]');
    var gate=document.querySelector('.cf-turnstile,iframe[src*="challenges.cloudflare.com"],.h-captcha,.g-recaptcha,[data-sitekey]');
    var providerReady=globalThis.__sailHumanVerificationComplete===true||globalThis.dlCleared===true||(typeof globalThis.turnstileToken==='string'&&!!globalThis.turnstileToken.trim())||!!(token&&String(token.value||token.getAttribute('value')||'').trim());
    var text=String(document.body&&document.body.innerText||'').slice(0,20000);
    var failed=!!control&&/\\bverification failed\\b|\\bchallenge failed\\b|\\bverification expired\\b/i.test(text);
    if(control&&gate&&!providerReady&&!window.__sailVerificationCentered){
        window.__sailVerificationCentered=true;
        try{gate.scrollIntoView({block:'center',inline:'center',behavior:'auto'});}catch(e){}
    }
    return {gatePresent:!!gate,verified:!!control&&providerReady,failed:failed};
})()`;

// FuckingFast can eat the first click with an ad pop-under and doesn't always show it passed
// Turnstile, so keep the verification and retry the same button. DevTools grabs the real /go or /dl request.
const FUCKINGFAST_SYSTEM_BROWSER_CLICK_JS = `(function(){
    function vis(el){try{return !!el&&el.offsetParent!==null&&el.getClientRects().length>0;}catch(e){return false;}}
    var gate=document.querySelector('.cf-turnstile,iframe[src*="challenges.cloudflare.com"],.h-captcha,.g-recaptcha,[data-sitekey]');
    var token=document.querySelector('input[name="cf-turnstile-response"],textarea[name="cf-turnstile-response"],input[name="h-captcha-response"],textarea[name="h-captcha-response"],textarea[name="g-recaptcha-response"]');
    var ready=!!(globalThis.dlCleared===true||(typeof globalThis.turnstileToken==='string'&&globalThis.turnstileToken.trim())||(token&&String(token.value||token.getAttribute('value')||'').trim()));
    var verifiedBefore=globalThis.__sailHumanVerificationComplete===true;
    if(gate&&!ready&&!verifiedBefore)return null;
    var control=document.querySelector('[hx-post*="/go"]');
    if(!vis(control)||control.disabled||String(control.getAttribute&&control.getAttribute('aria-disabled')||'').toLowerCase()==='true')return null;
    var now=Date.now(),attempts=Number(globalThis.__sailFuckingFastGoAttempts||0),last=Number(globalThis.__sailFuckingFastGoAt||0);
    if(attempts>=4||(last&&now-last<8000))return null;
    globalThis.__sailFuckingFastGoAttempts=attempts+1;globalThis.__sailFuckingFastGoAt=now;control.click();
    return {postVerificationControlActivated:true};
})()`;

// DataNodes uses one-time form state. Submit the legacy first step once, then
// activate each distinct step-two label once as the provider replaces controls.
const DATANODES_SYSTEM_BROWSER_CLICK_JS = `(function(){
    var pageText=String(document.body&&document.body.innerText||'').replace(/\\s+/g,' ');
    if(/\\bfile not found\\b/i.test(pageText)&&/the file you were looking for could not be found|the file expired|the file was deleted/i.test(pageText))return {linkHealth:'down',healthReason:'datanodes-page-reports-down'};
    function vis(el){try{if(!el)return false;var r=typeof el.getBoundingClientRect==='function'?el.getBoundingClientRect():null;return r?Number(r.width)>0&&Number(r.height)>0:el.offsetParent!==null&&el.getClientRects().length>0;}catch(e){return false;}}
    function label(el){return String((el&&el.innerText||el&&el.textContent||'')+' '+(el&&el.value||'')).toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();}
    function enabled(el){if(!vis(el)||el.disabled||String(el.getAttribute&&el.getAttribute('aria-disabled')||'').toLowerCase()==='true')return false;try{var s=getComputedStyle(el);return s.pointerEvents!=='none'&&s.visibility!=='hidden'&&s.display!=='none'&&s.opacity!=='0';}catch(e){return true;}}
    var gate=document.querySelector('.cf-turnstile,iframe[src*="challenges.cloudflare.com"],.h-captcha,.g-recaptcha,[data-sitekey]');
    var token=document.querySelector('input[name="cf-turnstile-response"],textarea[name="cf-turnstile-response"],input[name="h-captcha-response"],textarea[name="h-captcha-response"],textarea[name="g-recaptcha-response"]');
    var verified=!!(globalThis.__sailHumanVerificationComplete||(token&&String(token.value||token.getAttribute('value')||'').trim()));
    if(gate&&!verified)return null;
    var form=document.querySelector('#downloadForm,form[action*="/download"]');
    var reveal=document.querySelector('#downloadReveal');
    var submit=document.querySelector('#method_free,input[name="method_free"],button[name="method_free"]');
    if(form&&reveal&&submit){
        if(globalThis.__sailDataNodesStep1Submitted||!enabled(submit))return null;
        try{var revealStyle=getComputedStyle(reveal);if(revealStyle.pointerEvents==='none'||revealStyle.visibility==='hidden'||revealStyle.display==='none'||revealStyle.opacity==='0')return null;}catch(e){}
        var field=form.querySelector&&form.querySelector('input[type="hidden"][name="method_free"]');
        if(!field){field=document.createElement('input');field.type='hidden';field.name='method_free';form.appendChild(field);}
        field.value='Free Download >>';globalThis.__sailDataNodesStep1Submitted=true;
        if(typeof form.submit==='function')form.submit();else if(typeof form.requestSubmit==='function')form.requestSubmit();else return null;
        return {postVerificationControlActivated:true};
    }
    var text=String(document.body&&document.body.innerText||'').replace(/\\s+/g,' ').toLowerCase();
    var controls=[].slice.call(document.querySelectorAll('a,button,[role="button"],input[type=button],input[type=submit]'));
    var choices=[];
    for(var i=0;i<controls.length;i++){
        var current=label(controls[i]);
        if(enabled(controls[i])&&/^(?:start download|download now|get link|proceed to download|download file|free download(?: standard speed)?|your file is ready)(?:\\b|$)/.test(current))choices.push({el:controls[i],key:current,priority:/^(?:start download|download now|your file is ready)/.test(current)?0:1});
    }
    if(!/step\\s*2\\s*of\\s*2|quick check to unlock|unlock your download|your file is ready|start download/.test(text)&&!choices.length)return null;
    choices.sort(function(a,b){return a.priority-b.priority;});
    var clicked=globalThis.__sailDataNodesClickedLabels||(globalThis.__sailDataNodesClickedLabels=Object.create(null));
    for(var j=0;j<choices.length;j++){
        if(clicked[choices[j].key])continue;
        if(Number(globalThis.__sailDataNodesStepClicks||0)>=4)return null;
        clicked[choices[j].key]=true;globalThis.__sailDataNodesStepClicks=Number(globalThis.__sailDataNodesStepClicks||0)+1;choices[j].el.click();
        return {postVerificationControlActivated:true};
    }
    return null;
})()`;

function managedHostClickExpression(provider) {
    if (provider === 'fuckingfast') return FUCKINGFAST_SYSTEM_BROWSER_CLICK_JS;
    if (provider === 'datanodes') return DATANODES_SYSTEM_BROWSER_CLICK_JS;
    return MANAGED_SYSTEM_BROWSER_CLICK_JS;
}

function managedHostVerificationOptions(provider) {
    if (provider !== 'fuckingfast') return {};
    return {
        verificationStateExpression: FUCKINGFAST_VERIFICATION_STATE_JS,
        // The generic observer also sees the preceding Cloudflare interstitial.
        // Poll the provider-specific state instead so Sail does not minimize or
        // advance until the real FuckingFast /go control is present.
        installVerificationObserver: false
    };
}

// Open a host page invisibly, auto-click the real download control, and capture
// the resulting file download URL (+ cookies) without actually saving it here.
function interceptDownload(url, timeoutMs = 55000, options = {}) {
    return new Promise((resolve) => {
        let done = false, win = null, clicker = null, verificationWatcher = null;
        let revealTimer = null, hideTimer = null, sess = null, downloadHandler = null;
        let timer = null, abortHandler = null;
        let verificationReported = false;
        let lastBlockedNavigationHost = '';
        let browserUserAgent = DL_UA;
        const signal = options.signal || null;
        const revealAfterMs = Math.max(0, Math.min(Number(options.revealAfterMs) || 0, 10000));
        const managedHandoffVisible = revealAfterMs > 0 || DL_KNOWN_HOST.test(String(url || ''));
        const humanVerification = options.humanVerification === true;
        const finish = (val, reason = '') => {
            if (done) return; done = true;
            clearTimeout(timer); if (clicker) clearInterval(clicker); if (verificationWatcher) clearInterval(verificationWatcher);
            if (revealTimer) clearTimeout(revealTimer); if (hideTimer) clearTimeout(hideTimer);
            if (signal && abortHandler) signal.removeEventListener('abort', abortHandler);
            try { if (sess && downloadHandler) sess.removeListener('will-download', downloadHandler); } catch (e) {}
            try { if (win && win.webContents) managedResolverWebContents.delete(win.webContents.id); } catch (_) {}
            try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) {}
            resolve(val);
        };
        abortHandler = () => finish(null, 'cancelled');
        if (signal) {
            if (signal.aborted) return finish(null, 'cancelled');
            signal.addEventListener('abort', abortHandler, { once: true });
        }
        timer = setTimeout(() => finish(null, 'timeout'), timeoutMs);
        try {
            // Reuse the Sources session so cookies/clearance from the in-app browser carry over.
            // Don't throttle (challenges need to finish), and show the window right away since some hosts close or fail otherwise.
            win = new BrowserWindow({
                show: managedHandoffVisible,
                width: humanVerification ? 680 : 1200,
                height: humanVerification ? 560 : 800,
                autoHideMenuBar: true,
                skipTaskbar: humanVerification,
                // Separate top-level window: as a child of the frameless launcher, Windows can hide it mid-challenge.
                parent: humanVerification && mainWindow && !mainWindow.isDestroyed()
                    ? mainWindow
                    : !managedHandoffVisible && mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
                webPreferences: {
                    // Never reuse the Sources webview's cookies while presenting a
                    // different browser identity to a challenge. The fallback gets
                    // a fresh in-memory session for this single attempt.
                    partition: humanVerification ? `sail-verification-${crypto.randomUUID()}` : SOURCES_PARTITION,
                    nodeIntegration: false,
                    contextIsolation: true,
                    sandbox: true,
                    webSecurity: true,
                    backgroundThrottling: false
                }
            });
        } catch (e) {
            console.error('[download-resolver] Could not create the verification window: ' + String(e && e.message || e).slice(0, 240));
            return finish(null, 'window-create-error');
        }
        managedResolverWebContents.add(win.webContents.id);
        win.once('closed', () => finish(null, 'window-closed'));
        win.on('page-title-updated', event => {
            if (!win || win.isDestroyed() || !win.isVisible()) return;
            try { event.preventDefault(); win.setTitle('Sail Launcher — Complete download verification'); } catch (_) {}
        });
        sess = win.webContents.session;
        // Keep Sail's blocker active during verification too. Challenge resources
        // are explicitly exempted in isAdHost; ad networks and popunders are not.
        applyAdBlock(sess);
        const pageUrlAllowed = navUrl => {
            if (isAdHost(navUrl)) return false;
            if (typeof options.isAllowedPageUrl !== 'function') return true;
            try { return options.isAllowedPageUrl(new URL(navUrl)); } catch (_) { return false; }
        };
        const reportBlockedNavigation = navUrl => {
            if (typeof options.onBlockedNavigation !== 'function') return;
            try {
                const host = new URL(String(navUrl || '')).hostname.toLowerCase();
                if (!host || host === lastBlockedNavigationHost) return;
                lastBlockedNavigationHost = host;
                options.onBlockedNavigation(host);
            } catch (_) {}
        };
        // Keep pop-ups suppressed, but route an approved provider target into this same
        // isolated window so hosts using target=_blank can still reach will-download.
        win.webContents.setWindowOpenHandler(details => {
            const target = String(details && details.url || '');
            let acceptedMagnet = false;
            if (typeof options.acceptDownloadUrl === 'function' && /^magnet:/i.test(target)) {
                try { acceptedMagnet = !!options.acceptDownloadUrl(target); } catch (_) {}
            }
            if (acceptedMagnet) {
                finish({ url: target, name: '', headers: null, userAgent: browserUserAgent });
            } else if (pageUrlAllowed(target)) {
                setImmediate(() => {
                    if (!done && win && !win.isDestroyed()) win.loadURL(target).catch(() => {});
                });
            } else reportBlockedNavigation(target);
            return { action: 'deny' };
        });
        // never let the page bounce the main frame onto an ad/redirect
        win.webContents.on('will-navigate', (e, navUrl) => { if (!pageUrlAllowed(navUrl)) { try { e.preventDefault(); } catch (err) {} reportBlockedNavigation(navUrl); } });
        win.webContents.on('will-redirect', (e, navUrl) => { if (!pageUrlAllowed(navUrl)) { try { e.preventDefault(); } catch (err) {} reportBlockedNavigation(navUrl); } });
        downloadHandler = (e, item, downloadWebContents) => {
            if (downloadWebContents !== win.webContents) return;
            const fileUrl = item.getURL();
            let fname = '';
            try { fname = item.getFilename() || ''; } catch (err) {}
            // ignore ad/redirect/non-file payloads
            let accepted = !isAdHost(fileUrl) && !/\.(html?|php)(\?|#|$)/i.test(fileUrl) && !/^download$/i.test(fname);
            if (accepted && typeof options.acceptDownloadUrl === 'function') {
                try { accepted = !!options.acceptDownloadUrl(fileUrl); } catch (_) { accepted = false; }
            }
            if (!accepted) { try { item.cancel(); } catch (err) {} return; }
            try { item.pause(); } catch (_) {}
            // Attach only cookies scoped to the captured transfer URL. Reading
            // cookies for the source page and forwarding them to a separate CDN
            // would leak provider-session state across origins.
            sess.cookies.get({ url: fileUrl }).then((cookies) => {
                const cookieHeader = (cookies || []).map(c => `${c.name}=${c.value}`).join('; ');
                try { item.cancel(); } catch (err) {}
                finish({ url: fileUrl, name: fname, headers: cookieHeader ? { Cookie: cookieHeader } : null, userAgent: browserUserAgent });
            }).catch(() => { try { item.cancel(); } catch (err) {} finish({ url: fileUrl, name: fname, headers: null, userAgent: browserUserAgent }); });
        };
        sess.on('will-download', downloadHandler);
        // Keep Electron's real identity intact in the last-resort fallback. Stripping
        // only the UA token leaves Sec-CH-UA/navigator.userAgentData inconsistent and
        // causes Cloudflare to reject an otherwise valid human interaction.
        browserUserAgent = String(win.webContents.getUserAgent() || DL_UA)
            .replace(/[\r\n]/g, '')
            .trim()
            .slice(0, 512) || DL_UA;
        // retry clicking as the page/SPA settles (some hosts render the button late)
        const tryClick = () => {
            if (done || !win || win.isDestroyed()) return;
            const clickExpression = String(options.clickExpression || INTERCEPT_CLICK_JS);
            win.webContents.executeJavaScript(clickExpression, true).then(result => {
                if (result && result.linkHealth === HEALTH_STATES.DOWN) return finish(result, 'provider-down');
                const activated = result === true || !!(result && result.postVerificationControlActivated === true);
                if (activated && humanVerification && verificationReported
                    && options.hideOnVerification === true && win && !win.isDestroyed() && win.isVisible()) {
                    if (hideTimer) clearTimeout(hideTimer);
                    hideTimer = setTimeout(() => {
                        if (done || !win || win.isDestroyed()) return;
                        try { win.hide(); } catch (_) {}
                    }, 150);
                }
                const resultUrl = typeof result === 'string' ? result : result && result.url;
                if (typeof resultUrl !== 'string' || !/^magnet:\\?xt=urn:btih:/i.test(resultUrl)) return;
                if (typeof options.acceptDownloadUrl === 'function') {
                    try { if (!options.acceptDownloadUrl(resultUrl)) return; } catch (_) { return; }
                }
                finish({ url: resultUrl, name: '', headers: null, userAgent: browserUserAgent });
            }).catch(() => {});
        };
        const checkVerification = () => {
            if (!humanVerification || done || !win || win.isDestroyed()) return;
            const verificationStateExpression = String(options.verificationStateExpression || `(function(){
                var token=document.querySelector('input[name="cf-turnstile-response"],textarea[name="cf-turnstile-response"],input[name="h-captcha-response"],textarea[name="h-captcha-response"],textarea[name="g-recaptcha-response"]');
                var gate=document.querySelector('.cf-turnstile,iframe[src*="challenges.cloudflare.com"],.h-captcha,.g-recaptcha,[data-sitekey]');
                var providerReady=globalThis.dlCleared===true||(typeof globalThis.turnstileToken==='string'&&!!globalThis.turnstileToken.trim());
                var verified=providerReady||!!(token&&String(token.value||token.getAttribute('value')||'').trim());
                var text=String(document.body&&document.body.innerText||'').slice(0,20000);
                var failed=/\\bverification failed\\b|\\bchallenge failed\\b|\\bverification expired\\b/i.test(text);
                if(gate&&!verified&&!window.__sailVerificationCentered){
                    window.__sailVerificationCentered=true;
                    try{gate.scrollIntoView({block:'center',inline:'center',behavior:'auto'});}catch(e){}
                }
                return {verified:verified,gatePresent:!!gate,failed:failed};
            })()`);
            win.webContents.executeJavaScript(verificationStateExpression, true).then(async state => {
                if (!state || done || !win || win.isDestroyed()) return;
                if (!state.verified) {
                    if (verificationNeedsAttention(state, verificationReported)) {
                        verificationReported = false;
                        await win.webContents.executeJavaScript('globalThis.__sailHumanVerificationComplete=false;true', true).catch(() => {});
                        if (done || !win || win.isDestroyed()) return;
                        try { win.show(); win.focus(); } catch (_) {}
                        if (typeof options.onVerificationNeedsAttention === 'function') {
                            try { options.onVerificationNeedsAttention(); } catch (_) {}
                        }
                    }
                    return;
                }
                // The provider may remove the challenge widget before revealing its
                // real download button. Persist the accepted state for the clicker so
                // it does not mistake that post-verification render for a fresh gate.
                await win.webContents.executeJavaScript('globalThis.__sailHumanVerificationComplete=true;true', true).catch(() => {});
                if (done || !win || win.isDestroyed()) return;
                if (!verificationReported) {
                    verificationReported = true;
                    if (typeof options.onVerificationComplete === 'function') {
                        try { options.onVerificationComplete(); } catch (_) {}
                    }
                }
                // Advance the host's post-verification download control. tryClick hides
                // only after it actually activates that control, so a rejected token can
                // return to the visible handoff instead of looping invisibly.
                tryClick();
            }).catch(() => {});
        };
        win.webContents.on('did-finish-load', () => setTimeout(tryClick, 1500));
        clicker = setInterval(tryClick, 3500);
        if (humanVerification) {
            win.webContents.on('did-finish-load', () => setTimeout(checkVerification, 100));
            verificationWatcher = setInterval(checkVerification, 200);
        }
        const loadOptions = { ...(options.loadOptions || {}) };
        if (options.referrer && !loadOptions.httpReferrer) loadOptions.httpReferrer = options.referrer;
        const revealVerificationWindow = () => {
            if (revealTimer) { clearTimeout(revealTimer); revealTimer = null; }
            if (done || !win || win.isDestroyed()) return;
            try {
                win.setTitle('Sail Launcher — Complete download verification');
                win.show();
                win.focus();
            } catch (_) {}
        };
        if (managedHandoffVisible) {
            // Start this clock before navigation. Provider challenges can keep
            // loadURL pending, which previously hid the only window the user
            // could use to finish verification.
            if (revealAfterMs) revealTimer = setTimeout(revealVerificationWindow, revealAfterMs);
            // A provider may call window.close() after a failed/blocked navigation.
            // Keep the user-owned verification handoff open; the title-bar close
            // button still closes the BrowserWindow normally.
            win.webContents.on('close', event => {
                if (done || !win || win.isDestroyed()) return;
                try { event.preventDefault(); } catch (_) {}
                revealVerificationWindow();
            });
        }
        win.loadURL(url, loadOptions).catch(() => {
            // Chromium rejects some provider challenge/error responses before the
            // reveal timer fires. Keep the managed handoff visible so this never
            // collapses into a silent "browser step" error again.
            if (!managedHandoffVisible) return finish(null);
            revealVerificationWindow();
        });
    });
}

function managedHostUrlAllowed(provider, value, sourceUrl) {
    const raw = String(value || '');
    if (/^magnet:\?xt=urn:btih:[A-Za-z0-9]{32,64}(?:&|$)/i.test(raw)) return provider === '1337x';
    if (provider === 'filekeeper') {
        const source = credentialFreeHttpsUrl(sourceUrl);
        if (!source || !FILEKEEPER_HOST_RE.test(new URL(source).hostname)) return false;
        return !!fileKeeperDownloadUrl(raw, source, new URL(source).hostname);
    }
    let parsed;
    try { parsed = new URL(raw); } catch (_) { return false; }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password
        || parsed.port && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase();
    if (provider === 'datanodes') return DATANODES_HOST_RE.test(host);
    if (provider === 'akirabox') return AKIRABOX_HOST_RE.test(host);
    if (provider === 'buzzheavier') return BUZZHEAVIER_HOST_RE.test(host);
    if (provider === 'fileditch') return FILEDITCH_HOST_RE.test(host);
    if (provider === 'rootz') {
        return ROOTZ_HOST_RE.test(host) && /^\/api\/files\/proxy-download\/[A-Za-z0-9_-]{8,128}\/?$/i.test(parsed.pathname);
    }
    if (provider === 'vikingfile') {
        return VIKINGFILE_HOST_RE.test(host) && /^\/download\//i.test(parsed.pathname);
    }
    if (provider === 'fuckingfast') {
        return FUCKINGFAST_HOST_RE.test(host) || BUZZHEAVIER_HOST_RE.test(host);
    }
    if (provider === 'multiup') {
        // MultiUp is a mirror index. Keep its interactive flow on MultiUp itself,
        // and permit only the established download providers it currently lists.
        // Unknown redirect/ad hosts remain blocked and never reach aria2.
        return /(^|\.)(?:multiup\.(?:io|org)|datanodes\.(?:to|net)|mediafire\.com|vikingfile\.com|vik1ngfile\.site|rootz\.so|buzzheavier\.com|bzzhr\.(?:to|co)|fuckingfast\.(?:co|com|net)|hexload\.com|mega\.nz|gofile\.io|1fichier\.com)$/i.test(host);
    }
    if (provider === '1337x') return X1337_HOST_RE.test(host) && /\.torrent$/i.test(parsed.pathname);
    if (provider === 'pixeldrain') return PIXELDRAIN_HOST_RE.test(host);
    return false;
}

function managedHostPageAllowed(provider, parsed, sourceUrl) {
    if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password
        || parsed.port && parsed.port !== '443') return false;
    if (provider === 'rootz' && ROOTZ_HOST_RE.test(parsed.hostname)) return true;
    if (provider === 'vikingfile' && VIKINGFILE_HOST_RE.test(parsed.hostname)) return true;
    if (managedHostUrlAllowed(provider, parsed.href, sourceUrl)) return true;
    try { return parsed.origin === new URL(sourceUrl).origin; } catch (_) { return false; }
}

// Hosts whose Cloudflare check is run by the installed browser on Linux (see linuxDownloads.browserTransfer).
const LINUX_BROWSER_DOWNLOAD_PROVIDERS = new Set(['fileditch']);

function managedHostInitialLoad(provider, rawUrl, referer) {
    let pageUrl = rawUrl;
    if (provider === 'akirabox') {
        try {
            const parsed = new URL(rawUrl);
            const id = parsed.pathname.split('/').filter(Boolean)[0] || '';
            if (/^[A-Za-z0-9_-]{4,128}$/.test(id)) {
                parsed.hostname = 'akirabox.to';
                parsed.pathname = `/${encodeURIComponent(id)}/file`;
                parsed.search = '';
                parsed.hash = '';
                pageUrl = parsed.href;
            }
        } catch (_) {}
    }
    return {
        url: pageUrl,
        loadOptions: {
            ...(referer ? { httpReferrer: referer } : {})
        }
    };
}

function managedHostResponseCapture(provider, rawUrl) {
    if (provider === 'fuckingfast') {
        return {
            captureResponseUrl(value) {
                try {
                    const parsed = new URL(value);
                    return FUCKINGFAST_HOST_RE.test(parsed.hostname) && /^\/f\/[A-Za-z0-9_-]{4,128}\/go\/?$/i.test(parsed.pathname);
                } catch (_) { return false; }
            },
            async handleResponse(response) {
                const captured = extractFuckingFastBrowserDownload(response, rawUrl);
                return captured ? { attachBrowserContext: true, value: captured } : null;
            }
        };
    }
    if (provider !== 'datanodes') return {};
    return {
        captureResponseUrl(value) {
            try {
                const parsed = new URL(value);
                return DATANODES_HOST_RE.test(parsed.hostname) && /^\/download\/?$/i.test(parsed.pathname);
            } catch (_) { return false; }
        },
        async handleResponse(response) {
            const captured = extractDataNodesBrowserDownload(response, rawUrl);
            if (!captured) {
                let candidate = '';
                try {
                    const payload = JSON.parse(String(response && response.body || ''));
                    candidate = payload && (payload.downloadUrl || payload.download_url || payload.url)
                        || payload && payload.data && (payload.data.downloadUrl || payload.data.download_url || payload.data.url)
                        || '';
                } catch (_) {}
                try {
                    const rejectedHost = new URL(candidate).hostname.toLowerCase();
                    console.warn('[download-resolver] DataNodes returned an unapproved transfer host: ' + rejectedHost);
                } catch (_) {}
                return null;
            }
            return {
                attachBrowserContext: true,
                value: captured
            };
        }
    };
}

async function resolveWithManagedHostBrowser(rawUrl, provider, referer, onProgress, signal = null) {
    const initial = managedHostInitialLoad(provider, rawUrl, referer);
    const reportProgress = label => {
        if (typeof onProgress !== 'function') return;
        try { onProgress(label); } catch (_) {}
    };
    const systemBrowser = findSystemChromiumExecutable();
    // Cloudflare's check on these hosts is unreliable while a debugger is attached to the page, so on Linux the
    // installed browser runs it and downloads the file itself (see linuxDownloads.browserTransfer).
    if (process.platform === 'linux' && LINUX_BROWSER_DOWNLOAD_PROVIDERS.has(provider) && systemBrowser) {
        reportProgress('Opening your browser for the verification check…');
        return [{ kind: 'browser', name: '', assisted: { url: initial.url, referer: referer || '', provider } }];
    }
    reportProgress('Waiting for the secure verification window…');
    console.info('[download-resolver] Opening a visible ' + provider + ' verification handoff in '
        + (systemBrowser ? 'the system browser.' : 'the Electron fallback.'));
    let captured = await managedVerificationCoordinator.run(`${provider}:${rawUrl}`, async ownedSignal => {
        reportProgress('Verification window opened — complete the check there to continue…');
        if (systemBrowser) {
            try {
                let parentBounds = null;
                try {
                    if (mainWindow && !mainWindow.isDestroyed()) parentBounds = mainWindow.getBounds();
                } catch (_) {}
                const verificationResourceHosts = [
                    ...HUMAN_VERIFICATION_RESOURCE_HOSTS,
                    new URL(initial.url).hostname
                ];
                const systemCaptured = await resolveWithSystemChromium(initial.url, managedHostClickExpression(provider), {
                    executablePath: systemBrowser,
                    tempRoot: path.join(app.getPath('temp'), 'SailLauncherVerificationBrowser'),
                    timeoutMs: 120000,
                    visible: true,
                    appMode: true,
                    parentBounds,
                    captureDownloads: true,
                    observeVerification: true,
                    minimizeOnVerification: true,
                    onVerificationComplete: () => reportProgress('Verification accepted — waiting for the host to prepare the file…'),
                    onVerificationNeedsAttention: () => reportProgress('The host rejected or reset that verification — the check is ready to try again…'),
                    onBlockedPopup: () => reportProgress('Blocked an off-site ad pop-up — still waiting for the real provider download…'),
                    blockedHosts: adBlockEnabled ? AD_BLOCK_HOSTS : [],
                    allowedResourceHosts: verificationResourceHosts,
                    navigationReferrer: referer,
                    isAllowedUrl: parsed => managedHostPageAllowed(provider, parsed, rawUrl),
                    acceptDownloadUrl: value => managedHostUrlAllowed(provider, value, rawUrl),
                    captureRequestUrl: value => managedHostTransferRequest(provider, value, rawUrl),
                    // FuckingFast /dl URLs are single-use. Capture the main-frame
                    // request before Chromium sends it so aria2 gets the first and
                    // only transfer attempt instead of an already-consumed token.
                    interceptTransferRequests: provider === 'fuckingfast',
                    acceptResult: value => value && (value.linkHealth === HEALTH_STATES.DOWN
                        || managedHostUrlAllowed(provider, value.url, rawUrl)),
                    ...managedHostVerificationOptions(provider),
                    ...managedHostResponseCapture(provider, rawUrl),
                    signal: ownedSignal
                });
                if (systemCaptured) return systemCaptured;
                if (provider === 'fuckingfast') {
                    reportProgress('FuckingFast did not return a file after that verification — no second verification window was opened.');
                    return null;
                }
                reportProgress('The system browser did not return a file — trying Sail’s in-app handoff…');
            } catch (error) {
                if (error && error.name === 'AbortError') throw error;
                console.warn('[download-resolver] System-browser verification failed: '
                    + String(error && error.message || error).slice(0, 240));
                if (provider === 'fuckingfast') {
                    reportProgress('The FuckingFast handoff failed — no second verification window was opened.');
                    return null;
                }
                reportProgress('The system browser handoff failed — trying Sail’s in-app handoff…');
            }
        }
        return interceptDownload(initial.url, 120000, {
            loadOptions: initial.loadOptions,
            revealAfterMs: ['datanodes', 'akirabox', 'buzzheavier', 'fileditch', 'fuckingfast', 'multiup', '1337x', 'rootz', 'vikingfile'].includes(provider) ? 1200 : 0,
            humanVerification: true,
            hideOnVerification: true,
            clickExpression: managedHostClickExpression(provider),
            onVerificationComplete: () => reportProgress('Verification accepted — waiting for the host to prepare the file…'),
            onVerificationNeedsAttention: () => reportProgress('The host rejected or reset that verification — the check is ready to try again…'),
            onBlockedNavigation: () => reportProgress('Blocked an off-site ad redirect — still waiting for the real provider download…'),
            isAllowedPageUrl: parsed => managedHostPageAllowed(provider, parsed, rawUrl),
            acceptDownloadUrl: value => managedHostUrlAllowed(provider, value, rawUrl),
            ...managedHostVerificationOptions(provider),
            signal: ownedSignal
        });
    }, { signal });
    if (captured && captured.linkHealth === HEALTH_STATES.DOWN) {
        throw buildLinkDownError(rawUrl, captured.healthReason || `${provider}-page-reports-down`);
    }
    if (provider === 'datanodes' && captured
        && captured.transferAuthority === DATANODES_BROWSER_TRANSFER_AUTHORITY) {
        reportProgress('DataNodes returned a file link — confirming the transfer…');
        captured = await validateDataNodesBrowserTransfer(captured, {
            request: dlRequest,
            userAgent: DL_UA,
            acceptUrl: value => !isAdHost(value)
        });
        if (!captured) {
            reportProgress('DataNodes returned a non-file or blocked destination — choose another mirror.');
            return null;
        }
    }
    const capturedAllowed = captured && (managedHostUrlAllowed(provider, captured.url, rawUrl)
        || provider === 'datanodes' && captured.transferAuthority === DATANODES_BROWSER_TRANSFER_AUTHORITY
            && captured.validatedTransfer === true);
    if (!capturedAllowed) return null;
    reportProgress('File link captured — starting the download…');
    if (captured.url.startsWith('magnet:')) {
        return [{ url: captured.url, name: captured.name || 'Torrent download', kind: 'magnet', maxConn: 1 }];
    }
    let pageUrl = rawUrl;
    try {
        const candidate = new URL(captured.pageUrl || rawUrl);
        if (managedHostPageAllowed(provider, candidate, rawUrl)) pageUrl = candidate.href;
    } catch (_) {}
    const browserUserAgent = String(captured.userAgent || DL_UA).replace(/[\r\n]/g, '').slice(0, 512);
    const headers = [`Referer: ${pageUrl}`, `User-Agent: ${browserUserAgent}`];
    const capturedCookie = Array.isArray(captured.cookies)
        ? captured.cookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; ')
        : captured.headers && captured.headers.Cookie;
    const cookie = String(capturedCookie || '').replace(/[\r\n]/g, '');
    if (cookie) headers.push(`Cookie: ${cookie}`);
    const managedFile = {
        url: captured.url,
        name: captured.name || '',
        kind: 'http',
        maxConn: ['buzzheavier', 'fuckingfast', 'datanodes'].includes(provider) ? 1 : 16,
        headers
    };
    if (provider === 'fuckingfast') {
        try {
            const transfer = new URL(captured.url);
            console.info('[download-resolver] FuckingFast transfer captured: host=' + transfer.hostname
                + ' path=' + (transfer.pathname.split('/').filter(Boolean)[0] || '/')
                + ' pathLength=' + transfer.pathname.length
                + ' queryLength=' + transfer.search.length
                + ' urlLength=' + captured.url.length
                + ' cookies=' + (cookie ? 'yes' : 'no'));
        } catch (_) {}
        managedFile.requiresFreshVerification = true;
        managedFile.disableIpv6 = true;
        if (await managedTransferNeedsDnsFallback(captured.url)) {
            managedFile.dnsServers = BUZZHEAVIER_FALLBACK_DNS.slice();
        }
    }
    if (provider === 'buzzheavier') {
        managedFile.resumeAcrossFreshUrl = true;
        if (await managedTransferNeedsDnsFallback(captured.url)) {
            managedFile.dnsServers = BUZZHEAVIER_FALLBACK_DNS.slice();
        }
    }
    return [managedFile];
}

// Find the most likely game executable in a folder, ignoring installers/redists.
// `gameName` (optional) biases selection toward an exe whose name matches the title.
function findGameExe(dir, gameName) {
    // Hard excludes - these are never a game launcher. `setup`/`installer` stay excluded
    // in every tier so a repack's setup.exe can never become the launch target.
    const skip = /(unins|setup|vc_?redist|vcredist|dxsetup|directx|dotnet|dotnetfx|oalinst|redist|crashreport|crashhandler|uninstall|launcher_settings|notification_helper|quicksfv|sfv|installer)/i;
    // Soft excludes - usually not the main game, but allowed as a last resort.
    const soft = /(config|settings|editor|server|benchmark|cleanup|dxdiag|prereq|helper|report)/i;
    const exes = [];
    const walk = (d, depth) => {
        if (depth > 10) return;
        let entries;
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
        for (const ent of entries) {
            const full = path.join(d, ent.name);
            if (ent.isSymbolicLink()) continue;
            if (ent.isDirectory()) { walk(full, depth + 1); continue; }
            if (!ent.name.toLowerCase().endsWith('.exe')) continue;
            // ignore repack helper exes tucked in an MD5/checksum folder
            if (/[\\/]md5[\\/]/i.test(full)) continue;
            let size = 0;
            try { size = fs.statSync(full).size; } catch (e) {}
            exes.push({ name: ent.name, full, size, hard: skip.test(ent.name), soft: soft.test(ent.name) });
        }
    };
    walk(dir, 0);
    if (!exes.length) return null;
    const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const target = norm(gameName);
    // Tier 1: real game exes (not installers/redists). Tier 2 (relaxed) recovers games
    // whose launcher tripped a soft keyword - but still never an installer/uninstaller.
    let pool = exes.filter(e => !e.hard);
    if (!pool.length) return null;
    pool.sort((a, b) => {
        const am = target && norm(a.name).includes(target) ? 1 : 0;
        const bm = target && norm(b.name).includes(target) ? 1 : 0;
        if (am !== bm) return bm - am;                 // name matches the game → strongly preferred
        if (a.soft !== b.soft) return a.soft ? 1 : -1; // demote config/editor/launcher helpers
        return b.size - a.size;                        // otherwise the biggest exe wins
    });
    return pool[0].full;
}

function findArchives(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return []; }
    const primaries = [];
    for (const en of entries) {
        // Recurse into non-underscore subdirs (handles torrent root folders)
        if (en.isDirectory() && !en.name.startsWith('_')) {
            primaries.push(...findArchives(path.join(dir, en.name)));
            continue;
        }
        if (!en.isFile()) continue;
        const f = en.name, low = f.toLowerCase();
        // skip non-first split parts
        if (/\.part(?!0*1\.)\d+\.rar$/i.test(f)) continue;          // part2.rar, part3.rar...
        if (/\.part(?!0*1\.)\d+\.zip$/i.test(f)) continue;           // part2.zip, part3.zip...
        if (/\.(r\d{2}|z\d{2})$/i.test(f)) continue;                 // .r00/.z01 split volumes
        if (/\.\d{3}$/.test(f) && !/\.001$/.test(f)) continue;       // .002, .003 ... keep .001
        if (/\.(zip|rar|7z)$/i.test(low) || /\.7z\.001$/i.test(low) || /\.zip\.001$/i.test(low)) {
            primaries.push(path.join(dir, f));
        }
    }
    return primaries;
}

// Extract a .rar via node-unrar-js (pure-JS, supports RAR4 AND RAR5). The bundled
// 7za.exe ships without the RAR codec - it can't open any .rar ("Cannot open the
// file as archive", exit 2) - so SteamRIP/SteamGG rars must go through unrar instead.
async function extractRar(archivePath, destDir, work) {
    if (work) await work.checkpoint();
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    await runOwnedWorker(ARCHIVE_EXTRACT_WORKER, {
        archivePath,
        targetPath: destDir
    }, work);
    if (work) await work.checkpoint();
    return destDir;
}

async function extractArchive(archivePath, destDir, work) {
    if (work) await work.checkpoint();
    if (/\.rar$/i.test(archivePath)) {
        // RAR (incl. RAR5) - 7za can't do these at all; use node-unrar-js.
        return extractRar(archivePath, destDir, work).catch((e) => {
            console.error('[extract] unrar failed for', archivePath, '-', e && e.message);
            throw e;
        });
    }
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    const binaryPath = _7z.getConfig().binaryPath;
    try {
        await runOwnedChildProcess(binaryPath, ['x', archivePath, `-o${destDir}`, '-y'], work);
        if (work) await work.checkpoint();
        return destDir;
    } catch (err) {
        console.error('[extract] 7-Zip failed for', archivePath, '-', err && err.message);
        if (!/\.zip$/i.test(archivePath)) throw err;
        if (work) await work.checkpoint();
        try {
            // The names travel as data, never as part of the command: a download chooses its own file name.
            const { file, args, options } = createArchivePowerShellInvocation('expand', archivePath, destDir);
            await runOwnedChildProcess(file, args, work, { spawnOptions: options });
            if (work) await work.checkpoint();
            return destDir;
        } catch (fallbackError) {
            throw new Error('7-Zip: ' + (err && err.message || 'failed') + ' | Expand-Archive: ' + (fallbackError && fallbackError.message || 'failed'));
        }
    }
}

// Read the leading bytes of a file and return the archive extension its magic
// number indicates (zip/rar/7z), or '' if it isn't a recognised archive.
function sniffArchiveExt(file) {
    let fd;
    try {
        fd = fs.openSync(file, 'r');
        const buf = Buffer.alloc(8);
        const n = fs.readSync(fd, buf, 0, 8, 0);
        if (n < 4) return '';
        // ZIP: "PK" 03 04 (local file), also 05 06 (empty) / 07 08 (spanned)
        if (buf[0] === 0x50 && buf[1] === 0x4B && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07)) return 'zip';
        // RAR: "Rar!" 1A 07
        if (buf[0] === 0x52 && buf[1] === 0x61 && buf[2] === 0x72 && buf[3] === 0x21) return 'rar';
        // 7z: 37 7A BC AF 27 1C
        if (buf[0] === 0x37 && buf[1] === 0x7A && buf[2] === 0xBC && buf[3] === 0xAF) return '7z';
        return '';
    } catch (e) { return ''; }
    finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch (e) {} } }
}

// Debrid links (like SteamRIP) often save without an extension, so findArchives() misses them
// and they never get extracted. Check the magic bytes and add the right extension.
function normalizeArchiveExtensions(dir, depth) {
    if ((depth || 0) > 4) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const en of ents) {
        if (en.isDirectory()) { if (!en.name.startsWith('_')) normalizeArchiveExtensions(path.join(dir, en.name), (depth || 0) + 1); continue; }
        if (!en.isFile()) continue;
        const name = en.name;
        if (/^_cover\./i.test(name)) continue;
        // Leave anything that already carries an archive/installer/media/control extension -
        // only truly extension-less (or opaque) blobs are candidates for sniffing.
        if (/\.(zip|rar|7z|bin|iso|exe|msi|cab|pkg|001|002|003|004|005|part\d+|r\d{2}|z\d{2}|aria2|tmp)$/i.test(name)) continue;
        const full = path.join(dir, name);
        let size = 0; try { size = fs.statSync(full).size; } catch (e) { continue; }
        if (size < 1024) continue; // skip tiny/HTML error payloads
        const ext = sniffArchiveExt(full);
        if (!ext) continue;
        const target = full + '.' + ext;
        try { if (!fs.existsSync(target)) fs.renameSync(full, target); } catch (e) {}
    }
}

// Total size (bytes) of everything under a folder - used for soft install progress.
function dirSizeBytes(d, depth) {
    if (depth > 8) return 0;
    let total = 0, ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return 0; }
    for (const en of ents) {
        const full = path.join(d, en.name);
        if (en.isDirectory()) total += dirSizeBytes(full, (depth || 0) + 1);
        else { try { total += fs.statSync(full).size; } catch (e) {} }
    }
    return total;
}

// Run a FitGirl (InnoSetup) installer unattended into targetDir. These repacks
// support InnoSetup's silent switches; /VERYSILENT skips the custom UI, /DIR sets the
// destination. The installer may still raise a single UAC prompt if it needs admin.
function runSilentInstall(installerPath, targetDir, ctl, skipExtras, work) {
    return new Promise((resolve, reject) => {
        try { if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true }); } catch (e) {}
        // FitGirl installers need admin. The policy script saves the job, asks for UAC once, and only
        // touches its own installer process tree. skipExtras also skips FitGirl's post-install extras.
        // The installer music gets muted per app (ISimpleAudioVolume on its process + children), not
        // system-wide, so nothing needs restoring.
        const extras = skipExtras ? ' /NOICONS /TASKS=""' : '';
        const innoArgs = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /NOCANCEL /SP-' + extras;

        // Build a self-contained PS1 that handles mute + elevated run in one shot.
        // Written to a temp file to avoid command-line escaping of the here-string.
        let psScript;
        try {
            psScript = fs.readFileSync(path.join(__dirname, 'runtime', 'fitGirlInstaller.ps1'), 'utf8');
        } catch (error) {
            return reject(new Error('FitGirl installer policy could not be loaded: ' + error.message));
        }
        // Fail fast (with a clear message) if the installer the caller handed us is missing,
        // rather than spawning PowerShell only to hit LAUNCH_FAIL.
        if (!installerPath || !fs.existsSync(installerPath)) {
            return reject(new Error('Installer not found: ' + installerPath));
        }
        const jobStamp = Date.now() + '_' + crypto.randomBytes(6).toString('hex');
        const tmpFile = path.join(process.env.TEMP || process.env.TMP || path.dirname(installerPath), 'sail_inst_' + jobStamp + '.ps1');
        const launchGate = tmpFile + '.launch';
        const statusFile = tmpFile + '.status';
        const innoLogFile = tmpFile + '.inno.log';
        // Write WITH a UTF-8 BOM so Windows PowerShell 5.1 decodes the script as UTF-8 (it
        // falls back to the ANSI code page for BOM-less files). The dynamic paths now travel
        // via env vars below, but the BOM is cheap belt-and-suspenders.
        try { fs.writeFileSync(tmpFile, '﻿' + psScript, 'utf8'); }
        catch (e) { return reject(e); }

        let proc;
        // Pass the Unicode paths as env vars - Windows hands these to the child as UTF-16, so a
        // game folder with accents / apostrophes / CJK characters reaches PowerShell intact.
        const psEnv = Object.assign({}, process.env, {
            SAIL_INSTALLER: installerPath,
            SAIL_TARGET: targetDir,
            SAIL_ARGS: innoArgs,
            SAIL_LAUNCH_GATE: launchGate,
            SAIL_MUTE_FLAG: path.join(app.getPath('userData'), '.installer_mute'),
            SAIL_PRIORITY_FLAG: path.join(app.getPath('userData'), '.installer_low_priority'),
            SAIL_SKIP_REDIST: skipExtras ? '1' : '0',
            SAIL_STATUS_FILE: statusFile,
            SAIL_INNO_LOG: innoLogFile,
            SAIL_ELEVATED: '0'
        });
        try { proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmpFile], { windowsHide: true, env: psEnv }); }
        catch (e) { try { fs.unlinkSync(tmpFile); } catch (er) {} return reject(e); }
        ctl.proc = proc;
        Promise.resolve(work && work.setStop(() => { try { proc.kill(); } catch (_) {} })).catch(() => {});
        // Capture the watcher's diagnostic output (LAUNCH/ROOT/PHASE1/DONE lines). Mirrored to
        // the console AND a log file next to the install so a failed auto-install is debuggable.
        let psOut = '';
        let launchAuthorized = false;
        const inspectInstallerOutput = () => {
            if (launchAuthorized || !psOut.includes('READY_TO_LAUNCH')) return;
            launchAuthorized = true;
            Promise.resolve().then(async () => {
                if (work) {
                    await work.checkpoint();
                    await work.markInstallerRunning();
                    await work.setStop(null);
                }
                fs.writeFileSync(launchGate, 'launch', { flag: 'wx' });
            }).catch(() => { try { proc.kill(); } catch (_) {} });
        };
        try { proc.stdout && proc.stdout.on('data', d => { psOut += d.toString(); inspectInstallerOutput(); }); } catch (e) {}
        try { proc.stderr && proc.stderr.on('data', d => { psOut += d.toString(); }); } catch (e) {}
        const cleanupInstallerPolicyFiles = () => {
            for (const file of [tmpFile, launchGate, statusFile, innoLogFile]) {
                try { fs.unlinkSync(file); } catch (_) {}
            }
        };
        proc.on('error', (e) => { cleanupInstallerPolicyFiles(); reject(e); });
        proc.on('close', (code) => {
            let unpackError = '';
            try {
                const trimmed = psOut.trim();
                if (trimmed) console.log('[auto-install] ' + trimmed.replace(/\r?\n/g, ' | '));
                try {
                    const shown = fs.readFileSync(statusFile, 'utf8').match(/^INSTALL_ERROR (.+)$/m);
                    if (shown) unpackError = shown[1].trim().slice(0, 200);
                } catch (_) {}
                let innoLog = '';
                try {
                    const raw = fs.readFileSync(innoLogFile);
                    innoLog = raw.subarray(0, 4 * 1024 * 1024).toString('utf8');
                } catch (_) {}
                fs.writeFileSync(path.join(path.dirname(targetDir), '_sail_install_log.txt'),
                    '[' + new Date().toISOString() + '] exit=' + code + '\r\n' + psOut
                    + (innoLog ? '\r\n[Inno Setup]\r\n' + innoLog : ''), 'utf8');
            } catch (e) {}
            cleanupInstallerPolicyFiles();
            Promise.resolve(work && work.markInstallerExited()).catch(() => {}).finally(() => {
                if (ctl.cancelled) return reject(new Error('Cancelled'));
                if (code === 1223) return reject(new Error('Windows permission prompt was declined'));   // UAC cancelled
                if (unpackError) return reject(Object.assign(new Error(unpackError), { unpackFailed: true }));
                if (code !== 0) return reject(new Error('FitGirl installer failed with exit code ' + code));
                resolve(0);
            });
        });
    });
}

// FitGirl's setup.exe often unpacks a second installer to %TEMP% and exits right away, so
// waiting on the process says "done" way too early. Watch the game folder instead and call it
// done once it stops growing for a while (or failed if nothing was ever written).
async function waitForDirSettle(dir, ctl, onTick, work) {
    const interval = 2500;          // poll cadence
    const stableMs = 9000;          // size must hold steady this long to count as done
    const graceZeroMs = 30000;      // if NOTHING is written within this, treat as failed
    const maxMs = 90 * 60 * 1000;   // hard ceiling (huge repacks can take a while)
    let last = -1, stableFor = 0, waited = 0;
    while (waited < maxMs) {
        await new Promise(resolve => setTimeout(resolve, interval));
        if (ctl && ctl.cancelled) return;
        if (work) await work.checkpoint();
        let sz = 0;
        try { sz = await preparedDirectorySize(dir, work); }
        catch (error) {
            if (/cancelled/i.test(error && error.message || '')) throw error;
        }
        if (typeof onTick === 'function') { try { onTick(sz); } catch (e) {} }
        if (sz === 0) {
            if (waited >= graceZeroMs) return;   // installer wrote nothing → give up
        } else if (last >= 0 && Math.abs(sz - last) < 1024 * 1024) {
            stableFor += interval;
            if (stableFor >= stableMs) return;  // size held steady → install finished
        } else {
            stableFor = 0;
        }
        last = sz;
        waited += interval;
    }
}

// After a successful extraction, delete the source archive(s) we just unpacked so the
// download folder isn't left holding both the game AND its (often huge) original zip/rar.
// Only top-level archive files are removed - never the extracted _game folder or cover.
function deleteArchiveSources(dir) {
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    // primary archives + split-volume siblings (.zip/.7z .001/.002, .partN.rar, .r00/.z01)
    const ARCHIVE = /\.(zip|rar|7z|iso)$|\.(zip|7z)\.\d{3}$|\.part\d+\.rar$|\.r\d{2}$|\.z\d{2}$|\.\d{3}$/i;
    for (const en of ents) {
        if (!en.isFile()) continue;
        if (/^_cover\./i.test(en.name)) continue;
        if (ARCHIVE.test(en.name)) { try { fs.unlinkSync(path.join(dir, en.name)); } catch (e) {} }
    }
}

// SteamRIP zips come with extras (read_me, a "Visit SteamRIP" shortcut, _CommonRedist).
// Clean them out after extracting. Redist removal follows the skipRedist setting.
function cleanExtractedJunk(root, skipRedist) {
    (function walk(d, depth) {
        if (depth > 4) return;
        let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
        for (const en of ents) {
            const full = path.join(d, en.name);
            if (en.isDirectory()) {
                // _CommonRedist / CommonRedist / Redist / DirectX / _Redist bundles
                if (skipRedist && /^_?(common[ _-]?)?redist$/i.test(en.name)) {
                    try { fs.rmSync(full, { recursive: true, force: true }); } catch (e) {}
                    continue;
                }
                walk(full, depth + 1);
                continue;
            }
            if (!en.isFile()) continue;
            const n = en.name;
            // internet shortcuts (Visit SteamRIP.url, etc.)
            if (/\.url$/i.test(n)) { try { fs.unlinkSync(full); } catch (e) {} continue; }
            // SteamRIP readme / instructions notes (kept narrow so real game text isn't touched)
            if (/\.txt$/i.test(n) && /(read[ _-]?me|steamrip|instruction)/i.test(n)) { try { fs.unlinkSync(full); } catch (e) {} continue; }
        }
    })(root, 0);
}

// After a successful install, remove the downloaded repack (setup.exe + fg-*.bin +
// torrent subfolder + verify .bat etc.), keeping only the installed game folder and cover.
function cleanRepackSource(dir, keepDir) {
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const en of ents) {
        const full = path.join(dir, en.name);
        if (full === keepDir) continue;
        if (/^_cover\./i.test(en.name)) continue;
        try { fs.rmSync(full, { recursive: true, force: true }); } catch (e) {}
    }
}

// Tells the page how far an install is: what is written so far against the size the source gives for the
// installed game, then the file check. Without a known size there is no percentage to show.
function createInstallProgress(wc, id, target, expectedBytes) {
    const expected = Number(expectedBytes) > 0 ? Number(expectedBytes) : 0;
    let polling = false;
    const send = (phase, percent, label, extra = {}) => wc.send('download-progress', {
        id, state: 'installing', phase, percent, label, phaseBytes: 0, phaseTotal: 0, ...extra
    });
    // The setup can write a little more or less than the page says, so 100% is only for "done".
    const share = (done, total) => total > 0 ? Math.max(0, Math.min(99, Math.floor(done * 100 / total))) : null;
    const unpacked = (bytes, label) => send('unpack', share(bytes, expected), label, { phaseBytes: bytes, phaseTotal: expected });
    return {
        starting: () => send('unpack', null, 'Starting the installer — approve the Windows admin prompt if it appears…'),
        async watch() {
            polling = true;
            while (polling) {
                let bytes = 0;
                try { bytes = await preparedDirectorySize(target, null); } catch (_) {}
                if (!polling) return;
                if (bytes > 0) unpacked(bytes, expected
                    ? 'Unpacking the game… ' + browserBytes(bytes) + ' of about ' + browserBytes(expected)
                    : 'Unpacking the game… ' + browserBytes(bytes) + ' written');
                await new Promise(resolve => setTimeout(resolve, 1500));
            }
        },
        stop() { polling = false; },
        finishing: bytes => send('unpack', null, 'Finishing up… ' + browserBytes(bytes) + ' installed'),
        checking: progress => send('check', share(progress.doneBytes, progress.totalBytes),
            'Checking the game files… ' + progress.done + ' of ' + progress.total,
            { phaseBytes: progress.doneBytes, phaseTotal: progress.totalBytes }),
        failedCheck: label => send('unpack', null, label)
    };
}

function lowPriorityInstall() {
    try { return fs.readFileSync(path.join(app.getPath('userData'), '.installer_low_priority'), 'utf8').trim() === '1'; }
    catch (_) { return false; }
}

// Runs the repack's setup, waits until the game is there and checks its files. Fills in `result`.
async function installRepack(jobRef, dir, result, opts, ctl, progress, target) {
    const setupPath = result.exePath;
    progress.starting();
    progress.watch().catch(() => {});
    try {
        const exe = await downloadWork.run(jobRef, { type: 'installer', state: 'launching_installer' }, async work => {
            // Blocks until the orphaned InnoSetup child (setup.tmp) has fully exited, so the game files are
            // already written when it returns.
            await runSilentInstall(setupPath, target, ctl, opts.skipRedist !== false, work);
            await work.checkpoint();
            progress.stop();
            // A short settle catches any trailing writes (shortcuts, config) flushed in the
            // last moment after the installer process exited.
            await waitForDirSettle(target, ctl, progress.finishing, work);
            await work.checkpoint();
            // The exe occasionally lands a beat after the final byte - retry a couple times.
            let found = (await scanDownloadedPayload(target, opts.gameName, work)).exePath;
            for (let t = 0; !found && t < 3; t++) {
                await new Promise(r => setTimeout(r, 3000));
                await work.checkpoint();
                found = (await scanDownloadedPayload(target, opts.gameName, work)).exePath;
            }
            if (found) {
                await work.checkpoint();
                try {
                    result.fileCheck = await runDownloadPreparation('verify-install', target, work, { gentle: lowPriorityInstall() },
                        state => { if (state.total && !ctl.cancelled) progress.checking(state); });
                } catch (error) {
                    if (ctl.cancelled || /cancelled/i.test(error.message)) throw error;
                    console.error('The installed files could not be checked:', error.message);
                }
                await work.checkpoint();
                // With damaged files, the setup is kept to run it again.
                if (!installedFileProblem(result)) await runDownloadPreparation('clean-repack-source', dir, work, { keepDir: target });
            }
            return found;
        });
        if (exe) {
            result.exePath = exe;
            result.folder = target;
            result.needsInstall = false;
            result.installed = true;
        } else {
            // Installer ran but we couldn't find a game exe - keep the repack so
            // the user can install it manually; report it instead of faking success.
            // Clear exePath so setup.exe is never handed back as the launch target.
            result.installFailed = true;
            result.exePath = '';
            await checkFailedInstall(jobRef, setupPath, result, null, progress.failedCheck);
        }
    } catch (error) {
        progress.stop();
        if (ctl.cancelled || /cancelled/i.test(error.message)) throw error;
        result.installFailed = true;
        result.exePath = '';
        await checkFailedInstall(jobRef, setupPath, result, error, progress.failedCheck);
    }
}

async function postProcessDownload(job, dir, opts) {
    return downloadWork.run(job, { type: 'post-processing', state: 'post_processing' }, work => postProcessDownloadBody(dir, opts, work));
}

async function runDownloadPreparation(operation, dir, work, extra = {}, onProgress = null) {
    return runOwnedWorker(DOWNLOAD_PREPARATION_WORKER, Object.assign({ operation, dir }, extra), work, { onProgress });
}

async function scanDownloadedPayload(dir, gameName, work) {
    return runDownloadPreparation('scan-payload', dir, work, { gameName: String(gameName || '') });
}

async function preparedDirectorySize(dir, work) {
    const result = await runDownloadPreparation('directory-size', dir, work);
    return Number(result && result.bytes) || 0;
}

async function postProcessDownloadBody(dir, opts, work) {
    await work.checkpoint();
    const result = {
        gameName: opts.gameName, folder: dir, exePath: '', cover: '', extracted: false,
        usable: false, junk: false, autoAdd: opts.autoAdd !== false, sourceId: opts.sourceId
    };
    // locate cover saved earlier
    try {
        const coverFile = fs.readdirSync(dir).find(f => /^_cover\./i.test(f));
        if (coverFile) result.cover = path.join(dir, coverFile);
    } catch (e) {}

    // Give extension-less downloads (debrid-resolved SteamRIP .zips, etc.) the right
    // archive extension by content, before we walk/detect - so they auto-extract.
    await work.checkpoint();
    if (opts.autoExtract !== false) {
        try { await runDownloadPreparation('normalize-archives', dir, work); }
        catch (error) {
            if (/cancelled/i.test(error && error.message || '')) throw error;
        }
    }

    // walk ALL payload files recursively (torrents/installers nest in a subfolder)
    const initialScan = await scanDownloadedPayload(dir, opts.gameName, work);
    const allFiles = initialScan.files.slice();
    const archives = initialScan.archives;

    let archiveValidationFailed = false;
    // Before extracting anything: are zip/7z archives intact, and is there room for what they unpack to?
    let extractPreflight = { ok: true };
    if (opts.autoExtract !== false && archives.length) {
        extractPreflight = await checkArchivesBeforeExtract({
            archives, destination: dir, sevenZip: _7z.getConfig().binaryPath, run: runOwnedChildProcess, work,
            listRar: (archive, owned) => runOwnedWorker(ARCHIVE_EXTRACT_WORKER, { operation: 'list', archivePath: archive }, owned)
                .then(listing => listing && listing.unpackedBytes)
        });
        if (!extractPreflight.ok) {
            archiveValidationFailed = true;
            result.warning = extractPreflight.message;
        }
    }
    if (opts.autoExtract !== false && archives.length && extractPreflight.ok) {
        const extractTo = path.join(dir, '_game');
        let extractErr = null;
        for (const arc of archives) {
            await work.checkpoint();
            try { await extractArchive(arc, extractTo, work); await work.checkpoint(); result.extracted = true; }
            catch (e) { await work.checkpoint(); extractErr = e; console.error('[postProcess] extraction failed for', arc, '-', e && e.message); /* leave archive in place */ }
        }
        // Strip SteamRIP/pre-installed filler (readme, .url shortcut, _CommonRedist) so the
        // library folder is just the game. Runs before findGameExe so a redist installer
        // exe can't be mistaken for the game.
        await work.checkpoint();
        if (result.extracted) {
            await runDownloadPreparation('clean-extracted-junk', extractTo, work, {
                skipRedist: opts.skipRedist !== false
            });
        }
        // Any extraction error leaves the download incomplete. Even when another archive in a
        // multi-part/multi-archive set extracted successfully, retain every source so the user
        // can retry or recover the failed portion instead of silently reporting a partial game.
        if (extractErr) {
            archiveValidationFailed = true;
            result.warning = 'Auto-extract failed: ' + extractErr.message + ' The archive is in the game folder — extract it manually.';
        }
        // The file list was taken before extracting, so re-scan the extracted folder: some repacks
        // put setup.exe + fg-*.bin inside a .rar, and without this the installer never runs.
        if (result.extracted) {
            const extractedScan = await scanDownloadedPayload(extractTo, opts.gameName, work);
            result.exePath = extractedScan.exePath || initialScan.exePath || '';
            allFiles.push(...extractedScan.files);
        }
    }
    await work.checkpoint();
    if (!result.exePath) result.exePath = initialScan.exePath || '';

    // Installer-style payloads (e.g. FitGirl: setup.exe + fg-*.bin parts, often in a
    // torrent subfolder) aren't auto-extractable but are a successful download - the
    // user runs the installer. Scan recursively.
    const redist = /(unins|vc_?redist|vcredist|dxsetup|directx|dotnet|dotnetfx|oalinst|quicksfv)/i;
    const hasBin = allFiles.some(f => /\.bin$/i.test(f.name) || /^fg-/i.test(f.name));
    // Locate the repack's real installer: a setup/install*.exe that isn't a redist/helper
    // and isn't tucked inside an MD5/checksum folder.
    const setupExe = allFiles.find(f => /(setup|install|installer)[^\\/]*\.exe$/i.test(f.name)
        && !redist.test(f.name) && !/[\\/]md5[\\/]/i.test(f.full));
    // A setup-named executable is installer evidence. An arbitrary utility .exe in a website
    // bundle is not; ordinary game executables are validated separately by findGameExe above.
    const installer = setupExe;
    // Pre-installed sources (SteamRIP etc.) have no setup.exe: pick the game exe and add it
    // straight to the library instead of running it as an installer.
    const preInstalled = /^(steamrip|steamgg)$/i.test(opts.sourceId || '');
    if (preInstalled) {
        // Already extracted above → result.exePath is the findGameExe pick. If that came back
        // empty (an oddly-named launcher), fall back to the best non-installer/redist exe so we
        // still hand back something playable rather than nothing.
        if (!result.exePath) {
            const gameExe = allFiles.find(f => /\.exe$/i.test(f.name)
                && !redist.test(f.name) && !/(setup|install|installer)[^\\/]*\.exe$/i.test(f.name) && !/[\\/]md5[\\/]/i.test(f.full));
            if (gameExe) result.exePath = gameExe.full;
        }
        // never set needsInstall for a pre-installed source
    }
    // FitGirl repacks ship as setup.exe + .bin parts → always treat as an install,
    // overriding any stray tiny helper .exe (e.g. QuickSFV) that findGameExe may have grabbed.
    else if (setupExe && hasBin) { result.exePath = setupExe.full; result.needsInstall = true; }
    else if (!result.exePath && installer) { result.exePath = installer.full; result.needsInstall = true; }

    // Make sure we actually got a game. Some hosts send bundles that extract fine but have no exe.
    // Archive-only is only okay in manual extraction mode.
    const hasValidatedPayload = !!result.exePath || !!installer || (opts.autoExtract === false && archives.length > 0);
    result.usable = !archiveValidationFailed && hasValidatedPayload;
    if (!result.usable) {
        // common failure: the host served an ad/redirect HTML page saved as "download"
        result.junk = allFiles.length === 0 || allFiles.every(f => /^download(\.|$)/i.test(f.name) || /\.(html?|php|txt)$/i.test(f.name));
        if (!result.junk && allFiles.length === 1 && allFiles[0].size < 100 * 1024) result.junk = true;
    }
    // Only remove originals after extraction completed without errors AND the extracted tree
    // contains validated game/installer evidence. This preserves archives for invalid content,
    // partial extraction failures, and manual archive mode.
    if (result.usable && opts.autoExtract !== false && result.extracted && !archiveValidationFailed) {
        await work.checkpoint();
        await runDownloadPreparation('delete-archive-sources', dir, work);
    }
    await work.checkpoint();
    return result;
}

// Generic repair bundles are not game payloads. Matches on filename or URL.
const DL_SKIP_FILE = /fix[_\s.-]*repair[_\s.-]*steam[_\s.-]*(v\d+[_\s.-]*)?generic|_repair_steam_|repair[_\s.-]*steam[_\s.-]*generic/i;

function safeOutName(name) {
    let s = (name || '').replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim();
    // Some debrid services return the filename twice ("Game.rarGame.rar"). Undo exact doubles
    // that end in an archive extension.
    const dup = s.match(/^(.+?\.(?:zip|rar|7z|bin|iso|001))\1$/i);
    if (dup) s = dup[1];
    return s.slice(0, 120);
}

function pauseForDownloadSize(ctl, opts, actualBytes) {
    const warning = DownloadSizeLogic.downloadSizeMismatch(opts.reportedDownloadBytes, actualBytes, opts.approvedDownloadSizeBytes);
    if (!warning || ctl.cancelled || ctl.paused) return false;
    ctl.sizeWarning = warning;
    ctl.paused = true;
    try { if (ctl.proc) ctl.proc.kill(); } catch (_) {}
    return true;
}

// Remove a partial file + aria2 control file so a retry starts fresh (needed when
// a single-use token URL can no longer be resumed).
function cleanPartial(dir, file) {
    try {
        if (file.relativePath) {
            const target = torrentDownloadTarget(dir, file.relativePath);
            [target.path, target.path + '.aria2'].forEach(p => { try { fs.unlinkSync(p); } catch (e) {} });
            return;
        }
        let nm = file.name;
        if (!nm) { try { nm = decodeURIComponent(file.url.split('?')[0].split('/').pop() || ''); } catch (e) {} }
        nm = safeOutName(nm);
        if (!nm) return;
        [path.join(dir, nm), path.join(dir, nm + '.aria2')].forEach(p => { try { fs.unlinkSync(p); } catch (e) {} });
    } catch (e) {}
}

function getAria2Pool(aria2, extraArgs = []) {
    if (!aria2Pool || aria2Pool.options.binPath !== aria2) {
        aria2Pool = new Aria2DaemonPool({ binPath: aria2, speedLimit: downloadSpeedLimitKiB || 0, held: downloadsHeldForGame, extraArgs });
    }
    return aria2Pool;
}

// Download a single resolved file through the shared aria2 daemon. Resolves when the file is
// complete, rejects otherwise. `file` is { url, kind, headers?, name? }. ctl.proc.kill() stops it.
async function runAria2Download(aria2, file, dir, opts, ctl, onProgress) {
    const torrentTarget = file.relativePath ? torrentDownloadTarget(dir, file.relativePath, { createDirectories: true }) : null;
    // Only pass a file name with a real extension. The link name is often just the host
    // ("fuckingfast.co"), so otherwise let aria2 use Content-Disposition.
    const VALID_EXT = /\.(zip|rar|7z|bin|iso|exe|msi|cab|pkg|001|002|003|004|005|part\d+|r\d{2}|z\d{2})$/i;
    const outName = safeOutName(file.name || '');
    let out = '';
    if (torrentTarget) out = torrentTarget.name;
    else if (file.kind !== 'magnet' && outName && VALID_EXT.test(outName)) out = outName;
    const pool = getAria2Pool(aria2);
    // Older renderers only send the limit with each download.
    if (downloadSpeedLimitKiB === null && opts.maxSpeed !== undefined) await pool.setSpeedLimit(Number(opts.maxSpeed) || 0);
    return runAria2RpcDownload({
        pool, file, ctl, onProgress, userAgent: DL_UA,
        target: { dir: torrentTarget ? torrentTarget.directory : dir, out },
        // Stop the owned transfer before asking the renderer. The paused path cannot
        // reach extraction or installation.
        onTotal: (totalBytes, doneBytes) => {
            // Each file's real size: is there room for what's left of it?
            ensureFreeSpace(dir, totalBytes - doneBytes, 'for this download');
            return !!opts.checkWholeDownloadSize && pauseForDownloadSize(ctl, opts, totalBytes);
        }
    });
}

function browserBytes(n) {
    return DownloadSizeLogic.formatBytes(n);
}

function browserGameName(fileName) {
    let s = String(fileName || 'Browser download').replace(/\.(zip|rar|7z|iso|torrent)$/i, '');
    s = s.replace(/[-_. ]*(steamrip|steamgg)(\.com|\.net)?/ig, '').replace(/[-_. ]+$/g, '').trim();
    return s || 'Browser download';
}

function unusedDownloadPath(dir, fileName) {
    const ext = path.extname(fileName);
    const stem = path.basename(fileName, ext);
    let dest = path.join(dir, fileName), n = 2;
    while (fs.existsSync(dest)) dest = path.join(dir, stem + ' (' + n++ + ')' + ext);
    return dest;
}

async function finishCapturedGameDownload(wc, id, dir, opts, ctl, job, steamMetadataPromise) {
    wc.send('download-progress', { id, state: 'processing', label: 'Extracting & preparing game...' });
    try {
        const res = await postProcessDownload(job, dir, opts);
        if (ctl.cancelled) throw new Error('Cancelled');
        if (res.usable && res.needsInstall && res.exePath && opts.autoInstall !== false) {
            await downloadJobDirectories.setState(job, 'installing');
            const installTarget = installerTargetForDownload(dir, res.exePath);
            await installRepack(job, dir, res, opts, ctl, createInstallProgress(wc, id, installTarget, opts.installedBytes), installTarget);
        }
        if (ctl.cancelled) throw new Error('Cancelled');
        if (!res.usable) {
            wc.send('download-error', { id, url: opts.url, needsBrowser: false,
                error: res.warning || 'This download did not contain a playable game or supported installer. The source may point to the wrong file. Choose another mirror.' });
            await retainDownloadJobError(job);
            return;
        }
        applyInstallerCompletionPolicy(res, opts);
        if (res.exePath && !fs.existsSync(res.exePath)) res.exePath = '';
        if (!res.exePath && !res.installFailed) {
            const finalRoot = (res.folder && fs.existsSync(res.folder)) ? res.folder : dir;
            try { res.exePath = (await scanDownloadedPayload(finalRoot, opts.gameName, null)).exePath || ''; } catch (e) {}
            if (!res.exePath && finalRoot !== dir) {
                try { res.exePath = (await scanDownloadedPayload(dir, opts.gameName, null)).exePath || ''; } catch (e) {}
            }
        }
        if (ctl.cancelled) throw new Error('Cancelled');
        const completed = await finishDownloadJob(job, res, steamMetadataPromise);
        wc.send('download-complete', Object.assign({ id }, completed));
    } catch (e) {
        if (ctl.cancelled || /cancelled/i.test(e.message)) return;
        await retainDownloadJobError(job);
        wc.send('download-error', {
            id,
            error: 'The downloaded bytes could not be validated or prepared: ' + String(e && e.message || 'Unknown processing error')
        });
    }
}

async function captureBrowserDownload(wc, item, webContentsId, intent) {
    if (!intent || !intent.job || !intent.continuation || !intent.options) {
        try { item.cancel(); } catch (e) {}
        return;
    }
    const preparedOpts = intent.options;
    const fileName = safeOutName(item.getFilename() || 'download') || 'download';
    const id = intent.job.id;
    const opts = Object.assign({}, preparedOpts, {
        id: intent.job.id,
        gameName: preparedOpts.gameName || browserGameName(fileName),
        sourceId: preparedOpts.sourceId || 'browser',
        url: (() => { try { return item.getURL(); } catch (e) { return preparedOpts.url || ''; } })()
    });
    const steamMetadataPromise = resolveSteamMetadataForDownload(opts.gameName, opts.sourceId);
    const job = intent.job;
    const continuation = intent.continuation;
    let dir;
    try {
        dir = await downloadJobDirectories.ensureDirectory(continuation);
    } catch (error) {
        try { item.cancel(); } catch (e) {}
        wc.send('download-error', { id, url: opts.url, needsBrowser: true, error: 'This download name or folder cannot be used.' });
        return;
    }
    const savePath = unusedDownloadPath(dir, fileName);
    const ctl = { proc: null, item, dir, cancelled: false, paused: false, browserCapture: true, job, continuation };
    await downloadJobDirectories.attachControl(continuation, ctl);
    const browserOperation = await downloadJobDirectories.beginOperation(continuation, {
        type: 'browser-download',
        state: 'downloading',
        stop: () => { try { item.cancel(); } catch (_) {} }
    });
    activeDownloads.set(id, ctl);
    item.setSavePath(savePath);
    item.resume();
    let coverPromise = Promise.resolve();
    if (opts.image && /^https?:/i.test(opts.image)) {
        let ext = '.jpg'; try { ext = path.extname(new URL(opts.image).pathname) || '.jpg'; } catch (e) {}
        coverPromise = dlHttpToFile(opts.image, path.join(dir, '_cover' + ext)).catch(() => {});
    }
    wc.send('browser-download-started', {
        id,
        gameName: String(opts.gameName || '').slice(0, 240),
        fileName,
        image: String(opts.image || '').slice(0, 4096),
        sourceId: String(opts.sourceId || 'browser').slice(0, 80),
        url: String(opts.url || '').slice(0, 8192)
    });
    let lastBytes = 0, lastAt = Date.now();
    item.on('updated', () => {
        if (ctl.cancelled) return;
        const now = Date.now();
        const received = item.getReceivedBytes();
        const total = item.getTotalBytes();
        const seconds = Math.max(0.1, (now - lastAt) / 1000);
        const speedBytes = Math.max(0, received - lastBytes) / seconds;
        const percent = total > 0 ? Math.min(100, Math.round(received / total * 100)) : 0;
        const eta = total > received && speedBytes > 0 ? Math.ceil((total - received) / speedBytes) : 0;
        wc.send('download-progress', {
            id, state: ctl.paused ? 'paused' : 'downloading', percent,
            downloaded: browserBytes(received), total: total > 0 ? browserBytes(total) : '',
            speed: browserBytes(speedBytes), eta: eta ? (eta < 60 ? eta + 's' : Math.ceil(eta / 60) + 'm') : ''
        });
        lastBytes = received; lastAt = now;
    });
    item.once('done', async (event, state) => {
        activeDownloads.delete(id);
        await coverPromise;
        await downloadJobDirectories.endOperation(browserOperation);
        if (ctl.cancelled || state === 'cancelled') return;
        if (state !== 'completed') {
            wc.send('download-error', { id, url: opts.url, needsBrowser: true, error: 'Browser download was interrupted (' + state + ').' });
            await retainDownloadJobError(continuation);
            return;
        }
        browserDownloadIntents.complete(intent);
        await downloadJobDirectories.setState(continuation, 'post_processing');
        await finishCapturedGameDownload(wc, id, dir, opts, ctl, continuation, steamMetadataPromise);
    });
}

ipcMain.on('set-browser-download-capture', (e, config) => {
    config = config || {};
    const defaults = config.defaults && typeof config.defaults === 'object' ? config.defaults : {};
    browserDownloadCapture = {
        enabled: !!config.enabled,
        defaults: {
            maxSpeed: Math.max(0, Number(defaults.maxSpeed) || 0),
            autoExtract: defaults.autoExtract !== false,
            autoInstall: defaults.autoInstall !== false,
            skipRedist: defaults.skipRedist !== false,
            autoAdd: defaults.autoAdd !== false
        }
    };
});
ipcMain.handle('register-browser-webview', (e, webContentsId) => {
    if (Number.isFinite(Number(webContentsId))) browserDownloadWebContents.add(Number(webContentsId));
    return true;
});
ipcMain.handle('prepare-browser-download', createPrepareBrowserDownloadHandler({
    intents: browserDownloadIntents,
    registry: downloadJobDirectories,
    getDefaults: () => browserDownloadCapture.defaults || {},
    registerWebContents: id => browserDownloadWebContents.add(id),
    authorizeOptions: (_event, payload, prepared) => {
        const outer = exactGateAPayload(payload, ['webContentsId', 'metadata', 'rootCapabilityId', 'rootExpectedRevision'], 'Browser download preparation');
        const metadata = exactGateAPayload(outer.metadata, ['gameName', 'image', 'sourceId', 'url'], 'Browser download metadata');
        const normalized = normalizeDownloadRequest({
            id: 'browser-download',
            gameName: metadata.gameName,
            image: metadata.image || '',
            sourceId: metadata.sourceId || 'browser',
            url: metadata.url,
            maxSpeed: prepared.maxSpeed,
            autoExtract: prepared.autoExtract,
            autoInstall: prepared.autoInstall,
            skipRedist: prepared.skipRedist,
            autoAdd: prepared.autoAdd,
            ...(outer.rootCapabilityId !== undefined ? {
                rootCapabilityId: outer.rootCapabilityId,
                rootExpectedRevision: outer.rootExpectedRevision
            } : {})
        });
        delete normalized.id;
        return { ...normalized, browserCapture: true };
    }
}));
ipcMain.handle('resume-browser-download', async (e, id) => {
    const d = activeDownloads.get(id);
    if (!d || !d.item) return false;
    try {
        d.paused = false;
        if (d.job) await downloadJobDirectories.setState(d.continuation || d.job, 'downloading');
        d.item.resume();
        return true;
    } catch (err) { return false; }
});

function boundedDownloadText(value, label, maxLength, pattern = null) {
    const text = String(value || '').trim();
    if (!text || text.length > maxLength || /[\u0000-\u001f\u007f]/.test(text) || pattern && !pattern.test(text)) {
        throw new Error(`${label} is invalid.`);
    }
    return text;
}

function typedDownloadUrl(value, label, { allowMagnet = true } = {}) {
    const source = boundedDownloadText(value, label, 8192);
    if (allowMagnet && source.startsWith('magnet:')) {
        if (!/^magnet:\?xt=urn:[A-Za-z0-9][A-Za-z0-9:._-]{1,300}(?:&[^\s]*)?$/i.test(source)) throw new Error(`${label} is invalid.`);
        return source;
    }
    let parsed;
    try { parsed = new URL(source); } catch (_) { throw new Error(`${label} is invalid.`); }
    // FitGirl still publishes Rutor page links as HTTP even though the same tracker page is
    // available over HTTPS. Upgrade only the exact known tracker hosts; every other inbound
    // download URL remains subject to the credential-free HTTPS gate below.
    if (parsed.protocol === 'http:' && !parsed.username && !parsed.password
        && (!parsed.port || parsed.port === '80') && /^(?:d\.)?rutor\.info$/i.test(parsed.hostname)) {
        parsed.protocol = 'https:';
        parsed.port = '';
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port && parsed.port !== '443' || source.includes('\\')) {
        throw new Error(`${label} must be a credential-free HTTPS URL.`);
    }
    return parsed.href;
}

function normalizeDownloadRequest(value) {
    const input = exactGateAPayload(value, [
        'id', 'gameName', 'image', 'url', 'links', 'sourceId', 'mirrors', 'maxSpeed',
        'autoExtract', 'autoInstall', 'skipRedist', 'autoAdd', 'referrer', 'skipDebrid',
        'rootCapabilityId', 'rootExpectedRevision', 'reportedDownloadBytes', 'installedBytes', 'approvedDownloadSizeBytes', 'debridRetryToken'
    ], 'Download request');
    const output = {
        id: boundedDownloadText(input.id, 'Download ID', 128, /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
        gameName: boundedDownloadText(input.gameName, 'Download game name', 240),
        image: input.image ? typedDownloadUrl(input.image, 'Download image', { allowMagnet: false }) : '',
        sourceId: boundedDownloadText(input.sourceId || 'download', 'Download source', 80, /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/),
        mirrors: [],
        links: [],
        maxSpeed: Math.max(0, Math.min(100000000, Number(input.maxSpeed) || 0)),
        autoExtract: input.autoExtract !== false,
        autoInstall: input.autoInstall !== false,
        skipRedist: input.skipRedist !== false,
        autoAdd: input.autoAdd !== false
    };
    if (input.skipDebrid !== undefined && typeof input.skipDebrid !== 'boolean') throw new Error('The download debrid preference is invalid.');
    output.skipDebrid = input.skipDebrid === true;
    if (input.debridRetryToken !== undefined) {
        if (!output.skipDebrid || typeof input.debridRetryToken !== 'string'
            || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.debridRetryToken)) {
            throw new Error('The direct retry reference is invalid.');
        }
        output.debridRetryToken = input.debridRetryToken;
    }
    for (const field of ['reportedDownloadBytes', 'installedBytes', 'approvedDownloadSizeBytes']) {
        if (input[field] === undefined || input[field] === null) continue;
        if (!Number.isSafeInteger(input[field]) || input[field] <= 0) throw new Error('The download size warning reference is invalid.');
        output[field] = input[field];
    }
    if (input.referrer) output.referer = typedDownloadUrl(input.referrer, 'Download referrer', { allowMagnet: false });
    if (input.url) output.url = typedDownloadUrl(input.url, 'Download URL');
    if (input.links !== undefined) {
        if (!Array.isArray(input.links) || !input.links.length || input.links.length > 32) throw new Error('Download links are invalid.');
        output.links = input.links.map((row, index) => {
            const link = exactGateAPayload(row, ['url', 'name'], `Download link ${index}`);
            return {
                url: typedDownloadUrl(link.url, `Download link ${index}`),
                name: String(link.name || '').trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 240)
            };
        });
    }
    if (input.mirrors !== undefined) {
        if (!Array.isArray(input.mirrors) || input.mirrors.length > 16) throw new Error('Download mirrors are invalid.');
        // Older renderers may still send alternate hosts. Validate the legacy field
        // for a clean error, but never copy it into the authorized download job.
        input.mirrors.forEach((url, index) => typedDownloadUrl(url, `Download mirror ${index}`));
    }
    if (!output.url && !output.links.length) throw new Error('A typed download URL is required.');
    if (input.rootCapabilityId !== undefined || input.rootExpectedRevision !== undefined) {
        if (typeof input.rootCapabilityId !== 'string' || !Number.isSafeInteger(input.rootExpectedRevision)) throw new Error('The download root reference is invalid.');
        const resolved = gateAProfileStore().resolveDeviceRootCapability({
            kind: 'download-root',
            capabilityId: input.rootCapabilityId,
            expectedRevision: input.rootExpectedRevision
        });
        output.installDir = resolved.details.rootPath;
        if (process.platform === 'linux') output.rootReference = { kind: 'download-root', capabilityId: resolved.replacement.capabilityId, expectedRevision: resolved.replacement.revision };
    } else output.installDir = '';
    return output;
}

ipcMain.handle('download-game', async (e, opts) => {
    opts = normalizeDownloadRequest(opts);
    if (process.platform === 'linux') return getLinuxDownloads().run(e, opts);
    const wc = e.sender;
    const id = opts.id;
    const retryRequestKey = debridRetryRequestKey(opts, gateAProfileStore().activeScope());
    // Claim once before any asynchronous work or new attempt changes the job generation.
    let directRetryLink = opts.skipDebrid && opts.debridRetryToken ? debridRetryLinks.consume(opts.debridRetryToken, {
        owner: wc, job: downloadJobDirectories.get(id), requestKey: retryRequestKey
    }) : null;
    debridRetryLinks.clearDownload(id, wc);
    delete opts.debridRetryToken;
    const steamMetadataPromise = resolveSteamMetadataForDownload(opts.gameName, opts.sourceId);
    const ctl = { proc: null, cancelled: false, paused: false };
    let job = null;
    let continuation = null;
    let slowTimer = null;
    let failedSourceIndex = -1;
    let failedSourceUrl = '';
    try {
        restoreSavedDownloadJob(id);
        job = beginDownloadJob(id, opts);
        continuation = await downloadJobDirectories.beginAttempt(job);
        ctl.job = job;
        ctl.continuation = continuation;
        await downloadJobDirectories.attachControl(continuation, ctl, 'resolving');
        // Normalise to a list of files. New callers pass opts.links = [{url,name}];
        // legacy single-link callers pass opts.url.
        let links = (Array.isArray(opts.links) && opts.links.length)
            ? opts.links.slice()
            : (opts.url ? [{ url: opts.url, name: opts.gameName }] : []);
        // never download the generic steam-fix bundle
        links = links.filter(l => !DL_SKIP_FILE.test((l.name || '') + ' ' + (l.url || '')));
        if (!links.length) {
            wc.send('download-error', { id, error: 'No usable download links found.', url: opts.url, needsBrowser: true });
            await retainDownloadJobError(continuation);
            return { success: false };
        }

        // Resolve as EARLY as possible: the instant the user starts the download we fire
        // the resolution (debrid API / scraper) - before aria2 setup and cover-art fetch -
        // so that round-trip overlaps with everything else instead of queuing behind it.
        activeDownloads.set(id, ctl);
        const svcName = opts.skipDebrid ? '' : debridServiceName();
        const resolveLabel = svcName ? ('Resolving via ' + svcName + '…') : 'Resolving download links…';
        // "Cached" = this source link already has a fresh resolved direct URL, so resolution
        // is instant. Flag it through every progress event so the UI can badge the download.
        const isCached = !opts.skipDebrid && debridActive() && links.some(l => debridCacheHas(l.url));
        wc.send('download-progress', {
            id,
            state: 'resolving',
            label: resolveLabel,
            cached: isCached,
            debridFailure: false,
            debridRejected: false,
            failedDebridService: '',
            debridService: isCached ? svcName : ''
        });
        // If resolution drags on (an uncached file-host job that has to be prepared),
        // reassure the user it isn't frozen rather than leaving a silent spinner.
        slowTimer = setTimeout(() => {
            if (ctl.cancelled) return;
            wc.send('download-progress', { id, state: 'resolving', label: resolveLabel, subLabel: 'This may take a moment for uncached files…' });
        }, 4000);

        const reportResolutionProgress = label => {
            if (ctl.cancelled || ctl.paused) return;
            wc.send('download-progress', { id, state: 'resolving', label, subLabel: '' });
        };
        const runOwnedLinkResolution = resolveTask => {
            const abortController = new AbortController();
            return downloadWork.run(continuation, {
                type: 'link-resolution',
                state: 'resolving',
                stop: () => abortController.abort()
            }, async work => {
                const result = await resolveTask(abortController.signal);
                await work.checkpoint();
                return result;
            });
        };
        const aria2 = await ensureAria2(wc);
        const dir = await downloadJobDirectories.ensureDirectory(continuation);
        ctl.dir = dir;
        if (process.platform === 'win32') {
            try {
                downloadQueueStore.rememberFolder(id, dir, require('./security/capabilityStore').fileIdentity(dir, 'directory'),
                    { gameName: opts.gameName, installDir: opts.installDir || '' });
            } catch (error) { console.warn('[downloads] could not record the staging folder:', error && error.message); }
        }
        // Room for the download before anything is fetched (size from the source page). A resumed
        // download already has part of it on disk; the per-file check covers that case exactly.
        {
            const reportedBytes = DownloadSizeLogic.downloadSizeBytes(opts.reportedDownloadBytes);
            let resumingPartial = false;
            try { resumingPartial = fs.readdirSync(dir).length > 0; } catch (_) {}
            if (reportedBytes && !resumingPartial) ensureFreeSpace(dir, reportedBytes, 'for this download');
        }

        // Keep the cover destination ready; the actual write is serialized as owned job work
        // after the payload so cancellation can never quarantine while it is still writing.
        let coverDownload = null;
        if (opts.image && /^https?:/i.test(opts.image)) {
            let ext = '.jpg';
            try { ext = path.extname(new URL(opts.image).pathname) || '.jpg'; } catch (er) {}
            coverDownload = { url: opts.image, destination: path.join(dir, '_cover' + ext) };
        }

        // Resolve and download one selected source link at a time. Short-lived host
        // tokens are consumed immediately instead of expiring while later CAPTCHA
        // windows are still queued, and only one verification owner exists at once.
        const sourceTotal = links.length;
        const seenUrl = new Set();
        let downloadedAny = false;
        for (let sourceIndex = 0; sourceIndex < sourceTotal; sourceIndex++) {
            if (ctl.cancelled) throw new Error('Cancelled');
            const sourceLink = links[sourceIndex];
            failedSourceIndex = sourceIndex;
            failedSourceUrl = sourceLink.url;
            let resolutionUrl = sourceLink.url;
            let usingDirectRetryLink = false;
            if (directRetryLink && directRetryLink.sourceIndex === sourceIndex && directRetryLink.sourceUrl === sourceLink.url) {
                resolutionUrl = directRetryLink.url;
                directRetryLink = null;
                usingDirectRetryLink = true;
            }
            const sourceLabel = sourceTotal > 1 ? `Part ${sourceIndex + 1}/${sourceTotal}` : '';
            wc.send('download-progress', {
                id,
                state: 'resolving',
                part: sourceIndex + 1,
                partCount: sourceTotal,
                label: (sourceLabel ? sourceLabel + ' — ' : '') + 'Resolving this file…',
                subLabel: ''
            });
            const resolved = await runOwnedLinkResolution(async signal => {
                try {
                    return await resolveDirectUrl(resolutionUrl, {
                        skipDebrid: opts.skipDebrid,
                        name: sourceLink.name,
                        sourceId: opts.sourceId,
                        referer: opts.referer,
                        onProgress: label => reportResolutionProgress((sourceLabel ? sourceLabel + ' — ' : '') + label),
                        signal
                    });
                } catch (error) {
                    if (usingDirectRetryLink && error && typeof error === 'object') error.downloadUrl = sourceLink.url;
                    throw error;
                } finally {
                    resolutionUrl = sourceLink.url;
                }
            });
            clearTimeout(slowTimer);
            if (!resolved || !resolved.length) {
                const error = buildUnresolvedError(sourceLink.url);
                error.downloadUrl = sourceLink.url;
                throw error;
            }
            let sourceFiles = resolved.map((file, originIndex) => Object.assign({
                name: file.name || sourceLink.name,
                origin: sourceLink.url,
                originIndex
            }, file));
            const filtered = sourceFiles.filter(file => file.debridTorrent || !DL_SKIP_FILE.test((file.name || '') + ' ' + (file.url || '')));
            if (filtered.length) sourceFiles = filtered;
            sourceFiles = sourceFiles.filter(file => {
                const identity = file.debridTorrent ? file.url + '\n' + file.relativePath : file.url;
                return !seenUrl.has(identity) && seenUrl.add(identity);
            });
            if (!sourceFiles.length) continue;

            if (sourceTotal === 1 && sourceFiles.every(file => Number.isSafeInteger(file.sizeBytes) && file.sizeBytes > 0)) {
                const actualBytes = sourceFiles.reduce((sum, file) => sum + file.sizeBytes, 0);
                if (pauseForDownloadSize(ctl, opts, actualBytes)) throw new Error('Paused');
            }

            await downloadJobDirectories.assertActive(continuation);
            await downloadJobDirectories.setState(continuation, 'downloading');
            for (let resolvedIndex = 0; resolvedIndex < sourceFiles.length; resolvedIndex++) {
                let file = sourceFiles[resolvedIndex];
                const expandedLabel = sourceFiles.length > 1
                    ? `${sourceLabel || 'File'} · file ${resolvedIndex + 1}/${sourceFiles.length}`
                    : sourceLabel;
                let attempt = 0, ok = false, lastErr = null;
                while (attempt < 3 && !ok) {
                    attempt++;
                    try {
                        if (!file.debridService && gofileDirectDownloadUrl(file.url)) {
                            reportResolutionProgress('Checking GoFile’s file response…');
                            file = await runOwnedLinkResolution(signal => prepareGofileDownload(file, {
                                signal, onProgress: reportResolutionProgress
                            }));
                            if (ctl.cancelled) throw new Error('Cancelled');
                            if (ctl.paused) throw new Error('Paused');
                        }
                        await downloadWork.run(continuation, {
                            type: 'payload-download',
                            state: 'downloading',
                            stop: () => { try { if (ctl.proc) ctl.proc.kill(); } catch (_) {} }
                        }, () => runAria2Download(aria2, file, dir, {
                            ...opts, checkWholeDownloadSize: sourceTotal === 1 && sourceFiles.length === 1
                        }, ctl, (p) => {
                            const progressState = p.phase === 'starting' ? 'starting' : 'downloading';
                            const retryLabel = expandedLabel + (attempt > 1 ? ' (retry ' + (attempt - 1) + ')' : '');
                            wc.send('download-progress', {
                                // These bytes and ETA belong to the active file. Later
                                // links are unresolved, so no byte-weighted total exists yet.
                                id, state: progressState, percent: p.percent, partPercent: p.percent,
                                progressScope: sourceTotal > 1 || sourceFiles.length > 1 ? 'file' : 'download',
                                file: resolvedIndex + 1, fileCount: sourceFiles.length,
                                part: sourceIndex + 1, partCount: sourceTotal, downloaded: p.downloaded, total: p.total,
                                speed: p.speed, eta: p.eta, held: p.held === true,
                                // Exact counts for the whole-job progress (the labels above are rounded).
                                downloadedBytes: p.downloadedBytes, totalBytes: p.totalBytes, speedBytes: p.speedBytes,
                                cached: file.debridCached === true,
                                debridService: file.debridService || '',
                                label: p.label || retryLabel
                            });
                        }));
                        await downloadJobDirectories.assertActive(continuation);
                        ok = true;
                        downloadedAny = true;
                    } catch (e) {
                        lastErr = e;
                        if (ctl.cancelled || ctl.paused || /cancelled|paused/i.test(e.message)) throw e;
                        // A full disk won't fix itself on a retry; the partial file is kept for Retry.
                        if (e && e.diskSpace) throw e;
                        if (e && e.gofileTransferInvalid) throw e;
                        if (file.requiresFreshVerification === true) {
                            cleanPartial(dir, file);
                            lastErr = Object.assign(new Error(
                                'FuckingFast\'s one-time link ended before the file completed. Sail stopped instead of reopening verification in a loop. Click Retry to request one fresh link, or choose another mirror.'
                            ), {
                                downloadUrl: file.origin || file.url || '',
                                needsBrowser: false
                            });
                            attempt = 3;
                            break;
                        }
                        if (e && e.aria2Code === 22 && file.origin && DL_MANAGED_RETRY_HOST.test(file.origin)) {
                            if (!shouldPreservePartialForRetry(file, e)) cleanPartial(dir, file);
                            wc.send('download-progress', {
                                id, state: 'resolving', part: sourceIndex + 1, partCount: sourceTotal, subLabel: '',
                                label: (expandedLabel ? expandedLabel + ' — ' : '') + 'Complete the host verification window to continue…'
                            });
                            let managed = null;
                            try {
                                managed = await runOwnedLinkResolution(signal => resolveDirectUrl(file.origin, {
                                    skipDebrid: opts.skipDebrid,
                                    name: sourceLink.name,
                                    sourceId: opts.sourceId,
                                    referer: opts.referer,
                                    forceManagedBrowser: true,
                                    onProgress: label => reportResolutionProgress((expandedLabel ? expandedLabel + ' — ' : '') + label),
                                    signal
                                }));
                            } catch (managedError) {
                                if (ctl.cancelled || managedError && managedError.name === 'AbortError') throw managedError;
                                if (managedError && managedError.linkHealth === HEALTH_STATES.DOWN) throw managedError;
                            }
                            if (managed && managed.length) {
                                const next = managed[file.originIndex] || managed.find(item => item.name === file.name) || managed[0];
                                file = mergeRefreshedDownload(file, next);
                                continue;
                            }
                            lastErr = buildUnresolvedError(file.origin);
                            attempt = 3;
                        }
                        if (e && e.aria2Code === 3) {
                            e.linkHealth = HEALTH_STATES.DOWN;
                            e.needsBrowser = false;
                            e.downloadUrl = file.origin || file.url || '';
                            attempt = 3;
                        }
                        if (attempt < 3) {
                            const preservingPartial = shouldPreservePartialForRetry(file, e);
                            if (!preservingPartial) cleanPartial(dir, file);
                            wc.send('download-progress', {
                                id, state: 'resolving', part: sourceIndex + 1, partCount: sourceTotal, subLabel: '',
                                label: (expandedLabel ? expandedLabel + ' — ' : '') + (preservingPartial
                                    ? 'Connection lost — refreshing the BuzzHeavier link and resuming the saved partial…'
                                    : 'Connection lost, retrying with a fresh link...')
                            });
                            if (file.origin) {
                                try {
                                    const refreshed = await runOwnedLinkResolution(signal => resolveDirectUrl(file.origin, {
                                        skipDebrid: opts.skipDebrid,
                                        name: sourceLink.name,
                                        sourceId: opts.sourceId,
                                        referer: opts.referer,
                                        onProgress: label => reportResolutionProgress((expandedLabel ? expandedLabel + ' — ' : '') + label),
                                        signal
                                    }));
                                    if (refreshed && refreshed.length) {
                                        const next = refreshed[file.originIndex] || refreshed.find(item => item.name === file.name) || refreshed[0];
                                        file = mergeRefreshedDownload(file, next);
                                    }
                                } catch (refreshError) {
                                    if (ctl.cancelled || refreshError && refreshError.name === 'AbortError') throw refreshError;
                                }
                            }
                            await new Promise(resolve => setTimeout(resolve, 2000));
                        }
                    }
                }
                if (!ok) throw lastErr || new Error('Download failed');
            }
        }
        if (!downloadedAny) throw new Error('No usable download files were returned by this host.');

        // Multi-part totals and very fast transfers may only be known once all
        // selected files finish. Compare the complete payload before preparing it.
        if (opts.reportedDownloadBytes) {
            const completedScan = await downloadWork.run(continuation, { type: 'size-check', state: 'downloading' },
                work => scanDownloadedPayload(dir, opts.gameName, work));
            const actualBytes = completedScan.files.reduce((sum, file) => sum + (Number.isSafeInteger(file.size) && file.size > 0 ? file.size : 0), 0);
            if (pauseForDownloadSize(ctl, opts, actualBytes)) throw new Error('Paused');
        }

        if (coverDownload) {
            await downloadWork.run(continuation, { type: 'cover-download', state: 'downloading' }, async work => {
                await dlHttpToFile(coverDownload.url, coverDownload.destination).catch(() => {});
                await work.checkpoint();
            });
        }
        activeDownloads.delete(id);
        await downloadJobDirectories.setState(continuation, 'processing');
        wc.send('download-progress', { id, state: 'processing', label: 'Extracting & preparing game...' });
        try {
            const res = await postProcessDownload(continuation, dir, opts);
            await downloadJobDirectories.assertActive(continuation);
            if (ctl.cancelled) throw new Error('Cancelled');

            // Auto-install: FitGirl repacks come as setup.exe + .bin parts. If the
            // user has auto-install on, run the installer unattended into a clean folder,
            // then delete the repack source so only the playable game remains.
            if (res.usable && res.needsInstall && res.exePath && opts.autoInstall !== false) {
                await downloadJobDirectories.setState(continuation, 'installing');
                const installTarget = installerTargetForDownload(dir, res.exePath);
                await installRepack(continuation, dir, res, opts, ctl, createInstallProgress(wc, id, installTarget, opts.installedBytes), installTarget);
            }

            if (ctl.cancelled) throw new Error('Cancelled');
            if (!res.usable) {
                wc.send('download-error', {
                    id, url: opts.url, needsBrowser: false,
                    error: res.warning || (res.junk
                        ? 'The host returned a web page or unrelated files instead of a game. Choose another mirror.'
                        : 'This download did not contain a playable game or supported installer. The source may point to the wrong file. Choose another mirror.')
                });
                await retainDownloadJobError(continuation);
                return { success: false, payloadRejected: true };
            } else {
                applyInstallerCompletionPolicy(res, opts);
                // Don't save a guessed path that doesn't exist. Some archives (SteamGG) add a suffix to
                // the folder ("Discounty - SteamGG.NET"), so re-scan for the real one.
                if (res.exePath && !fs.existsSync(res.exePath)) res.exePath = '';
                if (!res.exePath && !res.installFailed) {
                    const finalRoot = (res.folder && fs.existsSync(res.folder)) ? res.folder : dir;
                    try { res.exePath = (await scanDownloadedPayload(finalRoot, opts.gameName, null)).exePath || ''; } catch (e) {}
                    if (!res.exePath && finalRoot !== dir) {
                        try { res.exePath = (await scanDownloadedPayload(dir, opts.gameName, null)).exePath || ''; } catch (e) {}
                    }
                }
                if (ctl.cancelled) throw new Error('Cancelled');
                const completed = await finishDownloadJob(continuation, res, steamMetadataPromise);
                wc.send('download-complete', Object.assign({ id }, completed));
            }
        } catch (perr) {
            if (ctl.cancelled || /cancelled/i.test(perr.message)) throw perr;
            await retainDownloadJobError(continuation);
            wc.send('download-error', {
                id,
                error: 'The downloaded bytes could not be validated or prepared: ' + String(perr && perr.message || 'Unknown processing error')
            });
        }
        return { success: true };
    } catch (err) {
        clearTimeout(slowTimer);
        activeDownloads.delete(id);
        // Paused = a clean, resumable stop. Tell the renderer so it shows "Paused" + a Resume
        // button instead of an error, and keep the partial files on disk.
        if (ctl.paused || /paused/i.test(err.message)) {
            try { if (continuation) await downloadJobDirectories.setState(continuation, 'paused'); }
            catch (_) { return { success: false, stale: true }; }
            wc.send('download-progress', {
                id, state: 'paused',
                label: ctl.sizeWarning ? 'Waiting for small-download confirmation…' : 'Paused',
                ...(ctl.sizeWarning ? { sizeWarning: ctl.sizeWarning } : {})
            });
            return { success: false, paused: true };
        }
        if (ctl.cancelled || /cancelled/i.test(err.message)) return { success: false, cancelled: true };
        const errMsg = err.message;
        await retainDownloadJobError(continuation || job);
        const rejectedLink = failedDebridSourceLinks.get(err);
        failedDebridSourceLinks.delete(err);
        const debridRetryToken = !opts.skipDebrid && err.debridFailure === true && rejectedLink
            ? debridRetryLinks.remember({ owner: wc, continuation, requestKey: retryRequestKey,
                sourceIndex: failedSourceIndex, sourceUrl: failedSourceUrl, url: rejectedLink }) : '';
        const failedUrl = err.downloadUrl || opts.url || (opts.links && opts.links[0] && opts.links[0].url) || '';
        wc.send('download-error', {
            id,
            error: errMsg,
            url: failedUrl,
            needsBrowser: !!err.needsBrowser,
            debridFailure: !opts.skipDebrid && err.debridFailure === true,
            debridRejected: err.debridRejected === true,
            failedDebridService: err.debridFailure === true ? String(err.failedDebridService || '').slice(0, 80) : '',
            debridRetryToken,
            linkHealth: err.linkHealth === HEALTH_STATES.DOWN ? HEALTH_STATES.DOWN : ''
        });
        return { success: false, error: errMsg };
    } finally {
        directRetryLink = null;
    }
});

ipcMain.handle('discard-debrid-retry-link', (e, payload) => {
    const input = exactGateAPayload(payload, ['token'], 'Direct retry discard');
    if (typeof input.token === 'string') debridRetryLinks.discard(input.token, e.sender);
});

// Cancellation is registered from the shared production module so runtime tests execute
// the same ownership checks, control shutdown, bounded retries, and cleanup authority.
registerDownloadCancellationIpc({ handle(channel, handler) {
    ipcMain.handle(channel, async (event, id) => {
        const saved = process.platform === 'linux' ? await linuxDownloads?.cancelSaved(event, String(id)) : null;
        if (process.platform === 'linux') linuxDownloads?.cancelPaused(String(id));
        // A download kept from before a restart is taken back first, so cancelling cleans up its folder.
        if (!saved) restoreSavedDownloadJob(String(id));
        return saved || handler(event, id);
    });
} }, {
    registry: downloadJobDirectories,
    activeDownloads,
    pendingBrowserDownloads,
    browserIntents: browserDownloadIntents,
    onCancelRequested(event, id) { debridRetryLinks.clearDownload(id, event.sender); },
    onCleanupOutcome(job, outcome) {
        try {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('download-cancel-outcome', { id: job.id, ...outcome });
            }
        } catch (_) {}
    }
});
registerDownloadQuarantineIpc(ipcMain, { catalog: downloadQuarantineCatalog, shell });

// Pause = kill aria2 but keep the partial download + .aria2 control file so Resume can
// continue from where it stopped. Removed from activeDownloads; files stay on disk.
ipcMain.handle('pause-download', async (e, id) => {
    if (process.platform === 'linux') return getLinuxDownloads().pause(e, String(id));
    const d = activeDownloads.get(id);
    if (d && d.item) {
        d.paused = true;
        if (d.job) await downloadJobDirectories.setState(d.continuation || d.job, 'paused');
        try { d.item.pause(); return true; } catch (err) { return false; }
    }
    if (d) {
        d.paused = true;
        if (d.job) await downloadJobDirectories.setState(d.continuation || d.job, 'paused');
        try { d.proc && d.proc.kill(); } catch (err) {}
        activeDownloads.delete(id);
        return true;
    }
    return false;
});

// Clear cached data (Download settings → Clear Cache). Wipes the in-memory resolved
// debrid-link cache and the in-app browser's HTTP cache, so stale/expired links and pages
// are re-fetched fresh. Does not touch the user's settings, library, or downloaded games.
ipcMain.handle('get-download-cache-size', async () => {
    let bytes = 0;
    try { bytes += await session.defaultSession.getCacheSize(); } catch (e) {}
    try { bytes += Buffer.byteLength(JSON.stringify([...debridCache.entries()]), 'utf8'); } catch (e) {}
    return { bytes };
});

ipcMain.handle('clear-cache', async () => {
    const cleared = [];
    try { const n = debridCache.size; debridCache.clear(); cleared.push('resolved links (' + n + ')'); } catch (e) {}
    try { await session.defaultSession.clearCache(); cleared.push('browser cache'); } catch (e) {}
    try {
        await session.defaultSession.clearStorageData({ storages: ['cachestorage', 'shadercache', 'serviceworkers'] });
        cleared.push('web cache storage');
    } catch (e) {}
    return { success: true, cleared };
});

// Look for a save folder matching gameName in the usual Windows spots. Runs after the
// first play. playedSince prefers folders touched since then. Returns a path or null.
ipcMain.handle('scan-game-saves', async (event, payload) => {
    const input = exactGateAPayload(payload, ['gameId', 'capabilityId', 'expectedRevision', 'playedSince'], 'Save discovery');
    const game = gateAProfileStore().activeGameMetadata(input.gameId);
    const resolved = gateAProfileStore().resolveExecutionCapability({
        gameId: input.gameId,
        capabilityId: input.capabilityId,
        expectedRevision: input.expectedRevision,
        operation: 'save-scan'
    });
    try {
        const linux = process.platform === 'linux' ? await linuxSaveSearch({ gameId: input.gameId }) : null;
        const candidates = await scanSaveCandidates({
            gameName: game.name,
            installRoot: resolved.details.workingDirectory || '',
            includeInstallRoot: true,
            customRoots: [],
            ...(linux ? { commonRoots: linux.commonRoots } : {})
        });
        const playedSince = Number(input.playedSince) || 0;
        const recent = playedSince ? candidates.filter(item => new Date(item.modifiedAt).getTime() >= playedSince - 5 * 60 * 1000) : candidates;
        const best = recent[0] || candidates[0];
        const [offered] = best ? offerSaveCandidates(event, input.gameId, [best]) : [];
        return { found: candidates.length > 0, count: candidates.length, recent: recent.length > 0, suggestedPath: best ? best.path : '',
            suggestedLabel: best ? (linux ? linux.label(best.path) : best.path) : '', suggestedSelectionId: offered && offered.selectionId || '' };
    } catch (error) { return { found: false, count: 0, recent: false }; }
});

ipcMain.handle('authority-get-device-root-status', (_event, payload) => {
    const input = exactGateAPayload(payload, ['kind'], 'Device root status');
    const store = gateAProfileStore();
    const status = store.deviceRootStatus(input.kind);
    if (input.kind !== 'download-root') return status;
    // Only the number is added here, not the folder's path.
    const root = store.deviceRootPath('download-root')
        || (process.platform === 'linux' ? linuxDefaultDownloadRoot() : path.join(app.getPath('userData'), 'SailDownloads'));
    return { ...status, freeBytes: freeBytes(root) };
});

// Where something is kept on this PC, for the info buttons in settings. The page names the thing, never a path, and
// what it gets back is only shown: no other call takes that path as an input.
function localLocation(target, gameId) {
    const store = gateAProfileStore();
    const deviceRoot = (kind, inside, fallback) => {
        const chosen = store.deviceRootPath(kind);
        if (chosen) return { path: path.join(chosen, inside) };
        return store.deviceRootStatus(kind).state === 'active' ? { path: '', missing: true } : { path: fallback, isDefault: true };
    };
    if (target === 'download-root') return deviceRoot('download-root', '', process.platform === 'linux' ? linuxDefaultDownloadRoot() : path.join(app.getPath('userData'), 'SailDownloads'));
    if (target === 'snapshots') return deviceRoot('archive-root', 'Sail Maintenance', path.join(app.getPath('userData'), 'maintenance'));
    if (target === 'save-versions') return { path: path.join(os.homedir(), 'SailLauncherSaves') };
    if (target === 'user-data') return { path: app.getPath('userData') };
    if (!['game-exe', 'game-save'].includes(target)) throw new Error('Unknown location.');
    if (!gameId) return { path: '' };
    const status = store.capabilityStore.status(store.authorityScope(gameId));
    const known = target === 'game-exe' ? status.execution : status.filesystems.find(record => record.kind === 'save');
    if (!known || known.state !== 'active') return { path: '' };
    try {
        const request = { gameId, capabilityId: known.capabilityId, expectedRevision: known.revision };
        return target === 'game-exe'
            ? { path: store.validateExecutionCapability({ ...request, operation: 'reveal' }).details.executablePath || '', file: true }
            : { path: store.validateFilesystemCapability({ ...request, operation: 'save-read' }).details.rootPath || '' };
    } catch (_) { return { path: '', missing: true }; }
}
// Experimental Discord friends. The token only ever comes in here; answers hold names and statuses.
let discordFriends = null;
ipcMain.handle('discord-friends', (_event, payload) => {
    const input = exactGateAPayload(payload, ['action', 'token'], 'Discord friends');
    if (!discordFriends) return { state: 'off', friends: [] };
    if (input.action === 'save') return { problem: discordFriends.save(input.token) };
    if (input.action === 'forget') discordFriends.forget();
    return discordFriends.snapshot();
});
// Nexus Mods with the person's own account. Answers never hold the tokens or the key.
let nexusMods = null;
function nexusModsService() {
    if (nexusMods) return nexusMods;
    const page = require('./runtime/nexusWindow').createNexusWindow({ BrowserWindow, session, parent: () => mainWindow, openExternal: url => shell.openExternal(url).catch(() => {}) });
    nexusMods = require('./runtime/nexusMods').createNexusMods({
        filePath: path.join(app.getPath('userData'), 'nexus-mods.json'), workFolder: path.join(app.getPath('userData'), 'nexus-downloads'),
        safeStorage: require('./runtime/protectedStorage').protectStorage(safeStorage), version: app.getVersion(), askInWindow: page.ask, signOut: page.signOut, openExternal: url => shell.openExternal(url),
        onProgress: (id, progress) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('nexus-progress', id, progress); }
    });
    return nexusMods;
}
ipcMain.handle('nexus-mods', (_event, payload) => {
    const { action, request } = exactGateAPayload(payload, ['action', 'request'], 'Nexus Mods');
    const service = nexusModsService(), input = request && typeof request === 'object' ? request : {};
    switch (action) {
        case 'status': return service.status();
        case 'connect': return service.connect(input.key);
        case 'sign-in': return service.signIn().finally(() => {
            // The browser is in front now.
            if (!mainWindow || mainWindow.isDestroyed()) return;
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
        });
        case 'cancel-sign-in': return service.cancelSignIn();
        case 'disconnect': return service.disconnect();
        case 'mods': return service.mods(input);
        case 'facets': return service.facets(input);
        case 'mod': return service.mod(input);
        case 'download': return service.download(input);
        case 'cancel': return service.cancel(input.id);
        case 'discard': return service.discard(input.id);
        default: throw new Error('Unknown Nexus Mods request.');
    }
});
// Covers from SteamGridDB with the person's own key. Answers never hold the key.
let steamGridDb = null;
registerCoverSearchIpc({ ipcMain, service: () => steamGridDb || (steamGridDb = createSteamGridDb({
    filePath: path.join(app.getPath('userData'), 'steamgriddb.json'),
    safeStorage: require('./runtime/protectedStorage').protectStorage(safeStorage), fetch: (url, options) => net.fetch(url, options)
})) });
ipcMain.handle('local-location', async (_event, payload) => {
    const input = exactGateAPayload(payload, ['target', 'action', 'gameId'], 'Local location');
    const place = localLocation(String(input.target || ''), String(input.gameId || ''));
    const exists = !!place.path && fs.existsSync(place.path);
    if (input.action === 'describe') return { path: place.path, exists, isDefault: !!place.isDefault, missing: !!place.missing };
    if (!place.path) return { done: false };
    if (input.action === 'copy') { require('electron').clipboard.writeText(place.path); return { done: true }; }
    if (input.action !== 'open' || !exists) return { done: false };
    if (place.file) { shell.showItemInFolder(place.path); return { done: true }; }
    return { done: !await shell.openPath(place.path) };
});

ipcMain.handle('pick-download-folder', async event => {
    const before = process.platform === 'linux' ? gateAProfileStore().activeScope() : null;
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    if (process.platform === 'linux') {
        authorizeIpcEvent(event);
        if (!require('node:util').isDeepStrictEqual(before, gateAProfileStore().activeScope())) throw Error('The profile or library changed during folder selection.');
    }
    const capability = gateAProfileStore().createDeviceRootCapability('download-root', process.platform === 'linux' ? fs.realpathSync(r.filePaths[0]) : r.filePaths[0]);
    return { canceled: false, capability, label: path.basename(r.filePaths[0]) || 'Selected folder' };
});

const allowMultiInstance = process.env.SAIL_ALLOW_MULTI_INSTANCE === '1';
const gotTheLock = allowMultiInstance || app.requestSingleInstanceLock();
if (!gotTheLock) app.quit();
else {
    if (process.platform === 'win32') app.setAppUserModelId("com.aseoriy.saillauncher");

    // Isolated verification instances must not replace the installed launcher's
    // sail-launcher:// registration while a source build is under test.
    if (process.platform === 'linux' && platformSupport.features.desktopIntegration.available) app.setDesktopName(DESKTOP_ID);
    if (process.platform !== 'linux' && !allowMultiInstance && platformSupport.features.desktopIntegration.available) {
        if (process.defaultApp) {
            app.setAsDefaultProtocolClient('sail-launcher', process.execPath, [path.resolve(process.argv[1])]);
        } else {
            app.setAsDefaultProtocolClient('sail-launcher');
        }
    }

    app.on('second-instance', (e, commandLine) => {
        if (protocolActivation.receiveArguments(commandLine)) return;
        desktopActivation.receiveArguments(commandLine);
    });
    app.on('activate', () => desktopActivation.focus());
    protocolActivation.receiveArguments(process.argv);

    // Each launcher's installed games, read without adding anything. Rows keep their install paths here
    // in the main process; tag is the source the library records for them.
    function readWindowsSteamRows() {
        return new Promise(resolve => {
            exec('reg query "HKCU\\Software\\Valve\\Steam" /v SteamPath', (err, stdout) => {
                if (err) return resolve([]);
                const match = stdout.match(/SteamPath\s+REG_SZ\s+(.*)/);
                if (!match) return resolve([]);
                const steamPath = match[1].trim().replace(/\//g, '\\');
                resolve(readSteamLibraryRows(steamPath, findBestExe));
            });
        });
    }

    function readGogRows() {
        return new Promise(resolve => {
            exec('reg query "HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games" /s', (err, stdout) => {
                if (err) return resolve([]);

                let games = [];
                const lines = stdout.split('\n');
                let currentGame = {};

                lines.forEach(line => {
                    const l = line.trim();
                    if (l.startsWith('HKEY_')) {
                        if (currentGame.name && currentGame.exePath) games.push({ name: currentGame.name, executablePath: currentGame.exePath, platform: 'gog' });
                        currentGame = {};
                    } else if (l.includes('gameName')) {
                        const match = l.match(/gameName\s+REG_SZ\s+(.*)/);
                        if (match) currentGame.name = match[1].trim();
                    } else if (l.includes('exe')) {
                        const match = l.match(/exe\s+REG_SZ\s+(.*)/);
                        if (match) currentGame.exePath = match[1].trim().replace(/\//g, '\\');
                    } else if (l.includes('path')) {
                        const match = l.match(/path\s+REG_SZ\s+(.*)/);
                        if (match) currentGame.path = match[1].trim().replace(/\//g, '\\');
                    }
                });

                if (currentGame.name && currentGame.exePath) {
                    if (currentGame.path && !path.isAbsolute(currentGame.exePath)) {
                        currentGame.exePath = path.join(currentGame.path, currentGame.exePath);
                    }
                    games.push({ name: currentGame.name, executablePath: currentGame.exePath, platform: 'gog' });
                }
                resolve(games);
            });
        });
    }

    async function discoverImportRows(source) {
        if (source === 'steam' && process.platform === 'linux') {
            const discovery = await discoverSteamLibraries();
            return { rows: discovery.games, tag: 'steam-import-linux', meta: { scannedCount: discovery.games.length, issues: discovery.issues,
                issueCount: discovery.issueCount, dataRootsFound: discovery.dataRootsFound, launchReady: false } };
        }
        if (process.platform === 'linux') throw unsupportedError(`import-${source}-games`, `${source === 'epic' ? 'Epic Games' : 'GOG'} import is not available on Linux yet.`);
        if (source === 'steam') return { rows: await readWindowsSteamRows(), tag: 'steam-import', meta: {} };
        if (source === 'epic') return { rows: await readEpicLibraryRows(findBestExe), tag: 'epic-import', meta: {} };
        if (source === 'gog') return { rows: await readGogRows(), tag: 'gog-import', meta: {} };
        throw new Error('Unknown import source.');
    }

    // Adds the rows to the library. Steam games come with the play time and last-played date Steam has for them.
    async function addDiscoveredGames(source, rows, tag) {
        const store = gateAProfileStore();
        const result = store.registerDiscoveredGames(rows, tag);
        if (source !== 'steam' || !result.importedCount) return result;
        try {
            const imported = new Set(result.importedGameIds);
            const steamGames = await readSteamGamesPlayData();
            const applied = store.applySteamPlayData(store.steamPlayDataRows(steamGames.games).filter(row => imported.has(row.gameId)), { mode: 'replace' });
            return { ...result, state: applied.state, snapshot: applied.snapshot };
        } catch (error) {
            console.warn('Steam play time could not be read during the import:', error && error.message);
            return result;
        }
    }

    async function importEveryDiscoveredGame(source) {
        const found = await discoverImportRows(source);
        return { ...await addDiscoveredGames(source, found.rows, found.tag), foundCount: found.rows.length, ...found.meta };
    }

    ipcMain.handle('import-steam-games', () => importEveryDiscoveredGame('steam'));
    ipcMain.handle('import-epic-games', () => importEveryDiscoveredGame('epic'));
    ipcMain.handle('import-gog-games', () => importEveryDiscoveredGame('gog'));

    // "Choose games": scan, let the page show what was found, then add only the picked games.
    const importScans = createImportScanRegistry();
    ipcMain.handle('import-scan-games', async (event, payload) => {
        const input = exactGateAPayload(payload, ['source'], 'Game import scan');
        if (!IMPORT_SOURCES.includes(input.source)) throw new Error('Unknown import source.');
        const found = await discoverImportRows(input.source);
        const preview = gateAProfileStore().previewDiscoveredGames(found.rows);
        const games = [];
        preview.forEach((row, index) => { if (row) games.push({ key: String(index), name: row.name, steamAppId: row.steamAppId, inLibrary: row.inLibrary }); });
        const scanId = importScans.create(event.sender.id, { source: input.source, tag: found.tag, rows: found.rows, meta: found.meta });
        return { scanId, source: input.source, games, ...found.meta };
    });
    ipcMain.handle('import-selected-games', async (event, payload) => {
        const input = exactGateAPayload(payload, ['scanId', 'keys'], 'Game import selection');
        const picked = importScans.take(event.sender.id, input.scanId, input.keys);
        return { ...await addDiscoveredGames(picked.source, picked.rows, picked.tag), ...picked.meta, source: picked.source, pickedCount: picked.rows.length };
    });

    // Steam play data: read the play time and last-played dates Steam keeps for the Steam games in this
    // library, let the page pick games, then bring the picked ones in.
    const steamPlayScans = createImportScanRegistry();
    function windowsSteamRoot() {
        return new Promise(resolve => exec('reg query "HKCU\\Software\\Valve\\Steam" /v SteamPath', (err, stdout) => {
            const match = !err && String(stdout).match(/SteamPath\s+REG_SZ\s+(.*)/);
            resolve(match ? match[1].trim().replace(/\//g, '\\') : path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Steam'));
        }));
    }
    async function readSteamGamesPlayData() {
        const { readSteamPlayData } = require('./runtime/steamPlayData');
        return readSteamPlayData(process.platform === 'win32' ? { roots: [await windowsSteamRoot()] } : {});
    }
    ipcMain.handle('steam-play-data-scan', async event => {
        const found = await readSteamGamesPlayData();
        const rows = gateAProfileStore().steamPlayDataRows(found.games);
        const scanId = steamPlayScans.create(event.sender.id, { source: 'steam', tag: 'steam-play-data', rows });
        return { scanId, accounts: found.accounts, rootsFound: found.rootsFound,
            games: rows.map((row, index) => ({ key: String(index), name: row.name, steamAppId: row.steamAppId, steamPlaytime: row.steamPlaytime,
                steamLastPlayed: row.steamLastPlayed, sailPlaytime: row.sailPlaytime, sailLastPlayed: row.sailLastPlayed, steamCounted: row.steamCounted })) };
    });
    ipcMain.handle('steam-play-data-import', (event, payload) => {
        const input = exactGateAPayload(payload, ['scanId', 'keys', 'mode'], 'Steam play data import');
        if (input.mode !== 'add' && input.mode !== 'replace') throw new Error('Unknown Steam play data mode.');
        const picked = steamPlayScans.take(event.sender.id, input.scanId, input.keys);
        return gateAProfileStore().applySteamPlayData(picked.rows, { mode: input.mode });
    });

    // Handle protocol URL on first launch (Windows)
    app.on('open-url', (e, url) => { e.preventDefault(); handleProtocolUrl(url); });

    app.commandLine.appendSwitch('enable-features', 'GamepadButtonAxisEvents');

    app.on('before-quit', event => {
        if (exitSynced || !mainWindow || mainWindow.isDestroyed()) return;
        event.preventDefault();
        if (deferQuitForRuntimeWork()) return;
        isQuitting = true;
        exitCoordinator.request(relaunchAfterSave);
    });
    // before-quit can be cancelled by the save handshake. Dispose only when
    // Electron has closed the windows and quitting is final.
    app.once('will-quit', () => {
        debridRetryLinks.clear();
        // aria2 also watches Sail's process and exits with it if this cannot finish.
        if (aria2Pool) { aria2Pool.shutdown().catch(() => {}); aria2Pool = null; }
        if (achievementService) achievementService.dispose();
        if (discordFriends) discordFriends.stop();
        if (nativeProvider) nativeProvider.dispose();
        protonManager?.downloads?.dispose();
        protonManager?.installations?.dispose();
        protonManager?.prerequisites?.dispose();
        clearInterval(runtimeMonitorTimer);
        runtimeMonitorTimer = null;
        clearTimeout(deferredQuitTimer);
        deferredQuitTimer = null;
    });

    app.whenReady().then(async () => {
        limitWebPermissions(session.defaultSession, true);
        try { applyAdBlock(session.defaultSession); } catch (e) {}
        try { applyAdBlock(session.fromPartition(SOURCES_PARTITION)); } catch (e) {}
        runtimeRecovery = new RecoveryJournal(path.join(app.getPath('userData'), 'runtime', 'recovery.json'));
        if (process.platform === 'linux') {
            steamPlayWatcher = require('./runtime/steamPlaySessions').createSteamPlayWatcher({ journal: runtimeRecovery,
                waiting: require('./runtime/steamPlaySessions').waitingFile(path.join(app.getPath('userData'), 'runtime', 'steam-waiting.json')),
                onEnded: event => { sendRuntimeSessionEnded(event); evaluateDeferredQuit(); }, onChanged: sendRuntimeState });
            steamPlayWatcher.resume();
            // A Proton game is confirmed a few seconds after it starts; check again so Discord catches up.
            setInterval(() => refreshDiscordPresence().catch(() => {}), 10000).unref();
        }
        activityMonitor = new ActivityMonitor({ filePath: path.join(app.getPath('userData'), 'runtime', 'activity-idle.json'),
            systemIdleSeconds: () => powerMonitor.getSystemIdleTime(), controllers: createControllerActivity() });
        setInterval(() => {
            try { activityMonitor.tick(Object.values(runtimeRecovery.snapshot().activeSessions || {})); }
            catch (error) { console.error('Active playtime check failed:', error && error.message || error); }
        }, 15000).unref();
        if (nativeContext.gateway) protonManager = new (require('./runtime/proton/manager').ProtonManager)({
            root: path.join(app.getPath('userData'), 'runtime', 'proton'), fixtureRoot: nativeContext.fixtureRoot });
        if (protonManager) protonManager.downloads = new (require('./runtime/proton/downloads').RuntimeDownloads)({
            manager: protonManager, enabled: platformSupport.features.steamMetadata.available,
            usage: () => {
                const references = accountServices?.profileStore?.capabilityStore.protonRuntimeReferences() || [];
                for (const session of Object.values(runtimeRecovery.snapshot().activeSessions || {})) {
                    if (session.native?.launchMetadata?.runtimeId) references.push({ runtimeId: session.native.launchMetadata.runtimeId,
                        profileId: session.libraryKey, libraryId: '', gameId: session.gameId });
                }
                const scopes = new Map();
                for (const ref of references) {
                    if (!scopes.has(ref.runtimeId)) scopes.set(ref.runtimeId, new Set());
                    scopes.get(ref.runtimeId).add(JSON.stringify([ref.profileId, ref.libraryId, ref.gameId]));
                }
                return new Map([...scopes].map(([id, games]) => [id, games.size]));
            }
        });
        // Linux accounts and stored tokens need a real keyring; Electron's plaintext fallback is never accepted.
        if (process.platform === 'linux' && !platformSupport.isolated) {
            const storage = require('./runtime/protectedStorage').assessProtectedStorage(safeStorage);
            platformSupport.features.accounts = { available: storage.available, reason: storage.reason };
            if (platformSupport.features.cloudSync.available) platformSupport.features.cloudSync = { available: storage.available, reason: storage.reason };
        }
        accountServices = registerAccountIpc({
            app,
            ipcMain: supportedIpcMain,
            localOnly: !platformSupport.features.accounts.available,
            assertProfileMutationAllowed: nativeContext.gateway
                ? require('./runtime/native/mutationPolicy').createNativeMutationGuard(() => {
                    const state = runtimeRecovery.snapshot();
                    const pending = [...(protonManager?.installations?.pendingBindings() || []), ...(linuxDownloads?.pendingBindings() || [])];
                    return { ...state, activeSessions: { ...state.activeSessions, ...Object.fromEntries(pending.map((item, index) => ['installation:' + index, item])) } };
                }) : null,
            nativeSetup: process.platform === 'linux' ? { fixtureRoot: nativeContext.fixtureRoot,
                get allowScripts() { return platformSupport.features.nativeScripts.available; }, protonManager,
                getReadiness: () => ({ available: !!nativeProvider?.available, scriptsAvailable: !!nativeProvider?.scriptsAvailable,
                    windowsTrackingAvailable: !!nativeProvider?.windowsTrackingAvailable, wineTrackingAvailable: !!nativeProvider?.wineTrackingAvailable, reason: nativeProvider?.reason || '' }),
                runtimeSnapshot: () => runtimeRecovery.snapshot(), launchLog: scope => nativeProvider?.logs.read(scope) } : null,
            safeStorage: process.platform === 'linux' ? require('./runtime/protectedStorage').protectStorage(safeStorage) : safeStorage,
            authorizeIpcEvent,
            dialog,
            validateSteamAppId: steamAppInstalledHere,
            onSessionChanged: notifySailHubGuestAuthChange
        });
        // Sail Cloud ended this PC's sign-in while Sail was open: tell the window so it can say why.
        if (accountServices && accountServices.accountService) {
            accountServices.accountService.onSignedOutNotice = () => {
                if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('account-signed-out-notice');
                notifySailHubGuestAuthChange();
            };
        }
        if (platformSupport.features.remoteContent.available && platformSupport.features.discord.available) {
            discordFriends = require('./runtime/discordFriends').createDiscordFriends({
                filePath: path.join(app.getPath('userData'), 'discord-friends.json'),
                safeStorage: require('./runtime/protectedStorage').protectStorage(safeStorage),
                WebSocket: require('ws'),
                onChange: now => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('discord-friends-changed', now); }
            });
            discordFriends.start();
        }
        setTimeout(() => { try { legacyCloudReferences.rememberSaveNames(); } catch (error) { console.warn('Cloud save names were not read:', error.message); } }, 5000).unref();
        maintenanceService = registerMaintenanceIpc({
            app, ipcMain: supportedIpcMain, BrowserWindow, dialog, shell, providerEnabled: platformSupport.features.maintenance.available,
            findExecutable: findBestExe, authorizeIpcEvent,
            profileStore: accountServices.profileStore
        });
        achievementService = registerAchievementIpc({
            app, ipcMain: supportedIpcMain, BrowserWindow, Notification, dialog, authorizeIpcEvent, enabled: platformSupport.features.achievements.available,
            profileStore: accountServices.profileStore,
            resolveSteamInstallation: resolveLocallyInstalledSteamAppId
        });
        if (nativeContext.gateway) {
            nativeProvider = new (require('./runtime/native/provider').NativeProvider)({
                gateway: nativeContext.gateway, journal: runtimeRecovery, fixtureRoot: nativeContext.fixtureRoot,
                sessionRoot: path.join(app.getPath('userData'), 'runtime', 'native'),
                canAccessSession: session => {
                    try {
                        const scope = accountServices.profileStore.activeGameMetadata(session.gameId);
                        return `${scope.profileId}:${scope.libraryId}` === session.libraryKey;
                    } catch (_) { return false; }
                },
                onEnded: event => {
                    try { protonManager?.installations?.accept(event); } catch (_) { console.warn('Installation completion could not be recorded; its queue will not continue without a receipt.'); }
                    sendRuntimeSessionEnded(event);
                },
                onChanged: state => {
                    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('native-runtime-state', { ...state, steamPlay: steamPlayWatcher ? steamPlayWatcher.state() : [] });
                    refreshDiscordPresence().catch(() => {});
                }
            });
            protonProvider = new (require('./runtime/proton/provider').ProtonProvider)({ manager: protonManager, nativeProvider });
            protonManager.installations = new (require('./runtime/proton/installations').WindowsInstallations)({ manager: protonManager, provider: protonProvider,
                snapshot: () => runtimeRecovery.snapshot() });
            protonManager.prerequisites = new (require('./runtime/proton/prerequisiteDownloads').PrerequisiteDownloads)({
                manager: protonManager, installations: protonManager.installations, enabled: platformSupport.features.steamMetadata.available });
            protonManager.firstLaunch = new (require('./runtime/proton/firstLaunch').FirstLaunch)({
                manager: protonManager, enabled: platformSupport.features.steamMetadata.available });
            platformSupport.features.nativeGames = await nativeProvider.initialize();
            platformSupport.features.protonSetup = { available: platformSupport.features.nativeGames.available, reason: platformSupport.features.nativeGames.reason };
            platformSupport.features.standaloneProton = protonManager.launchReadiness();
            platformSupport.features.standaloneProton.available &&= platformSupport.features.nativeGames.available && nativeProvider.scriptsAvailable && nativeProvider.windowsTrackingAvailable;
            if (!platformSupport.features.standaloneProton.available) platformSupport.features.standaloneProton.reason ||= require('./runtime/proton/manager').LAUNCH_PENDING_REASON;
            platformSupport.features.standaloneWine = protonManager.wineLaunchReadiness();
            platformSupport.features.standaloneWine.available &&= platformSupport.features.nativeGames.available && nativeProvider.scriptsAvailable && nativeProvider.wineTrackingAvailable;
            if (!platformSupport.features.standaloneWine.available) platformSupport.features.standaloneWine.reason ||= require('./runtime/proton/wine').WINE_PENDING_REASON;
            platformSupport.features.nativeScripts = { available: platformSupport.features.nativeGames.scriptsAvailable === true,
                reason: platformSupport.features.nativeGames.scriptsAvailable ? '' : require('./runtime/platformSupport').NATIVE_SCRIPT_UNAVAILABLE_REASON };
            platformSupport.features.emulation = { available: platformSupport.features.nativeGames.available,
                reason: platformSupport.features.nativeGames.available ? '' : 'Emulator and ROM games need the Linux native launcher, which is unavailable.' };
            platformSupport.features.desktopShortcuts.available = !platformSupport.isolated
                && platformSupport.features.nativeGames.available;
            if (platformSupport.features.desktopShortcuts.available) platformSupport.features.desktopShortcuts.reason = '';
        }
        createWindow();
        if (process.platform !== 'linux' && !platformSupport.isolated) startRuntimeMonitor();
        try {
            if (platformSupport.isolated && process.env.SAIL_DEV_WITHOUT_TRAY === '1') throw new Error('Tray disabled for the isolated failure check.');
            tray = new Tray(path.join(__dirname, process.platform === 'linux' ? 'icon.png' : 'icon.ico'));
            trayAvailable = true;
            const buildTrayMenu = () => Menu.buildFromTemplate([
                { label: 'Open Sail Launcher', click: () => desktopActivation.focus() },
                { label: 'Quit', click: () => requestApplicationQuit() }
            ]);
            tray.setToolTip('Sail Launcher');
            tray.setContextMenu(buildTrayMenu());
            // The menu is built before the page reports its language; rebuild it when that changes.
            mainI18n.onChange(() => { if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu()); });
            const showLauncher = () => desktopActivation.focus();
            tray.on('double-click', showLauncher);
            tray.on('click', showLauncher);
        } catch (error) {
            if (process.platform !== 'linux' && !platformSupport.isolated) throw error;
            trayAvailable = false;
            console.warn('Tray unavailable; closing the window exits this session.');
        }

    });
}
