import { KindeCandidateBoundaryError, readKindeCandidateJson } from '../auth/kindeCandidateClient';
import type { OnlineSessionTransport, OnlineSessionRefreshTransport } from './onlineSessionLocal';
import type { OnlineConversionTransport } from './onlineSessionConversion';

// The response reader is shared with the existing authenticated boundary.
// Pages alone need the larger cap; receipt and commit remain small.
export function createOnlineSessionTransport(send: typeof fetch = fetch): OnlineSessionTransport & OnlineSessionRefreshTransport & OnlineConversionTransport {
    async function post(route: 'page' | 'receipt' | 'commit' | 'status' | 'convert/stage' | 'convert/finish', body: unknown, csrfToken: string) {
        if (!csrfToken) throw new KindeCandidateBoundaryError();
        const signal = AbortSignal.timeout(15_000);
        try {
            const response = await send('/v1/sync/online/' + route, {
                method: 'POST', credentials: 'same-origin', mode: 'same-origin',
                cache: 'no-store', redirect: 'error', signal,
                headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
                body: JSON.stringify(body),
            });
            if (response.status !== 200 || response.redirected
                || ['opaque', 'opaqueredirect', 'error'].includes(response.type)) throw new KindeCandidateBoundaryError(response.status);
            const result = await readKindeCandidateJson(response, signal, route === 'page'
                ? { maxBytes: 8 * 950_000 + 16_384, maxChunks: 32_768 }
                : { maxBytes: 16_384, maxChunks: 256 });
            signal.throwIfAborted();
            return result;
        } catch (error) {
            if (error instanceof KindeCandidateBoundaryError) throw error;
            throw new KindeCandidateBoundaryError();
        }
    }
    return {
        page: (query, csrf) => post('page', query, csrf),
        inspect: (query, csrf) => post('receipt', query, csrf),
        commit: (batch, csrf) => post('commit', batch, csrf),
        protocolStatus: (query, csrf) => post('status', query, csrf),
        stageConversion: (entry, csrf) => post('convert/stage', entry, csrf),
        finishConversion: (query, csrf) => post('convert/finish', query, csrf),
    };
}
