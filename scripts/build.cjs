'use strict';

const path = require('node:path');
const root = path.resolve(__dirname, '..');
if (path.resolve(process.cwd()) !== root) throw new Error('Run Sail builds from the checkout root.');
require('../runtime/installedElectron').installedElectron();
if (process.argv.includes('--linux')) {
    require('./build-native.cjs').buildNative();
    // Not in Git and not made here, because it needs downloaded source files. A package without it can't download torrents.
    if (!require('node:fs').existsSync(path.join(root, 'native/linux/x64/aria2c'))) throw new Error('The torrent engine is missing. Build it first: npm run build:aria2 -- <folder with its source files>');
}
require('./builderGraphCorrection.cjs').installBuilderGraphCorrection(root);
require('electron-builder/cli.js');
