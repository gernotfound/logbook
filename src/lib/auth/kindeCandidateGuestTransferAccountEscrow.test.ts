import 'fake-indexeddb/auto';
import { clear, get, set, del } from 'idb-keyval';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEGAL_VERSIONS } from '../legalVersions';
import { CURRENT_DATA_SCHEMA } from '../schemaEvolution';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { initializeLocal, readLocal } from '../sync/localArchiveBootstrap';
import * as checkpointBridge from '../sync/kindeCandidateCheckpointBridge';
import * as transportModule from '../sync/cloudReplicaTransport';
import * as cloudKeyModule from '../sync/cloudflareAccountKeyCandidate';
import type { CloudReplicaBatch } from '../sync/cloudReplicaTransport';
import { deliverKindeGuestImportD1Batch } from './kindeCandidateGuestTransferD1Delivery';
import { inspectKindeGuestImportD1Readback } from './kindeCandidateGuestTransferD1Readback';
import { runKindeGuestImportD1Candidate } from './kindeCandidateGuestTransferD1Orchestrator';
import { finalizeKindeGuestImportCandidate, inspectKindeGuestImportCompletionLocal } from './kindeCandidateGuestTransferCompletion';
import {
    finalizeKindeGuestEmptyRegistrationCandidate,
    inspectKindeGuestEmptyRegistrationLocal,
} from './kindeCandidateGuestEmptyRegistration';
import { readAccountCloudDocument } from '../sync/cloudDocumentRead';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { cancelKindeGuestTransferSafely } from './kindeCandidateGuestTransferCancellation';
import { prepareKindeGuestAccountEscrowCandidate } from './kindeCandidateGuestTransferEscrowPreparation';
import { inspectKindeGuestOwnerSwitchPreflight } from './kindeCandidateGuestOwnerSwitchPreflight';
import { inspectKindeGuestReconciliationCandidate } from './kindeCandidateGuestReconciliationInspection';
import { selectKindeGuestAccountModeCandidate } from './kindeCandidateGuestOwnerModeHandoff';
import { reopenOriginalKindeGuestViewCandidate } from './kindeCandidateGuestModeRecovery';
import { assertNoOrphanedGuestKindeHandoff } from './guestKindeLifecycleSafety';
import { parseSyncMeta } from '../sync/semanticProjection';
import equal from 'fast-deep-equal';
import { projectDocuments, applyRemoteDocuments } from '../sync/documentProjection';
import { diffDocuments } from '../sync/semanticProjection';
import { enforceMonthlyEntityTombstones } from '../sync/monthlyEntityTombstones';
import { sequenceOperationsForBoundedTransactions } from '../sync/syncBatching';
import { sanitizeDocumentValues } from '../utils/object';
import { findLossyNormalization } from '../sync/businessNormalizationIntegrity';
import { defaultUserDataFallback } from '../schema';
import { getCachedCatalog } from '../catalog/catalogService';
import { readGuestKindeSourceCiphertextDigest } from '../sync/guestKindeSourceCiphertext';
import * as guestSource from '../sync/guestKindeSourceCiphertext';
import * as browserStorage from '../sync/browserStorage';
import { stageKindeGuestImportD1Batch, stageNextKindeGuestImportD1Batch } from './kindeCandidateGuestTransferD1Stage';
import { inspectKindeGuestImportD1Preflight } from './kindeCandidateGuestTransferD1Preflight';
import { planGuestKindeImportBatches } from '../sync/guestKindeImportBatchSchedule';
import { boundedPendingTransactionBatch } from '../sync/syncBatching';
import { commitDomainOperations } from '../sync/localDomainCommit';
import { deliverCloudflareJournalCandidate } from '../sync/cloudflareJournalCandidate';
import { stageCloudflareDelivery, resumeCloudflareDelivery } from '../sync/cloudReplicaDurableDelivery';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { lockAllVaults, unlockVaultForOwner, requireUnlockedLocalKey } from '../sync/secureArchiveSession';
import { sealLocalJson } from '../sync/secureArchiveCipher';
import { activateGuestSession, captureSession, GUEST_SESSION_KEY, invalidateSession, isActiveGuestSession } from '../sync/session';
import { markTabSnapshotClean } from '../sync/tabSnapshotCausality';
import * as tabSnapshot from '../sync/tabSnapshotCausality';
import { userOwner } from '../sync/owner';
import {
    guestKindeAccountEscrowStorageKey, parseGuestKindeAccountEscrowRecord,
} from '../sync/guestKindeAccountEscrowRecord';
import { stageGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { importRecordForEscrow } from '../sync/guestKindeAccountImportRecord';
import { emptyRegistrationForEscrow } from '../sync/guestKindeEmptyRegistrationRecord';
import { vaultControlMirrorId } from '../sync/secureArchiveControlRecovery';
import { purgeOwnerLocalData } from '../db/ownerLocalPurge';
import { updateArchiveRecord, GuestKindeTransferFrozenError } from '../sync/secureArchiveRepository';
import * as archiveRepository from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { useAppStore } from '../../store/useAppStore';
import { inspectKindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import {
    inspectKindeGuestTransferReservation, reserveKindeGuestTransferIntent,
    readKindeGuestTransferIntentForOwnTab,
} from './kindeCandidateGuestTransferIntent';
import {
    recoverKindeGuestTransferTabExplicitly,
    retryOriginalKindeGuestRegistrationOAuth,
} from './kindeCandidateGuestTransferRecovery';
import {
    stageKindeGuestTransferHandoff, retireStagedKindeGuestHandoffExplicitly,
} from './kindeCandidateGuestTransferHandoff';
import * as guestHandoff from './kindeCandidateGuestTransferHandoff';
import {
    inspectKindeGuestAccountEscrow, stageKindeGuestAccountEscrow,
    retireKindeGuestAccountEscrowExplicitly, stageKindeGuestAccountBusinessImport,
} from './kindeCandidateGuestTransferAccountEscrow';

const UID = 'k_' + 'A'.repeat(43);
const OWNER = userOwner(UID);
const ESCROW_KEY = guestKindeAccountEscrowStorageKey(OWNER);
const CSRF = 'A'.repeat(43);
const cookie = () => '__Host-logbook_csrf=' + CSRF;
const guestKey = 'logbook:v2:guest';
const generation = 'c'.repeat(32);
const seed = (): UserData => UserDataSchema.parse({
    profile: { height: '183' },
    history: [{ id: 'guest-workout', date: '2026-12-01',
        routineName: 'Ospite', exercises: [] }],
    nutrition: { '2026-12-01': { date: '2026-12-01', meals: [] } },
}) as UserData;
const principal = { uid: UID, fenceEpoch: 1, healthConsentRevision: 1 };
const signedConsent = {
    uid: UID, status: 'active', revision: 1, fenceEpoch: 1,
    privacyVersion: LEGAL_VERSIONS.privacy,
    termsVersion: LEGAL_VERSIONS.terms,
    acceptedAt: '2026-11-15T10:00:00.000Z',
    observedAtMs: Date.parse('2026-11-15T10:00:00.000Z'),
};
const reply = (value: unknown) => new Response(JSON.stringify(value), {
    status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const accessResponses = () => [
    reply({ authenticated: true, uid: UID, emailVerified: true, fenceEpoch: 1,
        healthConsentRevision: 1 }),
    reply(signedConsent),
    reply({ authenticated: true, uid: UID, emailVerified: true, fenceEpoch: 1,
        healthConsentRevision: 1 }),
];
function mockedAccess(includeWitness: boolean, repeat = 1) {
    const routes: string[] = [];
    const responses: Response[] = [];
    for (let i = 0; i < repeat; i++) {
        routes.push('/api/auth/session', '/v1/consent/status', '/api/auth/session');
        responses.push(...accessResponses());
        if (includeWitness && i === 0) {
            routes.push('/api/auth/kinde/transfer/status');
            responses.push(reply({ status: 'matched', uid: UID, fenceEpoch: 1 }));
        }
    }
    const send = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
        if (url !== routes.shift() || !init || init.method !== 'POST'
            || init.credentials !== 'same-origin' || init.cache !== 'no-store'
            || init.redirect !== 'error' || init.body !== undefined) {
            throw new Error('Unexpected non-read-only Kinde request');
        }
        const result = responses.shift();
        if (!result) throw new Error('Missing fixture response');
        return result;
    });
    return send;
}

/** Exact read-only route order: first preflight (access, witness, access),
 * then mode-pivot preflight repeated under the guest lifecycle lock. */
function mockedGuestModeHandoffAccess() {
    const routes = [
        '/api/auth/session', '/v1/consent/status', '/api/auth/session',
        '/api/auth/kinde/transfer/status',
        '/api/auth/session', '/v1/consent/status', '/api/auth/session',
        '/api/auth/session', '/v1/consent/status', '/api/auth/session',
        '/api/auth/kinde/transfer/status',
        '/api/auth/session', '/v1/consent/status', '/api/auth/session',
    ];
    const responses = [
        ...accessResponses(), reply({ status: 'matched', uid: UID, fenceEpoch: 1 }),
        ...accessResponses(), ...accessResponses(),
        reply({ status: 'matched', uid: UID, fenceEpoch: 1 }),
        ...accessResponses(),
    ];
    return vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
        if (route !== routes.shift() || !init || init.method !== 'POST'
            || init.credentials !== 'same-origin' || init.cache !== 'no-store'
            || init.redirect !== 'error' || init.body !== undefined) {
            throw new Error('Unexpected non-read-only Kinde request');
        }
        const response = responses.shift();
        if (!response) throw new Error('Missing fixture response');
        return response;
    });
}

