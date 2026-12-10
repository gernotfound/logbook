import type { LocalEnvelope } from './localEnvelopeValidation';
import type { AuthenticatedCloudflareCheckpoint } from './cloudReplicaCheckpoint';
import type { GuestKindeD1Acknowledgement } from './guestKindeD1Acknowledgement';
import { userOwner } from './owner';
import type { GuestKindeCloudBusinessReconciliation } from './guestKindeBusinessComparison';

export type GuestKindeCurrentCheckpointProof = Readonly<{
    revision: number;
    documentCount: number;
    checkpointDigest: string;
    comparison: GuestKindeCloudBusinessReconciliation;
    /** Original ACKs stay historical; this checkpoint also contains peer writes. */
    originalSuccessor?: true;
}>;

const HEX_128 = /^[0-9a-f]{32}$/;
const HEX_256 = /^[0-9a-f]{64}$/;
const UID = /^k_[A-Za-z0-9_-]{43}$/;
const BATCH = /^[A-Za-z0-9_-]{16,128}$/;
const KEYS = [
    'format', 'uid', 'intentId', 'batchId', 'd1Revision', 'accountRevision',
    'guestCiphertextDigest', 'escrowCiphertextDigest', 'accountDigest', 'sessionDigest', 'coverage',
].sort().join(',');

export type GuestKindeReconciliationProof = Readonly<{
    format: 1;
    uid: string;
    intentId: string;
    batchId: string;
    d1Revision: number;
    accountRevision: number;
    guestCiphertextDigest: string;
    escrowCiphertextDigest: string;
    accountDigest: string;
    sessionDigest: string;
    coverage: 'prefix' | 'complete';
    currentCheckpoint?: GuestKindeCurrentCheckpointProof;
}>;

function isDigest(value: unknown): value is string {
    return typeof value === 'string' && HEX_256.test(value);
}

/** A structurally valid but stale proof does not invalidate either archive. */
export function parseGuestKindeReconciliationProof(
    raw: unknown, owner: string,
): GuestKindeReconciliationProof {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('Prova di riconciliazione ospite non valida.');
    }
    const proof = raw as Record<string, unknown>;
    const keys = Object.keys(proof).filter(key => key !== 'currentCheckpoint').sort().join(',');
    if (keys !== KEYS || proof.format !== 1
        || typeof proof.uid !== 'string' || !UID.test(proof.uid) || userOwner(proof.uid) !== owner
        || typeof proof.intentId !== 'string' || !HEX_128.test(proof.intentId)
        || typeof proof.batchId !== 'string' || !BATCH.test(proof.batchId)
        || !Number.isSafeInteger(proof.d1Revision) || Number(proof.d1Revision) < 1
        || !Number.isSafeInteger(proof.accountRevision) || Number(proof.accountRevision) < 1
        || !isDigest(proof.guestCiphertextDigest) || !isDigest(proof.escrowCiphertextDigest)
        || !isDigest(proof.accountDigest) || !isDigest(proof.sessionDigest)
        || (proof.coverage !== 'prefix' && proof.coverage !== 'complete')) {
        throw new Error('Prova di riconciliazione ospite non valida.');
    }
    if (Object.hasOwn(proof, 'currentCheckpoint')) {
        const checkpoint = proof.currentCheckpoint;
        if (!checkpoint || typeof checkpoint !== 'object' || Array.isArray(checkpoint)) {
            throw new Error('Checkpoint di riconciliazione ospite non valido.');
        }
        const c = checkpoint as Record<string, unknown>;
        const counts = ['independentGuestChanges', 'alreadyPresentInCloud',
            'conflictingGuestChanges', 'causallyUncertainGuestChanges'];
        const comparison = c.comparison as Record<string, unknown> | undefined;
        if (Object.keys(c).filter(key => key !== 'originalSuccessor').sort().join(',') !== 'checkpointDigest,comparison,documentCount,revision'
            || (Object.hasOwn(c, 'originalSuccessor') && c.originalSuccessor !== true)
            || !Number.isSafeInteger(c.revision) || Number(c.revision) < Number(proof.d1Revision)
            || !Number.isSafeInteger(c.documentCount) || Number(c.documentCount) < 1
            || !isDigest(c.checkpointDigest)
            || !comparison || typeof comparison !== 'object' || Array.isArray(comparison)
            || Object.keys(comparison).sort().join(',') !== [...counts, 'kind'].sort().join(',')
            || typeof comparison.kind !== 'string'
            || !['incomplete-original', 'unclassified', 'conflicts', 'causal-review-required', 'no-collisions'].includes(comparison.kind)
            || counts.some(key => !Number.isSafeInteger(comparison[key]) || Number(comparison[key]) < 0)
            || (proof.coverage === 'prefix') !== (comparison.kind === 'incomplete-original')
            || (comparison.kind === 'incomplete-original' && counts.some(key => comparison[key] !== 0))
            || (comparison.kind === 'no-collisions' && (comparison.conflictingGuestChanges !== 0
                || comparison.causallyUncertainGuestChanges !== 0))
            || (comparison.kind === 'conflicts' && comparison.conflictingGuestChanges === 0)
            || (comparison.kind === 'causal-review-required' && (comparison.conflictingGuestChanges !== 0
                || comparison.causallyUncertainGuestChanges === 0))) {
            throw new Error('Checkpoint di riconciliazione ospite non valido.');
        }
    }
    return proof as GuestKindeReconciliationProof;
}

