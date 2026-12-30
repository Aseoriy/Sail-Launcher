Sail Launcher's torrent engine for Linux: aria2 1.37.0 (https://aria2.github.io), a separate program that Sail starts.

aria2 is free software under the GNU General Public License, version 2 or later (COPYING), with permission to link OpenSSL.
Its source: https://github.com/aria2/aria2/releases/download/release-1.37.0/aria2-1.37.0.tar.xz
Changed for Sail: rc4-built-in.patch, in this folder.
How it is built: scripts/build-aria2.cjs at https://github.com/Aseoriy/Sail-Launcher

Built into it: c-ares 1.34.9 (MIT, LICENSE.c-ares.md), OpenSSL 3 (Apache License 2.0, https://openssl-library.org),
zlib (zlib licence, https://zlib.net) and Zstandard (BSD, https://github.com/facebook/zstd).