beforeEach(async () => {
    lockAllVaults();
    localStorage.clear();
    sessionStorage.clear();
    await clear();
    vi.stubGlobal('navigator', {
        onLine: true,
        locks: { request: async (_name: string, _opts: unknown,
            run: () => Promise<unknown>) => run() },
    });
    localStorage.setItem('logbook_is_guest', 'true');
    localStorage.setItem(GUEST_SESSION_KEY, generation);
    activateGuestSession(generation);
    await createAndMigrateVault('guest');
    await initializeLocal('guest', seed());
    useAppStore.setState({
        userData: seed(), dataOwner: 'guest', localWorkout: null,
        localPersistenceBlocked: false, syncing: false,
        flushPendingSyncs: async () => {},
    });
});
afterEach(() => {
    lockAllVaults();
    useAppStore.getState().resetStore({ force: true });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function stageGuestMarker() {
    const source = await inspectKindeGuestTransferSource();
    const intent = await reserveKindeGuestTransferIntent(source, 'register');
    await stageKindeGuestTransferHandoff({
        source, intent, send: mockedAccess(true),
        browserCookies: cookie, stillCurrent: () => true,
    });
    return intent;
}
async function emptyGuestBusinessFixture() {
    const empty = UserDataSchema.parse({}) as UserData;
    const before = (await readLocal('guest'))!;
    await updateArchiveRecord<LocalEnvelope>('guest', original => {
        if (!original || original.revision !== before.revision) {
            throw new Error('Guest fixture changed');
        }
        return { ...original, data: empty, baseline: empty,
            revision: original.revision + 1 };
    });
    useAppStore.setState({ userData: empty, dataOwner: 'guest' });
}
const escrowRequest = () => ({
    stillCurrent: () => true, browserCookies: cookie,
    send: mockedAccess(true, 2),
});

async function preparedGuestD1Batch({
    extraGuestMonths = 0, skipBatchStage = false, skipBusinessImport = false,
}: { extraGuestMonths?: number; skipBatchStage?: boolean; skipBusinessImport?: boolean } = {}) {
    if (extraGuestMonths) {
        const current = (await readLocal('guest'))!;
        // Synthetic months must be chronological: the production journal
        // rejects an order that cannot be replayed without changing history.
        const firstYear = extraGuestMonths > 12 ? 2024 : 2025;
        const additional = Array.from({ length: extraGuestMonths }, (_, index) => ({
            id: 'guest-workout-month-' + String(index + 1).padStart(2, '0'),
            date: String(firstYear + Math.floor(index / 12)) + '-'
                + String(index % 12 + 1).padStart(2, '0') + '-01',
            routineName: 'Sintetico', exercises: [],
        }));
        const updated = UserDataSchema.parse({
            ...current.data, history: [...additional, ...(current.data.history ?? [])],
        }) as UserData;
        await updateArchiveRecord<LocalEnvelope>('guest', original => {
            if (!original || original.revision !== current.revision) {
                throw new Error('Guest fixture changed concurrently');
            }
            return { ...original, data: updated, baseline: updated,
                revision: original.revision + 1 };
        });
        useAppStore.setState({ userData: updated, dataOwner: 'guest' });
    }
    await stageGuestMarker();
    const escrow = await stageKindeGuestAccountEscrow(escrowRequest());
    const guestCopy = await get(guestKey);
    const originalGuest = (await readLocal('guest'))!;
    // Simulate an older tab with a REAL owner-authenticated ciphertext and
    // independent business edit, not a malformed prefix-only test stub.
    const lateBusiness = {
        ...originalGuest.data,
        profile: { ...originalGuest.data.profile, height: '184' },
    };
    const lateGuestCopy = sealLocalJson(
        requireUnlockedLocalKey('guest'), 'guest', guestKey,
        { ...originalGuest, data: lateBusiness, baseline: lateBusiness,
            revision: originalGuest.revision + 1 },
    );
    lockAllVaults();
    localStorage.setItem('logbook_is_guest', 'false');
    invalidateSession();
    const legalConsent = {
        hasAcceptedTerms: true, hasAcceptedHealthData: true,
        acceptedAt: signedConsent.acceptedAt,
        privacyVersion: LEGAL_VERSIONS.privacy,
        termsVersion: LEGAL_VERSIONS.terms,
    };
    const grant = await createAndMigrateVault(OWNER);
    const leaseUntilMs = Date.now() + 60_000;
    const checkpointAtMs = Date.now();
    try {
        await initializeLocal(OWNER, UserDataSchema.parse({ legalConsent }) as UserData);
        await updateArchiveRecord<LocalEnvelope>(OWNER, current => {
            if (!current) throw new Error('Missing account');
            return { ...current, actorId: 's00', actorSeq: 0, clock: {},
                consentRevision: 1,
                replica: { slot: 's00', replicaId: 'guest-d1-synthetic-replica',
                    generation: 1, leaseUntilMs, checkpointAtMs } };
        });
    } finally { grant.release(); }
    vi.spyOn(checkpointBridge, 'inspectKindeCandidateCloudCheckpoint')
        .mockResolvedValue({
            kind: 'checkpoint-observed', principal, legalConsent,
            checkpoint: { revision: 3, fenceEpoch: 1, consentRevision: 1,
                documents: new Map() },
        });
    const control = {
        uid: UID, revision: 3, fenceEpoch: 1, consentRevision: 1,
        replicas: { s00: { status: 'active' as const,
            replicaId: 'guest-d1-synthetic-replica', generation: 1,
            leaseUntilMs, checkpointAtMs, lastSeq: 0,
            checkpointClock: {} } },
    };
    const controlRead = vi.fn().mockResolvedValue(control);
    const remoteRead = vi.fn().mockImplementation(async (paths: string[]) => ({
        revision: 3, fenceEpoch: 1, consentRevision: 1,
        documents: paths.map(path => ({ path, revision: null, document: null })),
    }));
    const server = { committed: null as CloudReplicaBatch | null };
    const commit = vi.fn(async (batch: CloudReplicaBatch, csrf: string) => {
        expect(csrf).toBe(CSRF);
        server.committed = structuredClone(batch);
        return { revision: batch.expectedRevision + 1,
            lastSeq: batch.lastSeq, replayed: false };
    });
    const receipt = vi.fn(async (batch: CloudReplicaBatch) => {
        if (!server.committed) return null;
        expect(batch).toEqual(server.committed);
        return { revision: batch.expectedRevision + 1, lastSeq: batch.lastSeq };
    });
    const nativeTransport = transportModule.createCloudflareReplicaTransport(mockedAccess(false, 1));
    vi.spyOn(transportModule, 'createCloudflareReplicaTransport')
        .mockReturnValue({ ...nativeTransport,
            control: controlRead, read: remoteRead, commit, receipt });
    vi.spyOn(cloudKeyModule, 'acquireCloudflareAccountKeyCandidate')
        .mockImplementation(async () => new Uint8Array(32).fill(37));
    if (!skipBusinessImport) {
        expect(await stageKindeGuestAccountBusinessImport({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toBe('staged-locally');
    }
    if (!skipBatchStage && !skipBusinessImport) {
        expect(await stageKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 5),
        })).toMatchObject({ kind: 'staged' });
    }
    return { escrow, guestCopy, lateGuestCopy, control, controlRead, remoteRead,
        server, commit, receipt, ciphertext: await get('logbook:v2:' + OWNER) };
}


async function preparedGuestD1Readback() {
    const fixture = await preparedGuestD1Batch();
    expect(await deliverKindeGuestImportD1Batch({
        expected: principal, stillCurrent: () => true,
        browserCookies: cookie, send: mockedAccess(false, 4),
    })).toBe('account-acknowledged-guest-intact');
    const committed = fixture.server.committed!;
    const legalConsent = {
        hasAcceptedTerms: true, hasAcceptedHealthData: true,
        acceptedAt: signedConsent.acceptedAt,
        privacyVersion: LEGAL_VERSIONS.privacy,
        termsVersion: LEGAL_VERSIONS.terms,
    };
    // These are the ACTUAL AEAD-opened bytes committed by the synthetic D1
    // transport, not a second hand-written projection of the guest data.
    const documents = new Map(committed.documents.map(item => [
        item.path,
        readAccountCloudDocument(item.document, 'synthetic D1', UID, item.path,
            new Uint8Array(32).fill(37)),
    ]));
    const observation = {
        kind: 'checkpoint-observed' as const, principal, legalConsent,
        checkpoint: { revision: committed.expectedRevision + 1,
            fenceEpoch: 1, consentRevision: 1, documents },
    };
    vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
        .mockResolvedValue(observation);
    const control = {
        ...fixture.control, revision: committed.expectedRevision + 1,
        replicas: { s00: {
            ...fixture.control.replicas.s00,
            lastSeq: committed.lastSeq,
            checkpointClock: { ...fixture.control.replicas.s00.checkpointClock },
        } },
    };
    fixture.controlRead.mockResolvedValue(control).mockClear();
    return { ...fixture, committed, documents, observation, control };
}


async function preparedGuestPartialD1Readback() {
    // The production candidate intentionally does not transmit a first
    // partial batch. Simulate only its already-committed state using the
    // existing production durable-stage, receipt and ACK boundaries.
    const fixture = await preparedGuestD1Batch({
        extraGuestMonths: 10, skipBatchStage: true,
    });
    const grant = await unlockVaultForOwner(OWNER);
    const adk = new Uint8Array(32).fill(37);
    let initialPending = 0;
    let originalAccount: string;
    try {
        const local = (await readLocal(OWNER))!;
        expect(local.replica).not.toBeNull();
        initialPending = local.pending.length;
        const operations = boundedPendingTransactionBatch(local.pending);
        expect(operations.length).toBeGreaterThan(0);
        expect(operations.length).toBeLessThan(initialPending);
        const paths = [...new Set(operations.map(op => op.docPath))];
        const snapshot = await fixture.remoteRead(paths);
        await stageCloudflareDelivery(OWNER, operations, snapshot,
            fixture.control, local.replica!, 'b'.repeat(32), adk, () => true);
        const transport = transportModule.createCloudflareReplicaTransport(
            mockedAccess(false, 1),
        );
        expect(await resumeCloudflareDelivery(
            OWNER, adk, transport, CSRF, () => true,
            {
                hasAcceptedTerms: true, hasAcceptedHealthData: true,
                acceptedAt: signedConsent.acceptedAt,
                privacyVersion: LEGAL_VERSIONS.privacy,
                termsVersion: LEGAL_VERSIONS.terms,
            }, { expectedFenceEpoch: 1 },
        )).toBe('acknowledged');
        const saved = (await readLocal(OWNER))!;
        expect(saved.guestKindeD1Acknowledgement).toMatchObject({
            lastSeq: operations.at(-1)!.seq,
        });
        expect(saved.pending.length).toBeGreaterThan(0);
        expect(saved.pending.length).toBeLessThan(initialPending);
        originalAccount = await get('logbook:v2:' + OWNER) as string;
    } finally {
        grant.release();
    }
    const committed = fixture.server.committed!;
    const documents = new Map(committed.documents.map(item => [
        item.path,
        readAccountCloudDocument(item.document, 'synthetic partial D1',
            UID, item.path, new Uint8Array(32).fill(37)),
    ]));
    const legalConsent = {
        hasAcceptedTerms: true, hasAcceptedHealthData: true,
        acceptedAt: signedConsent.acceptedAt,
        privacyVersion: LEGAL_VERSIONS.privacy,
        termsVersion: LEGAL_VERSIONS.terms,
    };
    const observation = {
        kind: 'checkpoint-observed' as const, principal, legalConsent,
        checkpoint: { revision: committed.expectedRevision + 1,
            fenceEpoch: 1, consentRevision: 1, documents },
    };
    vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
        .mockResolvedValue(observation);
    const control = {
        ...fixture.control, revision: committed.expectedRevision + 1,
        replicas: { s00: {
            ...fixture.control.replicas.s00,
            lastSeq: committed.lastSeq,
            checkpointClock: { ...fixture.control.replicas.s00.checkpointClock },
        } },
    };
    fixture.controlRead.mockResolvedValue(control).mockClear();
    return { ...fixture, committed, documents, observation, control,
        initialPending, originalAccount };
}


async function preparedGuestNextD1Staging() {
    const f = await preparedGuestPartialD1Readback();
    // The next uncommitted paths must be absent on the CURRENT D1 revision.
    f.remoteRead.mockImplementation(async (paths: string[]) => ({
        revision: f.control.revision, fenceEpoch: 1, consentRevision: 1,
        documents: paths.map(path => ({ path, revision: null, document: null })),
    }));
    // Production receipts bind the entire ciphertext batch, not merely its ID.
    f.receipt.mockImplementation(async (batch: CloudReplicaBatch) => {
        if (!f.server.committed || !equal(f.server.committed, batch)) return null;
        return { revision: batch.expectedRevision + 1, lastSeq: batch.lastSeq };
    });
    f.commit.mockImplementation(async (batch: CloudReplicaBatch, csrf: string) => {
        expect(csrf).toBe(CSRF);
        if (batch.expectedRevision !== f.control.revision
            || batch.lastSeq <= f.committed.lastSeq) {
            throw new Error('Synthetic D1 compare-and-swap refused stale guest batch');
        }
        f.server.committed = structuredClone(batch);
        return { revision: batch.expectedRevision + 1,
            lastSeq: batch.lastSeq, replayed: false };
    });
    const staging = await stageNextKindeGuestImportD1Batch({
        expected: principal, stillCurrent: () => true,
        browserCookies: cookie, send: mockedAccess(false, 5),
    });
    expect(staging).toMatchObject({ kind: 'staged' });
    return { ...f, staging };
}


async function preparedGuestD1Orchestration(extraGuestMonths = 10) {
    const fixture = await preparedGuestD1Batch({
        extraGuestMonths, skipBatchStage: true,
    });
    const documents = new Map<string, {
        document: CloudReplicaBatch['documents'][number]['document']; revision: number;
    }>();
    const receipts = new Map<string, CloudReplicaBatch>();
    const legalConsent = {
        hasAcceptedTerms: true, hasAcceptedHealthData: true,
        acceptedAt: signedConsent.acceptedAt,
        privacyVersion: LEGAL_VERSIONS.privacy,
        termsVersion: LEGAL_VERSIONS.terms,
    };
    let revision = fixture.control.revision;
    let lastSeq = 0;
    fixture.controlRead.mockImplementation(async () => ({
        ...fixture.control, revision,
        replicas: { s00: { ...fixture.control.replicas.s00, lastSeq } },
    }));
    fixture.remoteRead.mockImplementation(async (paths: string[]) => ({
        revision, fenceEpoch: 1, consentRevision: 1,
        documents: paths.map(path => {
            const found = documents.get(path);
            return { path, revision: found?.revision ?? null,
                document: found?.document ?? null };
        }),
    }));
    fixture.commit.mockImplementation(async (batch: CloudReplicaBatch, csrf: string) => {
        expect(csrf).toBe(CSRF);
        if (batch.expectedRevision !== revision || batch.lastSeq <= lastSeq
            || batch.documents.length > 8 || receipts.has(batch.batchId)
            || batch.documents.some(entry => documents.has(entry.path))) {
            throw new Error('Synthetic D1 primary rejected an invalid CAS');
        }
        const original = structuredClone(batch);
        revision += 1;
        lastSeq = batch.lastSeq;
        for (const entry of original.documents) {
            documents.set(entry.path, { document: entry.document, revision });
        }
        receipts.set(batch.batchId, original);
        fixture.server.committed = original;
        return { revision, lastSeq, replayed: false };
    });
    fixture.receipt.mockImplementation(async (batch: CloudReplicaBatch) => {
        const original = receipts.get(batch.batchId);
        return original && equal(original, batch)
            ? { revision: original.expectedRevision + 1, lastSeq: original.lastSeq }
            : null;
    });
    vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
        .mockImplementation(async () => ({
            kind: 'checkpoint-observed' as const, principal, legalConsent,
            checkpoint: {
                revision, fenceEpoch: 1, consentRevision: 1,
                documents: new Map([...documents].map(([path, value]) => [
                    path, readAccountCloudDocument(
                        value.document, 'synthetic D1 complete scan', UID, path,
                        new Uint8Array(32).fill(37),
                    ),
                ])),
            },
        }));
    return { ...fixture, documents, receipts };
}

describe('original guest vs account escrow: read-only business reconciliation', () => {
    it('authenticates both keys and the original Kinde intent before comparing, with no writes', async () => {
        await stageGuestMarker();
        const escrow = await stageKindeGuestAccountEscrow(escrowRequest());
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        const originalAccount = await get('logbook:v2:' + OWNER);
        const send = mockedAccess(true, 2);
        const original = await inspectKindeGuestReconciliationCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        });
        expect(original).toMatchObject({
            kind: 'guest-business-comparison-observed',
            guestCiphertextMatchesEscrow: true,
            comparison: { kind: 'business-identical', rootFieldsChanged: 0 },
        });
        expect(escrow.data.history).toHaveLength(1);
        expect(send).toHaveBeenCalledTimes(7);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        expect(await get('logbook:v2:' + OWNER)).toBe(originalAccount);
    });

    it('counts valid older-tab guest additions without replacing the original escrow or claiming an ACK', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const originalEscrow = await get(ESCROW_KEY);
        const before = (await readLocal('guest'))!;
        const modified = UserDataSchema.parse({ ...before.data, history: [
            ...before.data.history ?? [],
            { id: 'later-guest-workout', date: '2026-12-02',
                routineName: 'Altra scheda', exercises: [] },
        ] }) as UserData;
        const guestBytes = sealLocalJson(requireUnlockedLocalKey('guest'), 'guest', guestKey, {
            ...before, data: modified, baseline: modified, revision: before.revision + 1,
        });
        // An older PWA tab did not have the reservation fence: model the
        // ciphertext it could leave, not a bypass in the production writer.
        await set(guestKey, guestBytes);
        const outcome = await inspectKindeGuestReconciliationCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedAccess(true, 2),
        });
        expect(outcome).toMatchObject({
            kind: 'guest-business-comparison-observed',
            guestCiphertextMatchesEscrow: false,
            comparison: {
                kind: 'business-different', rootFieldsChanged: 0,
                workouts: { additions: 1, edits: 0, removals: 0 },
                nutritionDays: { additions: 0, edits: 0, removals: 0 },
                unclassifiedChanges: false,
            },
        });
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
    });

    async function prepareLinkedAccountForLocalComparison(escrow: Awaited<ReturnType<typeof stageKindeGuestAccountEscrow>>) {
        const legalConsent = {
            hasAcceptedTerms: true, hasAcceptedHealthData: true,
            acceptedAt: signedConsent.acceptedAt,
            privacyVersion: LEGAL_VERSIONS.privacy,
            termsVersion: LEGAL_VERSIONS.terms,
        };
        const key = await createAndMigrateVault(OWNER);
        try {
            const account = UserDataSchema.parse({
                ...seed(), profile: { height: '190' }, legalConsent,
            }) as UserData;
            await initializeLocal(OWNER, account);
            await updateArchiveRecord<LocalEnvelope>(OWNER, raw => {
                if (!raw) throw new Error('Missing synthetic account archive');
                return {
                    ...raw, consentRevision: 1,
                    guestKindeImport: importRecordForEscrow(escrow),
                };
            });
        } finally { key.release(); }
        await unlockVaultForOwner('guest');
    }

    it('classifies only a linked local account; real guest changes and ciphertext remain untouched', async () => {
        await stageGuestMarker();
        const escrow = await stageKindeGuestAccountEscrow(escrowRequest());
        await prepareLinkedAccountForLocalComparison(escrow);
        const guest = (await readLocal('guest'))!;
        const modified = UserDataSchema.parse({
            ...guest.data,
            profile: { height: '184' },
            history: [...guest.data.history ?? [], {
                id: 'later', date: '2026-12-02',
                routineName: 'Altra scheda', exercises: [],
            }],
        }) as UserData;
        const guestBytes = sealLocalJson(requireUnlockedLocalKey('guest'), 'guest', guestKey, {
            ...guest, data: modified, baseline: modified, revision: guest.revision + 1,
        });
        await set(guestKey, guestBytes);
        const escrowBytes = await get(ESCROW_KEY);
        const accountBytes = await get('logbook:v2:' + OWNER);
        const outcome = await inspectKindeGuestReconciliationCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedAccess(true, 2),
        });
        expect(outcome).toMatchObject({
            kind: 'guest-business-comparison-observed',
            guestCiphertextMatchesEscrow: false,
            comparison: { workouts: { additions: 1, edits: 0, removals: 0 } },
            localAccountComparison: {
                kind: 'local-conflicts',
                independentGuestChanges: 1,
                alreadyPresentLocally: 0,
                conflictingGuestChanges: 1,
            },
        });
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
    });

    it('fails closed if a second tab changes the linked account while the final Kinde proof is pending', async () => {
        await stageGuestMarker();
        const escrow = await stageKindeGuestAccountEscrow(escrowRequest());
        await prepareLinkedAccountForLocalComparison(escrow);
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        const originalSend = mockedAccess(true, 2);
        let requests = 0;
        const send = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
            requests++;
            if (requests === 5) {
                // Between the first account AEAD read and the final one:
                // a concurrent account tab commits a new encrypted envelope.
                await updateArchiveRecord<LocalEnvelope>(OWNER, raw => {
                    if (!raw) throw new Error('Missing synthetic account archive');
                    return { ...raw, revision: raw.revision + 1 };
                });
            }
            return originalSend(url, init);
        });
        await expect(inspectKindeGuestReconciliationCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(requests).toBe(7);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it('rejects stale/foreign Kinde status and never returns business differences', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        await expect(inspectKindeGuestReconciliationCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
    });

    it('invalidates an observation if a competing old tab rewrites guest ciphertext during Kinde proof', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const before = (await readLocal('guest'))!;
        const guestBytes = sealLocalJson(requireUnlockedLocalKey('guest'), 'guest', guestKey, {
            ...before, revision: before.revision + 1,
        });
        const originalSend = mockedAccess(true, 2);
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            if (route === '/api/auth/kinde/transfer/status') {
                await set(guestKey, guestBytes);
            }
            return originalSend(route, init);
        });
        const originalEscrow = await get(ESCROW_KEY);
        await expect(inspectKindeGuestReconciliationCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
    });

    it('blocks consent withdrawal before any health data comparison', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const send = mockedAccess(true, 2);
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        await expect(inspectKindeGuestReconciliationCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
    });
});

describe('original guest→Kinde OAuth attempt: explicit lost-tab recovery', () => {
    function serverBoundOriginalSession() {
        const routes = [
            '/api/auth/session', '/api/auth/session',
            '/api/auth/kinde/transfer/status',
            '/api/auth/session', '/api/auth/session',
        ];
        return vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            if (route !== routes.shift() || !init || init.method !== 'POST'
                || init.credentials !== 'same-origin' || init.cache !== 'no-store'
                || init.redirect !== 'error') {
                throw new Error('Unexpected non-read-only OAuth recovery request');
            }
            if (route === '/api/auth/kinde/transfer/status') {
                return reply({ status: 'matched', uid: UID, fenceEpoch: 1 });
            }
            return reply({ authenticated: true, uid: UID,
                emailVerified: true, fenceEpoch: 1, healthConsentRevision: 1 });
        });
    }

    it('retries the same original registration after a staged handoff and a lost tab, without touching either archive', async () => {
        const original = await stageGuestMarker();
        const guestBytes = await get(guestKey);
        const guestRecord = await readLocal('guest');
        const reservation = localStorage.getItem('logbook:v2:guest:kinde-transfer-intent');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        const issuerOrigin = 'https://issuer.example';
        const appOrigin = 'https://thelogbook.me';
        const authorize = new URL(issuerOrigin + '/oauth2/auth');
        for (const [field, value] of Object.entries({
            response_type: 'code', client_id: 'candidate-client',
            redirect_uri: appOrigin + '/api/auth/kinde/callback',
            scope: 'openid email profile', audience: 'https://api.example',
            state: 'A'.repeat(43), nonce: 'B'.repeat(43),
            code_challenge: 'C'.repeat(43),
            code_challenge_method: 'S256', prompt: 'create',
        })) authorize.searchParams.set(field, value);
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            expect(route).toBe('/api/auth/kinde/register');
            expect(init).toMatchObject({
                method: 'POST', credentials: 'same-origin',
                redirect: 'error', cache: 'no-store',
            });
            expect(new Headers(init?.headers).get('x-logbook-guest-transfer-intent')).toBe(original.id);
            return reply({ authorizationUrl: authorize.href });
        });
        const navigate = vi.fn<(url: string) => void>();
        await expect(retryOriginalKindeGuestRegistrationOAuth({
            issuerOrigin, appOrigin, send, navigate, stillCurrent: () => true,
        })).resolves.toBeUndefined();
        expect(send).toHaveBeenCalledTimes(1);
        expect(navigate).toHaveBeenCalledWith(authorize.href);
        expect(await get(guestKey)).toBe(guestBytes);
        expect((await readLocal('guest'))).toEqual(guestRecord);
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBe(reservation);
        expect(inspectKindeGuestTransferReservation().kind).toBe('other-tab');
        expect(await get(ESCROW_KEY)).toBeUndefined();
    });

    it('re-attaches a lost tab hint to the original live server-bound session, without starting OAuth', async () => {
        const source = await inspectKindeGuestTransferSource();
        const original = await reserveKindeGuestTransferIntent(source, 'register');
        const guestBytes = await get(guestKey);
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        expect(inspectKindeGuestTransferReservation().kind).toBe('other-tab');
        const send = serverBoundOriginalSession();
        const resumed = await recoverKindeGuestTransferTabExplicitly({
            stillCurrent: () => true, browserCookies: cookie, send,
        });
        expect(resumed).toEqual(original);
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(original);
        expect(send).toHaveBeenCalledTimes(5);
        expect(send.mock.calls[2][1]).toMatchObject({
            headers: expect.objectContaining({
                'X-Logbook-Guest-Transfer-Intent': original.id,
            }),
        });
        expect(await get(guestKey)).toBe(guestBytes);
        // Original handoff can now continue with its existing server proofs.
        await stageKindeGuestTransferHandoff({
            source, intent: original, send: mockedAccess(true),
            browserCookies: cookie, stillCurrent: () => true,
        });
        expect((await readLocal('guest'))?.guestKindeHandoff?.intentId).toBe(original.id);
    });

    it('recovers the original staged guest marker without rewriting it', async () => {
        const original = await stageGuestMarker();
        const guestBytes = await get(guestKey);
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        await expect(recoverKindeGuestTransferTabExplicitly({
            stillCurrent: () => true, browserCookies: cookie,
            send: serverBoundOriginalSession(),
        })).resolves.toEqual(original);
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(original);
        expect(await get(guestKey)).toBe(guestBytes);
        expect((await readLocal('guest'))?.guestKindeHandoff?.intentId).toBe(original.id);
    });

    it('renews an expired navigation hint only after a fresh server-bound proof', async () => {
        const source = await inspectKindeGuestTransferSource();
        const original = await reserveKindeGuestTransferIntent(source, 'register');
        localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', JSON.stringify({
            ...original, startedAt: Date.now() - 3 * 24 * 60 * 60 * 1000,
        }));
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        expect(inspectKindeGuestTransferReservation()).toMatchObject({ expired: true });
        const recovered = await recoverKindeGuestTransferTabExplicitly({
            stillCurrent: () => true, browserCookies: cookie,
            send: serverBoundOriginalSession(),
        });
        expect(recovered.id).toBe(original.id);
        expect(recovered.source).toEqual(original.source);
        expect(recovered.startedAt).toBeGreaterThan(original.startedAt);
        expect(inspectKindeGuestTransferReservation()).toMatchObject({
            kind: 'own-tab', expired: false,
        });
    });

    it('fails closed without a matching server session and does not adopt the other tab', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'register');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        const trusted = serverBoundOriginalSession();
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            const response = await trusted(route, init);
            if (route === '/api/auth/kinde/transfer/status') {
                return reply({ status: 'matched', uid: 'k_' + 'B'.repeat(43), fenceEpoch: 1 });
            }
            return response;
        });
        const guestBytes = await get(guestKey);
        await expect(recoverKindeGuestTransferTabExplicitly({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(inspectKindeGuestTransferReservation().kind).toBe('other-tab');
        expect(await get(guestKey)).toBe(guestBytes);
    });

    it('refuses a concurrent guest edit and leaves the original reservation in place', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'register');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        const originalGuest = await readLocal('guest');
        const trusted = serverBoundOriginalSession();
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            const response = await trusted(route, init);
            if (route === '/api/auth/kinde/transfer/status') {
                await updateArchiveRecord<LocalEnvelope>('guest', current => {
                    if (!current) throw new Error('No guest');
                    return { ...current, revision: current.revision + 1 };
                });
            }
            return response;
        });
        await expect(recoverKindeGuestTransferTabExplicitly({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(inspectKindeGuestTransferReservation().kind).toBe('other-tab');
        expect((await readLocal('guest'))?.revision).toBe(originalGuest!.revision + 1);
    });
});

