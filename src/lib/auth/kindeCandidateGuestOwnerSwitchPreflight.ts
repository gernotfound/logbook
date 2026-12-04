import equal from 'fast-deep-equal';
import type { UserData } from '../../types';
import { readLocal } from '../sync/localArchiveBootstrap';
import type { GuestKindeHandoffRecord } from '../sync/guestKindeHandoffRecord';
import { captureSession, isActiveGuestSession, isCurrentSession } from '../sync/session';
import { readTabSnapshotState } from '../sync/tabSnapshotCausality';
import { useAppStore } from '../../store/useAppStore';
import { readGuestKindeSourceCiphertextDigest, assertGuestKindeSourceCiphertextUnchanged, isGuestKindeTransferHealthConsentClear } from '../sync/guestKindeSourceCiphertext';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { userOwner } from '../sync/owner';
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
import { accountLocallySafe } from './kindeCandidateGuestTransferAccountEscrow';

/** The staged guest source is immutable only in the updated writer.
 * Verify the plaintext business independently of the destination AEAD and
 * the raw ciphertext digest, which alone cannot prove business equivalence. */
async function readOriginalGuestBusiness(
    record: GuestKindeHandoffRecord,
    current: () => boolean,
): Promise<UserData> {
    if (!current()) throw new KindeCandidateBoundaryError();
    const local = await readLocal('guest');
    if (!current() || !local || !equal(local.guestKindeHandoff, record)
        || local.revision !== record.stagedRevision) {
        throw new KindeCandidateBoundaryError();
    }
    const original = structuredClone(local.data);
    delete original.legalConsent;
    // Staging serializes JSON before encrypting escrow; compare that exact
    // supported representation, not a lossy schema-normalized projection.
    return JSON.parse(JSON.stringify(original)) as UserData;
}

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
        || app.localWorkout !== null || !localTab || localTab.dirty
        || !equal(localTab.base, app.userData)) {
        throw new KindeCandidateBoundaryError();
    }
    const originalBusiness = await readOriginalGuestBusiness(before.record, guestCurrent);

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
    // inspectKindeGuestAccountEscrow is an AFTER-owner-switch observer and
    // correctly rejects guest mode. Here, use the narrow pre-switch exception
    // already used by escrow staging: account device vault + trusted Kinde
    // consent, but NEVER account fitness access or business initialization.
    const owner = userOwner(first.principal.uid);
    const safe = () => fence.stillCurrent()
        && accountLocallySafe(owner, first.principal.healthConsentRevision);
    if (!safe()) throw new KindeCandidateBoundaryError();
    const grant = await createAndMigrateVault(owner, safe);
    const scoped = () => safe() && grant.isCurrent();
    try {
        if (!scoped()) throw new KindeCandidateBoundaryError();
        const escrow = await readGuestKindeAccountEscrow(owner);
        if (!scoped() || !escrow || escrow.uid !== first.principal.uid
            || !equal(escrow.handoff, before.record)
            || !equal(escrow.data, originalBusiness)) {
            throw new KindeCandidateBoundaryError();
        }
        await assertGuestKindeSourceCiphertextUnchanged(
            escrow.guestCiphertextDigest, scoped,
        );
        if (!scoped()) throw new KindeCandidateBoundaryError();
    } finally {
        grant.release();
    }
    const ciphertextBefore = await readGuestKindeSourceCiphertextDigest();
    const after = await inspectStagedKindeGuestHandoff(fence.stillCurrent);
    const finalBusiness = await readOriginalGuestBusiness(before.record, fence.stillCurrent);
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
        || !equal(finalBusiness, originalBusiness)
        || ciphertextBefore !== ciphertextAfter
        || latest.kind !== 'own-tab' || latest.expired || !equal(latest.intent, intent)
        || appAfter.localPersistenceBlocked || appAfter.syncing
        || appAfter.dataOwner !== 'guest' || !appAfter.userData
        || appAfter.localWorkout !== null || !tabAfter || tabAfter.dirty
        || !equal(tabAfter.base, localTab.base)
        || !equal(tabAfter.base, appAfter.userData)) {
        throw new KindeCandidateBoundaryError();
    }
    return {
        kind: 'guest-and-account-copies-intact',
        intentId: intent.id,
        targetUid: first.principal.uid,
        sourceDigest: before.record.sourceDigest,
    };
}
