import {
    captureKindeCandidateSessionFence,
    KindeCandidateBoundaryError,
    readKindeCandidateAccess,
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
 * Read-only prerequisite for an explicit guest→Kinde import, never an OAuth
 * callback receipt or an import grant. The account's independently accepted
 * health consent cannot be inherited from the guest. The eventual writer must
 * bind the actual signed OAuth return and recheck all owner/guest witnesses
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
    await revalidateKindeGuestTransferIntent(intent, source, fence.stillCurrent);
    if (!fence.stillCurrent()) throw new KindeCandidateBoundaryError();

    return {
        kind: 'destination-observed',
        reservationId: intent.id,
        principal: { ...access.principal },
    };
}
