import {
    captureKindeCandidatePresenceFence,
    captureKindeCandidateSessionFence,
    KindeCandidateBoundaryError,
    readKindeCandidateAccess,
    readKindeCandidateJson,
} from './kindeCandidateClient';
import equal from 'fast-deep-equal';
import {
    readKindeGuestTransferIntentForOwnTab,
    revalidateKindeGuestTransferIntent,
    type KindeGuestTransferIntent,
} from './kindeCandidateGuestTransferIntent';
import {
    inspectKindeGuestTransferSource,
    type KindeGuestTransferSource,
} from './kindeCandidateGuestTransferSource';
import { readKindeCandidateIdentity } from './kindeCandidateIdentity';

type TransferObservation = {
    kind: 'destination-observed';
    reservationId: string;
    principal: {
        uid: string;
        fenceEpoch: number;
        healthConsentRevision: number;
    };
};

type TransferPrincipal = TransferObservation['principal'];

export type KindeGuestOAuthReturnObservation = {
    kind: 'oauth-return-observed';
    reservationId: string;
    principal: TransferPrincipal;
};

/**
 * The status Worker matches the opaque reservation hash with the account that
 * its registration created, under the *current* D1 session of that account. This read is not an account consent,
 * vault ownership, D1 business receipt, or permission to delete the guest.
 */
export async function assertGuestTransferSessionWitness(
    intent: Pick<KindeGuestTransferIntent, 'id'>,
    principal: TransferPrincipal,
    fence: ReturnType<typeof captureKindeCandidateSessionFence>,
    send: typeof fetch,
): Promise<void> {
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
    if (!fence.stillCurrent() || !proof || typeof proof !== 'object' || Array.isArray(proof)
        || Object.keys(proof).sort().join(',') !== 'fenceEpoch,status,uid'
        || (proof as Record<string, unknown>).status !== 'matched'
        || (proof as Record<string, unknown>).uid !== principal.uid
        || (proof as Record<string, unknown>).fenceEpoch !== principal.fenceEpoch) {
        throw new KindeCandidateBoundaryError();
    }
}

/**
 * Recover an explicit guest OAuth return with the matching tab receipt after
 * the device vault has been unlocked. sessionStorage may be cloned by the
 * browser, so the receipt cannot prove a unique tab or authorize any write.
 * This intentionally supports an unconsented
 * Kinde account: legal/health consent must be obtained independently *after*
 * this observation and separately proved before any account write.
 *
 * The guest is not promoted into the Kinde owner. Never resume from a missing
 * tab receipt, infer OAuth success from an Auth cookie alone, or treat a
 * successful return as an ACK. The import must repeat all source and
 * owner fences in its own durable transaction.
 */
export async function inspectKindeGuestTransferOAuthReturn({
    stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<KindeGuestOAuthReturnObservation> {
    const intent = readKindeGuestTransferIntentForOwnTab();
    if (!intent) throw new KindeCandidateBoundaryError();
    // The callback plants only a claim cookie. CSRF appears when identity
    // claims that publication, so a session fence cannot be captured first.
    // A retry that already holds CSRF keeps the original cookie pin.
    const presence = captureKindeCandidatePresenceFence({ stillCurrent, browserCookies });
    const current = presence.csrfToken === null ? stillCurrent : presence.stillCurrent;
    const source = await inspectKindeGuestTransferSource(current);
    await revalidateKindeGuestTransferIntent(intent, source, current);

    // Identity claims the publication and may replace a leftover CSRF, so it
    // cannot inherit the pre-claim cookie pin.
    const before = await readKindeCandidateIdentity({
        send, browserCookies, stillCurrent,
    });
    if (before.kind !== 'email-verified' || !stillCurrent()) {
        throw new KindeCandidateBoundaryError();
    }
    // A leftover CSRF from logout is replaced when identity claims the
    // publication. Keep the original pin only while that cookie is unchanged.
    const fence = presence.csrfToken !== null && presence.stillCurrent()
        ? { csrfToken: presence.csrfToken, stillCurrent: presence.stillCurrent }
        : captureKindeCandidateSessionFence({ stillCurrent, browserCookies });

    await assertGuestTransferSessionWitness(intent, before.principal, fence, send);
    const after = await readKindeCandidateIdentity({
        send, browserCookies, stillCurrent: fence.stillCurrent,
    });
    if (after.kind !== 'email-verified' || !equal(after.principal, before.principal)) {
        throw new KindeCandidateBoundaryError();
    }
    await revalidateKindeGuestTransferIntent(intent, source, fence.stillCurrent);
    if (!fence.stillCurrent()) throw new KindeCandidateBoundaryError();

    return {
        kind: 'oauth-return-observed',
        reservationId: intent.id,
        principal: {
            uid: before.principal.uid,
            fenceEpoch: before.principal.fenceEpoch,
            healthConsentRevision: before.principal.healthConsentRevision,
        },
    };
}

/**
 * Read-only prerequisite for an explicit guest→Kinde import. The Kinde Worker
 * ties the reservation to the account it created and the current browser session;
 * neither observation is a transfer grant, D1 ACK or permission to purge guest. The account's independently accepted
 * health consent cannot be inherited from the guest. The import must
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
    await assertGuestTransferSessionWitness(intent, access.principal, fence, send);
    await revalidateKindeGuestTransferIntent(intent, source, fence.stillCurrent);
    if (!fence.stillCurrent()) throw new KindeCandidateBoundaryError();

    return {
        kind: 'destination-observed',
        reservationId: intent.id,
        principal: { ...access.principal },
    };
}
