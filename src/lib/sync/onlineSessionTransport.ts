import { KindeCandidateBoundaryError, KindeCandidateIncompleteBodyError, readKindeCandidateJson } from '../auth/kindeCandidateClient';
import { botResponseSignal } from '../botChallenge';
import {
    OnlineDeliveryUnavailableError, type OnlineSessionTransport, type OnlineSessionRefreshTransport,
} from './onlineSessionLocal';
import type { OnlineActivationTransport } from './onlineSessionConversion';

// The response reader is shared with the existing authenticated boundary.
// Pages alone need the larger cap; receipt and commit remain small.
export function createOnlineSessionTransport(send: typeof fetch = fetch): OnlineSessionTransport & OnlineSessionRefreshTransport & OnlineActivationTransport {
    async function post(route: 'page' | 'receipt' | 'commit' | 'bulk' | 'status' | 'convert/finish', body: unknown, csrfToken: string) {
        if (!csrfToken) throw new KindeCandidateBoundaryError();
        const signal = AbortSignal.timeout(15_000);
        let response: Response;
        try {
            response = await send('/v1/sync/online/' + route, {
                method: 'POST', credentials: 'same-origin', mode: 'same-origin',
                cache: 'no-store', redirect: 'error', signal,
                headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
                body: JSON.stringify(body),
            });
        } catch { throw new OnlineDeliveryUnavailableError(); }
        if (response.redirected || ['opaque', 'opaqueredirect', 'error'].includes(response.type)) {
            throw new KindeCandidateBoundaryError(response.status);
        }
        if (response.status !== 200) {
            if ([408, 429, 500, 502, 503, 504].includes(response.status)) {
                throw new OnlineDeliveryUnavailableError(response.status);
            }
            throw new KindeCandidateBoundaryError(response.status);
        }
        const bodySignal = botResponseSignal(response, signal);
        try {
            const result = await readKindeCandidateJson(response, bodySignal, route === 'page'
                ? { maxBytes: 8 * 950_000 + 16_384, maxChunks: 32_768 }
                : { maxBytes: 16_384, maxChunks: 256 });
            bodySignal.throwIfAborted();
            return result;
        } catch (error) {
            // A 200 whose body never arrived intact can hide a committed save.
            // It stays delivery uncertainty. A boundary refusal stays a refusal.
            if (bodySignal.aborted || error instanceof KindeCandidateIncompleteBodyError) {
                throw new OnlineDeliveryUnavailableError();
            }
            if (error instanceof KindeCandidateBoundaryError) throw error;
            throw new KindeCandidateBoundaryError();
        }
    }
    return {
        page: (query, csrf) => post('page', query, csrf),
        inspect: (query, csrf) => post('receipt', query, csrf),
        commit: (batch, csrf) => post('commit', batch, csrf),
        bulk: (input, csrf) => post('bulk', input, csrf),
        protocolStatus: (query, csrf) => post('status', query, csrf),
        finishConversion: (query, csrf) => post('convert/finish', query, csrf),
    };
}
