import equal from 'fast-deep-equal';
import type { LocalEnvelope } from './localEnvelopeValidation';
import type { AuthenticatedCloudflareCheckpoint } from './cloudReplicaCheckpoint';
import type { CloudReplicaCompleteScan } from './cloudReplicaTransport';
import type { DocumentData } from './documentProjection';
import { coversVectorClock, parseSyncMeta } from './semanticProjection';
import { pathFromFieldKey } from './semanticProjection/metadata';
import { normalizeGuestImportReadbackBusiness } from './guestKindeImportBusinessEquivalence';
import { assertCloudBusinessPreserved } from './cloudBusinessIntegrity';
import { normalizeRemote } from './cloudMergeEngine';
import { sanitizeDocumentValues } from '../utils/object';

/**
 * Called only after proving the ORIGINAL local import journal and baseline
 * against escrow. A later cloud checkpoint may contain independent writes;
 * its documents are not a new local ACK or a replacement for that baseline.
 * Remaining original documents must still be absent, including identities
 * moved into a different monthly shard by another device.
 */
export function provesGuestKindeOriginalSuccessor(
    local: LocalEnvelope, original: Map<string, DocumentData>,
    confirmed: ReadonlyMap<string, number>, checkpoint: AuthenticatedCloudflareCheckpoint,
    scan: CloudReplicaCompleteScan,
): boolean {
    const ack = local.guestKindeD1Acknowledgement;
    if (!ack || scan.revision !== checkpoint.revision || scan.fenceEpoch !== checkpoint.fenceEpoch
        || scan.consentRevision !== checkpoint.consentRevision || checkpoint.revision < ack.revision
        || scan.documents.length !== checkpoint.documents.size) return false;
    const revisions = new Map(scan.documents.map(doc => [doc.path, doc.revision]));
    if (revisions.size !== checkpoint.documents.size) return false;
    const pending = new Map([...original].filter(([path]) => !confirmed.has(path)));
    if ([...pending.keys()].some(path => checkpoint.documents.has(path))) return false;
    const pendingIdentities = new Set<string>();
    for (const [path, document] of pending) {
        if (path !== '') for (const id of Object.keys(document)) {
            pendingIdentities.add(path.split('/')[0] + '/' + id);
        }
    }
    const current = new Map<string, DocumentData>();
    try {
        for (const [path, remote] of checkpoint.documents) {
            const revision = revisions.get(path);
            if (revision === undefined || !Number.isSafeInteger(revision)
                || revision < 1 || revision > checkpoint.revision) return false;
            const meta = parseSyncMeta(remote.sync);
            // A deleted or moved residual identity can be absent from the
            // visible business but still carry a causal barrier in another
            // month. Replaying the original add would bypass that barrier.
            if (path !== '' && Object.keys(meta.fields).some(key =>
                pendingIdentities.has(path.split('/')[0] + '/' + pathFromFieldKey(key)[0]))) return false;
            const prior = local.syncMetaByDocument[path];
            if (!meta.writer || meta.writer.consentRevision !== ack.consentRevision
                || (meta.clock[ack.replica.slot] ?? 0) > ack.lastSeq) return false;
            const business = normalizeGuestImportReadbackBusiness(path, remote.business, original.get(path) ?? {});
            assertCloudBusinessPreserved(path, remote.business, sanitizeDocumentValues(normalizeRemote(path, remote.business)));
            if (path === '' && !equal(business.legalConsent, local.data.legalConsent)) return false;
            if (confirmed.has(path)) {
                if (!prior || !coversVectorClock(meta.clock, prior.clock)) return false;
                if (coversVectorClock(prior.clock, meta.clock)) {
                    if (!equal(meta, prior) || !equal(business, original.get(path))) return false;
                } else if (revision === ack.revision || meta.writer.slot === ack.replica.slot) return false;
            } else if (prior || revision === ack.revision || meta.writer.slot === ack.replica.slot) return false;
            current.set(path, business);
        }
        if ([...confirmed.keys()].some(path => !current.has(path))) return false;
        // A workout can be moved to another month. A distinct path alone
        // does not prove that importing the residual entity is non-conflicting.
        const identities = new Set<string>();
        for (const [path, doc] of [...current, ...pending]) {
            if (path === '') continue;
            const collection = path.split('/')[0];
            for (const id of Object.keys(doc)) {
                const key = collection + '/' + id;
                if (identities.has(key)) return false;
                identities.add(key);
            }
        }
        return true;
    } catch { return false; }
}