describe('empty guest → Kinde: no-import candidate (genuine boundary fixtures)', () => {
    async function prepareNoBusinessGuest() {
        await emptyGuestBusinessFixture();
        return preparedGuestD1Batch({ skipBusinessImport: true, skipBatchStage: true });
    }

    it('authenticates empty guest + clean D1 and saves an independent marker, not a receipt', async () => {
        const f = await prepareNoBusinessGuest();
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        const result = await finalizeKindeGuestEmptyRegistrationCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(result).toBe('empty-guest-registration-verified');
        const ownerVault = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            expect(local.guestKindeEmptyRegistration).toMatchObject({
                uid: UID, intentId: f.escrow.handoff.intentId,
                sourceDigest: f.escrow.handoff.sourceDigest,
                guestCiphertextDigest: f.escrow.guestCiphertextDigest,
            });
            expect(local.guestKindeImport).toBeUndefined();
            expect(local.guestKindeD1Acknowledgement).toBeUndefined();
            expect(local.guestKindeCompletion).toBeUndefined();
            expect(local.pending).toEqual([]);
            expect(local.actorSeq).toBe(0);
        } finally { ownerVault.release(); }
        expect(await inspectKindeGuestEmptyRegistrationLocal({
            expected: principal, stillCurrent: () => true,
        })).toMatchObject({
            intentId: f.escrow.handoff.intentId,
        });
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        expect(f.controlRead).toHaveBeenCalledTimes(2);
        expect(f.commit).not.toHaveBeenCalled();
        expect(f.receipt).not.toHaveBeenCalled();
    });

    it('resumes an already sealed empty registration without another D1 control read', async () => {
        const f = await prepareNoBusinessGuest();
        const request = () => ({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(await finalizeKindeGuestEmptyRegistrationCandidate(request()))
            .toBe('empty-guest-registration-verified');
        const copy = await get('logbook:v2:' + OWNER);
        f.controlRead.mockClear();
        expect(await finalizeKindeGuestEmptyRegistrationCandidate(request()))
            .toBe('empty-guest-registration-verified');
        expect(await get('logbook:v2:' + OWNER)).toBe(copy);
        expect(f.controlRead).not.toHaveBeenCalled();
        expect(f.commit).not.toHaveBeenCalled();
    });

    it('does not retire the source escrow if the owner vault already holds a no-import registration marker', async () => {
        await emptyGuestBusinessFixture();
        const intent = await stageGuestMarker();
        const staged = await stageKindeGuestAccountEscrow(escrowRequest());
        const accountGrant = await createAndMigrateVault(OWNER);
        try {
            await initializeLocal(OWNER, UserDataSchema.parse({}) as UserData);
            await updateArchiveRecord<LocalEnvelope>(OWNER, record => {
                if (!record) throw new Error('Account vault missing');
                return { ...record,
                    guestKindeEmptyRegistration: emptyRegistrationForEscrow(staged) };
            });
        } finally { accountGrant.release(); }
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        await expect(retireKindeGuestAccountEscrowExplicitly({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow(/Registrazione guest già confermata/);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        expect((await readLocal('guest'))?.guestKindeHandoff?.intentId).toBe(intent.id);
    });

    it('fails closed on a previously used D1 replica even when no business is visible', async () => {
        const f = await prepareNoBusinessGuest();
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        f.controlRead.mockResolvedValue({
            ...f.control,
            replicas: { s00: { ...f.control.replicas.s00, lastSeq: 1 } },
        });
        await expect(finalizeKindeGuestEmptyRegistrationCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        const ownerVault = await unlockVaultForOwner(OWNER);
        try {
            expect((await readLocal(OWNER))?.guestKindeEmptyRegistration).toBeUndefined();
        } finally { ownerVault.release(); }
        expect(f.commit).not.toHaveBeenCalled();
    });

    it('rejects a dirty account journal instead of treating it as pristine', async () => {
        const f = await prepareNoBusinessGuest();
        const originalGuest = await get(guestKey);
        const ownerVault = await unlockVaultForOwner(OWNER);
        try {
            await updateArchiveRecord<LocalEnvelope>(OWNER, raw => {
                if (!raw) throw new Error('Missing account');
                return { ...raw, actorSeq: 1, clock: { s00: 1 }, revision: raw.revision + 1 };
            });
        } finally { ownerVault.release(); }
        await expect(finalizeKindeGuestEmptyRegistrationCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(await get(guestKey)).toBe(originalGuest);
        expect(f.controlRead).not.toHaveBeenCalled();
    });
});

describe('guest→Kinde escrow: local preparation, cutover and recovery (candidate only)', () => {
    it('rejects a login reservation before staging an owner escrow', async () => {
        await stageGuestMarker();
        const guestBefore = await get(guestKey);
        const key = 'logbook:v2:guest:kinde-transfer-intent';
        const raw = JSON.parse(localStorage.getItem(key)!);
        localStorage.setItem(key, JSON.stringify({ ...raw, mode: 'login' }));
        const send = mockedAccess(true, 2);
        await expect(stageKindeGuestAccountEscrow({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(guestBefore);
        expect(await get(ESCROW_KEY)).toBeUndefined();
    });

    it('saves guest business under the independent Kinde DEK without owner cutover', async () => {
        const intent = await stageGuestMarker();
        const guestCipher = await get(guestKey);
        const accountEscrow = await stageKindeGuestAccountEscrow(escrowRequest());
        const raw = await get(ESCROW_KEY);
        expect(accountEscrow).toMatchObject({
            format: 2, owner: OWNER, uid: UID,
            handoff: { intentId: intent.id, targetUid: UID, consentRevision: 1 },
            data: { profile: { height: '183' }, history: [{ id: 'guest-workout' }] },
        });
        expect(accountEscrow.data.legalConsent).toBeUndefined();
        expect(accountEscrow.guestCiphertextDigest).toMatch(/^[a-f0-9]{64}$/);
        expect(raw).toMatch(/^tlb-sealed:v1:/);
        expect(String(raw)).not.toContain('guest-workout');
        expect(String(raw)).not.toContain(UID);
        expect(await get(guestKey)).toBe(guestCipher);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
    });

    it('reopens the same sealed business after guest mode is retired, without opening guest vault', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const saved = await get(ESCROW_KEY);
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        await expect(readLocal('guest')).rejects.toThrow();
        const observation = await inspectKindeGuestAccountEscrow({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(observation).toMatchObject({
            kind: 'sealed-account-escrow', owner: OWNER, uid: UID,
            business: { profile: { height: '183' },
                history: [{ id: 'guest-workout' }] },
        });
        expect(await get(ESCROW_KEY)).toBe(saved);
        expect(await get(guestKey)).toMatch(/^tlb-sealed:v1:/);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
    });

    it('prepares an escrow through the actual guest marker/owner vault boundaries without cloud writes', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const handoffSend = mockedAccess(true);
        const accountSend = mockedAccess(true, 2);
        let calls = 0;
        const send = vi.fn<typeof fetch>().mockImplementation((url, init) => {
            calls++;
            return calls <= 4 ? handoffSend(url, init) : accountSend(url, init);
        });
        expect(await prepareKindeGuestAccountEscrowCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).toBe('account-escrow-preserved');
        expect(calls).toBe(11);
        const marker = (await readLocal('guest'))?.guestKindeHandoff;
        expect(marker).toMatchObject({
            intentId: intent.id, guestGeneration: source.witness.guestGeneration,
            targetUid: UID, consentRevision: 1,
        });
        const firstEscrow = await get(ESCROW_KEY);
        expect(firstEscrow).toMatch(/^tlb-sealed:v1:/);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(await prepareKindeGuestAccountEscrowCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedAccess(true, 2),
        })).toBe('account-escrow-preserved');
        expect(await get(ESCROW_KEY)).toBe(firstEscrow);
        expect((await readLocal('guest'))?.guestKindeHandoff).toEqual(marker);
    });

    it('checks guest and account ciphertext plus current Kinde consent before any owner switch', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        const accountBytes = await get(ESCROW_KEY);
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const result = await inspectKindeGuestOwnerSwitchPreflight({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedAccess(true, 4),
        });
        expect(result).toMatchObject({
            kind: 'guest-and-account-copies-intact',
            intentId: intent.id, targetUid: UID, sourceDigest: expect.any(String),
        });
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(accountBytes);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
    });

    it('blocks pre-switch verification when RAM diverged after the tab clean snapshot', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        const accountBytes = await get(ESCROW_KEY);
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        useAppStore.setState({
            userData: { ...useAppStore.getState().userData!,
                profile: { ...useAppStore.getState().userData!.profile, height: '199' } },
        });
        const send = mockedAccess(true, 4);
        await expect(inspectKindeGuestOwnerSwitchPreflight({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(accountBytes);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
    });

    it('refuses a validly encrypted but business-divergent account escrow before cutover', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const guestBytes = await get(guestKey);
        const grant = await createAndMigrateVault(OWNER);
        let rewritten!: string;
        try {
            const escrow = (await readGuestKindeAccountEscrow(OWNER))!;
            rewritten = sealLocalJson(requireUnlockedLocalKey(OWNER), OWNER, ESCROW_KEY, {
                ...escrow, data: { ...escrow.data,
                    profile: { ...escrow.data.profile, height: '199' } },
            });
            await set(ESCROW_KEY, rewritten);
        } finally { grant.release(); }
        const send = mockedAccess(true, 4);
        await expect(inspectKindeGuestOwnerSwitchPreflight({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(rewritten);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
    });

    it('discards a successful Kinde observation when RAM changed during its requests', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        const trusted = mockedAccess(true, 4);
        let requests = 0;
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            requests++;
            const response = await trusted(route, init);
            if (requests === 5) {
                useAppStore.setState({
                    userData: { ...useAppStore.getState().userData!,
                        profile: { ...useAppStore.getState().userData!.profile, height: '187' } },
                });
            }
            return response;
        });
        await expect(inspectKindeGuestOwnerSwitchPreflight({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(requests).toBeGreaterThanOrEqual(5);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it('switches only browser mode after authenticated escrow verification and keeps guest bytes for recovery', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const guestBytes = await get(guestKey);
        const accountBytes = await get(ESCROW_KEY);
        const send = mockedGuestModeHandoffAccess();

        const result = await selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        });

        expect(result).toEqual({
            kind: 'account-mode-selected-guest-preserved', reloadRequired: true, uid: UID, intentId: intent.id,
        });
        expect(send).toHaveBeenCalledTimes(14);
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(localStorage.getItem(GUEST_SESSION_KEY)).toBe(generation);
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).not.toBeNull();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(accountBytes);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
        expect(useAppStore.getState().userData).toBeNull();

        // Simulate process loss: after restart, guest DEK is not required
        // to authenticate and reopen the destination escrow using Kinde.
        lockAllVaults();
        invalidateSession();
        const recovered = await inspectKindeGuestAccountEscrow({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(recovered).toMatchObject({
            kind: 'sealed-account-escrow', source: 'intact',
            intentId: intent.id, uid: UID, business: { profile: { height: '183' } },
        });
        expect(await get(guestKey)).toBe(guestBytes);
    });

    it('reopens the exact original guest in read-only transfer state without Kinde after a mode switch', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const guestBytes = await get(guestKey);
        const accountBytes = await get(ESCROW_KEY);
        await selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedGuestModeHandoffAccess(),
        });
        lockAllVaults();
        invalidateSession();
        const offline = vi.fn(() => { throw new Error('Kinde unreachable'); });
        vi.stubGlobal('fetch', offline);

        expect(await reopenOriginalKindeGuestViewCandidate()).toEqual({
            kind: 'original-guest-mode-restored-reload-required',
            generation, intentId: intent.id,
        });
        expect(offline).not.toHaveBeenCalled();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(localStorage.getItem(GUEST_SESSION_KEY)).toBe(generation);
        expect(isActiveGuestSession()).toBe(true);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(accountBytes);
        const grant = await createAndMigrateVault('guest');
        try {
            expect((await readLocal('guest'))?.guestKindeHandoff?.intentId).toBe(intent.id);
            await expect(updateArchiveRecord<LocalEnvelope>('guest', current =>
                current ? { ...current, data: { ...current.data,
                    profile: { ...current.data.profile, height: '188' } } } : current,
            )).rejects.toBeInstanceOf(GuestKindeTransferFrozenError);
        } finally { grant.release(); }
    });

    it('preserves RAM and the account mode when data appears during offline guest authentication', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        await selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedGuestModeHandoffAccess(),
        });
        lockAllVaults();
        invalidateSession();
        const guestBytes = await get(guestKey);
        const accountBytes = await get(ESCROW_KEY);
        const data = UserDataSchema.parse({ profile: { height: '196' } }) as UserData;
        const digest = guestHandoff.computeKindeGuestHandoffSourceDigest;
        const proof = vi.spyOn(guestHandoff, 'computeKindeGuestHandoffSourceDigest')
            .mockImplementation(async (...args) => {
                const result = await digest(...args);
                useAppStore.setState({ userData: data, dataOwner: OWNER });
                return result;
            });

        await expect(reopenOriginalKindeGuestViewCandidate()).rejects.toThrow();
        expect(proof).toHaveBeenCalled();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(localStorage.getItem(GUEST_SESSION_KEY)).toBe(generation);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(accountBytes);
        expect(useAppStore.getState().userData).toEqual(data);
        expect(useAppStore.getState().dataOwner).toBe(OWNER);
    });

    it('rolls back the guest mode if session capture fails immediately after the pivot', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        await selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedGuestModeHandoffAccess(),
        });
        lockAllVaults();
        invalidateSession();
        const guestBytes = await get(guestKey);
        const accountBytes = await get(ESCROW_KEY);
        const reservation = localStorage.getItem('logbook:v2:guest:kinde-transfer-intent');
        const read = browserStorage.readBrowserValueStrict;
        let injected = false;
        vi.spyOn(browserStorage, 'readBrowserValueStrict').mockImplementation(key => {
            const value = read(key);
            if (key === 'logbook_is_guest' && value === 'true' && !injected) {
                injected = true;
                throw new browserStorage.BrowserStorageError(
                    'read', key, new Error('Synthetic session capture failure'),
                );
            }
            return value;
        });

        await expect(reopenOriginalKindeGuestViewCandidate()).rejects.toBeInstanceOf(
            browserStorage.BrowserStorageError,
        );
        expect(injected).toBe(true);
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(localStorage.getItem(GUEST_SESSION_KEY)).toBe(generation);
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBe(reservation);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(accountBytes);
        expect(useAppStore.getState().userData).toBeNull();
        expect(isActiveGuestSession()).toBe(false);
    });

    it('does not reopen an editable guest when the source reservation was lost', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        await selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedGuestModeHandoffAccess(),
        });
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        localStorage.removeItem('logbook:v2:guest:kinde-transfer-intent');
        await expect(reopenOriginalKindeGuestViewCandidate()).rejects.toThrow();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it('refuses offline guest recovery for a foreign or replaced transfer reservation', async () => {
        const originalIntent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        await selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedGuestModeHandoffAccess(),
        });
        const guestBytes = await get(guestKey);
        const accountBytes = await get(ESCROW_KEY);
        localStorage.setItem('logbook:v2:guest:kinde-transfer-intent',
            JSON.stringify({ ...originalIntent, id: 'f'.repeat(32) }));
        await expect(reopenOriginalKindeGuestViewCandidate()).rejects.toThrow();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(accountBytes);
    });

    it('preserves account-mode recovery when original guest ciphertext is corrupted', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        await selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedGuestModeHandoffAccess(),
        });
        const escrowBytes = await get(ESCROW_KEY);
        const broken = 'tlb-sealed:v1:invalid-guest';
        await set(guestKey, broken);
        await expect(reopenOriginalKindeGuestViewCandidate()).rejects.toThrow();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(await get(guestKey)).toBe(broken);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it('rejects a guest owner switch over any existing account envelope without deleting either copy', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        await set('logbook:v2:' + OWNER, 'tlb-sealed:v1:occupied');
        const send = mockedGuestModeHandoffAccess();
        await expect(selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(await get('logbook:v2:' + OWNER)).toBe('tlb-sealed:v1:occupied');
        expect(useAppStore.getState().userData?.profile?.height).toBe('183');
    });

    it('rejects an old-tab ciphertext write between Kinde checks and the guest-mode pivot', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const original = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        const trusted = mockedGuestModeHandoffAccess();
        let requests = 0;
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            requests++;
            const response = await trusted(route, init);
            if (requests === 11) {
                const guest = (await readLocal('guest'))!;
                await set(guestKey, sealLocalJson(requireUnlockedLocalKey('guest'),
                    'guest', guestKey, { ...guest, revision: guest.revision + 1,
                        data: { ...guest.data,
                            profile: { ...guest.data.profile, height: '195' } } }));
            }
            return response;
        });
        await expect(selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(requests).toBeGreaterThanOrEqual(11);
        expect(await get(guestKey)).not.toBe(original);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(useAppStore.getState().userData?.profile?.height).toBe('183');
    });

    it.each(['ram', 'reservation'] as const)('rejects a late %s change during final ciphertext verification without switching or discarding data', async (change) => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        const send = mockedGuestModeHandoffAccess();
        const verify = guestSource.assertGuestKindeSourceCiphertextUnchanged;
        let injected = false;
        vi.spyOn(guestSource, 'assertGuestKindeSourceCiphertextUnchanged')
            .mockImplementation(async (...args) => {
                await verify(...args);
                // The final proof runs after all 14 real-contract mocked
                // access/witness calls. Preserve the actual ciphertext check.
                if (send.mock.calls.length !== 14) return;
                injected = true;
                if (change === 'ram') {
                    const state = useAppStore.getState();
                    useAppStore.setState({
                        userData: { ...state.userData!,
                            profile: { ...state.userData!.profile, height: '197' } },
                    });
                } else {
                    localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', 'tampered-reservation');
                }
            });
        await expect(selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(injected).toBe(true);
        expect(send).toHaveBeenCalledTimes(14);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(localStorage.getItem(GUEST_SESSION_KEY)).toBe(generation);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
        expect(useAppStore.getState().userData?.profile?.height)
            .toBe(change === 'ram' ? '197' : '183');
        if (change === 'reservation') {
            expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBe('tampered-reservation');
        }
    });

    it('does not interpret an absent clean-tab witness as authorization to transfer', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        vi.spyOn(tabSnapshot, 'readTabSnapshotState').mockReturnValue(undefined);
        const send = mockedAccess(true, 4);
        await expect(inspectKindeGuestOwnerSwitchPreflight({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
    });

    it('rejects a guest owner switch preflight while a tab has unsaved sync state', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        useAppStore.setState({ syncing: true });
        const send = mockedAccess(true, 4);
        await expect(inspectKindeGuestOwnerSwitchPreflight({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
    });

    it('rejects a changed guest reservation during Kinde attestation without removing copies', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const trusted = mockedAccess(true, 4);
        let requests = 0;
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            requests++;
            const response = await trusted(route, init);
            if (requests === 5) {
                localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', 'tampered-reservation');
            }
            return response;
        });
        await expect(inspectKindeGuestOwnerSwitchPreflight({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(requests).toBeGreaterThan(0);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
    });

    it('detects an orphaned encrypted guest marker even after its plain reservation is lost', async () => {
        await stageGuestMarker();
        const originalGuest = await get(guestKey);
        localStorage.removeItem('logbook:v2:guest:kinde-transfer-intent');
        await expect(assertNoOrphanedGuestKindeHandoff()).rejects.toThrow('Trasferimento ospite in corso');
        expect(await get(guestKey)).toBe(originalGuest);
        expect((await readLocal('guest'))?.guestKindeHandoff?.sourceDigest).toMatch(/^[a-f0-9]{64}$/);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
    });

    it('does not replace an orphaned guest generation after an interrupted mode switch', async () => {
        await stageGuestMarker();
        const originalGuest = await get(guestKey);
        localStorage.removeItem('logbook:v2:guest:kinde-transfer-intent');
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        await expect(assertNoOrphanedGuestKindeHandoff()).rejects.toThrow('Trasferimento ospite in corso');
        expect(await get(guestKey)).toBe(originalGuest);
        expect(localStorage.getItem(GUEST_SESSION_KEY)).toBe(generation);
    });

    it('keeps the first ciphertext and receipt during an identical retry after a lost response', async () => {
        await stageGuestMarker();
        const first = await stageKindeGuestAccountEscrow(escrowRequest());
        const original = await get(ESCROW_KEY);
        const retried = await stageKindeGuestAccountEscrow(escrowRequest());
        expect(retried).toEqual(first);
        expect(await get(ESCROW_KEY)).toBe(original);
    });

    it('refuses another valid attempt without replacing the first escrow ciphertext', async () => {
        await stageGuestMarker();
        const originalRecord = await stageKindeGuestAccountEscrow(escrowRequest());
        const original = await get(ESCROW_KEY);
        const unlock = await createAndMigrateVault(OWNER);
        try {
            await expect(stageGuestKindeAccountEscrow(OWNER, {
                ...originalRecord,
                handoff: { ...originalRecord.handoff, intentId: 'f'.repeat(32) },
            }, () => true)).rejects.toThrow(/già esistente/);
        } finally { unlock.release(); }
        expect(await get(ESCROW_KEY)).toBe(original);
    });

    it('fails closed on a malformed owner ciphertext and never overwrites it', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const corrupt = 'tlb-sealed:v1:invalid';
        await set(ESCROW_KEY, corrupt);
        await expect(stageKindeGuestAccountEscrow(escrowRequest())).rejects.toThrow();
        expect(await get(ESCROW_KEY)).toBe(corrupt);
    });

});

describe('guest→Kinde escrow: cancellation and source preservation (candidate only)', () => {
    it('freezes guest edits while handoff exists and rejects a withdrawn guest consent', async () => {
        await stageGuestMarker();
        const retained = await get(guestKey);
        await expect(updateArchiveRecord<LocalEnvelope>('guest', record => {
            if (!record) throw new Error('Missing guest');
            return { ...record, data: { ...record.data,
                profile: { ...record.data.profile, height: '190' } } };
        })).rejects.toBeInstanceOf(GuestKindeTransferFrozenError);
        expect(await get(guestKey)).toBe(retained);
        expect(await get(ESCROW_KEY)).toBeUndefined();
        // Independent local consent withdrawal remains possible while sealed.
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        await expect(stageKindeGuestAccountEscrow(escrowRequest())).rejects.toThrow();
        expect(await get(guestKey)).toBe(retained);
        expect(await get(ESCROW_KEY)).toBeUndefined();
    });

    it('does not retire the guest marker while account ciphertext is present', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const original = await get(ESCROW_KEY);
        const guestBefore = await get(guestKey);
        await expect(retireStagedKindeGuestHandoffExplicitly(intent.id))
            .rejects.toThrow(/Escrow cifrato Kinde ancora presente/);
        expect(await get(ESCROW_KEY)).toBe(original);
        expect(await get(guestKey)).toBe(guestBefore);
    });

    it('explicitly cancels account ciphertext first, then guest marker, preserving business', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        await expect(retireKindeGuestAccountEscrowExplicitly({
            intentId: 'f'.repeat(32), stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(await get(ESCROW_KEY)).toBeDefined();
        await retireKindeGuestAccountEscrowExplicitly({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(await get(ESCROW_KEY)).toBeUndefined();
        await retireStagedKindeGuestHandoffExplicitly(intent.id);
        const local = await readLocal('guest');
        expect(local?.data).toEqual(seed());
        expect(local?.guestKindeHandoff).toBeUndefined();
        expect(local?.pending).toEqual([]);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
    });

    it('cancels a staged guest handoff before account consent when no escrow exists', async () => {
        const intent = await stageGuestMarker();
        const original = await get(guestKey);
        const offline = vi.fn<typeof fetch>().mockRejectedValue(new Error('Kinde unavailable'));
        const inaccessibleCookies = vi.fn(() => { throw new Error('No account cookie'); });
        await cancelKindeGuestTransferSafely({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: inaccessibleCookies, send: offline,
        });
        expect(offline).not.toHaveBeenCalled();
        expect(inaccessibleCookies).not.toHaveBeenCalled();
        expect((await readLocal('guest'))?.data).toEqual(seed());
        expect((await readLocal('guest'))?.guestKindeHandoff).toBeUndefined();
        expect(await get(guestKey)).not.toBe(original);
        expect(await get(ESCROW_KEY)).toBeUndefined();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
    });

    it('never bypasses account consent when an escrow ciphertext already exists', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        const inaccessible = vi.fn<typeof fetch>().mockRejectedValue(new Error('Kinde unavailable'));
        await expect(cancelKindeGuestTransferSafely({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: cookie, send: inaccessible,
        })).rejects.toThrow();
        expect(inaccessible).toHaveBeenCalled();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).not.toBeNull();
    });

    it('cancels the prepared transfer in escrow-marker-intent order, preserving guest', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        await cancelKindeGuestTransferSafely({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(await get(ESCROW_KEY)).toBeUndefined();
        expect((await readLocal('guest'))?.guestKindeHandoff).toBeUndefined();
        expect((await readLocal('guest'))?.data).toEqual(seed());
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
    });

    it('resumes cancellation after an interrupted escrow-only retirement', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        await retireKindeGuestAccountEscrowExplicitly({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect((await readLocal('guest'))?.guestKindeHandoff).toBeDefined();
        await cancelKindeGuestTransferSafely({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect((await readLocal('guest'))?.guestKindeHandoff).toBeUndefined();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
        expect((await readLocal('guest'))?.data).toEqual(seed());
    });

    it('blocks escrow cancellation after the first local account import witness', async () => {
        const intent = await stageGuestMarker();
        const staged = await stageKindeGuestAccountEscrow(escrowRequest());
        const accountGrant = await createAndMigrateVault(OWNER);
        try {
            await initializeLocal(OWNER, UserDataSchema.parse({}) as UserData);
            await updateArchiveRecord<LocalEnvelope>(OWNER, record => {
                if (!record) throw new Error('Account vault missing');
                return { ...record, guestKindeImport: importRecordForEscrow(staged) };
            });
        } finally { accountGrant.release(); }
        const original = await get(ESCROW_KEY);
        await expect(retireKindeGuestAccountEscrowExplicitly({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow(/già importati localmente/);
        expect(await get(ESCROW_KEY)).toBe(original);
        expect((await readLocal('guest'))?.guestKindeHandoff?.intentId).toBe(intent.id);
    });

});

describe('guest→Kinde escrow: local owner journal import (candidate only)', () => {
    it('saves guest business+journal on the signed account after mode switch and retries without duplicate dots', async () => {
        await stageGuestMarker();
        const escrow = await stageKindeGuestAccountEscrow(escrowRequest());
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        const legalConsent = {
            hasAcceptedTerms: true, hasAcceptedHealthData: true,
            acceptedAt: signedConsent.acceptedAt,
            privacyVersion: LEGAL_VERSIONS.privacy,
            termsVersion: LEGAL_VERSIONS.terms,
        };
        const empty = UserDataSchema.parse({ legalConsent }) as UserData;
        const grant = await createAndMigrateVault(OWNER);
        try {
            await initializeLocal(OWNER, empty);
            await updateArchiveRecord<LocalEnvelope>(OWNER, record => {
                if (!record) throw new Error('Account vault missing');
                return { ...record, actorId: 's00', actorSeq: 0, clock: {},
                    consentRevision: 1,
                    replica: { slot: 's00', replicaId: 'account-replica-test',
                        generation: 1, leaseUntilMs: Date.now() + 60_000,
                        checkpointAtMs: Date.now() },
                };
            });
            const checkpoint = vi.spyOn(checkpointBridge, 'inspectKindeCandidateCloudCheckpoint')
                .mockResolvedValue({
                    kind: 'checkpoint-observed', principal, legalConsent,
                    checkpoint: {
                        revision: 0, fenceEpoch: 1, consentRevision: 1,
                        documents: new Map(),
                    },
                });
            const first = await stageKindeGuestAccountBusinessImport({
                expected: principal, stillCurrent: () => true,
                browserCookies: cookie, send: mockedAccess(false, 2),
            });
            expect(first).toBe('staged-locally');
            expect(checkpoint).toHaveBeenCalledWith(expect.objectContaining({
                keyPurpose: 'recovery-inspect', expected: principal,
            }));
            // The import owns and releases its vault capability. A later
            // observer must explicitly unlock; a stale grant is not reusable.
            await unlockVaultForOwner(OWNER);
            const local = await readLocal(OWNER);
            expect(local?.data.profile?.height).toBe('183');
            expect(local?.data.history?.[0]?.id).toBe('guest-workout');
            expect(local?.data.legalConsent).toEqual(legalConsent);
            expect(local?.guestKindeImport?.sourceDigest).toBe(escrow.handoff.sourceDigest);
            expect(local?.pending.length).toBeGreaterThan(0);
            const ciphertext = await get('logbook:v2:' + OWNER);
            const retry = await stageKindeGuestAccountBusinessImport({
                expected: principal, stillCurrent: () => true,
                browserCookies: cookie, send: mockedAccess(false, 2),
            });
            expect(retry).toBe('already-staged');
            expect(await get('logbook:v2:' + OWNER)).toBe(ciphertext);
            expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
        } finally { grant.release(); }
    });

    it('blocks the initial account journal if guest consent is withdrawn at the actual IndexedDB commit', async () => {
        const f = await preparedGuestD1Batch({ skipBusinessImport: true });
        const escrowBytes = await get(ESCROW_KEY);
        const update = archiveRepository.updateArchiveRecord;
        let injected = false;
        vi.spyOn(archiveRepository, 'updateArchiveRecord').mockImplementation(
            (owner, transform, options) => update(owner, raw => {
                if (owner === OWNER) {
                    injected = true;
                    localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
                }
                return transform(raw);
            }, options),
        );
        await expect(stageKindeGuestAccountBusinessImport({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(injected).toBe(true);
        expect(await get('logbook:v2:' + OWNER)).toBe(f.ciphertext);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(f.commit).not.toHaveBeenCalled();
    });

    it('rejects a previously staged journal when guest consent changes during final trusted access', async () => {
        const f = await preparedGuestD1Batch({ skipBatchStage: true });
        const escrowBytes = await get(ESCROW_KEY);
        const trusted = mockedAccess(false, 2);
        const send: typeof fetch = async (route, init) => {
            const response = await trusted(route, init);
            if (trusted.mock.calls.length === 6) {
                localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
            }
            return response;
        };
        await expect(stageKindeGuestAccountBusinessImport({
            expected: principal, stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow(/Consenso salute ospite revocato/);
        expect(trusted).toHaveBeenCalledTimes(6);
        expect(await get('logbook:v2:' + OWNER)).toBe(f.ciphertext);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(f.commit).not.toHaveBeenCalled();
    });

    it('rejects escrow removed while reading D1, without importing a stale copy', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        const legalConsent = {
            hasAcceptedTerms: true, hasAcceptedHealthData: true,
            acceptedAt: signedConsent.acceptedAt,
            privacyVersion: LEGAL_VERSIONS.privacy,
            termsVersion: LEGAL_VERSIONS.terms,
        };
        const grant = await createAndMigrateVault(OWNER);
        try {
            await initializeLocal(OWNER, UserDataSchema.parse({ legalConsent }) as UserData);
            const leaseUntilMs = Date.now() + 60_000;
            const checkpointAtMs = Date.now();
            await updateArchiveRecord<LocalEnvelope>(OWNER, current => {
                if (!current) throw new Error('Missing account');
                return { ...current, actorId: 's00', actorSeq: 0, clock: {},
                    consentRevision: 1,
                    replica: { slot: 's00', replicaId: 'account-replica-test',
                        generation: 1, leaseUntilMs, checkpointAtMs } };
            });
            vi.spyOn(checkpointBridge, 'inspectKindeCandidateCloudCheckpoint')
                .mockImplementation(async () => {
                    // Simulate escrow retirement during the awaited D1 read.
                    await del(ESCROW_KEY);
                    return {
                        kind: 'checkpoint-observed', principal, legalConsent,
                        checkpoint: { revision: 3, fenceEpoch: 1,
                            consentRevision: 1, documents: new Map() },
                    };
                });
            const original = await get('logbook:v2:' + OWNER);
            await expect(stageKindeGuestAccountBusinessImport({
                expected: principal, stillCurrent: () => true,
                browserCookies: cookie, send: mockedAccess(false, 2),
            })).rejects.toThrow(/Escrow Kinde ritirato/);
            expect(await get('logbook:v2:' + OWNER)).toBe(original);
            expect(await get(guestKey)).toBe(guestBytes);
            expect(await get(ESCROW_KEY)).toBeUndefined();
        } finally { grant.release(); }
    });

    it('detects an authenticated guest edit after escrow when the account reopens', async () => {
        await stageGuestMarker();
        const escrow = await stageKindeGuestAccountEscrow(escrowRequest());
        const accountCopy = await get(ESCROW_KEY);
        const guestCopy = await get(guestKey);
        // Simulate an authenticated but unauthorized ciphertext mutation
        // below the production writer fence, to exercise recovery rejection.
        const guest = (await readLocal('guest'))!;
        await set(guestKey, sealLocalJson(requireUnlockedLocalKey('guest'),
            'guest', guestKey, { ...guest, revision: guest.revision + 1,
                data: { ...guest.data, profile: { ...guest.data.profile, height: '196' } } }));
        expect(await get(guestKey)).not.toBe(guestCopy);
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        const observation = await inspectKindeGuestAccountEscrow({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(observation).toMatchObject({
            kind: 'sealed-account-escrow', source: 'changed-requires-new-choice',
        });
        await expect(stageKindeGuestAccountBusinessImport({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow(/Sorgente guest cambiata/);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
        expect(await get(ESCROW_KEY)).toBe(accountCopy);
        expect((await get(guestKey))).toMatch(/^tlb-sealed:v1:/);
        expect(escrow.guestCiphertextDigest).toMatch(/^[a-f0-9]{64}$/);
    });

    it('refuses an authenticated empty-looking D1 root with causal history', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        const legalConsent = {
            hasAcceptedTerms: true, hasAcceptedHealthData: true,
            acceptedAt: signedConsent.acceptedAt,
            privacyVersion: LEGAL_VERSIONS.privacy,
            termsVersion: LEGAL_VERSIONS.terms,
        };
        const empty = UserDataSchema.parse({ legalConsent }) as UserData;
        const grant = await createAndMigrateVault(OWNER);
        try {
            await initializeLocal(OWNER, empty);
            await updateArchiveRecord<LocalEnvelope>(OWNER, record => {
                if (!record) throw new Error('Account missing');
                return { ...record, actorId: 's00', actorSeq: 0, clock: {},
                    consentRevision: 1,
                    replica: { slot: 's00', replicaId: 'account-replica-test',
                        generation: 1, leaseUntilMs: Date.now() + 60_000,
                        checkpointAtMs: Date.now() },
                };
            });
            vi.spyOn(checkpointBridge, 'inspectKindeCandidateCloudCheckpoint')
                .mockResolvedValue({
                    kind: 'checkpoint-observed', principal, legalConsent,
                    checkpoint: {
                        revision: 3, fenceEpoch: 1, consentRevision: 1,
                        // The data is empty but a real account root exists;
                        // its stamped causal history must not be overwritten.
                        documents: new Map([['', {
                            business: { profile: {} },
                            dataSchemaVersion: CURRENT_DATA_SCHEMA,
                            sync: { protocolVersion: 3, clock: { s01: 1 }, fields: {},
                                writer: { slot: 's01', replicaId: 'earlier-replica',
                                    generation: 1, seq: 1, consentRevision: 1 } },
                        }]]),
                    },
                } as Awaited<ReturnType<typeof checkpointBridge.inspectKindeCandidateCloudCheckpoint>>);
            const bytes = await get('logbook:v2:' + OWNER);
            await expect(stageKindeGuestAccountBusinessImport({
                expected: principal, stillCurrent: () => true,
                browserCookies: cookie, send: mockedAccess(false, 2),
            })).rejects.toThrow(/storia causale/);
            expect(await get('logbook:v2:' + OWNER)).toBe(bytes);
            expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
        } finally { grant.release(); }
    });

});

describe('guest→Kinde escrow: D1 preflight and batch staging (candidate only)', () => {
    it('preflights the first guest D1 batch with stable owner-scoped control, no writes or ACK', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        const legalConsent = {
            hasAcceptedTerms: true, hasAcceptedHealthData: true,
            acceptedAt: signedConsent.acceptedAt,
            privacyVersion: LEGAL_VERSIONS.privacy,
            termsVersion: LEGAL_VERSIONS.terms,
        };
        const empty = UserDataSchema.parse({ legalConsent }) as UserData;
        const grant = await createAndMigrateVault(OWNER);
        try {
            await initializeLocal(OWNER, empty);
            const leaseUntilMs = Date.now() + 60_000;
            const checkpointAtMs = Date.now();
            await updateArchiveRecord<LocalEnvelope>(OWNER, record => {
                if (!record) throw new Error('Account vault missing');
                return { ...record, actorId: 's00', actorSeq: 0, clock: {},
                    consentRevision: 1,
                    replica: { slot: 's00', replicaId: 'account-replica-test',
                        generation: 1, leaseUntilMs, checkpointAtMs },
                };
            });
            vi.spyOn(checkpointBridge, 'inspectKindeCandidateCloudCheckpoint')
                .mockResolvedValue({
                    kind: 'checkpoint-observed', principal, legalConsent,
                    checkpoint: {
                        revision: 3, fenceEpoch: 1, consentRevision: 1,
                        documents: new Map(),
                    },
                });
            const control = {
                uid: UID, revision: 3, fenceEpoch: 1, consentRevision: 1,
                replicas: { s00: { status: 'active', replicaId: 'account-replica-test',
                    generation: 1, leaseUntilMs, checkpointAtMs,
                    lastSeq: 0, checkpointClock: {} } },
            };
            const controlRead = vi.fn().mockResolvedValue(control);
            const transport = transportModule.createCloudflareReplicaTransport(
                mockedAccess(false, 2),
            );
            vi.spyOn(transportModule, 'createCloudflareReplicaTransport')
                .mockReturnValue({ ...transport, control: controlRead });
            const imported = await stageKindeGuestAccountBusinessImport({
                expected: principal, stillCurrent: () => true,
                browserCookies: cookie, send: mockedAccess(false, 2),
            });
            expect(imported).toBe('staged-locally');
            const original = await get('logbook:v2:' + OWNER);
            const result = await inspectKindeGuestImportD1Preflight({
                expected: principal, stillCurrent: () => true,
                browserCookies: cookie, send: mockedAccess(false, 2),
            });
            expect(result).toEqual({ kind: 'ready-to-prepare',
                checkpointRevision: 3, pendingCount: expect.any(Number) });
            expect(controlRead).toHaveBeenCalledTimes(2);
            expect(await get('logbook:v2:' + OWNER)).toBe(original);
            expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
        } finally { grant.release(); }
    });

    it('does not turn a changed D1 control into a transfer grant', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        const legalConsent = {
            hasAcceptedTerms: true, hasAcceptedHealthData: true,
            acceptedAt: signedConsent.acceptedAt,
            privacyVersion: LEGAL_VERSIONS.privacy,
            termsVersion: LEGAL_VERSIONS.terms,
        };
        const grant = await createAndMigrateVault(OWNER);
        try {
            await initializeLocal(OWNER, UserDataSchema.parse({ legalConsent }) as UserData);
            const leaseUntilMs = Date.now() + 60_000;
            const checkpointAtMs = Date.now();
            await updateArchiveRecord<LocalEnvelope>(OWNER, record => {
                if (!record) throw new Error('Account vault missing');
                return { ...record, actorId: 's00', actorSeq: 0, clock: {},
                    consentRevision: 1,
                    replica: { slot: 's00', replicaId: 'account-replica-test',
                        generation: 1, leaseUntilMs, checkpointAtMs },
                };
            });
            vi.spyOn(checkpointBridge, 'inspectKindeCandidateCloudCheckpoint')
                .mockResolvedValue({
                    kind: 'checkpoint-observed', principal, legalConsent,
                    checkpoint: { revision: 3, fenceEpoch: 1, consentRevision: 1,
                        documents: new Map() },
                });
            const base = { uid: UID, revision: 3, fenceEpoch: 1,
                consentRevision: 1, replicas: {
                    s00: { status: 'active', replicaId: 'account-replica-test',
                        generation: 1, leaseUntilMs, checkpointAtMs,
                        lastSeq: 0, checkpointClock: {} },
                } };
            const controlRead = vi.fn()
                .mockResolvedValueOnce(base)
                .mockResolvedValueOnce({ ...base, revision: 4 });
            const transport = transportModule.createCloudflareReplicaTransport(
                mockedAccess(false, 2),
            );
            vi.spyOn(transportModule, 'createCloudflareReplicaTransport')
                .mockReturnValue({ ...transport, control: controlRead });
            await stageKindeGuestAccountBusinessImport({
                expected: principal, stillCurrent: () => true,
                browserCookies: cookie, send: mockedAccess(false, 2),
            });
            const ciphertext = await get('logbook:v2:' + OWNER);
            expect(await inspectKindeGuestImportD1Preflight({
                expected: principal, stillCurrent: () => true,
                browserCookies: cookie, send: mockedAccess(false, 2),
            })).toEqual({ kind: 'reconciliation-required' });
            expect(await get('logbook:v2:' + OWNER)).toBe(ciphertext);
            expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
        } finally { grant.release(); }
    });

    it('blocks first batch staging when guest consent is withdrawn during final trusted access', async () => {
        const f = await preparedGuestD1Batch({ skipBatchStage: true });
        const accountBytes = await get('logbook:v2:' + OWNER);
        const trusted = mockedAccess(false, 5);
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            const response = await trusted(route, init);
            if (trusted.mock.calls.length === 15) {
                localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
            }
            return response;
        });
        await expect(stageKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow(/Consenso salute ospite revocato/);
        expect(send).toHaveBeenCalledTimes(15);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(f.commit).not.toHaveBeenCalled();
    });

    it('seals one owner-scoped D1 import batch after full preflight without HTTP commit or guest purge', async () => {
        await stageGuestMarker();
        const escrow = await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        const legalConsent = {
            hasAcceptedTerms: true, hasAcceptedHealthData: true,
            acceptedAt: signedConsent.acceptedAt,
            privacyVersion: LEGAL_VERSIONS.privacy,
            termsVersion: LEGAL_VERSIONS.terms,
        };
        const empty = UserDataSchema.parse({ legalConsent }) as UserData;
        const grant = await createAndMigrateVault(OWNER);
        try {
            await initializeLocal(OWNER, empty);
            const leaseUntilMs = Date.now() + 60_000;
            const checkpointAtMs = Date.now();
            await updateArchiveRecord<LocalEnvelope>(OWNER, record => {
                if (!record) throw new Error('Account vault missing');
                return { ...record, actorId: 's00', actorSeq: 0, clock: {},
                    consentRevision: 1,
                    replica: { slot: 's00', replicaId: 'account-replica-test',
                        generation: 1, leaseUntilMs, checkpointAtMs },
                };
            });
            vi.spyOn(checkpointBridge, 'inspectKindeCandidateCloudCheckpoint')
                .mockResolvedValue({
                    kind: 'checkpoint-observed', principal, legalConsent,
                    checkpoint: { revision: 3, fenceEpoch: 1, consentRevision: 1,
                        documents: new Map() },
                });
            const control = {
                uid: UID, revision: 3, fenceEpoch: 1, consentRevision: 1,
                replicas: { s00: { status: 'active', replicaId: 'account-replica-test',
                    generation: 1, leaseUntilMs, checkpointAtMs,
                    lastSeq: 0, checkpointClock: {} } },
            };
            const controlRead = vi.fn().mockResolvedValue(control);
            const remoteRead = vi.fn().mockImplementation(async (paths: string[]) => ({
                revision: 3, fenceEpoch: 1, consentRevision: 1,
                documents: paths.map(path => ({ path, revision: null, document: null })),
            }));
            const transport = transportModule.createCloudflareReplicaTransport(
                mockedAccess(false, 2),
            );
            const commitRemote = vi.fn();
            const receiptRemote = vi.fn();
            vi.spyOn(transportModule, 'createCloudflareReplicaTransport')
                .mockReturnValue({ ...transport, control: controlRead, read: remoteRead,
                    commit: commitRemote, receipt: receiptRemote });
            const accountKey = vi.spyOn(cloudKeyModule, 'acquireCloudflareAccountKeyCandidate')
                .mockImplementation(async () => new Uint8Array(32).fill(37));
            const imported = await stageKindeGuestAccountBusinessImport({
                expected: principal, stillCurrent: () => true,
                browserCookies: cookie, send: mockedAccess(false, 2),
            });
            expect(imported).toBe('staged-locally');
            await unlockVaultForOwner(OWNER);
            const local = await readLocal(OWNER);
            expect(local?.pending.length).toBeGreaterThan(0);
            const send = mockedAccess(false, 5);
            const first = await stageKindeGuestImportD1Batch({
                expected: principal, stillCurrent: () => true,
                browserCookies: cookie, send,
            });
            expect(first).toMatchObject({ kind: 'staged',
                pendingCount: local!.pending.length, batchId: expect.any(String) });
            await unlockVaultForOwner(OWNER);
            const saved = await readLocal(OWNER);
            expect(saved?.cloudflareDelivery?.batch.batchId).toBe(
                first.kind === 'staged' ? first.batchId : '',
            );
            expect(saved?.cloudflareDelivery?.operations).toEqual(local?.pending);
            expect(accountKey).toHaveBeenCalledWith(expect.objectContaining({
                purpose: 'recovery-inspect',
            }));
            expect(commitRemote).not.toHaveBeenCalled();
            expect(receiptRemote).not.toHaveBeenCalled();
            expect(await get(guestKey)).toBe(guestBytes);
            expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
            expect(escrow.guestCiphertextDigest).toMatch(/^[a-f0-9]{64}$/);
            const original = await get('logbook:v2:' + OWNER);
            const retry = await stageKindeGuestImportD1Batch({
                expected: principal, stillCurrent: () => true,
                browserCookies: cookie, send: mockedAccess(false, 1),
            });
            expect(retry).toEqual({ kind: 'receipt-recovery-required' });
            expect(await get('logbook:v2:' + OWNER)).toBe(original);
            expect(commitRemote).not.toHaveBeenCalled();
        } finally { grant.release(); }
    });

    it('does not import escrow while the browser is still in guest mode', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const original = await get(ESCROW_KEY);
        await expect(stageKindeGuestAccountBusinessImport({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(await get(ESCROW_KEY)).toBe(original);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
    });

    it('rejects a guest legal-consent field even when Zod would drop its invalid value', async () => {
        await stageGuestMarker();
        const escrow = await stageKindeGuestAccountEscrow(escrowRequest());
        const ciphertext = await get(ESCROW_KEY);
        expect(() => parseGuestKindeAccountEscrowRecord({
            ...escrow, data: { ...escrow.data, legalConsent: 'invalid' },
        }, OWNER)).toThrow(/Escrow Kinde locale non valido/);
        expect(await get(ESCROW_KEY)).toBe(ciphertext);
    });

    it('does not retain an orphan escrow after an authorized local owner purge', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        expect(await get(ESCROW_KEY)).toBeDefined();
        await purgeOwnerLocalData(OWNER);
        expect(await get(ESCROW_KEY)).toBeUndefined();
        expect(await get(guestKey)).toMatch(/^tlb-sealed:v1:/);
    });

    it('also blocks fresh-vault provisioning under a completed purge fence if escrow bytes survived', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        await purgeOwnerLocalData(OWNER);
        expect(await get(ESCROW_KEY)).toBeUndefined();
        // Simulate an orphan IDB record left by an interrupted/older purge.
        const orphan = 'tlb-sealed:v1:orphan-ciphertext';
        await set(ESCROW_KEY, orphan);
        await expect(createAndMigrateVault(OWNER)).rejects.toThrow();
        expect(await get(ESCROW_KEY)).toBe(orphan);
        expect(await get(guestKey)).toMatch(/^tlb-sealed:v1:/);
    });

});

describe('guest→Kinde escrow: exact D1 delivery and receipt recovery (candidate only)', () => {
    it('sends only the exact persisted guest batch and saves its D1 receipt with the account ACK', async () => {
        const { escrow, guestCopy, server, commit, receipt } = await preparedGuestD1Batch();
        const result = await deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 4),
        });
        expect(result).toBe('account-acknowledged-guest-intact');
        expect(commit).toHaveBeenCalledOnce();
        expect(receipt).toHaveBeenCalledTimes(2);
        expect(server.committed?.batchId).toBe(commit.mock.calls[0][0].batchId);
        await unlockVaultForOwner(OWNER);
        const saved = await readLocal(OWNER);
        expect(saved?.cloudflareDelivery).toBeUndefined();
        expect(saved?.pending).toEqual([]);
        expect(saved?.guestKindeD1Acknowledgement).toMatchObject({
            uid: UID, intentId: escrow.handoff.intentId,
            sourceDigest: escrow.handoff.sourceDigest,
            batchId: server.committed?.batchId,
            replica: server.committed?.replica,
            revision: server.committed!.expectedRevision + 1,
            lastSeq: server.committed!.lastSeq,
            consentRevision: 1, fenceEpoch: 1,
        });
        expect(saved?.data.profile?.height).toBe('183');
        expect(saved?.baseline.profile?.height).toBe('183');
        expect(await get(guestKey)).toBe(guestCopy);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
        const afterFirst = await get('logbook:v2:' + OWNER);
        const retry = await deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(retry).toBe('previously-acknowledged-locally');
        expect(commit).toHaveBeenCalledOnce();
        expect(await get('logbook:v2:' + OWNER)).toBe(afterFirst);
    });

    it('recovers a lost HTTP commit response only from the original D1 receipt', async () => {
        const { commit, receipt, server, guestCopy } = await preparedGuestD1Batch();
        commit.mockImplementationOnce(async (batch: CloudReplicaBatch) => {
            server.committed = structuredClone(batch);
            throw new Error('Synthetic D1 response lost after transaction');
        });
        expect(await deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 4),
        })).toBe('account-acknowledged-guest-intact');
        expect(commit).toHaveBeenCalledOnce();
        expect(receipt).toHaveBeenCalledTimes(2);
        await unlockVaultForOwner(OWNER);
        expect((await readLocal(OWNER))?.guestKindeD1Acknowledgement?.batchId)
            .toBe(server.committed?.batchId);
        expect((await readLocal(OWNER))?.pending).toHaveLength(0);
        expect(await get(guestKey)).toBe(guestCopy);
    });

    it('keeps the original ciphertext and causal prefix after an unconfirmed remote failure', async () => {
        const { commit, receipt, server, ciphertext, guestCopy } = await preparedGuestD1Batch();
        commit.mockImplementationOnce(async () => {
            throw new Error('Synthetic D1 offline before transaction');
        });
        await expect(deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 4),
        })).rejects.toThrow(/offline/);
        expect(await get('logbook:v2:' + OWNER)).toBe(ciphertext);
        expect(await get(guestKey)).toBe(guestCopy);
        expect(server.committed).toBeNull();
        expect(receipt).toHaveBeenCalledTimes(2);
        await unlockVaultForOwner(OWNER);
        const staged = (await readLocal(OWNER))!;
        expect(staged.cloudflareDelivery).toBeDefined();
        expect(staged.guestKindeD1Acknowledgement).toBeUndefined();
        expect(staged.pending.length).toBeGreaterThan(0);
        // A later real server receipt must close the original intent
        // without re-sending a second batch or generating a nonce.
        server.committed = structuredClone(staged.cloudflareDelivery!.batch);
        expect(await deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 3),
        })).toBe('account-acknowledged-guest-intact');
        expect(commit).toHaveBeenCalledOnce();
        expect(await get(guestKey)).toBe(guestCopy);
    });

    it('never sends a pending import after the ciphertext guest changes', async () => {
        const { commit, ciphertext, guestCopy, lateGuestCopy } = await preparedGuestD1Batch();
        await set(guestKey, lateGuestCopy);
        await expect(deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 4),
        })).rejects.toThrow(/Sorgente guest cambiata/);
        expect(commit).not.toHaveBeenCalled();
        expect(await get('logbook:v2:' + OWNER)).toBe(ciphertext);
        expect(await get(guestKey)).not.toBe(guestCopy);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
    });

    it.each(['consent', 'ciphertext'] as const)('blocks a new D1 commit when guest %s changes during final trusted access', async (change) => {
        const f = await preparedGuestD1Batch();
        const escrowBytes = await get(ESCROW_KEY);
        const trusted = mockedAccess(false, 4);
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            const response = await trusted(route, init);
            if (trusted.mock.calls.length === 9) {
                if (change === 'consent') {
                    localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
                } else {
                    await set(guestKey, f.lateGuestCopy);
                }
            }
            return response;
        });
        await expect(deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow(change === 'consent' ? /Consenso salute ospite revocato/ : /Sorgente guest cambiata/);
        expect(send).toHaveBeenCalledTimes(9);
        expect(f.commit).not.toHaveBeenCalled();
        expect(f.server.committed).toBeNull();
        expect(f.receipt).toHaveBeenCalledTimes(2);
        expect(await get('logbook:v2:' + OWNER)).toBe(f.ciphertext);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(await get(guestKey)).toBe(change === 'consent'
            ? f.guestCopy : f.lateGuestCopy);
    });

    it('recovers the exact existing receipt even after guest consent withdrawal without resending', async () => {
        const f = await preparedGuestD1Batch();
        const grant = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            f.server.committed = structuredClone(local.cloudflareDelivery!.batch);
        } finally { grant.release(); }
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        expect(await deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 3),
        })).toBe('account-acknowledged-guest-consent-unavailable');
        expect(f.commit).not.toHaveBeenCalled();
        expect(f.receipt).toHaveBeenCalledOnce();
        const after = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            expect(local.guestKindeD1Acknowledgement?.batchId).toBe(f.server.committed!.batchId);
            expect(local.pending).toEqual([]);
            expect(local.cloudflareDelivery).toBeUndefined();
        } finally { after.release(); }
        expect(await get(guestKey)).toBe(f.guestCopy);
    });

    it('never classifies a missing guest ciphertext as a verified divergence after recovering an original D1 receipt', async () => {
        const f = await preparedGuestD1Batch();
        const originalAccount = await get('logbook:v2:' + OWNER);
        const escrowBytes = await get(ESCROW_KEY);
        const grant = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            f.server.committed = structuredClone(local.cloudflareDelivery!.batch);
        } finally { grant.release(); }
        await del(guestKey);
        await expect(deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 3),
        })).rejects.toThrow();
        expect(f.commit).not.toHaveBeenCalled();
        expect(f.receipt).toHaveBeenCalledOnce();
        const after = await unlockVaultForOwner(OWNER);
        try {
            const saved = (await readLocal(OWNER))!;
            expect(saved.guestKindeD1Acknowledgement?.batchId).toBe(f.server.committed!.batchId);
            expect(saved.cloudflareDelivery).toBeUndefined();
            expect(saved.guestKindeCompletion).toBeUndefined();
        } finally { after.release(); }
        expect(await get('logbook:v2:' + OWNER)).not.toBe(originalAccount);
        expect(await get(guestKey)).toBeUndefined();
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it('distinguishes an edit of guest during remote commit from a completed owner transfer', async () => {
        const { commit, guestCopy, lateGuestCopy } = await preparedGuestD1Batch();
        const originalCommit = commit.getMockImplementation()!;
        commit.mockImplementationOnce(async (batch: CloudReplicaBatch, csrf: string) => {
            const result = await originalCommit(batch, csrf);
            await set(guestKey, lateGuestCopy);
            return result;
        });
        expect(await deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 4),
        })).toBe('account-acknowledged-guest-diverged');
        expect(commit).toHaveBeenCalledOnce();
        await unlockVaultForOwner(OWNER);
        expect((await readLocal(OWNER))?.guestKindeD1Acknowledgement).toBeDefined();
        expect(await get(guestKey)).not.toBe(guestCopy);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
    });

    it('blocks a stale primary D1 frontier before ever invoking the staged writer', async () => {
        const { commit, receipt, control, controlRead, ciphertext } = await preparedGuestD1Batch();
        controlRead.mockResolvedValue({ ...control, revision: control.revision + 1 });
        await expect(deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 4),
        })).rejects.toThrow(/D1 cambiata/);
        expect(commit).not.toHaveBeenCalled();
        expect(receipt).toHaveBeenCalledTimes(2);
        expect(await get('logbook:v2:' + OWNER)).toBe(ciphertext);
    });

    it('does not mint a new account DEK over orphan ciphertext after control loss', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const ciphertext = await get(ESCROW_KEY);
        localStorage.removeItem(`logbook:v2:${OWNER}:secure-vault-control`);
        await del(vaultControlMirrorId(OWNER));
        lockAllVaults();
        await expect(createAndMigrateVault(OWNER)).rejects.toThrow();
        expect(await get(ESCROW_KEY)).toBe(ciphertext);
    });
    it('does not perform a full D1 readback when only a staged batch exists', async () => {
        const { guestCopy, ciphertext } = await preparedGuestD1Batch();
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint).mockClear();
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 1),
        })).toEqual({ kind: 'account-ack-required' });
        expect(checkpointBridge.inspectKindeCandidateCloudCheckpoint).not.toHaveBeenCalled();
        expect(await get('logbook:v2:' + OWNER)).toBe(ciphertext);
        expect(await get(guestKey)).toBe(guestCopy);
    });

});

