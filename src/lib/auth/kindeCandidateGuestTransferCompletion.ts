import equal from 'fast-deep-equal';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import {
    completionForReadback, type GuestKindeAccountCompletion,
} from '../sync/guestKindeAccountCompletionRecord';
import { importRecordForEscrow, sameGuestKindeImport } from '../sync/guestKindeAccountImportRecord';
import {
    assertGuestKindeSourceCiphertextUnchanged, assertGuestKindeTransferredSourceSettled,
    isGuestKindeTransferHealthConsentClear,
} from '../sync/guestKindeSourceCiphertext';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { readLocal } from '../sync/localArchiveBootstrap';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { validateLocalEnvelope } from '../sync/localEnvelopeValidation';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
import { userOwner } from '../sync/owner';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import { unlockVaultForOwner } from '../sync/secureArchiveSession';
import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    readKindeCandidateAccess, type KindeCandidateAccess,
} from './kindeCandidateClient';
import { inspectKindeGuestImportD1Readback } from './kindeCandidateGuestTransferD1Readback';

type Confirmed = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>;
type Principal = Confirmed['principal'];

function assertCompletionSource(
    local: LocalEnvelope | undefined,
    escrow: Awaited<ReturnType<typeof readGuestKindeAccountEscrow>>,
    expected: Readonly<Principal>,
): asserts local is LocalEnvelope & { guestKindeImport: NonNullable<LocalEnvelope['guestKindeImport']> } {
    if (!local?.guestKindeImport || !escrow || escrow.uid !== expected.uid
        || escrow.handoff.fenceEpoch !== expected.fenceEpoch
        || escrow.handoff.consentRevision !== expected.healthConsentRevision
        || !sameGuestKindeImport(local.guestKindeImport, importRecordForEscrow(escrow))
        || local.consentRevision !== expected.healthConsentRevision) {
        throw new KindeCandidateBoundaryError();
    }
}

function assertSavedCompletion(
    local: LocalEnvelope, escrow: NonNullable<Awaited<ReturnType<typeof readGuestKindeAccountEscrow>>>,
    expected: Readonly<Principal>,
): GuestKindeAccountCompletion | null {
    if (!local.guestKindeCompletion) return null;
    const completion = local.guestKindeCompletion;
    const ack = local.guestKindeD1Acknowledgement;
    if (!ack || completion.uid !== expected.uid
        || completion.consentRevision !== expected.healthConsentRevision
        || completion.fenceEpoch !== expected.fenceEpoch
        || completion.guestCiphertextDigest !== escrow.guestCiphertextDigest
        || completion.sourceDigest !== escrow.handoff.sourceDigest
        || local.cloudIntegrityFence) {
        throw new KindeCandidateBoundaryError();
    }
    return completion;
}

/** Re-attest the saved marker after the asynchronous guest digest check.
 * A historical proof may coexist with ordinary subsequent account edits,
 * but not with a missing escrow, revoked source or current integrity fence. */
async function assertCurrentSavedCompletion(
    owner: string,
    expected: Readonly<Principal>,
    escrow: NonNullable<Awaited<ReturnType<typeof readGuestKindeAccountEscrow>>>,
    marker: GuestKindeAccountCompletion,
    scoped: () => boolean,
): Promise<void> {
    const latestEscrow = await readGuestKindeAccountEscrow(owner);
    const latest = await readLocal(owner);
    if (!scoped() || !isGuestKindeTransferHealthConsentClear()
        || !latestEscrow || !equal(latestEscrow, escrow)) {
        throw new KindeCandidateBoundaryError();
    }
    assertCompletionSource(latest, latestEscrow, expected);
    if (!equal(assertSavedCompletion(latest, latestEscrow, expected), marker)) {
        throw new KindeCandidateBoundaryError();
    }
}

/**
 * Owner-local recovery of a previously finalized import. This reads the
 * encrypted record rather than a UI success hint. Caller must pin an already
 * trusted Kinde consent-confirmed session, and no guest ciphertext may change.
 * This historical proof is NOT a fresh cloud readback or a purge entitlement.
 */
export async function inspectKindeGuestImportCompletionLocal({
    expected, stillCurrent,
}: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
}): Promise<GuestKindeAccountCompletion | null> {
    const owner = userOwner(expected.uid);
    const current = () => stillCurrent()
        && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision);
    if (!current()) throw new KindeCandidateBoundaryError();
    const grant = await unlockVaultForOwner(owner, current);
    const scoped = () => current() && grant.isCurrent();
    try {
        if (!scoped()) throw new KindeCandidateBoundaryError();
        const local = await readLocal(owner);
        if (!scoped() || !local?.guestKindeCompletion) return null;
        const escrow = await readGuestKindeAccountEscrow(owner);
        assertCompletionSource(local, escrow, expected);
        if (!scoped() || !escrow) throw new KindeCandidateBoundaryError();
        const marker = assertSavedCompletion(local, escrow, expected);
        if (!marker) throw new KindeCandidateBoundaryError();
        await assertGuestKindeTransferredSourceSettled(
            marker.reconciliation?.guestCiphertextDigest ?? marker.equivalentGuestCiphertextDigest ?? escrow.guestCiphertextDigest, scoped,
        );
        await assertCurrentSavedCompletion(owner, expected, escrow, marker, scoped);
        return marker;
    } finally {
        grant.release();
    }
}

export type GuestKindeCompletionResult =
    | { kind: 'account-import-finalized-guest-preserved'; documentCount: number }
    | { kind: 'account-import-not-finalized' };

