import type { LocalEnvelope } from './localEnvelopeValidation';
import type { GuestKindeD1Acknowledgement } from './guestKindeD1Acknowledgement';
import { userOwner } from './owner';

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
    if (Object.keys(proof).sort().join(',') !== KEYS || proof.format !== 1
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
    return proof as GuestKindeReconciliationProof;
}

export async function guestKindeProofDigest(value: string): Promise<string> {
    const bytes = new TextEncoder().encode(value);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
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