describe('guest→Kinde escrow: authenticated D1 readback and integrity (candidate only)', () => {
    it('independently reads AEAD-confirmed D1 business and causal metadata after ACK', async () => {
        const { guestCopy, committed, documents, controlRead, observation } = await preparedGuestD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        const escrowBytes = await get(ESCROW_KEY);
        await unlockVaultForOwner(OWNER);
        const saved = (await readLocal(OWNER))!;
        const catalogue = await getCachedCatalog();
        const originalGuest = UserDataSchema.parse({
            ...structuredClone((await readGuestKindeAccountEscrow(OWNER))!.data),
            legalConsent: observation.legalConsent,
        }) as UserData;
        const originDocuments = projectDocuments(originalGuest, catalogue);
        const baselineDocuments = projectDocuments(saved.baseline, catalogue);
        expect.soft(equal(saved.data, saved.baseline), 'account data must equal ACKed baseline').toBe(true);
        expect.soft(baselineDocuments.size === originDocuments.size, 'source and baseline document count').toBe(true);
        expect.soft(baselineDocuments.size === documents.size, 'source and D1 document count').toBe(true);
        expect.soft(Object.keys(saved.syncMetaByDocument).length === documents.size,
            'account causal metadata document count').toBe(true);
        expect.soft((await readGuestKindeSourceCiphertextDigest())
            === (await readGuestKindeAccountEscrow(OWNER))!.guestCiphertextDigest,
        'guest ciphertext digest after receipt').toBe(true);
        for (const [path, sourceBusiness] of originDocuments) {
            const remote = documents.get(path);
            const accountBusiness = baselineDocuments.get(path);
            const metadata = saved.syncMetaByDocument[path];
            expect.soft(equal(accountBusiness, sourceBusiness), 'account projection of ' + path).toBe(true);
            const root = path === '' && remote?.business.legalConsent === null
                ? { ...remote.business, legalConsent: sourceBusiness.legalConsent }
                : remote?.business;
            const sourcePlan = sourceBusiness.nutritionPlanning;
            const remotePlan = root?.nutritionPlanning;
            const generatedDefault = UserDataSchema.parse({
                ...defaultUserDataFallback, legalConsent: observation.legalConsent,
            }).nutritionPlanning;
            const emptyPlan = UserDataSchema.parse({
                nutritionPlanning: {}, legalConsent: observation.legalConsent,
            }).nutritionPlanning;
            const isHarmlessPlan = (value: unknown) =>
                equal(value, generatedDefault) || equal(value, emptyPlan);
            const generatedPlanOnly = path === ''
                && sourceBusiness.nutritionPlanningOrigin !== 'user-edited'
                && root?.nutritionPlanningOrigin !== 'user-edited'
                && ((sourcePlan === null && isHarmlessPlan(remotePlan))
                    || (remotePlan === null && isHarmlessPlan(sourcePlan)));
            const remoteBusiness = generatedPlanOnly
                ? { ...root, nutritionPlanning: sourcePlan }
                : root;
            if (path === '') {
                expect.soft(remotePlan === null
                    && isHarmlessPlan(sourcePlan)
                    && sourceBusiness.nutritionPlanningOrigin !== 'user-edited',
                'only schema-normalized generated defaults can be absent on D1').toBe(true);
            }
            expect.soft({
                absentOrChanged: findLossyNormalization(sourceBusiness, remoteBusiness)?.join('.'),
                unexpectedOrChanged: findLossyNormalization(remoteBusiness, sourceBusiness)?.join('.'),
            }, 'D1 root differences by property path only: ' + path).toEqual({
                absentOrChanged: undefined, unexpectedOrChanged: undefined,
            });
            expect.soft(equal(remote && parseSyncMeta(remote.sync), metadata),
                'account causal metadata of ' + path).toBe(true);
            expect.soft(remote && parseSyncMeta(remote.sync).writer?.seq === committed.lastSeq,
                'D1 writer seq of ' + path).toBe(true);
        }
        const readback = () => inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(await readback()).toEqual({
            kind: 'account-readback-confirmed-guest-intact',
            revision: committed.expectedRevision + 1,
            documentCount: documents.size,
        });
        expect(await readback()).toEqual({
            kind: 'account-readback-confirmed-guest-intact',
            revision: committed.expectedRevision + 1,
            documentCount: documents.size,
        });
        expect(controlRead).toHaveBeenCalledTimes(4);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(guestCopy);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it.each([false, true])('reports late guest consent withdrawal during final readback access (partial=%s)', async (partial) => {
        const f = partial ? await preparedGuestPartialD1Readback() : await preparedGuestD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        const escrowBytes = await get(ESCROW_KEY);
        const trusted = mockedAccess(false, 2);
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            const response = await trusted(route, init);
            if (trusted.mock.calls.length === 6) {
                localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
            }
            return response;
        });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true, browserCookies: cookie, send,
        })).toMatchObject({
            kind: 'guest-source-consent-unavailable',
        });
        expect(send).toHaveBeenCalledTimes(6);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(f.commit).toHaveBeenCalledTimes(1);
    });

    it('does not report a stable account readback if its local revision changes during final trusted access', async () => {
        const f = await preparedGuestD1Readback();
        const trusted = mockedAccess(false, 2);
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            const response = await trusted(route, init);
            if (trusted.mock.calls.length === 6) {
                await updateArchiveRecord<LocalEnvelope>(OWNER, raw => {
                    if (!raw) throw new Error('Missing local archive');
                    return { ...raw, revision: raw.revision + 1 };
                });
            }
            return response;
        });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true, browserCookies: cookie, send,
        })).toEqual({ kind: 'reconciliation-required' });
        expect(send).toHaveBeenCalledTimes(6);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(f.commit).toHaveBeenCalledTimes(1);
    });

    it('rejects a D1 scan missing one imported month while preserving both owners', async () => {
        const { documents, observation, guestCopy } = await preparedGuestD1Readback();
        const incomplete = new Map(documents);
        const monthlyPath = [...incomplete.keys()].find(path => path.startsWith('history_months/'));
        expect(monthlyPath).toBeDefined();
        incomplete.delete(monthlyPath!);
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...observation, checkpoint: {
                ...observation.checkpoint, documents: incomplete,
            } });
        const before = await get('logbook:v2:' + OWNER);
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
        expect(await get('logbook:v2:' + OWNER)).toBe(before);
        expect(await get(guestKey)).toBe(guestCopy);
    });

    it('rejects additional D1 documents absent from the guest snapshot', async () => {
        const { documents, observation } = await preparedGuestD1Readback();
        const extra = new Map(documents);
        extra.set('history_months/2026-10', documents.get('')!);
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...observation, checkpoint: {
                ...observation.checkpoint, documents: extra,
            } });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
    });

    it('rejects changed business even with the expected D1 revision', async () => {
        const { documents, observation } = await preparedGuestD1Readback();
        const corrupted = new Map(documents);
        const root = corrupted.get('')!;
        corrupted.set('', { ...root, business: { ...root.business,
            profile: { height: '999' },
        } });
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...observation, checkpoint: {
                ...observation.checkpoint, documents: corrupted,
            } });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
    });

    it('rejects a forged causal writer in an otherwise identical remote snapshot', async () => {
        const { documents, observation } = await preparedGuestD1Readback();
        const mutated = new Map(documents);
        const original = mutated.get('')!;
        const sync = parseSyncMeta(original.sync);
        mutated.set('', { ...original, sync: { ...sync,
            writer: { ...sync.writer!, seq: sync.writer!.seq + 1 },
        } });
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...observation, checkpoint: {
                ...observation.checkpoint, documents: mutated,
            } });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
    });

    it('detects an advanced D1 revision before treating the ACK as recoverability', async () => {
        const { control, controlRead } = await preparedGuestD1Readback();
        controlRead.mockResolvedValue({ ...control, revision: control.revision + 1 });
        const readback = vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint);
        readback.mockClear();
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 1),
        })).toEqual({ kind: 'reconciliation-required' });
        expect(readback).not.toHaveBeenCalled();
    });

    it('does not combine a stable scan with a changing primary control', async () => {
        const { control, controlRead } = await preparedGuestD1Readback();
        controlRead.mockResolvedValueOnce(control)
            .mockResolvedValueOnce({ ...control, revision: control.revision + 1 });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
    });

    it('does not start a health-D1 scan when guest consent is withdrawn during primary control read', async () => {
        const f = await preparedGuestD1Readback();
        const guestBytes = await get(guestKey);
        const accountBytes = await get('logbook:v2:' + OWNER);
        const escrowBytes = await get(ESCROW_KEY);
        f.controlRead.mockImplementationOnce(async () => {
            localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
            return f.control;
        });
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint).mockClear();
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 1),
        })).toEqual({ kind: 'guest-source-consent-unavailable' });
        expect(f.controlRead).toHaveBeenCalledOnce();
        expect(checkpointBridge.inspectKindeCandidateCloudCheckpoint).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(f.commit).toHaveBeenCalledTimes(1);
    });

    it('does not open a health-D1 readback when guest consent was already withdrawn', async () => {
        const f = await preparedGuestD1Readback();
        const guestBytes = await get(guestKey);
        const accountBytes = await get('logbook:v2:' + OWNER);
        const escrowBytes = await get(ESCROW_KEY);
        f.controlRead.mockClear();
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint).mockClear();
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 1),
        })).toEqual({ kind: 'guest-source-consent-unavailable' });
        expect(f.controlRead).not.toHaveBeenCalled();
        expect(checkpointBridge.inspectKindeCandidateCloudCheckpoint).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it('reports changed guest ciphertext without erasing a verified account copy', async () => {
        const { committed, documents, guestCopy, lateGuestCopy } = await preparedGuestD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        await set(guestKey, lateGuestCopy);
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({
            kind: 'account-readback-confirmed-guest-diverged',
            revision: committed.expectedRevision + 1, documentCount: documents.size,
        });
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).not.toBe(guestCopy);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
    });

    it('refuses to publish readback evidence after the Kinde session changes mid-scan', async () => {
        const { observation, guestCopy } = await preparedGuestD1Readback();
        let sameSession = true;
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockImplementationOnce(async () => {
                sameSession = false;
                return observation;
            });
        const accountBytes = await get('logbook:v2:' + OWNER);
        await expect(inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => sameSession,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(guestCopy);
    });

    it('rejects an account revision changed by another tab during the D1 scan', async () => {
        const { observation } = await preparedGuestD1Readback();
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockImplementationOnce(async () => {
                await updateArchiveRecord<LocalEnvelope>(OWNER, raw => {
                    if (!raw) throw new Error('Missing local archive');
                    return { ...raw, revision: raw.revision + 1 };
                });
                return observation;
            });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
    });

    it('preserves ciphertext when the independent checkpoint endpoint fails', async () => {
        const { guestCopy } = await preparedGuestD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockRejectedValueOnce(new Error('Synthetic D1 read offline'));
        await expect(inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow(/offline/);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(guestCopy);
    });

    it('detects a guest update occurring while the complete remote scan is running', async () => {
        const { observation, guestCopy, lateGuestCopy } = await preparedGuestD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockImplementationOnce(async () => {
                await set(guestKey, lateGuestCopy);
                return observation;
            });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toMatchObject({
            kind: 'account-readback-confirmed-guest-diverged',
        });
        expect(await get(guestKey)).not.toBe(guestCopy);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
    });

    it('fails closed when the original guest ciphertext disappears after ACK', async () => {
        await preparedGuestD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        await del(guestKey);
        await expect(inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
    });

    it('never treats a customized remote nutrition plan as a generated default', async () => {
        const { documents, observation, guestCopy } = await preparedGuestD1Readback();
        const changed = new Map(documents);
        const root = changed.get('')!;
        changed.set('', { ...root, business: { ...root.business,
            nutritionPlanning: { ...defaultUserDataFallback.nutritionPlanning,
                weight: 99 },
        } });
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...observation, checkpoint: {
                ...observation.checkpoint, documents: changed,
            } });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
        expect(await get(guestKey)).toBe(guestCopy);
    });
    it('rejects a root consent value that disagrees with Kinde/D1 authority', async () => {
        const { documents, observation } = await preparedGuestD1Readback();
        const changed = new Map(documents);
        const root = changed.get('')!;
        changed.set('', { ...root, business: { ...root.business,
            legalConsent: { hasAcceptedTerms: false },
        } });
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...observation, checkpoint: {
                ...observation.checkpoint, documents: changed,
            } });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
    });

});

