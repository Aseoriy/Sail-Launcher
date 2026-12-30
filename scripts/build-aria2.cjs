'use strict';
// Builds the torrent engine for Linux: node scripts/build-aria2.cjs <folder with the two source files> [work folder]
// aria2 publishes no Linux program. This one is fully static, so it runs on every x64 distribution; c-ares looks up
// names, because the C library can't do that in a static program. Needs g++, make, pkg-config, patch, libssl-dev, zlib1g-dev.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const SOURCES = {
    // https://github.com/aria2/aria2/releases/tag/release-1.37.0
    aria2: { file: 'aria2-1.37.0.tar.xz', sha256: '60a420ad7085eb616cb6e2bdf0a7206d68ff3d37fb5a956dc44242eb2f79b66b' },
    // https://github.com/c-ares/c-ares/releases/tag/v1.34.9
    cares: { file: 'c-ares-1.34.9.tar.gz', sha256: '9364b70a12eb59a06830fb488d9357f90100dff0d98b23ea3593a183d43e6f2f' }
};
function buildAria2(sources, work = fs.mkdtempSync(path.join(os.tmpdir(), 'sail-aria2-build-'))) {
    if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('The torrent engine is built on Linux x64.');
    const root = path.resolve(__dirname, '..'), prefix = path.join(work, 'libraries'), jobs = '-j' + Math.max(1, Math.floor(os.cpus().length / 2));
    const run = (command, args, cwd, env = {}) => execFileSync(command, args, { cwd, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, ...env } });
    const unpack = ({ file, sha256 }) => {
        const archive = path.resolve(sources, file);
        if (crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex') !== sha256) throw Error(file + ' is not the expected file.');
        run('tar', ['xf', archive, '-C', work]); return path.join(work, file.replace(/\.tar\..*$/, ''));
    };
    fs.mkdirSync(work, { recursive: true });
    const cares = unpack(SOURCES.cares), aria2 = unpack(SOURCES.aria2);
    run('./configure', ['--prefix=' + prefix, '--enable-static', '--disable-shared', '--disable-tests'], cares);
    run('make', [jobs], cares); run('make', ['install'], cares);
    run('cc', ['-O2', '-Wall', '-Werror', '-c', path.join(root, 'native/linux/aria2/no-jitterentropy.c'), '-o', path.join(work, 'jitter.o')], work);
    run('ar', ['rcs', path.join(prefix, 'lib/libjitterentropy.a'), path.join(work, 'jitter.o')], work);
    run('patch', ['-p1', '-i', path.join(root, 'native/linux/aria2/rc4-built-in.patch')], aria2);
    run('./configure', ['--without-gnutls', '--with-openssl', '--with-libcares', '--without-libssh2', '--without-sqlite3', '--without-libxml2', '--without-libexpat',
        '--without-libnettle', '--without-libgmp', '--without-libgcrypt', '--disable-nls', '--disable-metalink', '--disable-websocket'], aria2,
    { ARIA2_STATIC: 'yes', LDFLAGS: '-L' + path.join(prefix, 'lib'), PKG_CONFIG_PATH: path.join(prefix, 'lib/pkgconfig'), CXXFLAGS: '-O2 -fstack-protector-strong -D_FORTIFY_SOURCE=2', PKG_CONFIG: 'pkg-config --static' });
    run('make', [jobs], aria2);
    const directory = path.join(root, 'native/linux/x64'), output = path.join(directory, 'aria2c');
    fs.mkdirSync(directory, { recursive: true });
    run('strip', ['-o', output + '.tmp', path.join(aria2, 'src/aria2c')]);
    fs.chmodSync(output + '.tmp', 0o755); fs.renameSync(output + '.tmp', output);
    fs.copyFileSync(path.join(aria2, 'COPYING'), path.join(root, 'native/linux/aria2/COPYING'));
    fs.copyFileSync(path.join(cares, 'LICENSE.md'), path.join(root, 'native/linux/aria2/LICENSE.c-ares.md'));
    return output;
}
if (require.main === module) {
    if (!process.argv[2]) throw Error('Name the folder with ' + Object.values(SOURCES).map(item => item.file).join(' and ') + '.');
    console.log(buildAria2(process.argv[2], process.argv[3]));
}
module.exports = { buildAria2 };
