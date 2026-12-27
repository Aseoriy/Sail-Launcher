'use strict';

// Continue Playing shelf: which games to show and how to say when each was last played.

const DAY = 24 * 60 * 60 * 1000;

// Games played for real (a last-played time and some playtime), most recent first, with their index
// in the library so the caller can open them.
function recentlyPlayed(games, limit = 8) {
    const list = Array.isArray(games) ? games : [];
    const rows = [];
    for (let index = 0; index < list.length; index++) {
        const game = list[index];
        const when = Number(game && game.lastPlayed) || 0;
        if (when > 0 && (Number(game.playtime) || 0) > 0) rows.push({ index, game, when });
    }
    rows.sort((a, b) => b.when - a.when || a.index - b.index);
    return rows.slice(0, Math.max(0, Math.floor(Number(limit) || 0)));
}

function startOfDay(ms) {
    const date = new Date(ms);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
}

// "Today", "Yesterday", "3 days ago", "2 weeks ago", then the date.
function lastPlayedText(when, now = Date.now(), locale = undefined) {
    const time = Number(when) || 0;
    if (!time) return '';
    const days = Math.round((startOfDay(now) - startOfDay(time)) / DAY);
    if (days <= 0) return 'Today';
    if (days === 1) return 'Yesterday';
    if (days < 7) return `${days} days ago`;
    if (days < 28) {
        const weeks = Math.floor(days / 7);
        return weeks === 1 ? 'Last week' : `${weeks} weeks ago`;
    }
    const date = new Date(time);
    const sameYear = date.getFullYear() === new Date(now).getFullYear();
    return date.toLocaleDateString(locale, sameYear ? { month: 'short', day: 'numeric' } : { dateStyle: 'medium' });
}

module.exports = { lastPlayedText, recentlyPlayed };