/**
 * Durable completion is a SINGLE owner-vault IndexedDB transaction. It is
 * executed only after a NEW full ADK-authenticated D1 readback and all owner,
 * consent, guest and escrow witnesses agree. The guest lifecycle Web Lock
 * serializes updated source writers/cancellation; the account transaction
 * rejects concurrent changes between readback and commit. No ciphertext,
 * session, guest generation, escrow or server data is erased or rewritten.
 */
export async function finalizeKindeGuestImportCandidate({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<GuestKindeCompletionResult> {
    const owner = userOwner(expected.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => fence.stillCurrent()
        && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision);
    if (!current()) throw new KindeCandidateBoundaryError();
    const first = await readKindeCandidateAccess({ stillCurrent: current, send, browserCookies });
    if (!current() || first.kind !== 'consent-confirmed'
        || !equal(first.principal, expected)) throw new KindeCandidateBoundaryError();
    return withGuestLifecycleLock(async () => {
        if (!current()) throw new KindeCandidateBoundaryError();
        let before: LocalEnvelope & { guestKindeImport: NonNullable<LocalEnvelope['guestKindeImport']> };
        let escrow: NonNullable<Awaited<ReturnType<typeof readGuestKindeAccountEscrow>>>;
        // Each unlock creates a new single-owner capability. Do not retain
        // this grant across inspectKindeGuestImportD1Readback: its own unlock
        // must supersede (and eventually release) the capability.
        const firstGrant = await unlockVaultForOwner(owner, current);
        const firstScoped = () => current() && firstGrant.isCurrent();
        try {
            if (!firstScoped()) throw new KindeCandidateBoundaryError();
            const observed = await readLocal(owner);
            const observedEscrow = await readGuestKindeAccountEscrow(owner);
            assertCompletionSource(observed, observedEscrow, expected);
            if (!firstScoped() || !observedEscrow) throw new KindeCandidateBoundaryError();
            const prior = assertSavedCompletion(observed, observedEscrow, expected);
            const sourceDigest = prior?.reconciliation?.guestCiphertextDigest
                ?? prior?.equivalentGuestCiphertextDigest ?? observedEscrow.guestCiphertextDigest;
            if (prior) await assertGuestKindeTransferredSourceSettled(sourceDigest, firstScoped);
            else await assertGuestKindeSourceCiphertextUnchanged(sourceDigest, firstScoped);
            if (prior) {
                await assertCurrentSavedCompletion(owner, expected, observedEscrow, prior, firstScoped);
                return {
                    kind: 'account-import-finalized-guest-preserved',
                    documentCount: prior.documentCount,
                };
            }
            if (!observed.guestKindeD1Acknowledgement || observed.pending.length !== 0
                || observed.cloudflareDelivery || observed.cloudIntegrityFence
                || observed.cloudflareReplicaClaim || observed.cloudflareReplicaRetirement
                || observed.cloudflareReplicaCancellation) {
                return { kind: 'account-import-not-finalized' };
            }
            before = observed;
            escrow = observedEscrow;
        } finally {
            firstGrant.release();
        }

        // A fresh ADK-authenticated complete scan is the necessary cloud
        // authority. It uses and releases its OWN owner-vault capability.
        const readback = await inspectKindeGuestImportD1Readback({
            expected, stillCurrent: current, send, browserCookies,
        });
        if (!current() || readback.kind !== 'account-readback-confirmed-guest-intact'
            || readback.revision !== before.guestKindeD1Acknowledgement?.revision) {
            return { kind: 'account-import-not-finalized' };
        }
        const later = await readKindeCandidateAccess({
            stillCurrent: current, send, browserCookies,
        });
        if (!current() || later.kind !== 'consent-confirmed'
            || !equal(later.principal, first.principal)
            || !equal(later.legalConsent, first.legalConsent)) {
            throw new KindeCandidateBoundaryError();
        }

        // Acquire a NEW owner capability after the scan. The transaction
        // compares the complete local snapshot, not only the D1 ACK revision.
        const finalGrant = await unlockVaultForOwner(owner, current);
        const scoped = () => current() && finalGrant.isCurrent();
        try {
            if (!scoped()) throw new KindeCandidateBoundaryError();
            const afterReadback = await readLocal(owner);
            const currentEscrow = await readGuestKindeAccountEscrow(owner);
            if (!scoped() || !equal(afterReadback, before)
                || !equal(currentEscrow, escrow)) throw new KindeCandidateBoundaryError();
            await assertGuestKindeSourceCiphertextUnchanged(
                escrow.guestCiphertextDigest, scoped,
            );
            const completion = completionForReadback({
                imported: before.guestKindeImport,
                ack: before.guestKindeD1Acknowledgement!,
                guestCiphertextDigest: escrow.guestCiphertextDigest,
                documentCount: readback.documentCount,
            });
            await updateArchiveRecord<LocalEnvelope>(owner, raw => {
                if (!scoped() || !isGuestKindeTransferHealthConsentClear()
                    || !equal(validateLocalEnvelope(raw, owner), before)
                    || !Number.isSafeInteger(before.revision + 1)) {
                    throw new KindeCandidateBoundaryError();
                }
                return { ...before, guestKindeCompletion: completion,
                    revision: before.revision + 1 };
            });
            await assertGuestKindeSourceCiphertextUnchanged(
                escrow.guestCiphertextDigest, scoped,
            );
            await assertCurrentSavedCompletion(owner, expected, escrow, completion, scoped);
            return { kind: 'account-import-finalized-guest-preserved',
                documentCount: completion.documentCount };
        } finally {
            finalGrant.release();
        }
    });
}
