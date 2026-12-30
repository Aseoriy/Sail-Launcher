'use strict';

// One authority for an exit attempt. A cancelled ID is never reusable, including
// after a retry or a renderer reload. Repeated Close does not extend the deadline.
// timeoutMs: how long saving may take before the exit is cancelled and Sail stays open.
function createExitCoordinator({ request, cancel, complete, setTimer = setTimeout, clearTimer = clearTimeout, timeoutMs = 5000 }) {
    let nextId = 0;
    let pending = null;
    let committed = false;
    function finish(id, error) {
        if (!pending || pending.id !== id || committed) return false;
        const attempt = pending;
        pending = null;
        clearTimer(attempt.timer);
        if (error) cancel(id, error);
        else { committed = true; complete(attempt.restart); }
        return true;
    }
    return {
        request(restart = false) {
            if (committed) return null;
            if (pending) { pending.restart ||= restart; return pending.id; }
            const id = ++nextId;
            pending = { id, restart, timer: setTimer(() => finish(id,
                'Local state has not finished saving. Sail stayed open; retry closing.'), timeoutMs) };
            request(id);
            return id;
        },
        isPending: id => !!pending && pending.id === id && !committed,
        fail(id, message) { return finish(id, message || 'Local changes were not saved. Sail stayed open; retry closing.'); },
        // The person opened Sail again while it was still saving to close: stay open. A late success for this
        // attempt is ignored like any stale one, so the save that was running just finishes without quitting.
        abandon(message) { return pending ? finish(pending.id, message || 'Sail was opened again, so it stayed open.') : false; },
        succeed(id) { return finish(id); }
    };
}

module.exports = { createExitCoordinator };
