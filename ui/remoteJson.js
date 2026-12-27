'use strict';

function createRemoteDataClient(ipcRenderer) {
    if (!ipcRenderer || typeof ipcRenderer.invoke !== 'function') {
        throw new TypeError('Remote data access requires an IPC renderer.');
    }

    const inFlight = new Map();
    const appDetailsCache = new Map();
    const APP_DETAILS_TTL_MS = 30 * 60 * 1000;
    const APP_DETAILS_LIMIT = 60;

    async function invoke(payload) {
        const result = await ipcRenderer.invoke('remote-data', payload);
        if (!result || result.ok !== true) {
            throw new Error(result && typeof result.error === 'string'
                ? result.error
                : 'The remote data request failed.');
        }
        return result;
    }

    function invokeCoalesced(key, payload) {
        const existing = inFlight.get(key);
        if (existing) return existing;
        const pending = invoke(payload).finally(() => {
            if (inFlight.get(key) === pending) inFlight.delete(key);
        });
        inFlight.set(key, pending);
        return pending;
    }

    return Object.freeze({
        async searchSteamApps(query) {
            return (await invoke({ operation: 'steam.searchApps', query })).data;
        },
        async getSteamFriendList(apiKey, steamId) {
            return (await invoke({ operation: 'steam.friendList', apiKey, steamId })).data;
        },
        async getSteamPlayerSummaries(apiKey, steamIds) {
            return (await invoke({ operation: 'steam.playerSummaries', apiKey, steamIds })).data;
        },
        // Game pages ask for this every time one opens; a recent answer is reused so going back to a game is instant.
        async getSteamAppDetails(appId, language) {
            const key = `${appId}\n${language || ''}`;
            const cached = appDetailsCache.get(key);
            if (cached && Date.now() - cached.at < APP_DETAILS_TTL_MS) return cached.data;
            const data = (await invokeCoalesced(`steam.appDetails\n${key}`, { operation: 'steam.appDetails', appId, language })).data;
            appDetailsCache.delete(key);
            appDetailsCache.set(key, { at: Date.now(), data });
            if (appDetailsCache.size > APP_DETAILS_LIMIT) appDetailsCache.delete(appDetailsCache.keys().next().value);
            return data;
        },
        // Store name + artwork paths for up to 50 app IDs at once.
        async getSteamStoreItems(appIds) {
            const ids = [...new Set((Array.isArray(appIds) ? appIds : []).map(String))].sort();
            if (!ids.length) return { response: { store_items: [] } };
            return (await invokeCoalesced(`steam.storeItems\n${ids.join(',')}`, { operation: 'steam.storeItems', appIds: ids })).data;
        },
        async searchSteamStore(query) {
            return (await invoke({ operation: 'steam.storeSearch', query })).data;
        },
        async searchDownloadSource(source, query, page, fullText) {
            const payload = { operation: 'source.search', source, query };
            if (page !== undefined) payload.page = page;
            if (fullText) payload.fullText = true;
            return invokeCoalesced(`source.search\n${source}\n${query}\n${page || 1}\n${!!fullText}`, payload);
        },
        // The newest games of one source.
        async getLatestDownloads(source) {
            return invokeCoalesced(`source.latest\n${source}`, { operation: 'source.latest', source });
        },
        // Looks up the site's address ahead of the first search. Nothing is sent to the site.
        async prepareDownloadSource(source) {
            await invokeCoalesced(`source.prepare\n${source}`, { operation: 'source.prepare', source });
        },
        async getFitGirlSearchCovers(query, page) {
            const payload = { operation: 'source.fitgirlCovers', query };
            if (page !== undefined) payload.page = page;
            return invokeCoalesced(`source.fitgirlCovers\n${query}\n${page || 1}`, payload);
        },
        async getDownloadSourceDetail(reference) {
            return invoke({ operation: 'source.detail', reference });
        }
    });
}

module.exports = { createRemoteDataClient };