export async function guestKindeProofDigest(value: string): Promise<string> {
    const bytes = new TextEncoder().encode(value);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function guestKindeCheckpointDigest(
    checkpoint: AuthenticatedCloudflareCheckpoint, originalRevision: number,
): Promise<string> {
    const documents = [...checkpoint.documents.entries()]
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    // Keep previously sealed batches readable. Newer checkpoint proofs bind
    // the revision too, even when two reads contain identical documents.
    return guestKindeProofDigest(JSON.stringify(checkpoint.revision === originalRevision
        ? documents : { revision: checkpoint.revision, documents }));
}

export function guestKindeAccountBasisDigest(account: LocalEnvelope, revision = account.revision): Promise<string> {
    // Bind all other persisted fields, including causal and recovery state.
    // The proof itself is excluded so replacing it cannot change its basis.
    const { guestKindeReconciliationProof: _proof, ...basis } = account;
    return guestKindeProofDigest(JSON.stringify({ ...basis, revision }));
}

export function reconciliationProofMatchesAcknowledgement(
    proof: GuestKindeReconciliationProof, receipt: GuestKindeD1Acknowledgement | undefined,
): boolean {
    return !!receipt && proof.uid === receipt.uid && proof.intentId === receipt.intentId
        && proof.batchId === receipt.batchId && proof.d1Revision === receipt.revision;
}

/** A separately staged original prefix may use a later CAS base than its
 * last receipt. A stale local revision is not corruption: keep that archive
 * readable for rights and recovery, but never let it authorize a send/ACK. */
export function guestOriginalRecoveryDeliveryBinds(
    proof: GuestKindeReconciliationProof | undefined,
    ack: GuestKindeD1Acknowledgement | undefined,
    revision: number,
    expectedRevision: number,
): boolean {
    return !!proof && !!ack && proof.coverage === 'prefix'
        && reconciliationProofMatchesAcknowledgement(proof, ack)
        && proof.accountRevision < revision
        && proof.currentCheckpoint?.comparison.kind === 'incomplete-original'
        && proof.currentCheckpoint.revision === expectedRevision
        && expectedRevision >= ack.revision;
}

export function guestOriginalRecoveryDeliveryMatches(
    proof: GuestKindeReconciliationProof | undefined,
    ack: GuestKindeD1Acknowledgement | undefined,
    revision: number,
    expectedRevision: number,
): boolean {
    return !!proof && guestOriginalRecoveryDeliveryBinds(proof, ack, revision, expectedRevision)
        && proof.accountRevision + 1 === revision;
}
