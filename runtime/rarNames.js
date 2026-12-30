'use strict';

const path = require('node:path');

/** Refuses names that would leave the folder: a rar chooses its own names, and the library writes wherever they point. */
function assertInside(name, folder) {
    const text = String(name || ''), parts = text.split(/[\\/]/);
    const target = path.resolve(folder, text);
    if (!text || /[\u0000-\u001f:]/.test(text) || parts[0] === '' || parts.includes('..') || target === path.resolve(folder)
        || !target.startsWith(path.resolve(folder) + path.sep)) throw new Error('This archive wants to write outside its folder, so Sail did not unpack it.');
}

async function openSafely(unrar, archivePath, targetPath) {
    const lister = await unrar.createExtractorFromFile({ filepath: archivePath });
    for (const header of lister.getFileList().fileHeaders) assertInside(header.name, targetPath);
    const extractor = await unrar.createExtractorFromFile({ filepath: archivePath, targetPath });
    // The names in the list and the ones really written are checked, so neither can differ from the other.
    const create = extractor.create.bind(extractor);
    extractor.create = file => { assertInside(file, targetPath); return create(file); };
    return extractor;
}

module.exports = { assertInside, openSafely };
