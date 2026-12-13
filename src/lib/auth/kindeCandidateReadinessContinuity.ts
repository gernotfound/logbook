import equal from 'fast-deep-equal';
import { KindeCandidateBoundaryError, readPinnedKindeFitnessAccess,
    type KindeCandidateAccess } from './kindeCandidateClient';
import { isKindeSessionDeadlineCurrent } from './kindeCandidateSessionDeadline';
import { acquireCloudflareAccountKeyCandidate } from '../sync/cloudflareAccountKeyCandidate';
import { createCloudflareReplicaTransport } from '../sync/cloudReplicaTransport';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { readVaultControl } from '../sync/secureArchiveSession';
import { observeLocalArchive, readLocal } from '../sync/localArchiveBootstrap';
import { getCachedCatalog } from '../catalog/catalogService';
import { archiveProofDigest } from '../sync/archiveProofDigest';
import { sameArchiveProof, type KindeArchiveProof } from '../sync/kindeArchiveContinuity';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';

type ActiveAccess = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>;
export type ReadyArchive = { owner: string; access: ActiveAccess; local: LocalEnvelope; isCurrent: () => boolean };

/** A changed comparison means the ordinary bootstrap must reconcile. A failed
 * trusted request is not a cache miss: never retry through the full path.
 */
export async function revalidateKindeArchiveProof<T>(
    proof: KindeArchiveProof,
    { owner, expected, csrfToken, stillCurrent, send, browserCookies }: {
        owner: string; expected: ActiveAccess['principal']; csrfToken: string;
        stillCurrent: () => boolean; send: typeof fetch; browserCookies: () => string;
    },
    visit: (ready: ReadyArchive) => Promise<T>,
): Promise<{ value: T } | null> {
    if (!stillCurrent()) throw new KindeCandidateBoundaryError();
    if (!equal(proof.principal, expected) || proof.sessionWitness !== csrfToken
        || !equal(readVaultControl(owner), proof.vault)) return null;
    const request = { expected, stillCurrent, send, browserCookies };
    const first = await readPinnedKindeFitnessAccess(request);
    if (!stillCurrent()) throw new KindeCandidateBoundaryError();
    if (first.recoveryGeneration !== proof.recoveryGeneration) return null;
    const grant = await createAndMigrateVault(owner, stillCurrent);
    const scoped = () => stillCurrent() && grant.isCurrent();
    try {
        const observed = await observeLocalArchive(owner);
        const catalog = await getCachedCatalog();
        if (!scoped()) throw new KindeCandidateBoundaryError();
        if (!observed || !sameArchiveProof(proof, observed) || catalog !== proof.catalog
            || !equal(first.legalConsent, observed.local.data.legalConsent)) return null;
        const local = observed.local;
        const replica = local.replica!;
        const control = await createCloudflareReplicaTransport(send).control();
        if (!scoped() || control.uid !== expected.uid || control.fenceEpoch !== expected.fenceEpoch
            || control.consentRevision !== expected.healthConsentRevision) throw new KindeCandidateBoundaryError();
        if (control.recoveryGeneration !== proof.recoveryGeneration
            || control.revision !== proof.checkpointRevision) return null;
        const remote = control.replicas[replica.slot];
        if (!remote || remote.status !== 'active' || remote.replicaId !== replica.replicaId
            || remote.generation !== replica.generation || remote.leaseUntilMs !== replica.leaseUntilMs
            || remote.checkpointAtMs !== replica.checkpointAtMs || remote.lastSeq !== local.actorSeq
            || remote.leaseUntilMs <= Date.now()) return null;

        const key = await acquireCloudflareAccountKeyCandidate({
            expected: { uid: expected.uid, fenceEpoch: expected.fenceEpoch,
                consentRevision: expected.healthConsentRevision },
            purpose: 'sync', stillCurrent: scoped, csrfToken: () => csrfToken, send,
        });
        try {
            if (await archiveProofDigest(key) !== proof.keyDigest) throw new KindeCandidateBoundaryError();
        } finally { key.fill(0); }
        if (!scoped()) throw new KindeCandidateBoundaryError();

        const access = await readPinnedKindeFitnessAccess({ ...request, stillCurrent: scoped });
        if (!scoped()) throw new KindeCandidateBoundaryError();
        if (access.recoveryGeneration !== proof.recoveryGeneration
            || !equal(access.legalConsent, local.data.legalConsent)) return null;
        const latest = await observeLocalArchive(owner);
        const latestCatalog = await getCachedCatalog();
        if (!scoped()) throw new KindeCandidateBoundaryError();
        if (!latest || !sameArchiveProof(proof, latest) || !equal(latest.local, local) || latestCatalog !== catalog
            || !isKindeSessionDeadlineCurrent(access.sessionDeadline, replica.leaseUntilMs)) return null;
        const value = await visit({ owner, access, local: latest.local, isCurrent: scoped });
        if (!scoped()) throw new KindeCandidateBoundaryError();
        return { value };
    } finally { grant.release(); }
}
