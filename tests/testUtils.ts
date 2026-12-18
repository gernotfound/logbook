import { LEGAL_VERSIONS } from '../src/lib/legalVersions';
import { DB as RealDB } from './fixtures/accountReplica/db';
import { auth as __testAuth } from './fixtures/accountReplica/accountClient';
import { openCloudDocument, sealCloudDocument } from '../src/lib/sync/cloudDocumentCipher';
import type { SyncMeta } from '../src/lib/sync/semanticProjection/contracts';
import {
    adoptReplicaCheckpoint as __testAdoptReplicaCheckpoint,
    commitLocal as __testCommitLocal,
    readLocal as __testReadLocal,
} from '../src/lib/sync/localRepository';

// Test-only fallback: snapshots from one owner must never be another owner's base.
// Production sync does not retain serialized UserData outside its durable journal.
const lastSavedTestStateByOwner = new Map<string, string>();

export const TestDB = {
    ...RealDB,
    resetCache: () => {
        lastSavedTestStateByOwner.clear();
    },
    saveUserData: async (state: any, _rev?: any) => {
        const uid = __testAuth.currentUser?.uid;
        const owner = uid ? 'user:' + uid : 'guest';
        let durable = await __testReadLocal(owner);
        const previous = lastSavedTestStateByOwner.get(owner);
        const oldState = durable?.data ?? (previous ? JSON.parse(previous) : {});
        await __testCommitLocal(owner, state, oldState);
        durable = await __testReadLocal(owner);
        if (uid && durable && !durable.replica) {
            const now = Date.now();
            await __testAdoptReplicaCheckpoint(owner, {
                identity: {
                    slot: 's00',
                    replicaId: 'test-replica',
                    generation: 1,
                    checkpointAtMs: now,
                    leaseUntilMs: now + 360 * 24 * 60 * 60 * 1000,
                },
                baseSeq: 0,
            }, { clock: {}, syncMetaByDocument: {} });
        }
        const result = await RealDB.saveUserData(state, _rev);
        if (uid && result.ok) lastSavedTestStateByOwner.set(owner, JSON.stringify(state));
        return result;
    }
};

/** Explicitly consented account fixture for transport/stress tests, not production behavior. */
export const ConsentedTestDB = {
    ...TestDB,
    saveUserData: (state: any, revision?: any) => TestDB.saveUserData({
        ...state,
        // Tests outside the legal-consent suite exercise transport with a consented account.
        legalConsent: state?.legalConsent !== undefined
            ? state.legalConsent
            : {
                hasAcceptedTerms: true,
                hasAcceptedHealthData: true,
                acceptedAt: '2026-10-11T10:00:00.000Z',
                privacyVersion: LEGAL_VERSIONS.privacy,
                termsVersion: LEGAL_VERSIONS.terms,
            },
    }, revision),
};

/** Test-only ADK matching the local sync writer fixture. Never persisted. */
export const testCloudKey = (): Uint8Array => new Uint8Array(32).fill(18);

/** Wrap a business fixture with the same authenticated envelope as Production. */
export function sealTestCloudFixture(raw: Record<string, unknown>, path = '') {
    const uid = __testAuth.currentUser?.uid;
    if (!uid) throw new Error('Test cloud owner assente');
    if (Object.hasOwn(raw, '_sealed')) return raw;
    const { _schemaVersion, _sync, ...business } = raw;
    if (_schemaVersion !== 1 || !_sync || typeof _sync !== 'object') {
        throw new Error('Fixture cloud non valida');
    }
    return sealCloudDocument(testCloudKey(), uid, path, business, _sync as SyncMeta);
}

/** Inspect an authenticated production-format AEAD envelope, never a plaintext proxy. */
export function openTestCloudDocument(document: unknown, path = '') {
    const uid = __testAuth.currentUser?.uid;
    if (!uid) throw new Error('Test cloud owner assente');
    return openCloudDocument(new Uint8Array(32).fill(18), uid, path, document);
}

export function openTestCloudBusiness(document: unknown, path = ''): Record<string, any> {
    return openTestCloudDocument(document, path).business;
}
