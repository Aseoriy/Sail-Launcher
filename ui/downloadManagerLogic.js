'use strict';

const ACTIVE_DOWNLOAD_STATES = Object.freeze([
    'queued',
    'resolving',
    'starting',
    'downloading',
    'processing',
    'installing'
]);

function asDownloadArray(downloads) {
    if (!downloads) return [];
    if (typeof downloads.values === 'function') return Array.from(downloads.values());
    return Array.isArray(downloads) ? downloads : Array.from(downloads);
}

function isDownloadSlotActive(download) {
    return !!download && ACTIVE_DOWNLOAD_STATES.includes(download.state);
}

function isBulkRetryableDownload(download) {
    return !!download
        && download.state === 'error'
        && !!download.resumeOpts
        && !download.browserCapture
        && !download.needsBrowser
        && !download._debridRetryPending
        && !download.requiresUserAction;
}

function canRetryWithoutDebrid(download) {
    if (!download || download.state !== 'error' || download.debridFailure !== true
        || download.retrying || download._debridRetryPending || download.browserCapture
        || !download.resumeOpts || download.resumeOpts.skipDebrid === true) return false;
    const options = download.resumeOpts;
    const links = Array.isArray(options.links) && options.links.length ? options.links : [{ url: options.url || download.url }];
    return links.length > 0 && links.every(link => /^https?:\/\//i.test(String(link.url || ''))
        && !/\.torrent(?:[?#]|$)/i.test(String(link.url || ''))
        && !/\.torrent$/i.test(String(link.name || '').trim())
        && !/^https?:\/\/(?:www\.)?(?:1337x\.|(?:d\.)?rutor\.)/i.test(String(link.url || '')));
}

// When a debrid service refuses a file because of the file host rather than the account, say so plainly.
// Debrid services fetch links from their own servers, which cannot pass a host's bot check; Sail's
// direct download opens the host in a real browser on this PC, which can.
function debridHostNote(download) {
    if (!download || download.debridFailure !== true) return '';
    const service = String(download.failedDebridService || 'The debrid service').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80);
    const raw = String(download.error || '');
    if (/error scanning|scan(?:ning)? the link|cloudflare|just a moment|captcha|bot check|blocked|forbidden|\b403\b/i.test(raw)) {
        return `The file host is probably blocking ${service}'s servers with a bot check such as Cloudflare. Debrid services can't pass these checks; Retry without debrid opens the host in a browser on this PC, which can.`;
    }
    if (/not supported|site you are trying|unsupported|temporarily disabled|hoster is (?:down|disabled)/i.test(raw)) {
        return `${service} doesn't support this file host right now, or has it marked as down. Retry without debrid downloads it directly from the host.`;
    }
    return '';
}

function debridRetryMessage(download) {
    const service = String(download && download.failedDebridService || 'The debrid service').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80);
    const note = debridHostNote(download);
    const reason = note || (download && download.debridRejected === true
        ? `${service} rejected this download. This error came from the debrid service, not Sail's downloader.`
        : `Sail couldn't complete the request to ${service}. The cause may be the service or the connection to it.`);
    return reason + '\n\nRetry directly from the file host without debrid? Your device will connect to the host directly, and its speed limits or browser checks may apply.\n\nThis applies only to this download. Your debrid connection stays enabled for other downloads.';
}

function countActiveDownloadSlots(downloads) {
    return asDownloadArray(downloads).filter(isDownloadSlotActive).length;
}

function planBulkRetry(downloads, maxConcurrent = 3) {
    const all = asDownloadArray(downloads);
    const limitValue = Number(maxConcurrent);
    const limit = Number.isFinite(limitValue) ? Math.max(1, Math.min(10, Math.floor(limitValue))) : 3;
    const retryable = all.filter(isBulkRetryableDownload);
    const available = Math.max(0, limit - countActiveDownloadSlots(all));
    return {
        limit,
        retryable,
        start: retryable.slice(0, available),
        queued: retryable.slice(available),
        skipped: all.filter(download => download && download.state === 'error' && !isBulkRetryableDownload(download))
    };
}

