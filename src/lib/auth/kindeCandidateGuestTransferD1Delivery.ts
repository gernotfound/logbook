import equal from 'fast-deep-equal';
import type { UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { getCachedCatalog } from '../catalog/catalogService';
import { inspectKindeCandidateCloudCheckpoint } from '../sync/kindeCandidateCheckpointBridge';
import { proveGuestKindeImportPrefix } from '../sync/guestKindeImportPrefixProof';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import {
    assertGuestKindeSourceCiphertextUnchanged, isGuestKindeTransferHealthConsentClear,
    readGuestKindeSourceCiphertextDigest,
} from '../sync/guestKindeSourceCiphertext';
import { importRecordForEscrow, sameGuestKindeImport } from '../sync/guestKindeAccountImportRecord';
import { acquireCloudflareAccountKeyCandidate } from '../sync/cloudflareAccountKeyCandidate';
import { resumeCloudflareDelivery } from '../sync/cloudReplicaDurableDelivery';
import { createCloudflareReplicaTransport, type CloudReplicaBatch } from '../sync/cloudReplicaTransport';
import { readLocal } from '../sync/localArchiveBootstrap';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
import { userOwner } from '../sync/owner';
import { unlockVaultForOwner } from '../sync/secureArchiveSession';
import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    readKindeCandidateAccess, type KindeCandidateAccess,
} from './kindeCandidateClient';
import { isKindeGuestImportD1ControlPristine } from './kindeCandidateGuestTransferD1Preflight';

type Confirmed = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>;
type Principal = Confirmed['principal'];

export type KindeGuestImportDeliveryOutcome =
    | 'no-staged-intent'
    | 'previously-acknowledged-locally'
    | 'account-prefix-awaiting-next-stage'
    | 'account-prefix-acknowledged-guest-intact'
    | 'account-prefix-acknowledged-guest-diverged'
    | 'account-prefix-acknowledged-guest-consent-unavailable'
    | 'account-acknowledged-guest-intact'
    | 'account-acknowledged-guest-diverged'
    | 'account-acknowledged-guest-consent-unavailable';

/**
 * Candidate-only sender for a PREVIOUSLY STAGED, immutable D1 import batch.
 * Receipt lookup is always first. Only if the hash-bound receipt is absent
 * may the original ciphertext be submitted, after revalidating the guest
 * fingerprint, the unchanged account journal and the primary replica ledger.
 *
 * The local guest remains untouched even when the account receipt is valid.
 * A fingerprint may change during an in-flight HTTP write: therefore this
 * method NEVER declares ownership cutover or authorizes guest cleanup.
 */
