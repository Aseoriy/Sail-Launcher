(function () {
    'use strict';

    // Toasts and the notification center.
    // - window.sailToast(message, { tone, action, timeoutMs, key }) shows a small, non-blocking note.
    //   tone: 'success' | 'info' | 'warning' | 'error'. action: { label, run }. Errors stay until
    //   dismissed. A `key` replaces an earlier toast with the same key instead of stacking.
    // - Every toast is also kept in the notification center (bell in the title bar), last 50.
    // Questions and anything the user must answer stay in sailConfirm / sailChoice dialogs.

    const MAX_VISIBLE = 4;
    const MAX_HISTORY = 50;
    const DEFAULT_TIMEOUT = { success: 4500, info: 6000, warning: 9000, error: 0 };
    const ICONS = { success: '✓', info: 'i', warning: '!', error: '!' };
    const history = [];
    let unread = 0;
    let stack = null;
    let panel = null;

    function reduceMotion() {
        return document.body.classList.contains('reduce-motion')
            || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }

    function ensureStack() {
        if (stack && stack.isConnected) return stack;
        stack = document.createElement('div');
        stack.className = 'sail-toast-stack';
        stack.setAttribute('role', 'region');
        stack.setAttribute('aria-label', 'Notifications');
        document.body.appendChild(stack);
        return stack;
    }

    function cleanText(value, max) {
        return String(value == null ? '' : value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
    }

    function updateBell() {
        const badge = document.getElementById('notificationCenterCount');
        const button = document.getElementById('notificationCenterBtn');
        if (badge) {
            badge.textContent = unread > 9 ? '9+' : String(unread);
            badge.hidden = unread === 0;
        }
        if (button) button.setAttribute('aria-label', unread ? `Notifications, ${unread} unread` : 'Notifications');
    }

    function dismiss(toast) {
        if (!toast || toast.dataset.closing) return;
        toast.dataset.closing = '1';
        clearTimeout(toast._timer);
        if (reduceMotion()) { toast.remove(); return; }
        toast.classList.add('leaving');
        setTimeout(() => toast.remove(), 220);
    }

    function actionButton(action, after) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'sail-toast-action';
        button.textContent = cleanText(action.label, 40) || 'Open';
        button.addEventListener('click', () => {
            try { Promise.resolve(action.run()).catch(error => window.sailToast(error && error.message || String(error), { tone: 'error' })); }
            finally { after(); }
        });
        return button;
    }

    function sailToast(message, options = {}) {
        const text = cleanText(message, 600);
        if (!text) return null;
        const tone = ['success', 'info', 'warning', 'error'].includes(options.tone) ? options.tone : 'info';
        const action = options.action && typeof options.action.run === 'function' ? options.action : null;
        const entry = { id: Date.now() + Math.random(), text, tone, at: Date.now(), action, read: false };
        history.unshift(entry);
        history.length = Math.min(history.length, MAX_HISTORY);
        unread += 1;
        updateBell();
        renderPanel();

        const host = ensureStack();
        if (options.key) {
            host.querySelectorAll('.sail-toast').forEach(node => { if (node.dataset.key === String(options.key)) dismiss(node); });
        }
        const toast = document.createElement('div');
        toast.className = `sail-toast sail-toast-${tone}`;
        if (options.key) toast.dataset.key = String(options.key);
        // Errors interrupt screen readers; everything else waits its turn.
        toast.setAttribute('role', tone === 'error' ? 'alert' : 'status');
        const icon = document.createElement('span');
        icon.className = 'sail-toast-icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.textContent = ICONS[tone];
        const body = document.createElement('div');
        body.className = 'sail-toast-text';
        body.textContent = text;
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'sail-toast-close';
        close.setAttribute('aria-label', 'Dismiss notification');
        close.textContent = '✕';
        close.addEventListener('click', () => dismiss(toast));
        toast.append(icon, body);
        if (action) toast.append(actionButton(action, () => dismiss(toast)));
        toast.append(close);
        host.appendChild(toast);
        while (host.querySelectorAll('.sail-toast:not([data-closing])').length > MAX_VISIBLE) {
            dismiss(host.querySelector('.sail-toast:not([data-closing])'));
        }
        const timeout = options.timeoutMs !== undefined ? Number(options.timeoutMs) : DEFAULT_TIMEOUT[tone];
        if (timeout > 0) {
            const start = () => { toast._timer = setTimeout(() => dismiss(toast), timeout); };
            toast.addEventListener('mouseenter', () => clearTimeout(toast._timer));
            toast.addEventListener('mouseleave', start);
            toast.addEventListener('focusin', () => clearTimeout(toast._timer));
            start();
        }
        return toast;
    }

    function formatTime(at) {
        return new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    }

    function renderPanel() {
        if (!panel || panel.hidden) return;
        const list = panel.querySelector('.sail-notify-list');
        list.replaceChildren();
        if (!history.length) {
            const empty = document.createElement('div');
            empty.className = 'sail-notify-empty';
            empty.textContent = 'No notifications yet.';
            list.appendChild(empty);
            return;
        }
        for (const entry of history) {
            const row = document.createElement('div');
            row.className = `sail-notify-row sail-toast-${entry.tone}`;
            const icon = document.createElement('span');
            icon.className = 'sail-toast-icon';
            icon.setAttribute('aria-hidden', 'true');
            icon.textContent = ICONS[entry.tone];
            const copy = document.createElement('div');
            copy.className = 'sail-notify-copy';
            const text = document.createElement('div');
            text.textContent = entry.text;
            const time = document.createElement('small');
            time.textContent = formatTime(entry.at);
            copy.append(text, time);
            row.append(icon, copy);
            if (entry.action) row.append(actionButton(entry.action, () => {}));
            list.appendChild(row);
        }
    }

    function closePanel() {
        if (!panel) return;
        panel.hidden = true;
        document.removeEventListener('mousedown', onOutside, true);
        document.removeEventListener('keydown', onKey, true);
    }
    function onOutside(event) {
        if (panel && !panel.contains(event.target) && !event.target.closest('#notificationCenterBtn')) closePanel();
    }
    function onKey(event) {
        if (event.key === 'Escape') { closePanel(); const button = document.getElementById('notificationCenterBtn'); if (button) button.focus(); }
    }

    function ensurePanel() {
        if (!panel) {
            panel = document.createElement('div');
            panel.className = 'sail-notify-panel';
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-label', 'Notifications');
            panel.hidden = true;
            const header = document.createElement('div');
            header.className = 'sail-notify-header';
            const title = document.createElement('strong');
            title.textContent = 'Notifications';
            const clear = document.createElement('button');
            clear.type = 'button';
            clear.className = 'outline';
            clear.textContent = 'Clear';
            clear.addEventListener('click', () => { history.length = 0; renderPanel(); });
            header.append(title, clear);
            const list = document.createElement('div');
            list.className = 'sail-notify-list';
            const slot = document.createElement('div');
            slot.className = 'sail-notify-slot'; // the download popup, when it was moved here
            panel.append(header, slot, list);
            document.body.appendChild(panel);
            if (window.SailMotion) window.SailMotion.watch(panel, 'pop');
        }
        return panel;
    }

    /** open: false only closes it. */
    function toggleNotificationCenter(open) {
        ensurePanel();
        if (!panel.hidden || open === false) { closePanel(); return; }
        panel.hidden = false;
        unread = 0;
        updateBell();
        renderPanel();
        document.addEventListener('mousedown', onOutside, true);
        document.addEventListener('keydown', onKey, true);
        const first = panel.querySelector('button');
        if (first) first.focus();
    }

    // alert() already uses Sail's own dialog. A message that only reports success doesn't need
    // to stop the user, so it becomes a toast; errors and warnings stay dialogs.
    function isPlainSuccess(message) {
        const text = String(message || '').trim();
        if (!text || text.length > 300 || /\n\s*\n/.test(text)) return false;
        if (/^(❌|⚠)|fail|error|could not|couldn[’']t|unable|cannot|invalid|not allowed|please|first\b/i.test(text)) return false;
        return /^✅|^ℹ️|success|exported|imported|restored|created|deleted|saved|linked|up to date|copied/i.test(text);
    }

    const dialogAlert = window.alert;
    window.alert = message => {
        if (isPlainSuccess(message)) {
            sailToast(String(message).replace(/^(✅|ℹ️)\s*/u, ''), { tone: /^ℹ️/u.test(String(message)) ? 'info' : 'success' });
            return;
        }
        if (typeof dialogAlert === 'function') dialogAlert(message);
    };

    window.sailToast = sailToast;
    window.toggleNotificationCenter = toggleNotificationCenter;
    window.sailNotificationSlot = () => ensurePanel().querySelector('.sail-notify-slot');
    window.sailToastInternals = { isPlainSuccess, history };
})();
