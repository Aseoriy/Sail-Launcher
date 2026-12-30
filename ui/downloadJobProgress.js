'use strict';

// Progress for a whole download job, not just the file being transferred right now.
// A job can be several parts (multi-link repacks), and a part can expand to several files
// (debrid torrents). Each progress event reports one piece; this adds them up.
// Pure functions; the renderer keeps one `job` object per download row.

const STAGES = Object.freeze(['Download', 'Unpack', 'Check files', 'Ready']);
const SAMPLE_LIMIT = 60;

function createJob() {
    return { pieces: {}, parts: {}, samples: [] };
}

function bytes(value, parse) {
    if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
    if (typeof value === 'string' && value && typeof parse === 'function') {
        const parsed = parse(value);
        return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
    }
    return null;
}

// p: a download-progress event. parse(text) -> bytes, for events that only carry labels.
function recordProgress(job, p, now = Date.now(), parse = null) {
    if (!job || !p || p.state !== 'downloading') return job;
    const part = Math.max(1, Number(p.part) || 1);
    const file = Math.max(1, Number(p.file) || 1);
    const done = bytes(p.downloadedBytes, null) ?? bytes(p.downloaded, parse);
    const total = bytes(p.totalBytes, null) ?? bytes(p.total, parse);
    const key = `${part}:${file}`;
    const piece = job.pieces[key] || (job.pieces[key] = { done: 0, total: null });
    if (done !== null) piece.done = Math.max(piece.done, done);
    if (total !== null && total > 0) piece.total = total;
    if (Number(p.fileCount) > 0) job.parts[part] = Math.max(job.parts[part] || 0, Number(p.fileCount));
    else if (!job.parts[part]) job.parts[part] = 1;
    // Earlier files of this part are finished once a later one reports.
    for (const [other, value] of Object.entries(job.pieces)) {
        const [otherPart, otherFile] = other.split(':').map(Number);
        if ((otherPart < part || (otherPart === part && otherFile < file)) && value.total) value.done = value.total;
    }
    const speed = bytes(p.speedBytes, null) ?? bytes(p.speed, parse);
    if (speed !== null && !p.held) {
        job.samples.push({ t: now, v: speed });
        if (job.samples.length > SAMPLE_LIMIT) job.samples.splice(0, job.samples.length - SAMPLE_LIMIT);
    }
    return job;
}

// Recent speed, smoothed over the last few samples so the time left doesn't jump around.
function averageSpeed(job, window = 8) {
    const recent = (job && job.samples || []).slice(-window);
    if (!recent.length) return 0;
    return recent.reduce((sum, sample) => sum + sample.v, 0) / recent.length;
}

// { doneBytes, totalBytes, percent, etaSeconds, speedBytes, exact }. totalBytes and percent are
// null when the size of the whole job isn't known yet.
function jobSummary(job, { partCount = 1, reportedBytes = null } = {}) {
    const pieces = Object.entries(job && job.pieces || {});
    const doneBytes = pieces.reduce((sum, [, piece]) => sum + (piece.done || 0), 0);
    const parts = Math.max(1, Number(partCount) || 1);
    // Exact when every part has reported and every file of every part has a known size.
    let exact = Object.keys(job && job.parts || {}).length >= parts;
    if (exact) {
        for (let part = 1; part <= parts && exact; part++) {
            const files = job.parts[part] || 0;
            for (let file = 1; file <= files; file++) {
                const piece = job.pieces[`${part}:${file}`];
                if (!piece || !piece.total) { exact = false; break; }
            }
            if (!files) exact = false;
        }
    }
    let totalBytes = null;
    if (exact) totalBytes = pieces.reduce((sum, [, piece]) => sum + (piece.total || 0), 0);
    else if (Number.isFinite(reportedBytes) && reportedBytes > 0 && reportedBytes >= doneBytes) totalBytes = reportedBytes;
    const speedBytes = averageSpeed(job);
    const percent = totalBytes ? Math.min(100, Math.floor(doneBytes * 100 / totalBytes)) : null;
    const etaSeconds = totalBytes && speedBytes > 0 ? Math.ceil(Math.max(0, totalBytes - doneBytes) / speedBytes) : null;
    return { doneBytes, totalBytes, percent, etaSeconds, speedBytes, exact };
}

function formatEta(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '';
    if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    return hours >= 48 ? `${Math.round(hours / 24)}d` : `${hours}h ${minutes % 60}m`;
}

// How far an install step is (unpacking, checking files), from the bytes main reports for it. The speed is
// taken over the last while, because a setup writes in bursts.
const PHASE_WINDOW_MS = 30000;
function recordPhase(track, p, now = Date.now()) {
    if (!track || track.phase !== p.phase) track = { phase: p.phase, total: 0, samples: [] };
    const done = bytes(p.phaseBytes, null);
    track.total = bytes(p.phaseTotal, null) || 0;
    if (done) track.samples.push({ t: now, v: done });
    while (track.samples.length > 2 && now - track.samples[0].t > PHASE_WINDOW_MS) track.samples.shift();
    return track;
}
function phaseSummary(track) {
    const samples = track && track.samples || [];
    if (!samples.length) return null;
    const first = samples[0];
    const last = samples[samples.length - 1];
    const speedBytes = last.t > first.t ? Math.max(0, (last.v - first.v) * 1000 / (last.t - first.t)) : 0;
    const left = track.total - last.v;
    return { doneBytes: last.v, totalBytes: track.total || null, speedBytes, exact: track.phase === 'check',
        etaSeconds: left > 0 && speedBytes > 0 ? Math.ceil(left / speedBytes) : null };
}

// Which step of Download → Unpack → Check files → Ready a row is on (index into STAGES).
function stageIndex(state, previous = 0, phase = '') {
    if (['queued', 'resolving', 'starting', 'downloading', 'paused', 'waiting-browser'].includes(state)) return 0;
    if (state === 'installing' && phase === 'check') return 2;
    if (['processing', 'installing', 'installer_running'].includes(state)) return 1;
    if (state === 'done') return 3;
    return previous; // errors and cancellations stay on the step they stopped at
}

// SVG polyline points for the speed history, scaled to width × height.
function sparklinePoints(job, width = 120, height = 24) {
    const samples = (job && job.samples || []).slice(-SAMPLE_LIMIT);
    if (samples.length < 2) return '';
    const max = Math.max(...samples.map(sample => sample.v), 1);
    const step = width / (SAMPLE_LIMIT - 1);
    const offset = (SAMPLE_LIMIT - samples.length) * step;
    return samples.map((sample, index) => `${(offset + index * step).toFixed(1)},${(height - 1 - (sample.v / max) * (height - 2)).toFixed(1)}`).join(' ');
}

module.exports = { STAGES, averageSpeed, createJob, formatEta, jobSummary, phaseSummary, recordPhase, recordProgress, sparklinePoints, stageIndex };
