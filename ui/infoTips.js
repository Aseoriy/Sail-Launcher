/* The small "i" buttons in settings: what an option means and, where there is one, the real place on this PC.
   The path comes from the main process for showing only. It is never stored, and nothing is sent back but the
   name of the place. */
(function () {
    'use strict';

    const editedGame = () => {
        const game = typeof myGames !== 'undefined' && typeof editingIndex !== 'undefined' && editingIndex > -1 ? myGames[editingIndex] : null;
        return game ? String(game.id) : '';
    };
    // label: where the button goes. after: what the explanation opens under (the row of the label when left out).
    const TIPS = [
        { label: '#linuxArchiveTitle', after: '#linuxArchiveTitle',
            text: 'Linux supports direct HTTPS transfers, torrents, and ZIP, RAR and 7z archives. For browser verification, download separately, then import the archive. Setup uses this game’s Proton environment.' },
        { label: 'label[for="dlInstallDirInput"]', after: '.dl-set-row:has(#dlInstallDirInput)', place: 'download-root',
            text: 'This is the folder Sail downloads and installs games into. Each game gets its own folder inside it.' },
        { label: '.dl-set-toggle:has(#dlSkipRedistToggle) > span', after: '.dl-set-toggle:has(#dlSkipRedistToggle) + .dl-set-note',
            text: 'These are Microsoft parts like DirectX and Visual C++ that many games need. Most PCs already have them.' },
        { label: 'label[for="gamePath"]', after: '.input-row:has(#gamePath)', place: 'game-exe', game: true,
            text: 'This is the file Sail starts when you press Play. Its location stays on this PC, so on another PC you pick it again.' },
        { label: 'label[for="localSave"]', after: '.input-row:has(#localSave)', place: 'game-save', game: true,
            text: 'This is where the game keeps its saves. Sail backs up and syncs what is in this folder.' },
        { label: 'label[for="saveDetectionModeSelect"] strong',
            text: 'The folder scanner looks in the usual places for a folder with the game\'s name. Ludusavi is a community list of where games keep their saves.' },
        { label: 'label[for="saveBackupCountSelect"] strong', place: 'save-versions',
            text: 'Sail keeps this many older copies of each game\'s saves. The oldest one goes when a new one is made.' },
        { label: '.acct-row:has(#disableLocalSavesToggle) strong',
            text: 'Sail normally keeps a copy of your saves on this PC before replacing them. With this on, there is no older copy to go back to.' },
        { label: '.acct-row:has(#exportDataBtn) strong', place: 'user-data',
            text: 'Everything Sail knows about your library is in its data folder on this PC. Export saves a copy where you choose. Please don\'t change files in there while Sail is open.' },
        { label: '.acct-row:has(#syncConflictMode) strong',
            text: 'If you used Sail on two PCs, both can have changes. Ask me lets you choose, Newest wins keeps the latest, and This PC wins always keeps what is here.' },
        { label: 'label[for="maintenanceSnapshotLocation"]', after: '.input-row:has(#maintenanceSnapshotLocation)', place: 'snapshots',
            text: 'Snapshots are safety copies of game files, so a repair can be undone. Unless you pick a folder, they are kept with Sail\'s own data.' }
    ];

    const make = (tag, className, text) => {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text) element.textContent = text;
        return element;
    };
    const ask = (tip, action) => require('electron').ipcRenderer.invoke('local-location', { target: tip.place, action, gameId: tip.game ? editedGame() : '' });

    async function fillPlace(tip, box) {
        if (tip.game && !editedGame()) {
            box.replaceChildren(make('p', 'info-tip-word', 'You can see the location here once the game is saved.'));
            return;
        }
        const place = await ask(tip, 'describe').catch(() => null);
        if (!box.isConnected) return;
        if (!place || !place.path) {
            box.replaceChildren(make('p', 'info-tip-word', place && place.missing
                ? 'Sail can\'t find the chosen folder any more. Choose it again.' : 'Nothing is chosen here yet.'));
            return;
        }
        const path = make('code', 'info-tip-path', place.path);
        path.setAttribute('data-no-translate', '');
        const word = make('p', 'info-tip-word');
        word.setAttribute('role', 'status');
        const say = text => { word.textContent = text; };
        const button = (text, run) => {
            const element = make('button', 'outline', text);
            element.type = 'button';
            element.addEventListener('click', () => run().catch(() => say('That did not work. Please try again.')));
            return element;
        };
        const show = button(process.platform === 'win32' ? 'Show in File Explorer' : 'Show in files', async () => {
            const result = await ask(tip, 'open');
            say(result && result.done ? '' : 'This folder is not there yet. Sail makes it when it is needed.');
        });
        show.disabled = !place.exists;
        const copy = button('Copy path', async () => { await ask(tip, 'copy'); say('Copied'); });
        if (!place.exists) say('This folder is not there yet. Sail makes it when it is needed.');
        else if (place.isDefault) say('You have not picked a folder, so Sail uses its own.');
        const buttons = make('div', 'info-tip-buttons');
        buttons.append(show, copy);
        box.replaceChildren(path, buttons, word);
    }

    let made = 0;
    function addTip(tip) {
        const label = document.querySelector(tip.label);
        const row = tip.after ? document.querySelector(tip.after) : label && label.closest('.acct-row');
        if (!label || !row || label.querySelector('.info-btn')) return;
        const id = `infoTip${++made}`;
        const button = make('button', 'info-btn'); // its "i" is drawn by the stylesheet, so searches and labels don't read it
        button.type = 'button';
        button.setAttribute('aria-label', 'What does this mean?');
        button.title = 'What does this mean?';
        button.setAttribute('aria-expanded', 'false');
        button.setAttribute('aria-controls', id);
        const panel = make('div', 'info-tip');
        panel.id = id;
        panel.hidden = true;
        const where = tip.place ? make('div', 'info-tip-place') : null;
        panel.append(...[make('p', '', tip.text), where].filter(Boolean));
        row.after(panel);
        if (window.SailMotion) SailMotion.watch(panel);
        button.addEventListener('click', async event => {
            // Inside a switch's label a click would also flip the switch.
            event.preventDefault();
            event.stopPropagation();
            const open = panel.hidden;
            button.setAttribute('aria-expanded', String(open));
            // The place is known before the panel opens, so it opens to its full size in one go.
            if (open && where) await fillPlace(tip, where);
            panel.hidden = button.getAttribute('aria-expanded') !== 'true';
        });
        button.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); });
        label.append(button);
        const close = () => { panel.hidden = true; button.setAttribute('aria-expanded', 'false'); };
        // Browse may choose another place.
        row.addEventListener('click', event => { const other = event.target.closest('button'); if (where && other && other !== button) close(); });
        // Another game, or another visit: closed again, so an old place never shows.
        const home = label.closest('.modal');
        if (home) new MutationObserver(() => {
            if (!home.classList.contains('show')) close();
        }).observe(home, { attributes: true, attributeFilter: ['class'] });
    }

    function start() { TIPS.forEach(addTip); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
