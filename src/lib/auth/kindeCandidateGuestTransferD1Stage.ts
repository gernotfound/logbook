import equal from 'fast-deep-equal';
import type { UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { getCachedCatalog } from '../catalog/catalogService';
import { inspectKindeCandidateCloudCheckpoint } from '../sync/kindeCandidateCheckpointBridge';
import { proveGuestKindeImportPrefix } from '../sync/guestKindeImportPrefixProof';
import { inspectKindeGuestImportD1Readback } from './kindeCandidateGuestTransferD1Readback';
import { createGuestKindeD1ReadFence } from './kindeCandidateGuestTransferD1ReadFence';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import {
    assertGuestKindeSourceCiphertextUnchanged, isGuestKindeTransferHealthConsentClear,
} from '../sync/guestKindeSourceCiphertext';
import { sameGuestKindeImport, importRecordForEscrow } from '../sync/guestKindeAccountImportRecord';
import { acquireCloudflareAccountKeyCandidate } from '../sync/cloudflareAccountKeyCandidate';
import { stageCloudflareDelivery } from '../sync/cloudReplicaDurableDelivery';
import { createCloudflareReplicaTransport, type CloudReplicaControlSnapshot,
    type CloudReplicaSnapshot } from '../sync/cloudReplicaTransport';
import { readLocal } from '../sync/localArchiveBootstrap';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
import { userOwner } from '../sync/owner';
import { unlockVaultForOwner } from '../sync/secureArchiveSession';
import { boundedPendingTransactionBatch } from '../sync/syncBatching';
import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    readKindeCandidateAccess, type KindeCandidateAccess,
} from './kindeCandidateClient';
import { inspectKindeGuestImportD1Preflight, isKindeGuestImportD1ControlPristine } from './kindeCandidateGuestTransferD1Preflight';

type Confirmed = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>;
type Principal = Confirmed['principal'];

export type KindeGuestImportD1Staging =
    | { kind: 'staged'; batchId: string; pendingCount: number }
    | { kind: 'multi-batch-required'; batchesRequired: number; documentCount: number; pendingCount: number }
    | { kind: 'receipt-recovery-required' }
    | { kind: 'journal-absent-unconfirmed' }
    | { kind: 'reconciliation-required' };

function matchesActiveImportReplica(
    control: CloudReplicaControlSnapshot,
    replica: NonNullable<LocalEnvelope['replica']>,
    expected: Principal,
): boolean {
    if (control.uid !== expected.uid
        || control.fenceEpoch !== expected.fenceEpoch
        || control.consentRevision !== expected.healthConsentRevision) return false;
    const member = control.replicas[replica.slot];
    return !!member && member.status === 'active'
        && member.replicaId === replica.replicaId
        && member.generation === replica.generation
        && member.leaseUntilMs === replica.leaseUntilMs
        && member.checkpointAtMs === replica.checkpointAtMs
        && member.leaseUntilMs > Date.now();
}

function isEmptyImportDestinationSnapshot(
    snapshot: CloudReplicaSnapshot,
    control: CloudReplicaControlSnapshot,
    paths: readonly string[],
): boolean {
    return snapshot.revision === control.revision
        && snapshot.fenceEpoch === control.fenceEpoch
        && snapshot.consentRevision === control.consentRevision
        && snapshot.documents.length === paths.length
        && snapshot.documents.every((entry, index) => entry.path === paths[index]
            && entry.document === null && entry.revision === null);
}

/**
 * Creates an immutable, AEAD-sealed first D1 batch inside the account vault
 * WITHOUT sending it. The original guest and account-import witness remain
 * independently recoverable. This deliberately does not implement a sender,
 * ACK, cleanup, automatic source-freeze, or public fitness activation.
 *
 * The read-only preflight is not a transferable capability: repeat owner,
 * legal, replica, source and D1 revision checks around the actual IDB CAS.
 */