describe('guest→Kinde escrow: multi-batch prefixes and causal frontier (candidate only)', () => {
    it('classifies a valid guest import above eight documents without staging partial D1 ciphertext', async () => {
        const fixture = await preparedGuestD1Batch({
            extraGuestMonths: 10, skipBatchStage: true,
        });
        const grant = await unlockVaultForOwner(OWNER);
        let schedule;
        try {
            const local = (await readLocal(OWNER))!;
            schedule = planGuestKindeImportBatches(local.pending);
            expect(schedule.documentCount).toBeGreaterThan(8);
            expect(schedule.batchesRequired).toBeGreaterThan(1);
            expect(schedule.pendingCount).toBe(local.pending.length);
            expect(local.cloudflareDelivery).toBeUndefined();
        } finally { grant.release(); }
        const originalAccount = await get('logbook:v2:' + OWNER);
        const originalEscrow = await get(ESCROW_KEY);
        const preflight = await inspectKindeGuestImportD1Preflight({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(preflight).toEqual({ kind: 'multi-batch-required', ...schedule });
        expect(await stageKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual(preflight);
        expect(fixture.commit).not.toHaveBeenCalled();
        expect(fixture.server.committed).toBeNull();
        expect(await get('logbook:v2:' + OWNER)).toBe(originalAccount);
        expect(await get(guestKey)).toBe(fixture.guestCopy);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
    });

    it('detects an out-of-order guest journal before claiming a safe multi-batch plan', async () => {
        const fixture = await preparedGuestD1Batch({
            extraGuestMonths: 10, skipBatchStage: true,
        });
        const grant = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            const pending = structuredClone(local.pending);
            expect(planGuestKindeImportBatches(pending).batchesRequired).toBeGreaterThan(1);
            expect(pending.length).toBeGreaterThan(2);
            const first = pending[0];
            pending[0] = pending[pending.length - 1];
            pending[pending.length - 1] = first;
            expect(() => planGuestKindeImportBatches(pending)).toThrow(/non ordinato/);
        } finally { grant.release(); }
        expect(fixture.commit).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(fixture.guestCopy);
    });

    it('authenticates an ACKed D1 prefix with journal tail and leaves both owners untouched', async () => {
        const f = await preparedGuestPartialD1Readback();
        const originalEscrow = await get(ESCROW_KEY);
        const readback = () => inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        const grant = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            const escrow = (await readGuestKindeAccountEscrow(OWNER))!;
            const source = UserDataSchema.parse({
                ...escrow.data, legalConsent: f.observation.legalConsent,
            }) as UserData;
            const empty = UserDataSchema.parse({
                legalConsent: f.observation.legalConsent,
            }) as UserData;
            const catalog = await getCachedCatalog();
            const from = projectDocuments(empty, catalog);
            const target = projectDocuments(source, catalog);
            const actor = local.replica!.slot;
            const clock = { [actor]: 1 };
            const ops = enforceMonthlyEntityTombstones(
                from, target, diffDocuments(from, target, actor, 1, clock),
                actor, 1, clock,
            );
            const compiled = sequenceOperationsForBoundedTransactions(ops, actor, 0, {});
            const acknowledgedSeq = local.guestKindeD1Acknowledgement!.lastSeq;
            const expectedCloud = new Map([...f.documents].map(([path, value]) => [
                path, path === ''
                    ? { ...value.business, legalConsent: source.legalConsent }
                    : value.business,
            ]));
            const diagnostic = {
                sourceDataExact: equal(
                    sanitizeDocumentValues(local.data),
                    sanitizeDocumentValues(source),
                ),
                sourceProjectionExact: equal(
                    [...projectDocuments(local.data, catalog)],
                    [...projectDocuments(source, catalog)],
                ),
                actorSeqExact: compiled.actorSeq === local.actorSeq,
                actorClockExact: equal(compiled.clock, local.clock),
                tailJournalExact: equal(
                    compiled.operations.filter(op => op.seq > acknowledgedSeq),
                    local.pending,
                ),
                expectedBaselineExact: equal(
                    sanitizeDocumentValues(
                        applyRemoteDocuments(empty, expectedCloud, catalog)),
                    sanitizeDocumentValues(local.baseline),
                ),
                cloudMetadataExact: [...f.documents].every(([path, value]) =>
                    equal(parseSyncMeta(value.sync), local.syncMetaByDocument[path])),
                cloudDocumentCountExact: f.documents.size
                    === Object.keys(local.syncMetaByDocument).length,
            };
            expect.soft(diagnostic, 'independent partial ACK invariant shapes only').toEqual(
                Object.fromEntries(Object.keys(diagnostic).map(key => [key, true])),
            );
        } finally { grant.release(); }
        const first = await readback();
        expect(first).toMatchObject({
            kind: 'account-prefix-confirmed-guest-intact',
            revision: f.committed.expectedRevision + 1,
            confirmedDocumentCount: f.documents.size,
        });
        expect(first.kind).toBe('account-prefix-confirmed-guest-intact');
        if (first.kind === 'account-prefix-confirmed-guest-intact') {
            expect(first.remainingBatchCount).toBeGreaterThan(0);
            expect(first.remainingDocumentCount).toBeGreaterThan(0);
        }
        expect(await readback()).toEqual(first);
        expect(f.controlRead).toHaveBeenCalledTimes(4);
        expect(await get('logbook:v2:' + OWNER)).toBe(f.originalAccount);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
    });

    it('rejects a partial D1 scan with a missing authenticated month', async () => {
        const f = await preparedGuestPartialD1Readback();
        const missing = new Map(f.documents);
        const path = [...missing.keys()].find(p => p.startsWith('history_months/'));
        expect(path).toBeDefined();
        missing.delete(path!);
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...f.observation, checkpoint: {
                ...f.observation.checkpoint, documents: missing,
            } });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
        expect(await get('logbook:v2:' + OWNER)).toBe(f.originalAccount);
        expect(await get(guestKey)).toBe(f.guestCopy);
    });

    it('rejects an unexpected extra D1 month during partial import', async () => {
        const f = await preparedGuestPartialD1Readback();
        const extra = new Map(f.documents);
        extra.set('history_months/2024-01', f.documents.get('')!);
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...f.observation, checkpoint: {
                ...f.observation.checkpoint, documents: extra,
            } });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
    });

    it('rejects a changed causal D1 writer in an ACKed prefix', async () => {
        const f = await preparedGuestPartialD1Readback();
        const corrupted = new Map(f.documents);
        const root = corrupted.get('')!;
        const sync = parseSyncMeta(root.sync);
        corrupted.set('', { ...root, sync: { ...sync, writer: {
            ...sync.writer!, seq: sync.writer!.seq + 1,
        } } });
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...f.observation, checkpoint: {
                ...f.observation.checkpoint, documents: corrupted,
            } });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
    });

    it('rejects a customized remote nutrition plan during an ACKed partial import', async () => {
        const f = await preparedGuestPartialD1Readback();
        const modified = new Map(f.documents);
        const root = modified.get('')!;
        modified.set('', { ...root, business: { ...root.business,
            nutritionPlanning: { ...defaultUserDataFallback.nutritionPlanning,
                weight: 99 },
        } });
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...f.observation, checkpoint: {
                ...f.observation.checkpoint, documents: modified,
            } });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
        expect(await get('logbook:v2:' + OWNER)).toBe(f.originalAccount);
        expect(await get(guestKey)).toBe(f.guestCopy);
    });

    it('refuses partial progress if a second tab edits the durable journal after the cloud scan', async () => {
        const f = await preparedGuestPartialD1Readback();
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockImplementationOnce(async () => {
                await updateArchiveRecord<LocalEnvelope>(OWNER, raw => {
                    if (!raw) throw new Error('Missing account');
                    return { ...raw, revision: raw.revision + 1 };
                });
                return f.observation;
            });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
        expect(await get(guestKey)).toBe(f.guestCopy);
    });

    it('reports a guest mutation separately from the independently confirmed D1 prefix', async () => {
        const f = await preparedGuestPartialD1Readback();
        await set(guestKey, f.lateGuestCopy);
        const result = await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(result).toMatchObject({
            kind: 'account-prefix-confirmed-guest-diverged',
            revision: f.committed.expectedRevision + 1,
        });
        expect(await get('logbook:v2:' + OWNER)).toBe(f.originalAccount);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
    });



    it('reports an ACKed first batch as a prefix, never as a complete account import', async () => {
        const f = await preparedGuestD1Batch({
            extraGuestMonths: 10, skipBatchStage: true,
        });
        expect(await stageKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 5),
            allowPartialImport: true,
        })).toMatchObject({ kind: 'staged' });
        expect(await deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 4),
        })).toBe('account-prefix-acknowledged-guest-intact');
        const grant = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            expect(local.pending.length).toBeGreaterThan(0);
            expect(local.guestKindeD1Acknowledgement).toMatchObject({
                batchId: f.server.committed!.batchId,
                lastSeq: f.server.committed!.lastSeq,
            });
            expect(local.cloudflareDelivery).toBeUndefined();
        } finally { grant.release(); }
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
    });


    it('blocks the next guest D1 commit after local health-consent withdrawal', async () => {
        const f = await preparedGuestD1Batch();
        const accountBytes = await get('logbook:v2:' + OWNER);
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        await expect(deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow(/Consenso salute ospite revocato/);
        expect(f.commit).not.toHaveBeenCalled();
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(f.guestCopy);
    });

    it('blocks another prefix after withdrawal without calling the existing D1 receipt a guest edit', async () => {
        const f = await preparedGuestPartialD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'guest-source-consent-unavailable' });
        expect(await stageNextKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
        expect(f.commit).toHaveBeenCalledTimes(1);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(f.guestCopy);
    });

    it('can explicitly seal only the first prefix of a large guest import without a D1 write', async () => {
        const f = await preparedGuestD1Batch({
            extraGuestMonths: 10, skipBatchStage: true,
        });
        expect(await stageKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 5),
            allowPartialImport: true,
        })).toMatchObject({ kind: 'staged' });
        const grant = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            expect(local.cloudflareDelivery?.operations.length).toBeGreaterThan(0);
            expect(local.cloudflareDelivery!.operations.length).toBeLessThan(local.pending.length);
            expect(local.guestKindeD1Acknowledgement).toBeUndefined();
        } finally { grant.release(); }
        expect(f.commit).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
    });

    it('rejects a non-empty first-batch D1 snapshot before sealing any ciphertext', async () => {
        const f = await preparedGuestD1Batch({ skipBatchStage: true });
        const accountBytes = await get('logbook:v2:' + OWNER);
        f.remoteRead.mockImplementationOnce(async (paths: string[]) => ({
            revision: f.control.revision, fenceEpoch: 1, consentRevision: 1,
            documents: paths.map((path, index) => ({
                path, revision: index === 0 ? f.control.revision : null,
                document: index === 0 ? { unexpected: 'existing D1 ciphertext' } : null,
            })),
        }));
        expect(await stageKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 5),
        })).toEqual({ kind: 'reconciliation-required' });
        expect(f.commit).not.toHaveBeenCalled();
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(f.guestCopy);
    });

    it('rejects a non-empty later-batch D1 snapshot despite a valid prior ACK', async () => {
        const f = await preparedGuestPartialD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        f.remoteRead.mockImplementationOnce(async (paths: string[]) => ({
            revision: f.control.revision, fenceEpoch: 1, consentRevision: 1,
            documents: paths.map((path, index) => ({
                path, revision: index === 0 ? f.control.revision : null,
                document: index === 0 ? { unexpected: 'existing D1 ciphertext' } : null,
            })),
        }));
        expect(await stageNextKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 5),
        })).toEqual({ kind: 'reconciliation-required' });
        expect(f.commit).toHaveBeenCalledTimes(1);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(f.guestCopy);
    });

    it('seals a second prefix only after full D1 readback and retains the prior ACK', async () => {
        const f = await preparedGuestNextD1Staging();
        const grant = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            expect(local.guestKindeD1Acknowledgement).toMatchObject({
                revision: f.committed.expectedRevision + 1,
                lastSeq: f.committed.lastSeq,
            });
            expect(local.cloudflareDelivery).toMatchObject({
                batch: { expectedRevision: f.control.revision },
            });
            expect(local.cloudflareDelivery!.operations[0].seq).toBeGreaterThan(f.committed.lastSeq);
            expect(local.pending.length).toBeGreaterThan(0);
            expect(local.pending.length).toBeLessThan(f.initialPending);
        } finally { grant.release(); }
        expect(f.commit).toHaveBeenCalledTimes(1);
        expect(f.server.committed).toEqual(f.committed);
        expect(await get(guestKey)).toBe(f.guestCopy);
    });

    it('commits a second sealed prefix with a new receipt, never replays the earlier writer', async () => {
        const f = await preparedGuestNextD1Staging();
        const firstAck = f.committed;
        const outcome = await deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 4),
        });
        expect(outcome).toBe('account-acknowledged-guest-intact');
        const second = f.server.committed!;
        expect(second.batchId).not.toBe(firstAck.batchId);
        expect(second.expectedRevision).toBe(firstAck.expectedRevision + 1);
        expect(second.lastSeq).toBeGreaterThan(firstAck.lastSeq);
        expect(f.commit).toHaveBeenCalledTimes(2);
        const grant = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            expect(local.cloudflareDelivery).toBeUndefined();
            expect(local.pending).toHaveLength(0);
            expect(local.guestKindeD1Acknowledgement).toMatchObject({
                batchId: second.batchId, revision: second.expectedRevision + 1,
                lastSeq: second.lastSeq,
            });
            const escrow = (await readGuestKindeAccountEscrow(OWNER))!;
            expect(local.data.history).toEqual(escrow.data.history);
        } finally { grant.release(); }
        const allDocuments = new Map(f.documents);
        for (const { path, document } of second.documents) {
            allDocuments.set(path, readAccountCloudDocument(
                document, 'synthetic second D1 prefix', UID, path,
                new Uint8Array(32).fill(37),
            ));
        }
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...f.observation, checkpoint: {
                ...f.observation.checkpoint, revision: second.expectedRevision + 1,
                documents: allDocuments,
            } });
        f.controlRead.mockResolvedValue({
            ...f.control, revision: second.expectedRevision + 1,
            replicas: { s00: { ...f.control.replicas.s00,
                lastSeq: second.lastSeq,
                checkpointClock: { ...f.control.replicas.s00.checkpointClock },
            } },
        });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toMatchObject({
            kind: 'account-readback-confirmed-guest-intact',
            revision: second.expectedRevision + 1,
            documentCount: allDocuments.size,
        });
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
    });

    it('retains the second batch ciphertext after lost response and ACKs only its original receipt', async () => {
        const f = await preparedGuestNextD1Staging();
        const before = await get('logbook:v2:' + OWNER);
        const old = f.committed;
        f.commit.mockImplementationOnce(async () => {
            throw new Error('Second D1 batch offline before commit');
        });
        await expect(deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 3),
        })).rejects.toThrow(/offline/);
        expect(await get('logbook:v2:' + OWNER)).toBe(before);
        const grant = await unlockVaultForOwner(OWNER);
        let batch: CloudReplicaBatch;
        try {
            const local = (await readLocal(OWNER))!;
            expect(local.guestKindeD1Acknowledgement?.lastSeq).toBe(old.lastSeq);
            batch = structuredClone(local.cloudflareDelivery!.batch);
        } finally { grant.release(); }
        // The server may have committed while its response was lost.
        // Confirm only those unchanged, authenticated ciphertext bytes.
        f.server.committed = structuredClone(batch);
        expect(await deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 3),
        })).toBe('account-acknowledged-guest-intact');
        expect(f.commit).toHaveBeenCalledTimes(2);
        expect(await get(guestKey)).toBe(f.guestCopy);
    });


    it('does not send the second batch if guest changed after its ciphertext was staged', async () => {
        const f = await preparedGuestNextD1Staging();
        const accountBytes = await get('logbook:v2:' + OWNER);
        await set(guestKey, f.lateGuestCopy);
        await expect(deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow(/Sorgente guest cambiata/);
        expect(f.commit).toHaveBeenCalledTimes(1);
        expect(f.server.committed).toEqual(f.committed);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
    });

    it('refuses the next stage when the owner session changes during D1 readback', async () => {
        const f = await preparedGuestPartialD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        let sameSession = true;
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockImplementationOnce(async () => {
                sameSession = false;
                return f.observation;
            });
        await expect(stageNextKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => sameSession,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(f.commit).toHaveBeenCalledTimes(1);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(f.guestCopy);
    });

    it('refuses another prefix when D1 advanced or the guest ciphertext diverged', async () => {
        const f = await preparedGuestPartialD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        f.controlRead.mockResolvedValue({
            ...f.control, revision: f.control.revision + 1,
        });
        expect(await stageNextKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        f.controlRead.mockResolvedValue(f.control);
        await set(guestKey, f.lateGuestCopy);
        expect(await stageNextKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
        expect(f.commit).toHaveBeenCalledTimes(1);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
    });


});

describe('guest→Kinde escrow: orchestration, retry and session fencing (candidate only)', () => {
    it('orchestrates all guest D1 prefixes with real local journal ACK and complete AEAD readback', async () => {
        const fixture = await preparedGuestD1Orchestration();
        const progressKinds: string[] = [];
        const response = await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
            maxBatches: 3, onProgress: progress => {
                progressKinds.push(progress.kind);
                if (progress.kind === 'batch-prepared') throw new Error('Synthetic detached progress UI');
            },
        });
        expect(progressKinds).toContain('batch-prepared');
        expect(progressKinds).toContain('batch-acknowledged');
        expect(progressKinds).toContain('prefix-confirmed');
        expect(progressKinds.at(-1)).toBe('readback-confirmed');
        expect(response).toMatchObject({
            kind: 'account-readback-confirmed-guest-intact',
            documentCount: fixture.documents.size,
        });
        expect(fixture.commit).toHaveBeenCalledTimes(2);
        expect(fixture.receipts.size).toBe(2);
        const first = fixture.commit.mock.calls[0][0];
        const second = fixture.commit.mock.calls[1][0];
        expect(second.expectedRevision).toBe(first.expectedRevision + 1);
        expect(second.lastSeq).toBeGreaterThan(first.lastSeq);
        const grant = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            const escrow = (await readGuestKindeAccountEscrow(OWNER))!;
            expect(local.pending).toHaveLength(0);
            expect(local.cloudflareDelivery).toBeUndefined();
            expect(local.guestKindeD1Acknowledgement).toMatchObject({
                revision: second.expectedRevision + 1, lastSeq: second.lastSeq,
            });
            expect(local.data.history).toEqual(escrow.data.history);
        } finally { grant.release(); }
        expect(await get(guestKey)).toBe(fixture.guestCopy);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
    });

    it('stops at a verified partial prefix and resumes without repeating the first commit', async () => {
        const fixture = await preparedGuestD1Orchestration();
        const first = await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 40), maxBatches: 1,
        });
        expect(first).toMatchObject({
            kind: 'account-prefix-confirmed-guest-intact',
            remainingBatchCount: 1,
        });
        expect(fixture.commit).toHaveBeenCalledTimes(1);
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 40), maxBatches: 1,
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        expect(fixture.commit).toHaveBeenCalledTimes(2);
        const accountBytes = await get('logbook:v2:' + OWNER);
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 10), maxBatches: 1,
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        expect(fixture.commit).toHaveBeenCalledTimes(2);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(fixture.guestCopy);
    });

    it('keeps the original encrypted intent after an offline failure, then resumes it once', async () => {
        const fixture = await preparedGuestD1Orchestration();
        const failing = fixture.commit.getMockImplementation()!;
        fixture.commit.mockImplementationOnce(async () => {
            throw new Error('Synthetic D1 offline before commit');
        });
        await expect(runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 40),
        })).rejects.toThrow(/offline/);
        const grant = await unlockVaultForOwner(OWNER);
        let savedBatch: CloudReplicaBatch;
        try {
            const local = (await readLocal(OWNER))!;
            savedBatch = structuredClone(local.cloudflareDelivery!.batch);
            expect(local.pending.length).toBeGreaterThan(0);
            expect(local.guestKindeD1Acknowledgement).toBeUndefined();
        } finally { grant.release(); }
        expect(fixture.receipts.size).toBe(0);
        expect(failing).toBeDefined();
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        expect(fixture.commit.mock.calls[1][0]).toEqual(savedBatch);
        expect(fixture.receipts.size).toBe(2);
        expect(await get(guestKey)).toBe(fixture.guestCopy);
    });

    it('recovers a committed lost response only from the same ciphertext receipt', async () => {
        const fixture = await preparedGuestD1Orchestration();
        const original = fixture.commit.getMockImplementation()!;
        fixture.commit.mockImplementationOnce(async (batch: CloudReplicaBatch, csrf: string) => {
            await original(batch, csrf);
            throw new Error('Synthetic response lost after D1 commit');
        });
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        expect(fixture.commit).toHaveBeenCalledTimes(2);
        expect(fixture.receipts.size).toBe(2);
        expect(await get(guestKey)).toBe(fixture.guestCopy);
    });

    it('retains the first real D1 ACK when guest consent is withdrawn during delivery, without reporting an edit', async () => {
        const fixture = await preparedGuestD1Orchestration();
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        const commit = fixture.commit.getMockImplementation()!;
        fixture.commit.mockImplementationOnce(async (batch: CloudReplicaBatch, csrf: string) => {
            const receipt = await commit(batch, csrf);
            localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
            return receipt;
        });
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toEqual({ kind: 'guest-source-consent-unavailable' });
        expect(fixture.commit).toHaveBeenCalledTimes(1);
        expect(fixture.receipts.size).toBe(1);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        const grant = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            expect(local.guestKindeD1Acknowledgement).toBeDefined();
            expect(local.guestKindeCompletion).toBeUndefined();
        } finally { grant.release(); }
    });

    it('distinguishes a genuine first D1 batch ACK from complete readback when the guest changes during commit', async () => {
        const fixture = await preparedGuestD1Orchestration();
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        const commit = fixture.commit.getMockImplementation()!;
        fixture.commit.mockImplementationOnce(async (batch: CloudReplicaBatch, csrf: string) => {
            const receipt = await commit(batch, csrf);
            await set(guestKey, fixture.lateGuestCopy);
            return receipt;
        });
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toEqual({ kind: 'account-batch-acknowledged-guest-diverged' });
        expect(fixture.commit).toHaveBeenCalledTimes(1);
        expect(fixture.receipts.size).toBe(1);
        expect(await get(guestKey)).not.toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        const grant = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            expect(local.guestKindeD1Acknowledgement).toBeDefined();
            expect(local.guestKindeCompletion).toBeUndefined();
        } finally { grant.release(); }
    });

    it('does not send further prefixes after another tab changed the guest source', async () => {
        const fixture = await preparedGuestD1Orchestration();
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 40), maxBatches: 1,
        })).toMatchObject({ kind: 'account-prefix-confirmed-guest-intact' });
        const accountBytes = await get('logbook:v2:' + OWNER);
        await set(guestKey, fixture.lateGuestCopy);
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 20),
        })).toMatchObject({ kind: 'account-prefix-confirmed-guest-diverged' });
        expect(fixture.commit).toHaveBeenCalledTimes(1);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
    });


    it('refuses a different Kinde principal before opening the guest-import owner vault', async () => {
        const fixture = await preparedGuestD1Orchestration();
        const accountBytes = await get('logbook:v2:' + OWNER);
        await expect(runKindeGuestImportD1Candidate({
            expected: { ...principal, uid: 'k_' + 'B'.repeat(43) },
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(fixture.commit).not.toHaveBeenCalled();
        expect(fixture.controlRead).not.toHaveBeenCalled();
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(fixture.guestCopy);
    });

    it('rejects A→B→A with unchanged UID and cookie while the guest D1 preflight awaits', async () => {
        const fixture = await preparedGuestD1Orchestration();
        const accountBytes = await get('logbook:v2:' + OWNER);
        const firstGeneration = 1;
        let currentGeneration = firstGeneration;
        const originalControl = fixture.controlRead.getMockImplementation()!;
        fixture.controlRead.mockImplementationOnce(async () => {
            // Different session and then same UID/epoch again; the React
            // session generation is monotonic even if the cookie looks equal.
            currentGeneration = 3;
            return originalControl();
        });
        await expect(runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => currentGeneration === firstGeneration,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).rejects.toThrow();
        expect(fixture.controlRead).toHaveBeenCalled();
        expect(fixture.commit).not.toHaveBeenCalled();
        expect(fixture.receipt).not.toHaveBeenCalled();
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(fixture.guestCopy);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
    });

    it('preserves a committed D1 receipt without local ACK if the browser A→B→A session changes after commit', async () => {
        const fixture = await preparedGuestD1Batch();
        const accountBytes = await get('logbook:v2:' + OWNER);
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        const initialGeneration = 1;
        let browserGeneration = initialGeneration;
        const commit = fixture.commit.getMockImplementation()!;
        fixture.commit.mockImplementationOnce(async (batch: CloudReplicaBatch, csrf: string) => {
            const result = await commit(batch, csrf);
            // Simulate A→B→A while the HTTP response is in flight.
            // UID, epoch and cookie are unchanged; the caller epoch is not.
            browserGeneration = 3;
            return result;
        });
        await expect(deliverKindeGuestImportD1Batch({
            expected: principal,
            stillCurrent: () => browserGeneration === initialGeneration,
            browserCookies: cookie, send: mockedAccess(false, 8),
        })).rejects.toThrow();
        expect(fixture.server.committed).not.toBeNull();
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);

        // A newly authenticated caller recovers the *same* cloud receipt,
        // never sends another ciphertext or invents a local ACK.
        expect(await deliverKindeGuestImportD1Batch({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 8),
        })).toBe('account-acknowledged-guest-intact');
        expect(fixture.commit).toHaveBeenCalledTimes(1);
        expect(fixture.receipt).toHaveBeenCalled();
        const grant = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            expect(local.cloudflareDelivery).toBeUndefined();
            expect(local.pending).toHaveLength(0);
            expect(local.guestKindeD1Acknowledgement).toMatchObject({
                batchId: fixture.server.committed!.batchId,
                lastSeq: fixture.server.committed!.lastSeq,
            });
        } finally { grant.release(); }
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it('restarts from the same D1 receipt after a commit succeeds but receipt read fails', async () => {
        const fixture = await preparedGuestD1Orchestration();
        const originalReceipt = fixture.receipt.getMockImplementation()!;
        let failReceiptAfterCommit = true;
        fixture.receipt.mockImplementation(async (batch: CloudReplicaBatch) => {
            if (fixture.receipts.size > 0 && failReceiptAfterCommit) {
                failReceiptAfterCommit = false;
                throw new Error('Synthetic D1 receipt lookup offline');
            }
            return originalReceipt(batch);
        });
        await expect(runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 50),
        })).rejects.toThrow(/receipt lookup offline/);
        expect(fixture.receipts.size).toBe(1);
        const firstReceipt = [...fixture.receipts.values()][0];
        const grant = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            expect(local.cloudflareDelivery?.batch).toEqual(firstReceipt);
            expect(local.guestKindeD1Acknowledgement).toBeUndefined();
            expect(local.pending.length).toBeGreaterThan(0);
        } finally { grant.release(); }
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        expect(fixture.receipts.size).toBe(2);
        expect(fixture.commit).toHaveBeenCalledTimes(2);
        expect(fixture.commit.mock.calls[0][0]).toEqual(firstReceipt);
        expect(await get(guestKey)).toBe(fixture.guestCopy);
    });

    it('rejects invalid batch budgets before opening the owner vault or touching D1', async () => {
        const fixture = await preparedGuestD1Orchestration();
        const original = await get('logbook:v2:' + OWNER);
        await expect(runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
            maxBatches: 0,
        })).rejects.toThrow(/Numero di batch/);
        expect(fixture.controlRead).not.toHaveBeenCalled();
        expect(fixture.commit).not.toHaveBeenCalled();
        expect(await get('logbook:v2:' + OWNER)).toBe(original);
    });


});

