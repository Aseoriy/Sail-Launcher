'use strict';

// Native dialogs, file pickers and menus are drawn by Electron, so the page translator
// (ui/uiTranslator.js) cannot reach them. This wraps Electron's dialog functions and
// Menu.buildFromTemplate once, at startup, so their text goes through the same language
// tables. The page tells the main process its language with 'set-ui-language'.

const fs = require('fs');
const path = require('path');
const { compileTable, translateText, LANGUAGES } = require('../ui/uiTranslator');

const DIALOG_TEXT = ['title', 'message', 'detail', 'checkboxLabel', 'buttonLabel', 'nameFieldLabel', 'textContent'];
const DIALOG_METHODS = ['showMessageBox', 'showMessageBoxSync', 'showOpenDialog', 'showOpenDialogSync', 'showSaveDialog', 'showSaveDialogSync'];

function createMainTranslator({ dir = path.join(__dirname, '..', 'ui', 'i18n'), readFile = fs.readFileSync } = {}) {
    let language = 'english';
    let table = null;
    const listeners = new Set();

    function t(value) {
        return typeof value === 'string' && table ? (translateText(table, value) ?? value) : value;
    }

    function setLanguage(next) {
        const wanted = LANGUAGES.includes(next) ? next : 'english';
        if (wanted === language) return;
        let nextTable = null;
        if (wanted !== 'english') {
            try {
                nextTable = compileTable(JSON.parse(readFile(path.join(dir, wanted + '.json'), 'utf8')));
            } catch (error) {
                console.warn('[i18n] could not load', wanted, error && error.message);
                return;
            }
        }
        language = wanted;
        table = nextTable;
        for (const listener of listeners) {
            try { listener(language); } catch (error) { console.warn('[i18n] listener failed', error && error.message); }
        }
    }

    function translateOptions(options) {
        const copy = { ...options };
        for (const key of DIALOG_TEXT) if (typeof copy[key] === 'string') copy[key] = t(copy[key]);
        if (Array.isArray(copy.buttons)) copy.buttons = copy.buttons.map(t);
        if (Array.isArray(copy.filters)) {
            copy.filters = copy.filters.map(filter => (filter && typeof filter.name === 'string' ? { ...filter, name: t(filter.name) } : filter));
        }
        return copy;
    }

    function translateTemplate(items) {
        return items.map(item => {
            if (!item || typeof item !== 'object' || Array.isArray(item) || Object.getPrototypeOf(item) !== Object.prototype) return item;
            const copy = { ...item };
            if (typeof copy.label === 'string') copy.label = t(copy.label);
            if (typeof copy.sublabel === 'string') copy.sublabel = t(copy.sublabel);
            if (typeof copy.toolTip === 'string') copy.toolTip = t(copy.toolTip);
            if (Array.isArray(copy.submenu)) copy.submenu = translateTemplate(copy.submenu);
            return copy;
        });
    }

    const isPlainOptions = value => !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

    function install({ dialog, Menu }) {
        if (dialog) {
            for (const name of DIALOG_METHODS) {
                const original = dialog[name];
                if (typeof original !== 'function') continue;
                dialog[name] = function translatedDialog(...args) {
                    return original.apply(this, args.map(arg => (isPlainOptions(arg) ? translateOptions(arg) : arg)));
                };
            }
            if (typeof dialog.showErrorBox === 'function') {
                const original = dialog.showErrorBox;
                dialog.showErrorBox = function translatedErrorBox(title, content) {
                    return original.call(this, t(title), t(content));
                };
            }
        }
        if (Menu && typeof Menu.buildFromTemplate === 'function') {
            const original = Menu.buildFromTemplate;
            Menu.buildFromTemplate = function translatedMenu(template) {
                return original.call(this, Array.isArray(template) ? translateTemplate(template) : template);
            };
        }
    }

    return {
        install,
        setLanguage,
        t,
        translateOptions,
        translateTemplate,
        get language() { return language; },
        onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); }
    };
}

module.exports = { createMainTranslator };
