'use strict';
const { validateDllOverrides } = require('../runtime/proton/environment');
const { parseArgumentString, formatLaunchArguments } = require('../security/launchArguments');
// Plain text where that reads back as the same arguments; an empty argument or a line break needs the JSON form.
function showProtonArguments(argv) {
    if (!argv || !argv.length) return '';
    const text = formatLaunchArguments(argv);
    try { if (JSON.stringify(parseProtonLaunchOptions(text).argv) === JSON.stringify(argv)) return text; } catch (_) { /* JSON it is */ }
    return JSON.stringify(argv);
}
function parseProtonLaunchOptions(text, overrides = '') {
    const value = String(text || '').trim();
    const steam = /^WINEDLLOVERRIDES=(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s"']+))\s+%command%\s*$/.exec(value);
    if (steam) {
        const selected = validateDllOverrides(steam[1] ?? steam[2] ?? steam[3]);
        if (overrides && overrides !== selected) throw Error('The launch options and DLL overrides field disagree. Keep the override in one field.');
        return { argv: [], dllOverrides: selected };
    }
    let argv;
    if (value && !/^[\[{]/.test(value)) {
        if (/%command%/i.test(value)) throw Error('Type only the game’s own options, without %command%. Of the settings in front of it, Sail supports WINEDLLOVERRIDES="xinput1_4=n,b" %command%.');
        if (/^[A-Z_][A-Z0-9_]*=/.test(value)) throw Error('Type only the game’s own options, such as -novid -windowed. DLL overrides have their own field below.');
        return { argv: parseArgumentString(value), dllOverrides: validateDllOverrides(overrides) };
    }
    try { argv = JSON.parse(value || '[]'); }
    catch { throw Error('Enter a JSON argument array, such as ["--option"], or WINEDLLOVERRIDES="xinput1_4=n,b" %command%. DLL overrides can also be entered below.'); }
    if (!Array.isArray(argv) || argv.some(item => typeof item !== 'string')) throw Error('Launch arguments must be an array of strings.');
    return { argv, dllOverrides: validateDllOverrides(overrides) };
}
module.exports = { parseProtonLaunchOptions, showProtonArguments };
