import equal from 'fast-deep-equal';
import { captureSession, isActiveGuestSession, isCurrentSession } from '../sync/session';
import { readTabSnapshotState } from '../sync/tabSnapshotCausality';
import { useAppStore } from '../../store/useAppStore';
import { readGuestKindeSourceCiphertextDigest, isGuestKindeTransferHealthConsentClear } from '../sync/guestKindeSourceCiphertext';
import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    readKindeCandidateAccess,
} from './kindeCandidateClient';
import {
    inspectKindeGuestTransferReservation,
    readKindeGuestTransferIntentForOwnTab,
} from './kindeCandidateGuestTransferIntent';
import { inspectStagedKindeGuestHandoff } from './kindeCandidateGuestTransferHandoff';
import { assertGuestTransferSessionWitness } from './kindeCandidateGuestTransferPreflight';
import { inspectKindeGuestAccountEscrow } from './kindeCandidateGuestTransferAccountEscrow';

type Observation = Readonly<{
    kind: 'guest-and-account-copies-intact';
    intentId: string;
    targetUid: string;
    sourceDigest: string;
}>;

/**
 * An ephemeral snapshot for an eventual owner handoff. No business, owner
 * flag, Kinde grant, journal, D1 record or guest ciphertext is changed.
 * Reopening the account vault may reconcile existing device-control metadata.
 * The result is NOT an authorization to switch: older PWA tabs and unobserved
 * RAM writes are not fenced atomically. A future transition must repeat the
 * checks at its own commit boundary and prove crash recovery.
 */
export async function inspectKindeGuestOwnerSwitchPreflight({
    stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<Observation> {
    const session = captureSession();
    const guestCurrent = () => stillCurrent() && session.owner === 'guest'
        && isCurrentSession(session) && isActiveGuestSession()
        && isGuestKindeTransferHealthConsentClear();
    if (!guestCurrent()) throw new KindeCandidateBoundaryError();

    const reservation = inspectKindeGuestTransferReservation();
    const intent = readKindeGuestTransferIntentForOwnTab();
    if (reservation.kind !== 'own-tab' || reservation.expired || !intent
        || !equal(intent, reservation.intent) || intent.mode !== 'register') {
        throw new KindeCandidateBoundaryError();
    }
    const before = await inspectStagedKindeGuestHandoff(guestCurrent);
    if (!guestCurrent() || before.kind !== 'staged' || before.source !== 'intact'
        || before.record.intentId !== intent.id
        || !equal(intent.source, {
            guestGeneration: before.record.guestGeneration,
            sourceRevision: before.record.sourceRevision,
            vaultEpoch: before.record.vaultEpoch,
            guestConsentMarker: before.record.guestConsentMarker,
        })) throw new KindeCandidateBoundaryError();

    // A dirty in-memory tab is not part of the encrypted source witness.
    // Refuse the observation even when the durable guest copy looks intact.
    const app = useAppStore.getState();
    const localTab = readTabSnapshotState(session);
    if (app.localPersistenceBlocked || app.syncing
        || app.dataOwner !== 'guest' || !app.userData
        || app.localWorkout !== null || !localTab || localTab.dirty) {
        throw new KindeCandidateBoundaryError();
    }

    const fence = captureKindeCandidateSessionFence({
        stillCurrent: guestCurrent, browserCookies,
    });
    const first = await readKindeCandidateAccess({
        send, browserCookies, stillCurrent: fence.stillCurrent,
    });
    if (!fence.stillCurrent() || first.kind !== 'consent-confirmed'
        || first.principal.uid !== before.record.targetUid
        || first.principal.fenceEpoch !== before.record.fenceEpoch
        || first.principal.healthConsentRevision !== before.record.consentRevision) {
        throw new KindeCandidateBoundaryError();
    }
    await assertGuestTransferSessionWitness(intent, first.principal, fence, send);
    const escrow = await inspectKindeGuestAccountEscrow({
        expected: first.principal, stillCurrent: fence.stillCurrent,
        send, browserCookies,
    });
    if (!fence.stillCurrent() || escrow.kind !== 'sealed-account-escrow'
        || escrow.source !== 'intact' || escrow.uid !== first.principal.uid
        || escrow.intentId !== intent.id
        || escrow.sourceDigest !== before.record.sourceDigest) {
        throw new KindeCandidateBoundaryError();
    }
    const ciphertextBefore = await readGuestKindeSourceCiphertextDigest();
    const after = await inspectStagedKindeGuestHandoff(fence.stillCurrent);
    const last = await readKindeCandidateAccess({
        send, browserCookies, stillCurrent: fence.stillCurrent,
    });
    const ciphertextAfter = await readGuestKindeSourceCiphertextDigest();
    const latest = inspectKindeGuestTransferReservation();
    const tabAfter = readTabSnapshotState(session);
    const appAfter = useAppStore.getState();
    if (!fence.stillCurrent() || last.kind !== 'consent-confirmed'
        || !equal(last.principal, first.principal)
        || !equal(last.legalConsent, first.legalConsent)
        || after.kind !== 'staged' || after.source !== 'intact'
        || !equal(after.record, before.record)
        || ciphertextBefore !== ciphertextAfter
        || latest.kind !== 'own-tab' || latest.expired || !equal(latest.intent, intent)
        || appAfter.localPersistenceBlocked || appAfter.syncing
        || appAfter.dataOwner !== 'guest' || !appAfter.userData
        || appAfter.localWorkout !== null || !tabAfter || tabAfter.dirty) {
        throw new KindeCandidateBoundaryError();
    }
    return {
        kind: 'guest-and-account-copies-intact',
        intentId: intent.id,
        targetUid: first.principal.uid,
        sourceDigest: before.record.sourceDigest,
    };
}
