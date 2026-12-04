import equal from 'fast-deep-equal';
import { KindeCandidateBoundaryError } from './kindeCandidateClient';
import {
    inspectKindeGuestTransferReservation,
    readKindeGuestTransferIntentForOwnTab,
    revalidateKindeGuestTransferIntent,
} from './kindeCandidateGuestTransferIntent';
import { inspectKindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import {
    inspectStagedKindeGuestHandoff, stageKindeGuestTransferHandoff,
} from './kindeCandidateGuestTransferHandoff';
import { stageKindeGuestAccountEscrow } from './kindeCandidateGuestTransferAccountEscrow';

/**
 * Guest-side candidate: explicitly prepare an independently account-encrypted
 * copy after a server-confirmed Kinde consent. Never switch owner, send D1
 * business data, or remove guest. A crash after the guest marker but before
 * account escrow can resume from that original marker without re-staging.
 */
export async function prepareKindeGuestAccountEscrowCandidate({
    stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<'account-escrow-preserved'> {
    const reservation = inspectKindeGuestTransferReservation();
    const intent = readKindeGuestTransferIntentForOwnTab();
    if (!stillCurrent() || reservation.kind !== 'own-tab' || reservation.expired
        || !intent || !equal(intent, reservation.intent) || intent.mode !== 'register') {
        throw new KindeCandidateBoundaryError();
    }
    const prepared = await inspectStagedKindeGuestHandoff(stillCurrent);
    if (!stillCurrent()) throw new KindeCandidateBoundaryError();
    if (prepared.kind === 'absent') {
        const source = await inspectKindeGuestTransferSource(stillCurrent);
        await revalidateKindeGuestTransferIntent(intent, source, stillCurrent);
        if (!stillCurrent()) throw new KindeCandidateBoundaryError();
        await stageKindeGuestTransferHandoff({
            intent, source, stillCurrent, send, browserCookies,
        });
    } else {
        const marker = prepared.record;
        if (prepared.source !== 'intact' || marker.intentId !== intent.id
            || !equal(intent.source, {
                guestGeneration: marker.guestGeneration,
                sourceRevision: marker.sourceRevision,
                vaultEpoch: marker.vaultEpoch,
                guestConsentMarker: marker.guestConsentMarker,
            })) throw new KindeCandidateBoundaryError();
    }

    if (!stillCurrent()) throw new KindeCandidateBoundaryError();
    // Independently re-authenticates the Kinde owner, OAuth witness and
    // consent, and verifies the unchanged guest ciphertext under Web Lock.
    const escrow = await stageKindeGuestAccountEscrow({
        stillCurrent, send, browserCookies,
    });
    const after = await inspectStagedKindeGuestHandoff(stillCurrent);
    const latest = inspectKindeGuestTransferReservation();
    if (!stillCurrent() || after.kind !== 'staged' || after.source !== 'intact'
        || latest.kind !== 'own-tab' || latest.expired
        || !equal(latest.intent, intent)
        || !equal(after.record, escrow.handoff)
        || escrow.uid !== after.record.targetUid) {
        throw new KindeCandidateBoundaryError();
    }
    return 'account-escrow-preserved';
}
