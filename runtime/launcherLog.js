'use strict';

// Sail's own error log: <userData>/logs/sail.log, with one older file next to it. It stays on this device unless the
// person attaches it to a problem report. Personal details are taken out before a line is written.
const fs = require('fs');
const path = require('path');
const util = require('util');
const { cleanReportText } = require('./reportPrivacy');

const MAX_FILE_BYTES = 512 * 1024;
const MAX_ENTRY_CHARS = 4000;
const MAX_PER_MINUTE = 60;

function createLauncherLog({ directory, now = () => Date.now(), clean = cleanReportText }) {
    const file = path.join(directory, 'sail.log');
    const older = path.join(directory, 'sail.old.log');
    let last = '';
    let repeats = 0;
    let minute = 0;
    let written = 0;
    let skipped = 0;

    function append(line) {
        try {
            fs.mkdirSync(directory, { recursive: true });
            fs.appendFileSync(file, `${new Date(now()).toISOString()} ${line}\n`, { mode: 0o600 });
            if (fs.statSync(file).size > MAX_FILE_BYTES) {
                fs.rmSync(older, { force: true });
                fs.renameSync(file, older);
            }
        } catch (_) { /* The log must never be the reason something fails. */ }
    }

    function flushRepeats() {
        if (repeats) append(`(the line above came ${repeats} more time${repeats === 1 ? '' : 's'})`);
        repeats = 0;
    }

    // An error that comes back every frame must not fill the disk or slow Sail down.
    function write(level, source, ...parts) {
        const raw = parts.map(part => typeof part === 'string' ? part
            : part instanceof Error ? part.stack || String(part) : util.inspect(part, { depth: 3, breakLength: 160 })).join(' ');
        const key = `${level}|${source}|${raw.slice(0, MAX_ENTRY_CHARS)}`;
        if (key === last) { repeats += 1; return; }
        const currentMinute = Math.floor(now() / 60000);
        if (currentMinute !== minute) {
            if (skipped) append(`(${skipped} more lines were left out that minute)`);
            minute = currentMinute;
            written = 0;
            skipped = 0;
        }
        if (written >= MAX_PER_MINUTE) { skipped += 1; return; }
        written += 1;
        flushRepeats();
        last = key;
        append(`${level} [${source}] ${clean(raw.slice(0, MAX_ENTRY_CHARS)).replace(/\r?\n/g, '\n    ')}`);
    }

    // The newest part of the log, starting at a whole line.
    function read(maxChars) {
        flushRepeats();
        let text = '';
        for (const source of [older, file]) {
            try { text += fs.readFileSync(source, 'utf8'); } catch (_) { /* Not written yet. */ }
        }
        if (text.length <= maxChars) return text;
        const tail = text.slice(-maxChars);
        return tail.slice(tail.indexOf('\n') + 1);
    }

    return { file, read, write };
}

/** Keeps what the main process already prints as errors and warnings, plus the ones nobody caught. */
function recordMainProcess(log, { app, target = console, processRef = process }) {
    for (const [method, level] of [['error', 'ERROR'], ['warn', 'WARN']]) {
        const original = target[method].bind(target);
        target[method] = (...args) => {
            original(...args);
            log.write(level, 'main', ...args);
        };
    }
    processRef.on('uncaughtExceptionMonitor', (error, origin) => log.write('CRASH', 'main', `${origin}:`, error));
    // Electron only prints these; with a listener it no longer does, so they are printed here.
    processRef.on('unhandledRejection', reason => target.error('Unhandled rejection:', reason));
    app.on('child-process-gone', (_event, details) => {
        if (details.reason === 'clean-exit' || details.reason === 'killed') return;
        log.write('CRASH', 'main', `A ${details.type} process ended: ${details.reason} (code ${details.exitCode})`);
    });
}

/** Errors on Sail's own page, plugins included. Pages of the built-in browser are not Sail's and are never logged. */
function recordRenderer(log, contents) {
    contents.on('console-message', event => {
        if (event.level !== 'error' && event.level !== 'warning') return;
        const where = event.sourceId ? ` (${event.sourceId}:${event.lineNumber})` : '';
        log.write(event.level === 'error' ? 'ERROR' : 'WARN', 'window', `${event.message}${where}`);
    });
    contents.on('render-process-gone', (_event, details) => {
        if (details.reason === 'clean-exit') return;
        log.write('CRASH', 'window', `The window process ended: ${details.reason} (code ${details.exitCode})`);
    });
    contents.on('unresponsive', () => log.write('WARN', 'window', 'The window stopped responding.'));
}

module.exports = { createLauncherLog, recordMainProcess, recordRenderer };