export async function deliverKindeGuestImportD1Batch({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<KindeGuestImportDeliveryOutcome> {
    const owner = userOwner(expected.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => fence.stillCurrent()
        && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision);
    const requireCurrent = () => {
        if (!current()) throw new KindeCandidateBoundaryError();
    };
    const request = { stillCurrent: current, send, browserCookies };
    function verify(access: KindeCandidateAccess, first?: Confirmed): asserts access is Confirmed {
        if (access.kind !== 'consent-confirmed' || !equal(access.principal, expected)
            || (first && !equal(access.legalConsent, first.legalConsent))) {
            throw new KindeCandidateBoundaryError();
        }
    }
    requireCurrent();
    const first = await readKindeCandidateAccess(request);
    verify(first);
    requireCurrent();
    const grant = await unlockVaultForOwner(owner, current);
    const scoped = () => current() && grant.isCurrent();
    const requireScoped = () => {
        if (!scoped()) throw new KindeCandidateBoundaryError();
    };
    let accountKey: Uint8Array | undefined;
    try {
        requireScoped();
        const escrow = await readGuestKindeAccountEscrow(owner);
        const initial = await readLocal(owner);
        requireScoped();
        if (!escrow || !initial || !initial.guestKindeImport
            || escrow.uid !== expected.uid
            || escrow.handoff.fenceEpoch !== expected.fenceEpoch
            || escrow.handoff.consentRevision !== expected.healthConsentRevision
            || !sameGuestKindeImport(initial.guestKindeImport, importRecordForEscrow(escrow))
            || initial.consentRevision !== expected.healthConsentRevision
            || !equal(initial.data.legalConsent, first.legalConsent)
            || initial.cloudIntegrityFence || initial.cloudflareReplicaClaim
            || initial.cloudflareReplicaRetirement || initial.cloudflareReplicaCancellation) {
            throw new KindeCandidateBoundaryError();
        }
        if (initial.guestKindeReconciliationBatch) throw new KindeCandidateBoundaryError();
        if (initial.guestKindeD1Acknowledgement && !initial.cloudflareDelivery) {
            const access = await readKindeCandidateAccess({ ...request, stillCurrent: scoped });
            requireScoped();
            verify(access, first);
            return initial.pending.length
                ? 'account-prefix-awaiting-next-stage'
                : 'previously-acknowledged-locally';
        }
        const original = initial.cloudflareDelivery;
        if (!original) return 'no-staged-intent';
        if (original.batch.expectedFenceEpoch !== expected.fenceEpoch
            || original.batch.consentRevision !== expected.healthConsentRevision
            || !initial.replica
            || !equal(initial.replica, original.replica)
            || !equal(initial.pending.slice(0, original.operations.length), original.operations)
            || !initial.pending.length
            || (initial.guestKindeD1Acknowledgement && (
                original.batch.expectedRevision !== initial.guestKindeD1Acknowledgement.revision
                || original.operations[0]?.seq <= initial.guestKindeD1Acknowledgement.lastSeq
                || original.batch.lastSeq <= initial.guestKindeD1Acknowledgement.lastSeq
            ))) throw new KindeCandidateBoundaryError();

        // Already-issued cloud ADK: never provision a new key just to retry
        // the original ciphertext after a process crash.
        accountKey = await acquireCloudflareAccountKeyCandidate({
            expected: { uid: expected.uid, fenceEpoch: expected.fenceEpoch,
                consentRevision: expected.healthConsentRevision },
            purpose: 'recovery-inspect', stillCurrent: scoped,
            csrfToken: () => fence.csrfToken, send,
        });
        requireScoped();
        const accessBefore = await readKindeCandidateAccess({ ...request, stillCurrent: scoped });
        requireScoped();
        verify(accessBefore, first);
        const transport = createCloudflareReplicaTransport(send);
        // This callback runs only after a real receipt lookup found NO commit.
        // Never interpret a status 409 or a missing receipt as permission to
        // rotate the batch, bypass a changed source, or claim a new replica.
        const beforeCommit = async (batch: CloudReplicaBatch) => {
            requireScoped();
            if (!equal(batch, original.batch)) throw new KindeCandidateBoundaryError();
            await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
            const control = await transport.control();
            requireScoped();
            const replica = initial.replica!;
            const membership = control.replicas[replica.slot];
            if (control.uid !== expected.uid
                || control.revision !== batch.expectedRevision
                || control.fenceEpoch !== expected.fenceEpoch
                || control.consentRevision !== expected.healthConsentRevision
                || (initial.guestKindeD1Acknowledgement
                    ? (control.revision !== initial.guestKindeD1Acknowledgement.revision
                        || membership?.lastSeq !== initial.guestKindeD1Acknowledgement.lastSeq)
                    : !isKindeGuestImportD1ControlPristine(control))
                || !membership || membership.status !== 'active'
                || membership.replicaId !== replica.replicaId
                || membership.generation !== replica.generation
                || membership.leaseUntilMs !== replica.leaseUntilMs
                || membership.checkpointAtMs !== replica.checkpointAtMs
                || membership.leaseUntilMs <= Date.now()) {
                throw new Error('D1 cambiata rispetto al batch guest: journal e guest preservati.');
            }
            if (initial.guestKindeD1Acknowledgement) {
                // A primary revision match is insufficient to authenticate an
                // already-ACKed prefix after a crash or restore.
                 const observation = await inspectKindeCandidateCloudCheckpoint({
                    expected, stillCurrent: scoped, send, browserCookies,
                    keyPurpose: 'recovery-inspect',
                });
                requireScoped();
                const source = UserDataSchema.parse({
                    ...structuredClone(escrow.data), legalConsent: first.legalConsent,
                }) as UserData;
                const proof = proveGuestKindeImportPrefix(
                    { ...initial, cloudflareDelivery: undefined },
                    source, observation.checkpoint, control, await getCachedCatalog(),
                );
                requireScoped();
                if (!equal(observation.principal, expected)
                    || !equal(observation.legalConsent, first.legalConsent)
                    || !proof || proof.revision !== original.batch.expectedRevision) {
                    throw new Error('Prefisso D1 guest non verificabile prima del successivo commit.');
                }
            }
            const access = await readKindeCandidateAccess({ ...request, stillCurrent: scoped });
            requireScoped();
            verify(access, first);
            const latest = await readLocal(owner);
            await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
            if (!equal(latest, initial)) {
                throw new Error('Account cambiato prima del commit D1 guest: journal preservato.');
            }
        };
        // The shared delivery engine authenticates the ciphertext, asks for
        // the exact SHA-bound receipt FIRST, and admits the local ACK only
        // after that receipt. Any ambiguous write leaves its ciphertext intact.
        const submissionTransport = {
            ...transport,
            // Fence only a NEW submission, not the recovery of an existing
            // receipt. A guest withdrawal cannot erase proof of a prior commit.
            commit: (batch: CloudReplicaBatch, csrf: string) => {
                requireScoped();
                if (!isGuestKindeTransferHealthConsentClear()) {
                    throw new Error('Consenso salute ospite revocato o non leggibile: trasferimento bloccato.');
                }
                return transport.commit(batch, csrf);
            },
        };
        const result = await resumeCloudflareDelivery(
            owner, accountKey, submissionTransport, fence.csrfToken, scoped,
            first.legalConsent, { expectedFenceEpoch: expected.fenceEpoch, beforeCommit },
        );
        requireScoped();
        if (result !== 'acknowledged') throw new KindeCandidateBoundaryError();
        const saved = await readLocal(owner);
        requireScoped();
        if (!saved || saved.cloudflareDelivery || !saved.guestKindeD1Acknowledgement
            || !saved.guestKindeImport
            || !sameGuestKindeImport(saved.guestKindeImport, initial.guestKindeImport)
            || saved.guestKindeD1Acknowledgement.batchId !== original.batch.batchId
            || saved.pending.some(op => op.seq <= original.batch.lastSeq)) {
            throw new KindeCandidateBoundaryError();
        }
        const last = await readKindeCandidateAccess({ ...request, stillCurrent: scoped });
        requireScoped();
        verify(last, first);
        const pendingPrefix = saved.pending.length > 0;
        // A genuine D1 ACK must remain durable even when guest consent is
        // withdrawn, but withdrawal is NOT evidence that its ciphertext
        // changed. Nor is an IDB/hash failure proof of divergence.
        if (!isGuestKindeTransferHealthConsentClear()) {
            return pendingPrefix
                ? 'account-prefix-acknowledged-guest-consent-unavailable'
                : 'account-acknowledged-guest-consent-unavailable';
        }
        const digest = await readGuestKindeSourceCiphertextDigest();
        requireScoped();
        if (!isGuestKindeTransferHealthConsentClear()) {
            return pendingPrefix
                ? 'account-prefix-acknowledged-guest-consent-unavailable'
                : 'account-acknowledged-guest-consent-unavailable';
        }
        if (digest !== escrow.guestCiphertextDigest) {
            // Only a successfully read, stable ciphertext fingerprint may
            // produce this outcome. Missing/corrupt device storage fails
            // closed without disguising the error as a valid comparison.
            return pendingPrefix
                ? 'account-prefix-acknowledged-guest-diverged'
                : 'account-acknowledged-guest-diverged';
        }
        return pendingPrefix
            ? 'account-prefix-acknowledged-guest-intact'
            : 'account-acknowledged-guest-intact';
    } finally {
        accountKey?.fill(0);
        grant.release();
    }
}