export async function stageKindeGuestImportD1Batch({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
    allowPartialImport = false,
}: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
    /** Explicit candidate-only opt-in: the legacy single-batch caller stays blocked. */
    allowPartialImport?: boolean;
}): Promise<KindeGuestImportD1Staging> {
    const preflight = await inspectKindeGuestImportD1Preflight({
        expected, stillCurrent, send, browserCookies,
    });
    const isPartial = allowPartialImport && preflight.kind === 'multi-batch-required';
    if (preflight.kind !== 'ready-to-prepare' && !isPartial) return preflight;
    const owner = userOwner(expected.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => fence.stillCurrent()
        && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision);
    const check = () => { if (!current()) throw new KindeCandidateBoundaryError(); };
    check();
    const request = { stillCurrent: current, send, browserCookies };
    const first = await readKindeCandidateAccess(request);
    if (first.kind !== 'consent-confirmed' || !equal(first.principal, expected)) {
        throw new KindeCandidateBoundaryError();
    }
    const grant = await unlockVaultForOwner(owner, current);
    const scoped = () => current() && grant.isCurrent();
    const requireScoped = () => { if (!scoped()) throw new KindeCandidateBoundaryError(); };
    const readback = createGuestKindeD1ReadFence(scoped, send);
    let accountKey: Uint8Array | undefined;
    try {
        requireScoped();
        const escrow = await readGuestKindeAccountEscrow(owner);
        const initial = await readLocal(owner);
        requireScoped();
        if (!escrow || !initial || !initial.guestKindeImport
            || escrow.uid !== expected.uid
            || escrow.handoff.fenceEpoch !== expected.fenceEpoch
            || !sameGuestKindeImport(initial.guestKindeImport, importRecordForEscrow(escrow))
            || initial.consentRevision !== expected.healthConsentRevision
            || !equal(initial.data.legalConsent, first.legalConsent)
            || initial.cloudIntegrityFence || initial.cloudflareDelivery
            || initial.cloudflareReplicaClaim || initial.cloudflareReplicaRetirement
            || initial.cloudflareReplicaCancellation || !initial.replica
            || initial.actorId !== initial.replica.slot
            || initial.replica.leaseUntilMs <= Date.now()) {
            return { kind: 'reconciliation-required' };
        }
        await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
        const operations = boundedPendingTransactionBatch(initial.pending);
        // A multi-batch caller must opt in explicitly after the complete
        // preflight; the default single-batch path still refuses partial staging.
        if (!operations.length || (!isPartial && !equal(operations, initial.pending))
            || (isPartial && operations.length === initial.pending.length)
            || initial.pending.some(op => op.actorId !== initial.actorId)
            || initial.pending.length !== preflight.pendingCount) {
            return { kind: 'reconciliation-required' };
        }
        const transport = createCloudflareReplicaTransport(readback.send);
        const control = await transport.control();
        requireScoped();
        const replica = initial.replica;
        if ((preflight.kind === 'ready-to-prepare'
                && control.revision !== preflight.checkpointRevision)
            || !matchesActiveImportReplica(control, replica, expected)
            || !isKindeGuestImportD1ControlPristine(control)) {
            return { kind: 'reconciliation-required' };
        }
        const paths = [...new Set(operations.map(op => op.docPath))];
        const snapshot = await transport.read(paths);
        requireScoped();
        if (!isEmptyImportDestinationSnapshot(snapshot, control, paths)) {
            return { kind: 'reconciliation-required' };
        }
        const again = await transport.control();
        const after = await readKindeCandidateAccess({
            ...request, stillCurrent: readback.current, send: readback.send,
        });
        requireScoped();
        const latest = await readLocal(owner);
        await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
        if (after.kind !== 'consent-confirmed' || !equal(after.principal, expected)
            || !equal(after.legalConsent, first.legalConsent)
            || !equal(control, again) || !equal(initial, latest)) {
            return { kind: 'reconciliation-required' };
        }
        // recovery-inspect obtains only a previously issued ADK; unlike
        // "sync" it cannot provision missing key material on D1.
        accountKey = await acquireCloudflareAccountKeyCandidate({
            expected: { uid: expected.uid, fenceEpoch: expected.fenceEpoch,
                consentRevision: expected.healthConsentRevision },
            purpose: 'recovery-inspect', stillCurrent: readback.current,
            csrfToken: () => fence.csrfToken, send: readback.send,
        });
        requireScoped();
        const final = await readKindeCandidateAccess({
            ...request, stillCurrent: readback.current, send: readback.send,
        });
        requireScoped();
        const checked = await readLocal(owner);
        await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
        if (final.kind !== 'consent-confirmed' || !equal(final.principal, expected)
            || !equal(final.legalConsent, first.legalConsent) || !equal(checked, initial)) {
            return { kind: 'reconciliation-required' };
        }
        const batchId = crypto.randomUUID();
        const assertReady = (saved: NonNullable<typeof initial>) => {
            if (!scoped() || !isGuestKindeTransferHealthConsentClear()
                || !equal(saved, initial)
                || !saved.guestKindeImport
                || !sameGuestKindeImport(saved.guestKindeImport, initial.guestKindeImport!)
                || !saved.replica || !equal(saved.replica, replica)) {
                throw new KindeCandidateBoundaryError();
            }
        };
        // One owner-encrypted IDB transaction seals original ciphertext and
        // unchanged causal operations before any possible network delivery.
        await stageCloudflareDelivery(owner, operations, snapshot,
            control, replica, batchId, accountKey, scoped, assertReady);
        const saved = await readLocal(owner);
        await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
        if (!scoped() || !saved?.cloudflareDelivery
            || saved.cloudflareDelivery.batch.batchId !== batchId
            || !equal(saved.cloudflareDelivery.operations, operations)
            || !saved.guestKindeImport
            || !sameGuestKindeImport(saved.guestKindeImport, initial.guestKindeImport!)) {
            throw new KindeCandidateBoundaryError();
        }
        return { kind: 'staged', batchId, pendingCount: operations.length };
    } catch (error) {
        readback.throwIfGuestConsentLost();
        throw error;
    } finally {
        accountKey?.fill(0);
        grant.release();
    }
}

