import equal from 'fast-deep-equal';
import { hasUserData } from '../merge';
import { userOwner } from '../sync/owner';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import type { KindeCandidateAccess } from './kindeCandidateClient';
import { KindeCandidateBoundaryError } from './kindeCandidateClient';
import type { KindeGuestTransferSource } from './kindeCandidateGuestTransferSource';

type Confirmed = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>;

export type KindeGuestTransferCollisionObservation =
    | { kind: 'guest-has-no-business' }
    | { kind: 'account-recovery-required' }
    | { kind: 'account-data-requires-choice' }
    | { kind: 'empty-account-observed' };

/**
 * Negative, read-only gate for a future explicit guest→Kinde transaction.
 *
 * The account envelope MUST have been read from its authenticated device
 * vault under a live Kinde/session/consent fence; the source MUST be rechecked
 * against the live guest before and inside any subsequent durable commit.
 *
 * An existing account's business data is never merged with guest priority by
 * default: even one overlap requires a separate explicit choice and a
 * lossless conflict escrow. In particular, mergeUserData() is NOT an
 * authorization to overwrite either owner's records. A "clear" result here
 * is only a local observation, not a transfer capability, journal ACK, D1
 * receipt, or permission to retire the guest.
 */
export function inspectKindeGuestTransferCollision({
    source, account, access,
}: {
    source: KindeGuestTransferSource;
    account: LocalEnvelope;
    access: Confirmed;
}): KindeGuestTransferCollisionObservation {
    const principal = access?.principal;
    if (source?.kind !== 'source-observed' || !principal
        || !Number.isSafeInteger(principal.fenceEpoch) || principal.fenceEpoch < 1
        || !Number.isSafeInteger(principal.healthConsentRevision)
        || principal.healthConsentRevision < 1
        || account?.owner !== userOwner(principal.uid)
        || account.consentRevision !== principal.healthConsentRevision
        || !equal(account.data.legalConsent, access.legalConsent)
        || !source.witness?.guestGeneration || !source.witness?.vaultEpoch) {
        throw new KindeCandidateBoundaryError();
    }

    // An unresolved guest nutrition-plan choice must not disappear as part of
    // importing a business-only snapshot. Earlier source fences also reject
    // archived consent journals and device recovery witnesses.
    if (source.data.pendingConflicts?.nutritionPlanning) {
        throw new KindeCandidateBoundaryError();
    }
    if (account.pending.length > 0 || account.cloudflareDelivery
        || account.cloudflareReplicaClaim || account.cloudflareReplicaRetirement
        || account.cloudflareReplicaCancellation || account.cloudIntegrityFence
        || (account.archivedConsentJournals?.length ?? 0) > 0
        || account.retiredReplicaConflictCapsule
        || (account.retiredReplicaConflictDecisions?.length ?? 0) > 0
        || account.retiredReplicaTransferDraft || account.lastWorkoutDeviceIntent) {
        return { kind: 'account-recovery-required' };
    }
    if (!hasUserData(source.data)) return { kind: 'guest-has-no-business' };
    if (hasUserData(account.data) || account.data.pendingConflicts?.nutritionPlanning
        || account.lastClosedWorkoutId || (account.closedWorkoutIds?.length ?? 0) > 0
        || Object.keys(account.syncMetaByDocument).length > 0) {
        return { kind: 'account-data-requires-choice' };
    }
    return { kind: 'empty-account-observed' };
}
