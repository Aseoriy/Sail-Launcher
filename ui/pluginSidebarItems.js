'use strict';

// Sidebar items that plugins add with SailAPI.addSidebarItem. They live in the same list as the user's folders,
// and drawing the sidebar again empties that list, so Sail keeps them here and puts them back after each redraw.
// Each item remembers the plugin that added it, so stopping that plugin takes its items away.

function createPluginSidebarItems() {
    const items = []; // { owner, element }, in the order they were added

    function remove(element) {
        const index = items.findIndex(item => item.element === element);
        if (index < 0) return false;
        items.splice(index, 1);
        if (element.parentNode) element.parentNode.removeChild(element);
        return true;
    }

    return {
        // owner is the plugin's folder name, or null when Sail cannot tell which plugin added it.
        // Returns a function that takes the item away again.
        add(owner, element) {
            items.push({ owner: owner == null ? null : String(owner), element });
            return () => { remove(element); };
        },
        remove,
        // A plugin was stopped: its items go.
        dropOwner(owner) {
            let dropped = 0;
            for (let index = items.length - 1; index >= 0; index--) {
                if (items[index].owner !== String(owner)) continue;
                const [{ element }] = items.splice(index, 1);
                if (element.parentNode) element.parentNode.removeChild(element);
                dropped++;
            }
            return dropped;
        },
        // Call before emptying the list. An item no longer in it was taken out (or moved) by its plugin, so it is
        // forgotten rather than brought back.
        forgetDetached(container) {
            for (let index = items.length - 1; index >= 0; index--) {
                if (items[index].element.parentNode !== container) items.splice(index, 1);
            }
        },
        // Call after the list was drawn again: the plugin items go back at the end, in the order they were added.
        reattach(container) {
            for (const { element } of items) container.appendChild(element);
        },
        owners() { return items.map(item => item.owner); },
        get size() { return items.length; }
    };
}

module.exports = { createPluginSidebarItems };
