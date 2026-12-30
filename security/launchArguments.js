'use strict';

// Launch options as people type them, and back. Used by the main process and by the page.
class CapabilityError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'CapabilityError';
        this.code = code;
    }
}
function fail(code, message) { throw new CapabilityError(code, message); }

function parseArgumentString(value) {
    const source = String(value || '').trim();
    if (!source) return [];
    if (source.length > 8192 || /[\u0000\r\n]/.test(source)) {
        fail('SAIL_CAPABILITY_INVALID', 'Approved arguments are outside their allowed bounds.');
    }
    const args = [];
    let current = '';
    let quoted = false;
    let slashCount = 0;
    for (let index = 0; index < source.length; index += 1) {
        const character = source[index];
        if (character === '\\') {
            slashCount += 1;
            continue;
        }
        if (character === '"') {
            current += '\\'.repeat(Math.floor(slashCount / 2));
            if (slashCount % 2 === 1) current += '"';
            else quoted = !quoted;
            slashCount = 0;
            continue;
        }
        if (slashCount) {
            current += '\\'.repeat(slashCount);
            slashCount = 0;
        }
        if (/\s/.test(character) && !quoted) {
            if (current) {
                args.push(current);
                current = '';
                if (args.length > 128) fail('SAIL_CAPABILITY_INVALID', 'Too many launch arguments were approved.');
            }
            continue;
        }
        current += character;
        if (current.length > 32767) fail('SAIL_CAPABILITY_INVALID', 'An approved launch argument is too long.');
    }
    if (slashCount) current += '\\'.repeat(slashCount);
    if (quoted) fail('SAIL_CAPABILITY_INVALID', 'Approved launch arguments contain an unmatched quote.');
    if (current) args.push(current);
    return args;
}

// Launch Args for a ROM game: %rom% becomes the ROM's path, and the ROM is added at the end if the template never names it.
function romArguments(template, romPath) {
    let argv = parseArgumentString(String(template || ''));
    argv = argv.length ? argv.map(argument => argument.replace(/%rom%/g, () => romPath)) : [romPath];
    if (!argv.some(argument => argument.includes(romPath))) argv.push(romPath);
    return argv;
}

function formatLaunchArguments(argv) {
    return (argv || []).map(value => /[\s"]/.test(value) || !value
        ? '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1') + '"'
        : value).join(' ');
}

// The ROM in a saved setup is the last argument that is a full path. Shown as %rom%, so the options around it can be edited.
function savedRom(argv) {
    return [...(Array.isArray(argv) ? argv : [])].reverse().find(value => typeof value === 'string' && require('node:path').isAbsolute(value)) || '';
}
function romTemplate(argv) {
    const rom = savedRom(argv);
    return rom ? formatLaunchArguments(argv.map(value => value.split(rom).join('%rom%'))).replace(/(^|\s)%rom%(?=\s|$)/g, '$1"%rom%"') : '';
}

module.exports = { CapabilityError, parseArgumentString, formatLaunchArguments, romArguments, savedRom, romTemplate };
