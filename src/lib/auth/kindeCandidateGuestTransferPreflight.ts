import {
    captureKindeCandidateSessionFence,
    KindeCandidateBoundaryError,
    readKindeCandidateAccess,
    readKindeCandidateJson,
} from './kindeCandidateClient';
import {
    revalidateKindeGuestTransferIntent,
    type KindeGuestTransferIntent,
} from './kindeCandidateGuestTransferIntent';
import type { KindeGuestTransferSource } from './kindeCandidateGuestTransferSource';

type TransferObservation = {
    kind: 'destination-observed';
    reservationId: string;
    principal: {
        uid: string;
        fenceEpoch: number;
        healthConsentRevision: number;
    };
};

/**
 * Read-only prerequisite for an explicit guest→Kinde import. The Kinde Worker
 * ties the reservation to a consumed OAuth state and the issued browser session;
 * neither observation is a transfer grant, D1 ACK or permission to purge guest. The account's independently accepted
 * health consent cannot be inherited from the guest. The eventual writer must
 * recheck the same signed OAuth return and all owner/guest witnesses
 * inside its durable transaction before sending or deleting anything.
 */
export async function inspectKindeGuestTransferAccountPreflight({
    intent, source, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    intent: KindeGuestTransferIntent;
    source: KindeGuestTransferSource;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<TransferObservation> {
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    if (fence.csrfToken === null) throw new KindeCandidateBoundaryError();

    await revalidateKindeGuestTransferIntent(intent, source, fence.stillCurrent);
    const access = await readKindeCandidateAccess({
        send, browserCookies, stillCurrent: fence.stillCurrent,
    });
    if (!fence.stillCurrent() || access.kind !== 'consent-confirmed'
        || access.principal.healthConsentRevision !== 1) {
        throw new KindeCandidateBoundaryError();
    }
    let response: Response;
    const signal = AbortSignal.timeout(5000);
    try {
        response = await send('/api/auth/kinde/transfer/status', {
            method: 'POST', credentials: 'same-origin', mode: 'same-origin',
            cache: 'no-store', redirect: 'error',
            headers: { Accept: 'application/json',
                'X-CSRF-Token': fence.csrfToken,
                'X-Logbook-Guest-Transfer-Intent': intent.id },
            signal,
        });
    } catch { throw new KindeCandidateBoundaryError(); }
    if (!fence.stillCurrent() || response.status !== 200 || response.redirected
        || ['opaque', 'opaqueredirect', 'error'].includes(response.type)) {
        throw new KindeCandidateBoundaryError(response.status);
    }
    const proof = await readKindeCandidateJson(response, signal);
    if (!proof || typeof proof !== 'object' || Array.isArray(proof)
        || Object.keys(proof).sort().join(',') !== 'fenceEpoch,status,uid'
        || (proof as Record<string, unknown>).status !== 'matched'
        || (proof as Record<string, unknown>).uid !== access.principal.uid
        || (proof as Record<string, unknown>).fenceEpoch !== access.principal.fenceEpoch) {
        throw new KindeCandidateBoundaryError();
    }
    await revalidateKindeGuestTransferIntent(intent, source, fence.stillCurrent);
    if (!fence.stillCurrent()) throw new KindeCandidateBoundaryError();

    return {
        kind: 'destination-observed',
        reservationId: intent.id,
        principal: { ...access.principal },
    };
}
