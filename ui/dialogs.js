(function () {
    'use strict';

    const queue = [];
    let active = false;
    let activeDialog = null;

    function classify(message, requestedTone) {
        if (requestedTone) return requestedTone;
        const value = String(message || '').toLowerCase();
        // A message that says how it went is not judged by its wording ("removed" is not a warning there).
        if (/^✅/u.test(value)) return 'success';
        if (/^(❌|⚠)/u.test(value)) return 'danger';
        if (/delete|remove|overwrite|reset|clear|hide all|warning|cannot be undone|failed|error|permanent/.test(value)) return 'danger';
        if (/success|complete|exported|linked|up to date/.test(value)) return 'success';
        return 'info';
    }

    function labels(tone, kind, options) {
        if (options.confirmText) return options.confirmText;
        if (kind === 'alert') return 'Got it';
        if (tone === 'danger') return 'Continue';
        return 'Confirm';
    }

    // "Please confirm" belongs to a question. A notice with nothing to answer gets a title that says what it is.
    function titleFor(tone, kind, message) {
        if (tone === 'success') return 'All set';
        if (tone === 'danger' && kind === 'alert') {
            return /fail|error|could not|couldn[’']t|unable|cannot/i.test(String(message || '')) ? 'Something went wrong' : 'Heads up';
        }
        if (tone === 'danger') return 'Please confirm';
        return kind === 'confirm' ? 'Quick confirmation' : 'Heads up';
    }

    function iconFor(tone, kind) {
        if (tone === 'danger') return '!';
        if (tone === 'success') return '✓';
        return kind === 'confirm' ? '?' : 'i';
    }

    function choiceIcon(name) {
        const icons = {
            file: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"></path><path d="M14 2v6h6M8 13h8M8 17h6"></path></svg>',
            folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a3 3 0 0 1-3 3H5a2 2 0 0 1-2-2Z"></path><path d="M3 9h18"></path></svg>',
            pc: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"></rect><path d="M8 20h8M12 16v4"></path></svg>',
            cloud: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18a5 5 0 0 1-.6-9.96A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9Z"></path></svg>'
        };
        return icons[name] || icons.file;
    }

    function runNext() {
        if (active || !queue.length) return;
        active = true;
        const request = queue.shift();
        const options = request.options || {};
        const tone = classify(options.message, options.tone);
        const kind = options.kind || 'alert';
        const dialogState = { key: options.dialogKey || '', kind, finish: null };
        activeDialog = dialogState;
        const layer = document.createElement('div');
        layer.className = 'sail-dialog-layer';
        layer.setAttribute('role', 'presentation');

        const card = document.createElement('section');
        card.className = 'sail-dialog-card';
        card.dataset.tone = tone;
        card.dataset.kind = kind;
        card.setAttribute('role', kind === 'alert' ? 'alertdialog' : 'dialog');
        card.setAttribute('aria-modal', 'true');

        const body = document.createElement('div');
        body.className = 'sail-dialog-body';
        const icon = document.createElement('div');
        icon.className = 'sail-dialog-icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.textContent = iconFor(tone, kind);
        const copy = document.createElement('div');
        copy.className = 'sail-dialog-copy';
        const eyebrow = document.createElement('div');
        eyebrow.className = 'sail-dialog-eyebrow';
        eyebrow.textContent = options.eyebrow || 'Sail Launcher';
        const title = document.createElement('h2');
        title.className = 'sail-dialog-title';
        title.id = `sail-dialog-title-${Date.now()}`;
        title.textContent = options.title || titleFor(tone, kind, options.message);
        const message = document.createElement('div');
        message.className = 'sail-dialog-message';
        message.textContent = String(options.message == null ? '' : options.message).replace(/^[✅❌ℹ️⚠️]+\s*/u, '');
        copy.append(eyebrow, title, message);

        const choiceButtons = [];
        if (kind === 'choice') {
            const choiceList = document.createElement('div');
            choiceList.className = 'sail-dialog-choice-list';
            (Array.isArray(options.choices) ? options.choices : []).forEach((choice, index) => {
                if (!choice || choice.value == null) return;
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'sail-dialog-choice';
                button.dataset.choiceIndex = String(index);
                const icon = document.createElement('span');
                icon.className = 'sail-dialog-choice-icon';
                icon.innerHTML = choiceIcon(choice.icon);
                const choiceCopy = document.createElement('span');
                choiceCopy.className = 'sail-dialog-choice-copy';
                const label = document.createElement('strong');
                label.textContent = String(choice.label || choice.value);
                choiceCopy.appendChild(label);
                if (choice.description) {
                    const description = document.createElement('small');
                    description.textContent = String(choice.description);
                    choiceCopy.appendChild(description);
                }
                button.append(icon, choiceCopy);
                choiceList.appendChild(button);
                choiceButtons.push({ button, value: choice.value });
            });
            copy.appendChild(choiceList);
        }

        // kind 'pick': a list to tick (with a filter when it is long). Answers with the picked values, or null.
        const pickRows = [];
        let pickCount = null;
        let pickFilter = null;
        if (kind === 'pick') {
            const items = (Array.isArray(options.items) ? options.items : []).filter(item => item && item.value != null);
            const tools = document.createElement('div');
            tools.className = 'sail-pick-tools';
            if (items.length > 6) {
                pickFilter = document.createElement('input');
                pickFilter.className = 'sail-dialog-input sail-pick-filter';
                pickFilter.type = 'search';
                pickFilter.placeholder = options.filterPlaceholder || 'Filter…';
                pickFilter.setAttribute('aria-label', options.filterPlaceholder || 'Filter');
                tools.appendChild(pickFilter);
            }
            const bulk = (text, checked) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'sail-pick-bulk';
                button.textContent = text;
                // Acts on what the filter shows, so "Select all" after typing a name picks just those.
                button.addEventListener('click', () => {
                    pickRows.forEach(row => { if (!row.button.disabled && !row.button.hidden) setPicked(row, checked); });
                    updatePickCount();
                });
                return button;
            };
            const selectAll = bulk('Select all', true);
            const selectNone = bulk('Select none', false);
            pickCount = document.createElement('span');
            pickCount.className = 'sail-pick-count';
            tools.append(selectAll, selectNone, pickCount);

            const list = document.createElement('div');
            list.className = 'sail-pick-list';
            list.setAttribute('role', 'group');
            items.forEach(item => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'sail-pick-row';
                button.setAttribute('role', 'checkbox');
                button.disabled = !!item.disabled;
                const box = document.createElement('span');
                box.className = 'sail-pick-box';
                box.setAttribute('aria-hidden', 'true');
                const rowCopy = document.createElement('span');
                rowCopy.className = 'sail-pick-copy';
                const label = document.createElement('strong');
                label.textContent = String(item.label || item.value);
                rowCopy.appendChild(label);
                if (item.detail) {
                    const detail = document.createElement('small');
                    detail.textContent = String(item.detail);
                    rowCopy.appendChild(detail);
                }
                button.append(box, rowCopy);
                list.appendChild(button);
                const row = { button, value: item.value, text: `${item.label || item.value} ${item.detail || ''}`.toLowerCase(), picked: false };
                setPicked(row, !!item.checked && !item.disabled);
                button.addEventListener('click', () => { setPicked(row, !row.picked); updatePickCount(); });
                pickRows.push(row);
            });
            if (pickFilter) {
                pickFilter.addEventListener('input', () => {
                    const words = pickFilter.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
                    pickRows.forEach(row => { row.button.hidden = !words.every(word => row.text.includes(word)); });
                });
            }
            copy.append(tools, list);
        }
        function setPicked(row, picked) {
            row.picked = picked;
            row.button.setAttribute('aria-checked', picked ? 'true' : 'false');
            row.button.classList.toggle('is-picked', picked);
        }

        let input = null;
        if (kind === 'prompt') {
            input = document.createElement('input');
            input.className = 'sail-dialog-input';
            input.value = options.defaultValue || '';
            input.placeholder = options.placeholder || '';
            copy.appendChild(input);
        }
        body.append(icon, copy);

        const actions = document.createElement('div');
        actions.className = 'sail-dialog-actions';
        let cancelButton = null;
        if (kind !== 'alert') {
            cancelButton = document.createElement('button');
            cancelButton.type = 'button';
            cancelButton.className = 'outline sail-dialog-cancel';
            cancelButton.textContent = options.cancelText || 'Cancel';
            actions.appendChild(cancelButton);
        }
        let primary = null;
        if (kind !== 'choice') {
            primary = document.createElement('button');
            primary.type = 'button';
            primary.className = 'sail-dialog-primary';
            primary.textContent = labels(tone, kind, options);
            actions.appendChild(primary);
        }
        function updatePickCount() {
            if (kind !== 'pick') return;
            const count = pickRows.filter(row => row.picked).length;
            pickCount.textContent = `${count} of ${pickRows.filter(row => !row.button.disabled).length} picked`;
            primary.disabled = count === 0;
            primary.textContent = typeof options.confirmText === 'function' ? options.confirmText(count) : (options.confirmText || `Add ${count}`);
        }
        updatePickCount();
        card.append(body, actions);
        card.setAttribute('aria-labelledby', title.id);
        layer.appendChild(card);
        document.body.appendChild(layer);

        let settled = false;
        const finish = value => {
            if (settled) return;
            settled = true;
            document.removeEventListener('keydown', onKey, true);
            layer.classList.add('is-closing');
            if (activeDialog === dialogState) activeDialog = null;
            // Answer straight away so the action starts while the dialog fades; the next dialog waits for the fade.
            request.resolve(value);
            setTimeout(() => {
                layer.remove();
                active = false;
                runNext();
            }, 120);
        };
        dialogState.finish = finish;
        const accept = () => {
            if (kind === 'pick') {
                const picked = pickRows.filter(row => row.picked).map(row => row.value);
                if (picked.length) finish(picked);
                return;
            }
            finish(kind === 'prompt' ? input.value : true);
        };
        const cancel = () => finish(kind === 'prompt' || kind === 'choice' || kind === 'pick' ? null : false);
        const onKey = event => {
            if (event.key === 'Escape') { event.preventDefault(); kind === 'alert' ? accept() : cancel(); }
            if (event.key === 'Enter' && event.target && event.target.closest && event.target.closest('.sail-dialog-choice')) {
                event.preventDefault();
                const choice = choiceButtons.find(item => item.button === event.target.closest('.sail-dialog-choice'));
                if (choice) finish(choice.value);
                return;
            }
            if (kind === 'pick' && event.key === 'Enter') {
                // Enter presses the focused button (tick a row, Add...) and never submits from the filter box.
                if (event.target === pickFilter) event.preventDefault();
                return;
            }
            // Enter on Cancel means Cancel, not the main button.
            if (event.key === 'Enter' && event.target && event.target.closest && event.target.closest('.sail-dialog-cancel')) { event.preventDefault(); cancel(); return; }
            if (event.key === 'Enter' && (!input || event.target === input)) { event.preventDefault(); accept(); }
            if (event.key === 'Tab' && kind === 'pick') {
                const focusable = [...card.querySelectorAll('button, input')].filter(element => !element.disabled && !element.hidden);
                if (!focusable.length) return;
                const current = focusable.indexOf(document.activeElement);
                event.preventDefault();
                focusable[(current + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length].focus();
                return;
            }
            if (event.key === 'Tab') {
                const focusable = [...choiceButtons.map(item => item.button), cancelButton, primary].filter(Boolean);
                if (input) focusable.unshift(input);
                if (!focusable.length) return;
                const current = focusable.indexOf(document.activeElement);
                event.preventDefault();
                focusable[(current + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length].focus();
            }
        };
        if (primary) primary.addEventListener('click', accept);
        if (cancelButton) cancelButton.addEventListener('click', cancel);
        choiceButtons.forEach(choice => choice.button.addEventListener('click', () => finish(choice.value)));
        layer.addEventListener('mousedown', event => { if (event.target === layer && kind !== 'alert') cancel(); });
        document.addEventListener('keydown', onKey, true);
        requestAnimationFrame(() => (input || pickFilter || pickRows.find(row => !row.button.disabled)?.button || choiceButtons[0]?.button || primary || cancelButton)?.focus());
    }

    function enqueue(options) {
        return new Promise(resolve => {
            queue.push({ options, resolve });
            runNext();
        });
    }

    window.sailAlert = (message, options = {}) => enqueue(Object.assign({}, options, { kind: 'alert', message }));
    window.sailConfirm = (message, options = {}) => enqueue(Object.assign({}, options, { kind: 'confirm', message }));
    window.sailPrompt = (message, defaultValue = '', options = {}) => enqueue(Object.assign({}, options, { kind: 'prompt', message, defaultValue }));
    window.sailChoice = (message, choices, options = {}) => enqueue(Object.assign({}, options, { kind: 'choice', message, choices }));
    // items: [{ value, label, detail, checked, disabled }]. Resolves to the picked values, or null when cancelled.
    // options.confirmText may be a function of the picked count.
    window.sailPickList = (message, items, options = {}) => enqueue(Object.assign({}, options, { kind: 'pick', message, items }));
    window.dismissSailAlert = dialogKey => {
        if (activeDialog && activeDialog.kind === 'alert' && activeDialog.finish && (!dialogKey || activeDialog.key === dialogKey)) {
            activeDialog.finish(true);
            return true;
        }
        const queuedIndex = queue.findIndex(request => {
            const options = request.options || {};
            return options.kind === 'alert' && dialogKey && options.dialogKey === dialogKey;
        });
        if (queuedIndex < 0) return false;
        const [request] = queue.splice(queuedIndex, 1);
        request.resolve(true);
        return true;
    };

    // A right-click menu drawn by Sail itself. The system menu took a moment to open on Linux and ignored the theme.
    // items: [{ label, run, danger, disabled }] with null for a divider. Returns a function that closes it.
    let closeContextMenu = null;
    window.sailContextMenu = (items, position = {}) => {
        if (closeContextMenu) closeContextMenu();
        const menu = document.createElement('div');
        menu.className = 'sail-context-menu';
        menu.id = 'sailContextMenu';
        menu.setAttribute('role', 'menu');
        menu.tabIndex = -1;
        const buttons = [];
        (Array.isArray(items) ? items : []).forEach(item => {
            if (!item) {
                if (menu.lastChild && !menu.lastChild.classList.contains('sail-context-divider')) {
                    const divider = document.createElement('div');
                    divider.className = 'sail-context-divider';
                    divider.setAttribute('role', 'separator');
                    menu.appendChild(divider);
                }
                return;
            }
            const button = document.createElement('button');
            button.type = 'button';
            button.className = `sail-context-item sail-own-hover${item.danger ? ' is-danger' : ''}`;
            button.setAttribute('role', 'menuitem');
            button.textContent = String(item.label || '');
            button.disabled = !!item.disabled;
            button.addEventListener('click', () => {
                close();
                try { item.run(); } catch (error) { console.error('Menu action failed:', error); }
            });
            menu.appendChild(button);
            buttons.push(button);
        });
        if (menu.lastChild && menu.lastChild.classList.contains('sail-context-divider')) menu.lastChild.remove();
        if (!buttons.length) return () => {};
        document.body.appendChild(menu);

        // Opens at the pointer, or under the element it belongs to, and is kept inside the window.
        const box = menu.getBoundingClientRect();
        const anchor = position.anchor && position.anchor.getBoundingClientRect ? position.anchor.getBoundingClientRect() : null;
        let left = Number.isFinite(position.x) ? position.x : anchor ? anchor.left : 0;
        let top = Number.isFinite(position.y) ? position.y : anchor ? anchor.bottom : 0;
        if (left + box.width > window.innerWidth - 6) left = Math.max(6, window.innerWidth - box.width - 6);
        if (top + box.height > window.innerHeight - 6) top = Math.max(6, (Number.isFinite(position.y) ? position.y : anchor ? anchor.top : top) - box.height);
        menu.style.left = `${Math.round(left)}px`;
        menu.style.top = `${Math.round(top)}px`;

        const returnFocus = document.activeElement;
        const enabled = () => buttons.filter(button => !button.disabled);
        const move = step => {
            const list = enabled();
            if (!list.length) return;
            const index = list.indexOf(document.activeElement);
            list[(index + step + list.length) % list.length].focus();
        };
        const onKey = event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
            else if (event.key === 'ArrowDown') { event.preventDefault(); move(1); }
            else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
            else if (event.key === 'Home') { event.preventDefault(); const list = enabled(); if (list.length) list[0].focus(); }
            else if (event.key === 'End') { event.preventDefault(); const list = enabled(); if (list.length) list[list.length - 1].focus(); }
            else if (event.key === 'Tab') close(true);
        };
        const onPointer = event => { if (!menu.contains(event.target)) close(); };
        const onAway = () => close();
        const onScroll = event => { if (!menu.contains(event.target)) close(); };
        let closed = false;
        function close(restoreFocus = false) {
            if (closed) return;
            closed = true;
            if (closeContextMenu === close) closeContextMenu = null;
            document.removeEventListener('mousedown', onPointer, true);
            document.removeEventListener('contextmenu', onPointer, true);
            document.removeEventListener('keydown', onKey, true);
            document.removeEventListener('scroll', onScroll, true);
            window.removeEventListener('blur', onAway);
            window.removeEventListener('resize', onAway);
            if (window.SailMotion) window.SailMotion.dismiss(menu); else menu.remove();
            if (restoreFocus && returnFocus && returnFocus.isConnected && typeof returnFocus.focus === 'function') returnFocus.focus();
        }
        closeContextMenu = close;
        document.addEventListener('mousedown', onPointer, true);
        document.addEventListener('contextmenu', onPointer, true);
        document.addEventListener('keydown', onKey, true);
        document.addEventListener('scroll', onScroll, true);
        window.addEventListener('blur', onAway);
        window.addEventListener('resize', onAway);
        // Opened from the keyboard (menu key or Shift+F10), the first entry takes focus right away.
        if (position.keyboard) enabled()[0]?.focus(); else menu.focus({ preventScroll: true });
        return close;
    };

    // Route legacy alerts through the themed system. Confirmation call sites use
    // sailConfirm explicitly because a custom dialog cannot synchronously block Chromium.
    window.alert = message => { void window.sailAlert(message); };
})();
