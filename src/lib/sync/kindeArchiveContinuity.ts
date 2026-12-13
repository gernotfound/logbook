import equal from 'fast-deep-equal';
import type { CachedGlobalCatalog } from '../../types';
import type { LocalEnvelope } from './localEnvelopeValidation';
import type { PersistedVaultControl } from './secureArchiveSession';
import type { KindeCandidateAccess } from '../auth/kindeCandidateClient';

type Principal = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>['principal'];

export type KindeArchiveProof = Readonly<{
    principal: Principal;
    sessionWitness: string;
    recoveryGeneration: number;
    checkpointRevision: number;
    keyDigest: string;
    ciphertextDigest: string;
    vault: PersistedVaultControl;
    catalog: CachedGlobalCatalog;
}>;

// Owned by one entry component outside its generation-keyed fitness subtree.
// Only this read-only comparison evidence may cross that UI generation.
// No plaintext archive, unlocked key, grant, journal ACK or editor is retained.
export function createKindeArchiveContinuity() {
    let proof: KindeArchiveProof | null = null;
    return {
        peek: () => proof,
        take: () => {
            const previous = proof;
            proof = null;
            return previous;
        },
        remember: (next: KindeArchiveProof) => { proof = next; },
        clear: () => { proof = null; },
    };
}

export type KindeArchiveContinuity = ReturnType<typeof createKindeArchiveContinuity>;

export function cleanContinuityEnvelope(local: LocalEnvelope): boolean {
    return !!local.replica && local.replica.slot === local.actorId
        && local.replica.leaseUntilMs > Date.now()
        && !local.pending.length && !local.cloudflareDelivery
        && !local.cloudflareReplicaClaim && !local.cloudflareReplicaRetirement
        && !local.cloudflareReplicaCancellation && !local.cloudIntegrityFence
        && !local.retiredReplicaConflictCapsule && !local.retiredReplicaConflictDecisions
        && !local.retiredReplicaTransferDraft && !local.archivedConsentJournals?.length
        && (!local.guestKindeImport || !!local.guestKindeCompletion)
        && !local.guestKindeReconciliationBatch;
}

export function sameArchiveProof(proof: KindeArchiveProof, observed: {
    local: LocalEnvelope; ciphertextDigest: string; vault: PersistedVaultControl;
}): boolean {
    return cleanContinuityEnvelope(observed.local)
        && observed.local.owner === 'user:' + proof.principal.uid
        && observed.local.consentRevision === proof.principal.healthConsentRevision
        && observed.ciphertextDigest === proof.ciphertextDigest && equal(observed.vault, proof.vault);
}