async function readCompletionFixture() {
    const grant = await unlockVaultForOwner(OWNER);
    try {
        return {
            local: await readLocal(OWNER),
            escrow: await readGuestKindeAccountEscrow(OWNER),
        };
    } finally { grant.release(); }
}

describe('guest→Kinde escrow: finalization after complete D1 ACK (candidate only)', () => {
    it('rejects a second-tab account revision change between complete D1 scan and finalization CAS', async () => {
        const fixture = await preparedGuestD1Orchestration();
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        const before = (await readCompletionFixture()).local!;
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        const authenticated = mockedAccess(false, 15);
        let consentReads = 0;
        let intervened = false;
        const send: typeof fetch = async (route, init) => {
            if (route === '/v1/consent/status' && ++consentReads === 4) {
                // A separate current-version writer advances owner metadata
                // AFTER the authenticated D1 readback and BEFORE final CAS.
                const grant = await unlockVaultForOwner(OWNER);
                try {
                    await updateArchiveRecord<LocalEnvelope>(OWNER, raw => {
                        if (!raw) throw new Error('Missing synthetic account');
                        return { ...raw, revision: raw.revision + 1 };
                    });
                } finally { grant.release(); }
                intervened = true;
            }
            return authenticated(route, init);
        };
        await expect(finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(intervened).toBe(true);
        const after = (await readCompletionFixture()).local!;
        expect(after.revision).toBe(before.revision + 1);
        expect(after.guestKindeCompletion).toBeUndefined();
        expect(after.guestKindeD1Acknowledgement).toEqual(before.guestKindeD1Acknowledgement);
        expect(after.pending).toEqual(before.pending);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        expect(fixture.commit).toHaveBeenCalledTimes(2);

        // A fresh run may re-read D1 and commit against the new, unmodified
        // business snapshot; the stale completion was never accepted.
        expect(await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 15),
        })).toMatchObject({ kind: 'account-import-finalized-guest-preserved' });
        expect(fixture.commit).toHaveBeenCalledTimes(2);
        expect(await get(guestKey)).toBe(originalGuest);
    });

    it('does not finalize an import when the fresh D1 completion scan fails, and resumes without re-sending', async () => {
        const fixture = await preparedGuestD1Orchestration();
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        const before = await get('logbook:v2:' + OWNER);
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockRejectedValueOnce(new Error('Synthetic finalization scan unavailable'));
        await expect(finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 15),
        })).rejects.toThrow('Synthetic finalization scan unavailable');
        expect(await get('logbook:v2:' + OWNER)).toBe(before);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        expect(fixture.commit).toHaveBeenCalledTimes(2);

        expect(await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 15),
        })).toMatchObject({ kind: 'account-import-finalized-guest-preserved' });
        expect((await readCompletionFixture()).local?.guestKindeCompletion).toBeDefined();
        expect(fixture.commit).toHaveBeenCalledTimes(2);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
    });

    it('fails closed on corrupted account ciphertext after full D1 ACK without replacing either source', async () => {
        const fixture = await preparedGuestD1Orchestration();
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        const corrupt = 'tlb-sealed:v1:corrupt-owner-after-ack';
        await set('logbook:v2:' + OWNER, corrupt);
        await expect(finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 15),
        })).rejects.toThrow();
        expect(await get('logbook:v2:' + OWNER)).toBe(corrupt);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        expect(fixture.commit).toHaveBeenCalledTimes(2);
    });

    it('recovers the exact third-or-later guest batch after a late network interruption', async () => {
        const fixture = await preparedGuestD1Orchestration(20);
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        const first = await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 90), maxBatches: 2,
        });
        expect(first).toMatchObject({ kind: 'account-prefix-confirmed-guest-intact' });
        expect(fixture.receipts.size).toBe(2);
        const completedBeforeInterruption = [...fixture.receipts.values()];
        expect(completedBeforeInterruption[1].expectedRevision)
            .toBe(completedBeforeInterruption[0].expectedRevision + 1);

        fixture.commit.mockImplementationOnce(async () => {
            throw new Error('Synthetic third-batch connection interrupted before D1 CAS');
        });
        await expect(runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 90), maxBatches: 4,
        })).rejects.toThrow('Synthetic third-batch connection interrupted before D1 CAS');
        const encryptedAfterFailure = await get('logbook:v2:' + OWNER);
        const grant = await unlockVaultForOwner(OWNER);
        let savedThirdBatch: CloudReplicaBatch;
        try {
            const local = (await readLocal(OWNER))!;
            savedThirdBatch = structuredClone(local.cloudflareDelivery!.batch);
            expect(local.guestKindeD1Acknowledgement?.batchId)
                .toBe(completedBeforeInterruption[1].batchId);
            expect(local.pending.length).toBeGreaterThan(0);
        } finally { grant.release(); }
        expect(fixture.receipts.size).toBe(2);
        expect(savedThirdBatch!.expectedRevision)
            .toBe(completedBeforeInterruption[1].expectedRevision + 1);

        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 120), maxBatches: 4,
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        expect(fixture.commit.mock.calls[3][0]).toEqual(savedThirdBatch!);
        expect(fixture.receipts.size).toBeGreaterThan(2);
        expect(new Set([...fixture.receipts.keys()]).size).toBe(fixture.receipts.size);
        expect(await get('logbook:v2:' + OWNER)).not.toBe(encryptedAfterFailure);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
    });

    it('finalizes only after full D1 AEAD readback and restores the authenticated owner marker', async () => {
        const f = await preparedGuestD1Orchestration();
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });

        const before = ((await readCompletionFixture()).local)!;
        expect(before.guestKindeCompletion).toBeUndefined();
        const done = await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 15),
        });
        expect(done).toMatchObject({ kind: 'account-import-finalized-guest-preserved' });
        const after = ((await readCompletionFixture()).local)!;
        expect(after.revision).toBe(before.revision + 1);
        expect(after.guestKindeCompletion).toMatchObject({
            uid: UID, intentId: before.guestKindeImport!.intentId,
            sourceDigest: before.guestKindeImport!.sourceDigest,
            d1Revision: before.guestKindeD1Acknowledgement!.revision,
            lastSeq: before.guestKindeD1Acknowledgement!.lastSeq,
            guestCiphertextDigest: (await readCompletionFixture()).escrow!.guestCiphertextDigest,
        });
        expect(after.data).toEqual(before.data);
        expect(after.pending).toEqual(before.pending);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(await inspectKindeGuestImportCompletionLocal({
            expected: principal, stillCurrent: () => true,
        })).toEqual(after.guestKindeCompletion);
        expect(f.receipts.size).toBe(2);

        const savedBytes = await get('logbook:v2:' + OWNER);
        expect(await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 3),
        })).toEqual(done);
        expect(await get('logbook:v2:' + OWNER)).toBe(savedBytes);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(f.commit).toHaveBeenCalledTimes(2);
    });

    it('continues a real staged guest import with a new account journal, exact D1 receipt and no guest ACK replacement', async () => {
        const f = await preparedGuestD1Orchestration();
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        expect(f.receipts.size).toBe(2);

        expect(await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 15),
        })).toMatchObject({ kind: 'account-import-finalized-guest-preserved' });

        const grant = await unlockVaultForOwner(OWNER);
        try {
            const original = (await readLocal(OWNER))!;
            const importedAck = structuredClone(original.guestKindeD1Acknowledgement);
            const completed = structuredClone(original.guestKindeCompletion);
            expect(importedAck).toBeDefined();
            expect(completed).toBeDefined();
            expect(original.pending).toEqual([]);

            const edit = await commitDomainOperations(OWNER, {
                type: 'profile.patch', patch: { height: '184' },
            }, original.data);
            expect(edit.operations.length).toBeGreaterThan(0);
            expect((await readLocal(OWNER))?.pending).toEqual(edit.operations);

            // Reuse the actual ciphertext written during the guest import. A
            // separate strict CAS+receipt simulation models the following D1
            // account write; receipt lookup cannot invent an acknowledgement.
            const previousControl = await f.controlRead();
            let revision = previousControl.revision;
            let lastSeq = previousControl.replicas.s00.lastSeq;
            const committed = new Map<string, CloudReplicaBatch>();
            let receiptVisible = false;
            const transport = {
                control: async () => ({
                    ...previousControl, revision,
                    replicas: {
                        ...previousControl.replicas,
                        s00: { ...previousControl.replicas.s00, lastSeq },
                    },
                }),
                read: async (paths: string[]) => ({
                    revision, fenceEpoch: 1, consentRevision: 1,
                    documents: paths.map(path => {
                        const found = f.documents.get(path);
                        return { path, revision: found?.revision ?? null,
                            document: found?.document ?? null };
                    }),
                }),
                commit: vi.fn(async (batch: CloudReplicaBatch, csrf: string) => {
                    expect(csrf).toBe(CSRF);
                    if (batch.expectedRevision !== revision || batch.lastSeq <= lastSeq
                        || !batch.documents.length || committed.has(batch.batchId)) {
                        throw new Error('D1 post-import CAS rejected stale or duplicate batch');
                    }
                    revision++;
                    lastSeq = batch.lastSeq;
                    const sealed = structuredClone(batch);
                    for (const doc of sealed.documents) {
                        f.documents.set(doc.path, { document: doc.document, revision });
                    }
                    committed.set(batch.batchId, sealed);
                    return { revision, lastSeq, replayed: false };
                }),
                receipt: vi.fn(async (batch: CloudReplicaBatch) => {
                    const saved = committed.get(batch.batchId);
                    if (!receiptVisible || !saved || !equal(saved, batch)) return null;
                    return { revision: saved.expectedRevision + 1, lastSeq: saved.lastSeq };
                }),
                commitOutcome: async () => ({
                    outcome: 'inconclusive' as const, currentRevision: revision,
                }),
                scanAll: async () => ({
                    revision, fenceEpoch: 1, consentRevision: 1, documents: [],
                }),
            };
            const consent = {
                hasAcceptedTerms: true, hasAcceptedHealthData: true,
                acceptedAt: signedConsent.acceptedAt,
                privacyVersion: LEGAL_VERSIONS.privacy,
                termsVersion: LEGAL_VERSIONS.terms,
            };
            const scope = { consentRevision: 1, fenceEpoch: 1, trustedLegalConsent: consent };
            const accountKey = new Uint8Array(32).fill(37);
            await expect(deliverCloudflareJournalCandidate(
                OWNER, accountKey, transport, CSRF, () => true, scope,
            )).rejects.toThrow(/Ricevuta D1/);
            expect(transport.commit).toHaveBeenCalledOnce();
            const uncertain = (await readLocal(OWNER))!;
            expect(uncertain.cloudflareDelivery?.batch).toEqual(
                transport.commit.mock.calls[0][0]);
            expect(uncertain.pending).toEqual(edit.operations);
            expect(uncertain.guestKindeD1Acknowledgement).toEqual(importedAck);

            receiptVisible = true;
            await expect(deliverCloudflareJournalCandidate(
                OWNER, accountKey, transport, CSRF, () => true, scope,
            )).resolves.toBe('acknowledged');
            expect(transport.commit).toHaveBeenCalledOnce();
            const saved = (await readLocal(OWNER))!;
            expect(saved.pending).toEqual([]);
            expect(saved.cloudflareDelivery).toBeUndefined();
            expect(saved.data.profile?.height).toBe('184');
            expect(saved.guestKindeD1Acknowledgement).toEqual(importedAck);
            expect(saved.guestKindeCompletion).toEqual(completed);
            const root = f.documents.get('');
            expect(root).toBeDefined();
            const opened = readAccountCloudDocument(root!.document, 'post-import account D1',
                UID, '', accountKey);
            expect(opened.business.profile).toMatchObject({ height: '184' });
            expect(await get(guestKey)).toBe(guestBytes);
            expect(await get(ESCROW_KEY)).toBe(escrowBytes);
            expect(f.receipts.size).toBe(2);
        } finally { grant.release(); }
    });

    it('does not finalize an acknowledged but incomplete D1 prefix', async () => {
        const f = await preparedGuestD1Orchestration();
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 40), maxBatches: 1,
        })).toMatchObject({ kind: 'account-prefix-confirmed-guest-intact' });
        const beforeBytes = await get('logbook:v2:' + OWNER);
        expect(await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 3),
        })).toEqual({ kind: 'account-import-not-finalized' });
        expect(await get('logbook:v2:' + OWNER)).toBe(beforeBytes);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(((await readCompletionFixture()).local)?.guestKindeCompletion).toBeUndefined();
        expect(f.commit).toHaveBeenCalledTimes(1);
    });

    it('refuses completion when original guest ciphertext changed after full remote ACK', async () => {
        const f = await preparedGuestD1Orchestration();
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        const bytes = await get('logbook:v2:' + OWNER);
        await set(guestKey, f.lateGuestCopy);
        await expect(finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 6),
        })).rejects.toThrow();
        expect(await get('logbook:v2:' + OWNER)).toBe(bytes);
        expect(((await readCompletionFixture()).local)?.guestKindeCompletion).toBeUndefined();
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
        expect(f.commit).toHaveBeenCalledTimes(2);
    });

    it('does not persist completion when guest consent is withdrawn inside the final account transaction', async () => {
        const f = await preparedGuestD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        const escrowBytes = await get(ESCROW_KEY);
        const update = archiveRepository.updateArchiveRecord;
        let injected = false;
        vi.spyOn(archiveRepository, 'updateArchiveRecord').mockImplementation(
            (owner, transform, options) => update(owner, raw => {
                if (owner === OWNER) {
                    injected = true;
                    localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
                }
                return transform(raw);
            }, options),
        );
        await expect(finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 4),
        })).rejects.toThrow();
        expect(injected).toBe(true);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(f.commit).toHaveBeenCalledTimes(1);
    });

    it.each(['inspect', 'finalize'] as const)('rejects stale historical completion if escrow disappears during guest proof (%s)', async mode => {
        const f = await preparedGuestD1Readback();
        expect(await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 4),
        })).toMatchObject({ kind: 'account-import-finalized-guest-preserved' });
        const accountBytes = await get('logbook:v2:' + OWNER);
        const verify = guestSource.assertGuestKindeSourceCiphertextUnchanged;
        let injected = false;
        vi.spyOn(guestSource, 'assertGuestKindeSourceCiphertextUnchanged')
            .mockImplementationOnce(async (...args) => {
                await verify(...args);
                await del(ESCROW_KEY);
                injected = true;
            });
        const request = { expected: principal, stillCurrent: () => true };
        await expect(mode === 'inspect'
            ? inspectKindeGuestImportCompletionLocal(request)
            : finalizeKindeGuestImportCandidate({
                ...request, browserCookies: cookie, send: mockedAccess(false, 1),
            })).rejects.toThrow();
        expect(injected).toBe(true);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(ESCROW_KEY)).toBeUndefined();
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(f.commit).toHaveBeenCalledTimes(1);
    });

    it('does not re-open an owner completion after source consent withdrawal', async () => {
        const f = await preparedGuestD1Orchestration();
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 15),
        });
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        const ownerBytes = await get('logbook:v2:' + OWNER);
        await expect(inspectKindeGuestImportCompletionLocal({
            expected: principal, stillCurrent: () => true,
        })).rejects.toThrow();
        expect(await get('logbook:v2:' + OWNER)).toBe(ownerBytes);
        expect(await get(guestKey)).toBe(f.guestCopy);
    });

});
