import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
} from './kindeCandidateClient';
import { withKindeCandidateRightsKey } from './kindeCandidateRightsKey';
import { createKindeCandidateRightsScan, type KindeCandidateRightsCheckpoint, type KindeCandidateRightsDocument } from './kindeCandidateRightsScan';
import { CURRENT_DATA_SCHEMA } from '../schemaEvolution';
import { openOnlineCloudDocument } from '../sync/cloudDocumentCipher';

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
    consumeCheckpoint: (snapshot: KindeCandidateRightsCheckpoint,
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
            const transport = createKindeCandidateRightsScan(send);
            const scanned = await transport.scanAll(fence.csrfToken);
            if (!current() || scanned.consentRevision !== expected.healthConsentRevision) {
                throw new KindeCandidateBoundaryError();
            }
            // Rights export is not a hydration candidate: a partial erasure
            // can leave shards without a root. Decode each surviving row with
            // the original consent, without synthesizing causal metadata.
            const documents = new Map<string, KindeCandidateRightsDocument>();
            for (const item of scanned.documents) {
                if (!current() || documents.has(item.path)) throw new KindeCandidateBoundaryError();
                const business = openOnlineCloudDocument(key, expected.uid, item.path,
                    item.document, item.revision, scanned.consentRevision);
                documents.set(item.path, { business, dataSchemaVersion: CURRENT_DATA_SCHEMA,
                    sync: { protocolVersion: 4, revision: item.revision, consentRevision: scanned.consentRevision } });
            }
            const snapshot: KindeCandidateRightsCheckpoint = {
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
