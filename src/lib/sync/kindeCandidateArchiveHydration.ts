import equal from 'fast-deep-equal';
import { cleanContinuityEnvelope, type KindeArchiveProof } from './kindeArchiveContinuity';
import { captureKindeCandidateSessionFence, KindeCandidateBoundaryError } from '../auth/kindeCandidateClient';
import { getCachedCatalog } from '../catalog/catalogService';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { isKindeAccountLocalFitnessClear } from './kindeOwnerLocalFitnessFence';
import { applyRemoteDocuments, type DocumentData } from './documentProjection';
import { inspectKindeCandidateCloudCheckpoint, type KindeCandidateCheckpointObservation } from './kindeCandidateCheckpointBridge';
import { readLocal, observeLocalArchive } from './localArchiveBootstrap';
import { hydrateLocal } from './localCloudHydration';
import { userOwner } from './owner';
import { requireUnlockedLocalKey } from './secureArchiveSession';

/**
 * The caller must already own the local vault and pin the account incarnation.
 * Hydration commits a baseline, without treating the scan as a replica lease
 * or an ACK. Compare the local revision again inside the IndexedDB update.
 */
export async function hydrateKindeCandidateArchive({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie, onContinuityProof,
}: {
    expected: Readonly<KindeCandidateCheckpointObservation['principal']>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
    onContinuityProof?: (proof: KindeArchiveProof) => void;
}) {
    const principal = { ...expected };
    const owner = userOwner(principal.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    if (!fence.stillCurrent()) throw new KindeCandidateBoundaryError();
    const deviceKey = requireUnlockedLocalKey(owner);
    const current = () => {
        try {
            if (!fence.stillCurrent() || requireUnlockedLocalKey(owner) !== deviceKey) return false;
            return isKindeAccountLocalFitnessClear(owner, principal.healthConsentRevision);
        } catch { return false; }
    };
    if (!current()) throw new KindeCandidateBoundaryError();
    const local = await readLocal(owner);
    if (!current() || (local?.guestKindeImport && !local.guestKindeCompletion)) {
        throw new KindeCandidateBoundaryError();
    }
    const { checkpoint, legalConsent, continuityKeyDigest } = await inspectKindeCandidateCloudCheckpoint({
        pinnedFitnessOwner: principal, stillCurrent: current, send, browserCookies,
        captureContinuity: !!onContinuityProof,
    });
    const catalog = await getCachedCatalog();
    if (!current()) throw new KindeCandidateBoundaryError();
    const business = new Map<string, DocumentData>();
    const evidence = new Map<string, DocumentData>();
    const months = new Set<string>();
    for (const [path, document] of checkpoint.documents) {
        business.set(path, document.business);
        evidence.set(path, { _sync: document.sync });
        if (path !== '') months.add(path.split('/')[1]);
    }
    // The signed consent row is authoritative for the account's legal choice;
    // an empty or stale encrypted root is not evidence of a new acceptance.
    // Install it in the hydrated baseline, never as a fabricated journal ACK.
    const data = {
        ...applyRemoteDocuments(UserDataSchema.parse({}) as unknown as UserData, business, catalog),
        legalConsent,
    };
    const envelope = await hydrateLocal(owner, data, [...months], evidence, 'all', current, {
        consentRevision: checkpoint.consentRevision, localRevision: local?.revision ?? null,
    });
    if (!current()) throw new KindeCandidateBoundaryError();
    if (onContinuityProof && continuityKeyDigest && checkpoint.recoveryGeneration !== undefined
        && cleanContinuityEnvelope(envelope)) {
        const observed = await observeLocalArchive(owner);
        const latestCatalog = await getCachedCatalog();
        if (!current()) throw new KindeCandidateBoundaryError();
        if (observed && equal(observed.local, envelope) && latestCatalog === catalog) {
            onContinuityProof({ principal, sessionWitness: fence.csrfToken,
                recoveryGeneration: checkpoint.recoveryGeneration, checkpointRevision: checkpoint.revision,
                keyDigest: continuityKeyDigest, ciphertextDigest: observed.ciphertextDigest,
                vault: observed.vault, catalog });
        }
    }
    return { envelope, checkpointRevision: checkpoint.revision };
}
