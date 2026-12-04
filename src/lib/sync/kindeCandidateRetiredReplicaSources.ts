import equal from 'fast-deep-equal';
import {
    captureKindeCandidatePreWithdrawalSources,
} from '../auth/kindeCandidatePreWithdrawalExport';
import { KindeCandidateBoundaryError } from '../auth/kindeCandidateClient';
import { getCachedCatalog } from '../catalog/catalogService';
import { createCloudflareReplicaTransport, type CloudReplicaControlSnapshot } from './cloudReplicaTransport';
import { inspectKindeCandidateOfflineReplicaJournal } from './kindeCandidateOfflineReplicaJournal';
import { userOwner } from './owner';
import { unlockVaultForOwner } from './secureArchiveSession';

export type RetiredReplicaSourcesOptions = Parameters<typeof inspectKindeCandidateOfflineReplicaJournal>[0];
type Sources = Awaited<ReturnType<typeof captureKindeCandidatePreWithdrawalSources>>;
type VerifiedSources = {
    owner: string;
    local: NonNullable<Sources['envelope']>;
    sources: Sources;
    control: CloudReplicaControlSnapshot;
    catalog: Awaited<ReturnType<typeof getCachedCatalog>>;
    current: () => boolean;
};

/**
 * Both encrypted escrow actions require the same fresh, stable registry and
 * the same original local incarnation. Keep the vault grant alive until the
 * caller's IndexedDB transaction finishes; a read-only scan is not an ACK.
 */
export async function withVerifiedRetiredReplicaSources<T>(
    { expected, stillCurrent, send = fetch, browserCookies = () => document.cookie }: RetiredReplicaSourcesOptions,
    action: (verified: VerifiedSources) => Promise<T>,
): Promise<T> {
    const observed = await inspectKindeCandidateOfflineReplicaJournal({
        expected, stillCurrent, send, browserCookies,
    });
    if (observed.kind !== 'retired-pending') throw new KindeCandidateBoundaryError();
    const owner = userOwner(expected.uid);
    const grant = await unlockVaultForOwner(owner, stillCurrent);
    const current = () => stillCurrent() && grant.isCurrent();
    try {
        if (!current()) throw new KindeCandidateBoundaryError();
        const transport = createCloudflareReplicaTransport(send);
        const beforeControl = await transport.control();
        if (!current() || beforeControl.uid !== expected.uid
            || beforeControl.fenceEpoch !== expected.fenceEpoch
            || beforeControl.consentRevision !== expected.healthConsentRevision) {
            throw new KindeCandidateBoundaryError();
        }
        const sources = await captureKindeCandidatePreWithdrawalSources({
            expected, stillCurrent: current, send, browserCookies,
        });
        const afterControl = await transport.control();
        if (!current() || !equal(beforeControl, afterControl)
            || sources.observed.checkpoint.revision !== afterControl.revision
            || sources.observed.checkpoint.fenceEpoch !== afterControl.fenceEpoch
            || sources.observed.checkpoint.consentRevision !== afterControl.consentRevision) {
            throw new KindeCandidateBoundaryError();
        }
        const local = sources.envelope;
        if (!local || !local.replica || local.replica.slot !== observed.slot
            || local.replica.generation !== observed.generation
            || local.pending.length !== observed.pendingOperations) {
            throw new KindeCandidateBoundaryError();
        }
        const catalog = await getCachedCatalog();
        if (!current()) throw new KindeCandidateBoundaryError();
        return await action({ owner, local, sources, control: afterControl, catalog, current });
    } finally {
        grant.release();
    }
}