/**
 * Stage ONLY the next original causal prefix after independent complete D1
 * readback of an earlier ACK. Nothing here submits ciphertext or cuts over
 * guest ownership. Any disagreement retains account journal and both vaults.
 */
export async function stageNextKindeGuestImportD1Batch({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<KindeGuestImportD1Staging> {
    const prefix = await inspectKindeGuestImportD1Readback({
        expected, stillCurrent, send, browserCookies,
    });
    if (prefix.kind !== 'account-prefix-confirmed-guest-intact') {
        return { kind: 'reconciliation-required' };
    }
    const owner = userOwner(expected.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => fence.stillCurrent()
        && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision);
    const requireCurrent = () => {
        if (!current()) throw new KindeCandidateBoundaryError();
    };
    requireCurrent();
    const request = { stillCurrent: current, send, browserCookies };
    const first = await readKindeCandidateAccess(request);
    if (first.kind !== 'consent-confirmed'
        || !equal(first.principal, expected)) throw new KindeCandidateBoundaryError();
    requireCurrent();
    const grant = await unlockVaultForOwner(owner, current);
    const scoped = () => current() && grant.isCurrent();
    const requireScoped = () => {
        if (!scoped()) throw new KindeCandidateBoundaryError();
    };
    const readback = createGuestKindeD1ReadFence(scoped, send);
    let accountKey: Uint8Array | undefined;
    try {
        requireScoped();
        const escrow = await readGuestKindeAccountEscrow(owner);
        const initial = await readLocal(owner);
        requireScoped();
        const ack = initial?.guestKindeD1Acknowledgement;
        const replica = initial?.replica;
        if (!escrow || !initial || !ack || !replica || !initial.guestKindeImport
            || escrow.uid !== expected.uid
            || escrow.handoff.fenceEpoch !== expected.fenceEpoch
            || escrow.handoff.consentRevision !== expected.healthConsentRevision
            || !sameGuestKindeImport(initial.guestKindeImport, importRecordForEscrow(escrow))
            || initial.consentRevision !== expected.healthConsentRevision
            || !equal(initial.data.legalConsent, first.legalConsent)
            || initial.cloudIntegrityFence || initial.cloudflareDelivery
            || initial.cloudflareReplicaClaim || initial.cloudflareReplicaRetirement
            || initial.cloudflareReplicaCancellation
            || initial.actorId !== replica.slot
            || replica.leaseUntilMs <= Date.now()
            || ack.revision !== prefix.revision || !initial.pending.length) {
            return { kind: 'reconciliation-required' };
        }
        await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
        const transport = createCloudflareReplicaTransport(readback.send);
        const control = await transport.control();
        requireScoped();
        if (control.revision !== ack.revision
            || !matchesActiveImportReplica(control, replica, expected)
            || control.replicas[replica.slot]?.lastSeq !== ack.lastSeq) {
            return { kind: 'reconciliation-required' };
        }
        // Reprove the entire already-ACKed prefix against the account
        // snapshot that THIS staging operation will compare in its IDB CAS.
        const observed = await inspectKindeCandidateCloudCheckpoint({
            expected, stillCurrent: readback.current, send: readback.send,
            browserCookies, keyPurpose: 'recovery-inspect',
        });
        requireScoped();
        const source = UserDataSchema.parse({
            ...structuredClone(escrow.data), legalConsent: first.legalConsent,
        }) as UserData;
        const proof = proveGuestKindeImportPrefix(
            initial, source, observed.checkpoint, control, await getCachedCatalog(),
        );
        requireScoped();
        if (!equal(observed.principal, expected)
            || !equal(observed.legalConsent, first.legalConsent)
            || !proof || proof.revision !== prefix.revision
            || proof.confirmedDocumentCount !== prefix.confirmedDocumentCount
            || proof.remainingBatchCount !== prefix.remainingBatchCount
            || proof.remainingDocumentCount !== prefix.remainingDocumentCount) {
            return { kind: 'reconciliation-required' };
        }
        const operations = boundedPendingTransactionBatch(initial.pending);
        if (!operations.length || operations[0].seq <= ack.lastSeq
            || operations.at(-1)!.seq <= ack.lastSeq
            || initial.pending.some(op => op.actorId !== replica.slot)) {
            return { kind: 'reconciliation-required' };
        }
        const paths = [...new Set(operations.map(op => op.docPath))];
        const snapshot = await transport.read(paths);
        requireScoped();
        if (!isEmptyImportDestinationSnapshot(snapshot, control, paths)) {
            return { kind: 'reconciliation-required' };
        }
        const again = await transport.control();
        const after = await readKindeCandidateAccess({
            ...request, stillCurrent: readback.current, send: readback.send,
        });
        requireScoped();
        const latest = await readLocal(owner);
        await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
        if (after.kind !== 'consent-confirmed' || !equal(after.principal, expected)
            || !equal(after.legalConsent, first.legalConsent)
            || !equal(control, again) || !equal(initial, latest)) {
            return { kind: 'reconciliation-required' };
        }
        accountKey = await acquireCloudflareAccountKeyCandidate({
            expected: { uid: expected.uid, fenceEpoch: expected.fenceEpoch,
                consentRevision: expected.healthConsentRevision },
            purpose: 'recovery-inspect', stillCurrent: readback.current,
            csrfToken: () => fence.csrfToken, send: readback.send,
        });
        requireScoped();
        const last = await readKindeCandidateAccess({
            ...request, stillCurrent: readback.current, send: readback.send,
        });
        requireScoped();
        const checked = await readLocal(owner);
        await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
        if (last.kind !== 'consent-confirmed' || !equal(last.principal, expected)
            || !equal(last.legalConsent, first.legalConsent) || !equal(initial, checked)) {
            return { kind: 'reconciliation-required' };
        }
        const batchId = crypto.randomUUID();
        await stageCloudflareDelivery(owner, operations, snapshot,
            control, replica, batchId, accountKey, scoped, saved => {
                if (!scoped() || !isGuestKindeTransferHealthConsentClear()
                    || !equal(saved, initial)
                    || !saved.guestKindeD1Acknowledgement
                    || !equal(saved.guestKindeD1Acknowledgement, ack)) {
                    throw new KindeCandidateBoundaryError();
                }
            });
        const saved = await readLocal(owner);
        await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
        requireScoped();
        if (!saved?.cloudflareDelivery
            || saved.cloudflareDelivery.batch.batchId !== batchId
            || !equal(saved.cloudflareDelivery.operations, operations)
            || !equal(saved.guestKindeD1Acknowledgement, ack)) {
            throw new KindeCandidateBoundaryError();
        }
        return { kind: 'staged', batchId, pendingCount: operations.length };
    } catch (error) {
        readback.throwIfGuestConsentLost();
        throw error;
    } finally {
        accountKey?.fill(0);
        grant.release();
    }
}
