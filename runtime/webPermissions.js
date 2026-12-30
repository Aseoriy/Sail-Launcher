'use strict';

// Electron allows a page everything (camera, microphone, location, reading the clipboard) unless Sail says no.
const ANY_PAGE = ['fullscreen', 'pointerLock', 'clipboard-sanitized-write'];
const SAIL_ITSELF = [...ANY_PAGE, 'notifications'];

function limitWebPermissions(target, isSail) {
    const allowed = new Set(isSail ? SAIL_ITSELF : ANY_PAGE);
    target.setPermissionRequestHandler((_contents, permission, answer) => answer(allowed.has(permission)));
    target.setPermissionCheckHandler((_contents, permission) => allowed.has(permission));
}

module.exports = { limitWebPermissions };
