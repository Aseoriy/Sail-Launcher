'use strict';

// Settings search: type a few letters, see matching settings across all tabs, jump to one.
// rankSettings is pure (tested in Node); installSettingsSearch wires it to the settings modal.

function normalize(value) {
    return String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// entries: [{ tabId, tabLabel, text }]. Every query word must appear; word starts rank higher.
function rankSettings(entries, query, limit = 12) {
    const words = normalize(query).split(' ').filter(Boolean);
    if (!words.length) return [];
    const scored = [];
    const seen = new Set();
    for (const entry of Array.isArray(entries) ? entries : []) {
        const text = normalize(entry && entry.text);
        if (!text || text.length > 240) continue;
        const key = `${entry.tabId}|${text}`;
        if (seen.has(key)) continue;
        let score = 0;
        let ok = true;
        for (const word of words) {
            const index = text.indexOf(word);
            if (index < 0) { ok = false; break; }
            score += index === 0 ? 30 : text[index - 1] === ' ' ? 20 : 5;
        }
        if (!ok) continue;
        seen.add(key);
        // Short labels ("Max Download Speed") beat long descriptions that merely mention the word.
        score -= Math.min(20, Math.floor(text.length / 12));
        scored.push({ ...entry, score });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

function installSettingsSearch({ document, switchTab }) {
    const modal = document.getElementById('settingsModal');
    const input = document.getElementById('settingsSearchInput');
    const results = document.getElementById('settingsSearchResults');
    if (!modal || !input || !results) return null;
    let matches = [];
    let active = -1;

    function tabFor(pane) {
        const tabId = pane.id.replace(/^tab-/, '');
        const button = modal.querySelector(`.settings-tab[onclick*="'${tabId}'"]`);
        return { tabId, button };
    }

    // Built when searching, so tabs that appear later (Maintenance, Compatibility) are included.
    function collect() {
        const entries = [];
        for (const pane of modal.querySelectorAll('.settings-pane[id^="tab-"]')) {
            const { tabId, button } = tabFor(pane);
            if (!button || button.hidden || button.style.display === 'none') continue;
            const tabLabel = button.textContent.replace(/\s+/g, ' ').trim();
            for (const element of pane.querySelectorAll('label, h3, h4, .toggle-label span, button, summary')) {
                // Skip settings hidden inside the pane (unavailable on this OS or mode).
                let hidden = false;
                for (let node = element; node && node !== pane; node = node.parentElement) {
                    if (node.hidden || (node.style && node.style.display === 'none')) { hidden = true; break; }
                }
                if (hidden) continue;
                // Grouped rows hold a title and a note in one label; list them by the title.
                const title = element.tagName !== 'BUTTON' && element.closest('.acct-row')?.querySelector('.acct-row-copy strong');
                const text = (title || element).textContent.replace(/\s+/g, ' ').trim();
                if (text && text.length <= 120) entries.push({ tabId, tabLabel, text, element });
            }
        }
        return entries;
    }

    function close() {
        results.hidden = true;
        results.replaceChildren();
        input.setAttribute('aria-expanded', 'false');
        active = -1;
    }

    async function go(match) {
        close();
        input.value = '';
        await switchTab(match.tabId);
        const target = match.element.closest('.toggle-label, label, div') || match.element;
        target.scrollIntoView({ block: 'center', behavior: document.body.classList.contains('reduce-motion') ? 'auto' : 'smooth' });
        target.classList.add('settings-search-hit');
        setTimeout(() => target.classList.remove('settings-search-hit'), 1800);
        // Sail's toggle rows are focusable labels around a hidden checkbox, so prefer those.
        const candidates = '[tabindex="0"], select, textarea, button, input:not([type="checkbox"])';
        const focusable = target.matches(candidates) ? target : target.closest('[tabindex="0"]') || target.querySelector(candidates);
        if (focusable) focusable.focus({ preventScroll: true });
    }

    function render() {
        results.replaceChildren();
        if (!matches.length) {
            const empty = document.createElement('div');
            empty.className = 'settings-search-empty';
            empty.textContent = 'No settings match.';
            results.append(empty);
        }
        matches.forEach((match, index) => {
            const option = document.createElement('div');
            option.className = 'settings-search-option' + (index === active ? ' active' : '');
            option.id = `settingsSearchOption${index}`;
            option.setAttribute('role', 'option');
            option.setAttribute('aria-selected', String(index === active));
            const label = document.createElement('span');
            label.textContent = match.text;
            const tab = document.createElement('small');
            tab.textContent = match.tabLabel;
            option.append(label, tab);
            option.addEventListener('mousedown', event => { event.preventDefault(); go(match); });
            results.append(option);
        });
        results.hidden = false;
        input.setAttribute('aria-expanded', 'true');
        if (active >= 0) input.setAttribute('aria-activedescendant', `settingsSearchOption${active}`);
        else input.removeAttribute('aria-activedescendant');
    }

    input.addEventListener('input', () => {
        if (!input.value.trim()) { close(); return; }
        matches = rankSettings(collect(), input.value);
        active = matches.length ? 0 : -1;
        render();
    });
    input.addEventListener('keydown', event => {
        if (event.key === 'Escape') { if (input.value) { event.stopPropagation(); input.value = ''; close(); } return; }
        if (results.hidden || !matches.length) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            active = (active + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
            render();
        } else if (event.key === 'Enter') {
            event.preventDefault();
            go(matches[Math.max(0, active)]);
        }
    });
    input.addEventListener('blur', () => setTimeout(close, 150));
    return { close };
}

module.exports = { installSettingsSearch, normalize, rankSettings };
