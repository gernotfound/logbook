import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
} from './kindeCandidateClient';
import { withKindeCandidateRightsKey } from './kindeCandidateRightsKey';
import {
    createCloudflareRightsScanTransport,
} from '../sync/cloudReplicaTransport';
import type { AuthenticatedCloudflareCheckpoint } from '../sync/cloudReplicaCheckpoint';
import { CURRENT_DATA_SCHEMA, type NormalizedCloudDocument } from '../schemaEvolution';
import { openCloudDocument, openOnlineCloudDocument } from '../sync/cloudDocumentCipher';

type Expected = Parameters<typeof withKindeCandidateRightsKey>[0]['expected'];

/**
 * Candidate rights-only read after health withdrawal. It never installs an
 * account owner, opens the device vault, mutates IndexedDB or grants fitness.
 * Every complete page is server-session/erasure-fenced and every ciphertext
 * is AEAD-opened with an operation-scoped ADK; partial results are discarded.
 * The consumer (future export UI) must be explicit and may not retain the key.
 */
export async function withKindeCandidateRightsCheckpoint<T>({
    expected, stillCurrent, consumeCheckpoint, send = fetch,
    browserCookies = () => document.cookie,
}: {
    expected: Readonly<Expected>;
    stillCurrent: () => boolean;
    consumeCheckpoint: (snapshot: AuthenticatedCloudflareCheckpoint,
        isCurrent: () => boolean) => Promise<T>;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<T> {
    if (typeof consumeCheckpoint !== 'function') throw new KindeCandidateBoundaryError();
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    return withKindeCandidateRightsKey({
        expected, stillCurrent: fence.stillCurrent, send, browserCookies,
        consumeKey: async (key, current) => {
            if (!current()) throw new KindeCandidateBoundaryError();
            const transport = createCloudflareRightsScanTransport(send);
            const scanned = await transport.scanAll(fence.csrfToken);
            if (!current() || scanned.consentRevision !== expected.healthConsentRevision
                || scanned.recoveryGeneration === undefined
                || (scanned.writeProtocol !== 3 && scanned.writeProtocol !== 4)) {
                throw new KindeCandidateBoundaryError();
            }
            // Rights export is not a hydration candidate: a partial erasure
            // can leave shards without a root. Decode each surviving row with
            // the authoritative protocol and original consent, without
            // synthesizing causal metadata for Protocol 4.
            const documents = new Map<string, NormalizedCloudDocument>();
            for (const item of scanned.documents) {
                if (!current() || documents.has(item.path)) throw new KindeCandidateBoundaryError();
                if (scanned.writeProtocol === 4) {
                    const business = openOnlineCloudDocument(key, expected.uid, item.path,
                        item.document, item.revision, scanned.consentRevision);
                    documents.set(item.path, { business, dataSchemaVersion: CURRENT_DATA_SCHEMA,
                        sync: { protocolVersion: 4, revision: item.revision, consentRevision: scanned.consentRevision } });
                } else {
                    const decoded = openCloudDocument(key, expected.uid, item.path, item.document);
                    if (decoded.sync.writer?.consentRevision !== scanned.consentRevision) {
                        throw new KindeCandidateBoundaryError();
                    }
                    documents.set(item.path, { ...decoded, dataSchemaVersion: CURRENT_DATA_SCHEMA });
                }
            }
            const snapshot: AuthenticatedCloudflareCheckpoint = {
                revision: scanned.revision, fenceEpoch: scanned.fenceEpoch,
                consentRevision: scanned.consentRevision, recoveryGeneration: scanned.recoveryGeneration, documents,
            };
            // A renewed Auth epoch may be newer than the withdrawn subject.
            // The client must not accept a future epoch or another owner.
            if (!current() || snapshot.fenceEpoch < 1
                || snapshot.fenceEpoch > expected.fenceEpoch) {
                throw new KindeCandidateBoundaryError();
            }
            const result = await consumeCheckpoint(snapshot, current);
            if (!current()) throw new KindeCandidateBoundaryError();
            return result;
        },
    });
}
