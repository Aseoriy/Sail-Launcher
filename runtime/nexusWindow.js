'use strict';

/**
 * One small window with the download page of one file on Nexus Mods. The person signs in and presses the button there;
 * Sail reads nothing of the page. It takes what the button gives: the nxm link of “Mod manager download”, or the file
 * itself of “Manual download”. The window closes after that.
 * The link never leaves this window, so nxm links of other programs (Vortex) stay with those programs.
 */
const PARTITION = 'persist:nexus-mods';
const NEXUS = /(^|\.)nexusmods\.com$/i;
const FILE_HOST = /(^|\.)(nexusmods\.com|nexus-cdn\.com)$/i;

const hostOf = address => { try { const url = new URL(address); return url.protocol === 'https:' ? url.hostname.toLowerCase() : ''; } catch (_) { return ''; } };

const BUTTON = 'Slow download';
const secure = address => String(address).replace(/^http:/i, 'https:');
const LOOK = { autoHideMenuBar: true, minimizable: false, maximizable: false, fullscreenable: false, backgroundColor: '#17171b' };
const PREFERENCES = { partition: PARTITION, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true };

function createNexusWindow({ BrowserWindow, session, openExternal, parent = () => null, title = 'Nexus Mods' }) {
    /** Answers with the nxm link, or with { saved: true } when the file itself came and is at `saveTo`. */
    function ask({ url, accepts, signal, saveTo, onPercent = () => {} }) {
        return new Promise((resolve, reject) => {
            const owner = parent();
            const win = new BrowserWindow({
                ...LOOK, width: 560, height: 740, minWidth: 380, minHeight: 420, title,
                parent: owner && !owner.isDestroyed() ? owner : undefined, webPreferences: PREFERENCES
            });
            win.setMenu(null);
            const page = win.webContents, store = page.session; // `page` is gone once the window is closed
            // It may do what a page needs to show itself, and nothing else.
            store.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
            store.setPermissionCheckHandler(() => false);
            let over = false, item = null, blocked = '', looking = 0;
            const pages = new Set([page]); // this window, and one the page opens itself
            const finish = (act, value) => {
                if (over) return;
                over = true;
                clearInterval(looking);
                signal.removeEventListener('abort', stop);
                store.removeListener('will-download', take);
                if (item && act === reject) item.cancel();
                if (!win.isDestroyed()) win.destroy();
                act(value);
            };
            const stop = () => finish(reject, new Error('The download was cancelled.'));
            /** What was not allowed is said in the title: a button that does nothing helps nobody. */
            const block = what => { blocked = String(what).slice(0, 80); name(); };
            const take = (event, download, contents) => {
                if (!pages.has(contents)) return;
                const from = hostOf(download.getURL().replace(/^blob:/i, ''));
                if (item || !saveTo || !FILE_HOST.test(from)) { event.preventDefault(); if (!item) block(`a file from ${from || 'another place'}`); return; }
                item = download;
                item.setSavePath(saveTo);
                enough();
                win.hide(); // gone for the person; the page may still be needed for the file
                onPercent(0);
                item.on('updated', () => { const all = item.getTotalBytes(); if (all > 0) onPercent(Math.min(100, Math.floor(item.getReceivedBytes() / all * 100))); });
                item.once('done', (_event, state) => { if (state === 'completed') finish(resolve, { saved: true }); else finish(reject, new Error('The download stopped. Try again.')); });
            };
            /** true when the address may open in this window. */
            const follow = address => {
                if (/^nxm:/i.test(address)) { if (accepts(address)) finish(resolve, address); else block('the link of another file'); return false; }
                const host = hostOf(address);
                if (!host) { block(String(address).split(':')[0] + ' link'); return false; }
                // Signing in with another account (Steam, Discord) leaves their site and comes back.
                const here = hostOf(page.getURL());
                if (FILE_HOST.test(host) || here === 'users.nexusmods.com' || here && !NEXUS.test(here)) return true;
                openExternal(address);
                block(`${host}, it opened in your browser`);
                return false;
            };
            const guard = event => { if (!follow(event.url)) event.preventDefault(); };
            function watch(contents) {
                contents.on('will-navigate', guard);
                contents.on('will-redirect', event => { if (event.isMainFrame && !follow(event.url)) event.preventDefault(); });
                contents.on('will-frame-navigate', event => { if (!event.isMainFrame && /^nxm:/i.test(event.url)) { event.preventDefault(); follow(event.url); } });
                contents.setWindowOpenHandler(({ url: address }) => {
                    // An empty window that the page fills or sends on by itself. It gets the same limits.
                    if (contents === page && (!address || address === 'about:blank')) return { action: 'allow', overrideBrowserWindowOptions: { ...LOOK, width: 520, height: 680, parent: win, webPreferences: PREFERENCES } };
                    const there = secure(address);
                    if (follow(there)) setImmediate(() => { if (!over) page.loadURL(there).catch(() => {}); });
                    return { action: 'deny' };
                });
                contents.on('did-create-window', child => { child.setMenu(null); pages.add(child.webContents); watch(child.webContents); });
            }
            watch(page);
            store.on('will-download', take);
            // There is no address bar, so the title always says whose page this is.
            const name = () => { if (!win.isDestroyed()) win.setTitle(`${title} · ${hostOf(page.getURL()) || 'nexusmods.com'}${blocked ? ` · Sail blocked ${blocked}` : ''}`); };
            win.on('page-title-updated', event => { event.preventDefault(); name(); });
            page.on('did-navigate', () => { blocked = ''; name(); });
            // Their download button is far below the top in a window this small, so the page seems to do nothing. Searching
            // the page for it, like Ctrl+F, brings it into view. The person still presses it.
            const lookFor = () => {
                clearInterval(looking);
                let left = 24;
                looking = setInterval(() => {
                    if (over || item || !left--) { clearInterval(looking); return; }
                    page.findInPage(BUTTON);
                }, 400);
            };
            const enough = () => clearInterval(looking);
            page.on('dom-ready', lookFor);
            page.on('found-in-page', (_event, result) => { if (result.finalUpdate && result.matches > 0) { enough(); page.stopFindInPage('clearSelection'); } });
            page.on('input-event', (_event, input) => { if (['mouseWheel', 'mouseDown', 'rawKeyDown', 'gestureScrollBegin'].includes(input.type)) enough(); }); // the person looks for themself
            page.on('did-fail-load', (_event, code, _text, _address, isMain) => { if (isMain && code !== -3) finish(reject, new Error('The page of this mod could not be loaded. Check your internet connection and try again.')); });
            win.on('closed', () => finish(reject, Object.assign(new Error('The download was cancelled.'), { cancelled: true })));
            if (signal.aborted) { stop(); return; }
            signal.addEventListener('abort', stop, { once: true });
            page.loadURL(url).catch(() => {}); // did-fail-load says so
        });
    }
    const signOut = () => session.fromPartition(PARTITION).clearStorageData();
    return { ask, signOut };
}

module.exports = { createNexusWindow, PARTITION };
