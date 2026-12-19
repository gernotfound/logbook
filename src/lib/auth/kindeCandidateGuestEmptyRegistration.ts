import equal from 'fast-deep-equal';
import { hasUserData } from '../merge';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import {
    assertGuestKindeSourceCiphertextUnchanged,
    assertGuestKindeTransferredSourceSettled,
    isGuestKindeTransferHealthConsentClear,
} from '../sync/guestKindeSourceCiphertext';
import {
    emptyRegistrationForEscrow, sameEmptyRegistrationSource,
    type GuestKindeEmptyRegistrationRecord,
} from '../sync/guestKindeEmptyRegistrationRecord';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { readLocal } from '../sync/localArchiveBootstrap';
import { validateLocalEnvelope, type LocalEnvelope } from '../sync/localEnvelopeValidation';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
import { inspectKindeCandidateCloudCheckpoint } from '../sync/kindeCandidateCheckpointBridge';
import { createCloudflareReplicaTransport } from '../sync/cloudReplicaTransport';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import { unlockVaultForOwner } from '../sync/secureArchiveSession';
import { userOwner } from '../sync/owner';
import { isKindeGuestImportD1ControlPristine } from './kindeCandidateGuestTransferD1Preflight';
import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    readKindeCandidateAccess, type KindeCandidateAccess,
} from './kindeCandidateClient';

type Confirmed = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>;
type Principal = Confirmed['principal'];

// The session deadline contains per-read clocks; compare only the trusted
// principal and legal receipt, never transient timing metadata.
function sameVerifiedAccess(access: KindeCandidateAccess, first: Confirmed): boolean {
    return access.kind === 'consent-confirmed'
        && equal(access.principal, first.principal)
        && equal(access.legalConsent, first.legalConsent);
}

function assertEmptySource(
    local: LocalEnvelope,
    marker: GuestKindeEmptyRegistrationRecord,
): void {
    if (local.guestKindeImport || local.guestKindeD1Acknowledgement
        || local.guestKindeCompletion || !local.guestKindeEmptyRegistration
        || !equal(local.guestKindeEmptyRegistration, marker)) {
        throw new KindeCandidateBoundaryError();
    }
}

/**
 * Inspect the independently sealed guest copy and the historical account
 * no-import marker. This does NOT claim an authenticated D1 ACK or grant
 * fitness access; the caller must already have current Kinde consent.
 */
export async function inspectKindeGuestEmptyRegistrationLocal({
    expected, stillCurrent,
}: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
}): Promise<GuestKindeEmptyRegistrationRecord | null> {
    const owner = userOwner(expected.uid);
    const current = () => stillCurrent()
        && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision);
    if (!current()) throw new KindeCandidateBoundaryError();
    const grant = await unlockVaultForOwner(owner, current);
    const scoped = () => current() && grant.isCurrent();
    try {
        const local = await readLocal(owner);
        if (!scoped()) throw new KindeCandidateBoundaryError();
        if (!local?.guestKindeEmptyRegistration) return null;
        const escrow = await readGuestKindeAccountEscrow(owner);
        const marker = local.guestKindeEmptyRegistration;
        if (!scoped() || !escrow || escrow.uid !== expected.uid
            || escrow.handoff.consentRevision !== expected.healthConsentRevision
            || escrow.handoff.fenceEpoch !== expected.fenceEpoch
            || !sameEmptyRegistrationSource(marker, escrow)
            || hasUserData(escrow.data) || !isGuestKindeTransferHealthConsentClear()) {
            throw new KindeCandidateBoundaryError();
        }
        assertEmptySource(local, marker);
        await assertGuestKindeTransferredSourceSettled(escrow.guestCiphertextDigest, scoped);
        const latest = await readLocal(owner);
        const laterEscrow = await readGuestKindeAccountEscrow(owner);
        if (!scoped() || !equal(latest?.guestKindeEmptyRegistration, marker)
            || !equal(laterEscrow, escrow)) throw new KindeCandidateBoundaryError();
        return marker;
    } finally {
        grant.release();
    }
}

export type EmptyGuestRegistrationOutcome =
    | 'empty-guest-registration-verified'
    | 'business-import-required';

/**
 * An explicitly registered guest with no user-created business needs no
 * import. Verify Kinde, the unchanged guest ciphertext, a genuinely pristine
 * authenticated D1 checkpoint/control and a clean owner journal, then commit
 * a distinct owner-vault marker. Never synthesize a journal, batch or receipt.
 * On a crash, the same marker can be read back and checked idempotently.
 */