function clearCompletedHistory(history) {
    return (Array.isArray(history) ? history : []).filter(entry => entry && entry.state && entry.state !== 'done');
}

function removeCompletedQueueEntries(downloads) {
    return asDownloadArray(downloads).filter(download => !download || download.state !== 'done');
}

function matchesDownloadSearch(download, query) {
    const needle = String(query || '').trim().toLowerCase();
    if (!needle) return true;
    const fields = [
        download && download.name,
        download && download.category,
        download && download.sourceId,
        download && download.error,
        download && download.label,
        download && download.fileName
    ];
    return fields.some(value => String(value || '').toLowerCase().includes(needle));
}

function safeDownloadErrorMessage(download) {
    if (download && download.needsBrowser) {
        return 'This host needs a browser step before the download can continue.';
    }
    const raw = download && download.error ? String(download.error) : '';
    const sanitized = raw
        .replace(/https?:\/\/[^\s]+/gi, 'the remote host')
        .replace(/[A-Za-z]:[\\/][^\s,;)]*/g, 'a local file')
        .replace(/\b(?:access|refresh|api)[-_ ]?token\b\s*[:=]?\s*[^\s,;]+/gi, 'account credentials')
        .replace(/\bauthorization\b\s*[:=]?\s*bearer\s+[^\s,;]+/gi, 'account credentials')
        .replace(/\bbearer\s+[^\s,;]+/gi, 'account credentials')
        .replace(/\bauthorization\b\s*[:=]?\s*[^\s,;]+/gi, 'account credentials')
        .replace(/\b(?:password|api[-_ ]?key|client[-_ ]?secret)\b\s*[:=]\s*[^\s,;]+/gi, 'account credentials')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 220);
    // Sail's own space check says how much is needed and free; keep that (it has no paths or links).
    if (/^Not enough disk space .* needs [\d.]+ [KMG]B and the drive has [\d.]+ [KMG]B free\./.test(sanitized)) return sanitized.split('. Free up')[0] + '.';
    if (/not enough disk|disk space/i.test(raw)) return 'There is not enough disk space to finish this download.';
    if (/404|file no longer exists|no longer has this file/i.test(raw)) return 'The file is no longer available on that host.';
    if (/captcha|verification|cloudflare|browser/i.test(raw)) return 'This host needs a browser step before the download can continue.';
    // TorBox already supplies a bounded, actionable provider error. Keep that context
    // instead of collapsing a TorBox API timeout into the generic transfer message.
    if (/^TorBox\b/i.test(sanitized)) return sanitized;
    if (/timed? ?out|network|connection|ECONN|ENOTFOUND|EAI_AGAIN/i.test(raw)) return 'The connection was interrupted while downloading.';
    return sanitized || 'The download failed before it could finish.';
}

function downloadErrorNextStep(download) {
    if (download && download.needsBrowser) return 'Open in Browser to complete the host check, then try the download again.';
    if (/disk space/i.test(String(download && download.error || ''))) return 'Free up space, then use Retry to resume the download.';
    if (/404|no longer available/i.test(safeDownloadErrorMessage(download))) return 'Choose another host or open the game page for a fresh link.';
    return 'Use Retry to try the existing resume options, or open the game page and choose another host.';
}

module.exports = {
    ACTIVE_DOWNLOAD_STATES,
    canRetryWithoutDebrid,
    debridRetryMessage,
    debridHostNote,
    clearCompletedHistory,
    countActiveDownloadSlots,
    downloadErrorNextStep,
    isBulkRetryableDownload,
    isDownloadSlotActive,
    matchesDownloadSearch,
    planBulkRetry,
    removeCompletedQueueEntries,
    safeDownloadErrorMessage
};