export async function finalizeKindeGuestEmptyRegistrationCandidate({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<EmptyGuestRegistrationOutcome> {
    const owner = userOwner(expected.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => fence.stillCurrent()
        && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision);
    const requireCurrent = () => { if (!current()) throw new KindeCandidateBoundaryError(); };
    requireCurrent();
    const first = await readKindeCandidateAccess({ stillCurrent: current, send, browserCookies });
    if (first.kind !== 'consent-confirmed' || !equal(first.principal, expected)) {
        throw new KindeCandidateBoundaryError();
    }
    const grant = await unlockVaultForOwner(owner, current);
    const scoped = () => current() && grant.isCurrent();
    const check = () => { if (!scoped()) throw new KindeCandidateBoundaryError(); };
    try {
        check();
        const escrow = await readGuestKindeAccountEscrow(owner);
        const initial = await readLocal(owner);
        check();
        if (!escrow || !initial || escrow.uid !== expected.uid
            || escrow.handoff.consentRevision !== expected.healthConsentRevision
            || escrow.handoff.fenceEpoch !== expected.fenceEpoch
            || !equal(initial.data.legalConsent, first.legalConsent)
            || initial.consentRevision !== expected.healthConsentRevision) {
            throw new KindeCandidateBoundaryError();
        }
        await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
        if (hasUserData(escrow.data)) return 'business-import-required';

        const original = initial.guestKindeEmptyRegistration;
        if (original) {
            if (!sameEmptyRegistrationSource(original, escrow)
                || original.fenceEpoch !== expected.fenceEpoch) throw new KindeCandidateBoundaryError();
            assertEmptySource(initial, original);
            const later = await readKindeCandidateAccess({
                stillCurrent: scoped, send, browserCookies,
            });
            if (!sameVerifiedAccess(later, first)) throw new KindeCandidateBoundaryError();
            await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
            return 'empty-guest-registration-verified';
        }
        // A cleared or previously used account is not a pristine destination.
        // Another device may already have published causal tombstones even
        // while its current business snapshot appears empty.
        if (initial.guestKindeImport || initial.guestKindeCompletion
            || initial.guestKindeD1Acknowledgement || initial.pending.length > 0
            || initial.actorSeq !== 0 || Object.keys(initial.clock).length !== 0
            || Object.keys(initial.syncMetaByDocument).length !== 0
            || initial.cloudIntegrityFence || initial.cloudflareDelivery
            || initial.cloudflareReplicaClaim || initial.cloudflareReplicaRetirement
            || initial.cloudflareReplicaCancellation
            || hasUserData(initial.data) || hasUserData(initial.baseline)
            || !initial.replica || initial.actorId !== initial.replica.slot
            || initial.replica.leaseUntilMs <= Date.now()) {
            throw new KindeCandidateBoundaryError();
        }

        const transport = createCloudflareReplicaTransport(send);
        const control = await transport.control();
        const observed = await inspectKindeCandidateCloudCheckpoint({
            expected, stillCurrent: scoped, send, browserCookies,
            keyPurpose: 'recovery-inspect',
        });
        const afterControl = await transport.control();
        const last = await readKindeCandidateAccess({
            stillCurrent: scoped, send, browserCookies,
        });
        check();
        const replica = control.replicas[initial.replica.slot];
        if (!equal(control, afterControl)
            || control.uid !== expected.uid || control.fenceEpoch !== expected.fenceEpoch
            || control.consentRevision !== expected.healthConsentRevision
            || !isKindeGuestImportD1ControlPristine(control)
            || !replica || replica.status !== 'active'
            || replica.replicaId !== initial.replica.replicaId
            || replica.generation !== initial.replica.generation
            || replica.leaseUntilMs !== initial.replica.leaseUntilMs
            || replica.checkpointAtMs !== initial.replica.checkpointAtMs
            || replica.leaseUntilMs <= Date.now()
            || observed.checkpoint.documents.size !== 0
            || observed.checkpoint.revision !== control.revision
            || !equal(observed.legalConsent, first.legalConsent)
            || !sameVerifiedAccess(last, first)) {
            throw new KindeCandidateBoundaryError();
        }

        const marker = emptyRegistrationForEscrow(escrow);
        await withGuestLifecycleLock(async () => {
            check();
            const latestEscrow = await readGuestKindeAccountEscrow(owner);
            await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
            const latest = await readLocal(owner);
            if (!scoped() || !equal(latestEscrow, escrow)
                || !equal(latest, initial) || !Number.isSafeInteger(initial.revision + 1)) {
                throw new KindeCandidateBoundaryError();
            }
            await updateArchiveRecord<LocalEnvelope>(owner, raw => {
                if (!scoped() || !isGuestKindeTransferHealthConsentClear()
                    || !equal(validateLocalEnvelope(raw, owner), initial)) {
                    throw new KindeCandidateBoundaryError();
                }
                return { ...initial, guestKindeEmptyRegistration: marker,
                    revision: initial.revision + 1 };
            });
            await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
            const saved = await readLocal(owner);
            if (!scoped() || !equal(saved?.guestKindeEmptyRegistration, marker)) {
                throw new KindeCandidateBoundaryError();
            }
        });
        return 'empty-guest-registration-verified';
    } finally {
        grant.release();
    }
}
