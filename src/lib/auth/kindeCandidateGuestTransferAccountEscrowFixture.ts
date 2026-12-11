import 'fake-indexeddb/auto';
import { clear, get, set } from 'idb-keyval';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { LEGAL_VERSIONS } from '../legalVersions';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { initializeLocal, readLocal } from '../sync/localArchiveBootstrap';
import * as checkpointBridge from '../sync/kindeCandidateCheckpointBridge';
import * as transportModule from '../sync/cloudReplicaTransport';
import * as cloudKeyModule from '../sync/cloudflareAccountKeyCandidate';
import type { CloudReplicaBatch } from '../sync/cloudReplicaTransport';
import { deliverKindeGuestImportD1Batch } from './kindeCandidateGuestTransferD1Delivery';
import { readAccountCloudDocument } from '../sync/cloudDocumentRead';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import equal from 'fast-deep-equal';
import { stageKindeGuestImportD1Batch, stageNextKindeGuestImportD1Batch } from './kindeCandidateGuestTransferD1Stage';
import { boundedPendingTransactionBatch } from '../sync/syncBatching';
import { stageCloudflareDelivery, resumeCloudflareDelivery } from '../sync/cloudReplicaDurableDelivery';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { lockAllVaults, unlockVaultForOwner, requireUnlockedLocalKey } from '../sync/secureArchiveSession';
import { sealLocalJson } from '../sync/secureArchiveCipher';
import { activateGuestSession, GUEST_SESSION_KEY, invalidateSession } from '../sync/session';
import { userOwner } from '../sync/owner';
import { guestKindeAccountEscrowStorageKey } from '../sync/guestKindeAccountEscrowRecord';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { useAppStore } from '../../store/useAppStore';
import { inspectKindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import { reserveKindeGuestTransferIntent } from './kindeCandidateGuestTransferIntent';
import { stageKindeGuestTransferHandoff } from './kindeCandidateGuestTransferHandoff';
import { stageKindeGuestAccountEscrow, stageKindeGuestAccountBusinessImport } from './kindeCandidateGuestTransferAccountEscrow';

export const UID = 'k_' + 'A'.repeat(43);
export const OWNER = userOwner(UID);
export const ESCROW_KEY = guestKindeAccountEscrowStorageKey(OWNER);
export const CSRF = 'A'.repeat(43);
export const cookie = () => '__Host-logbook_csrf=' + CSRF;
export const guestKey = 'logbook:v2:guest';
export const generation = 'c'.repeat(32);
export const seed = (): UserData => UserDataSchema.parse({
    profile: { height: '183' },
    history: [{ id: 'guest-workout', date: '2026-12-01',
        routineName: 'Ospite', exercises: [] }],
    nutrition: { '2026-12-01': { date: '2026-12-01', meals: [] } },
}) as UserData;
export const principal = { uid: UID, fenceEpoch: 1, healthConsentRevision: 1 };
export const signedConsent = {
    uid: UID, status: 'active', revision: 1, fenceEpoch: 1,
    privacyVersion: LEGAL_VERSIONS.privacy,
    termsVersion: LEGAL_VERSIONS.terms,
    acceptedAt: '2026-11-15T10:00:00.000Z',
    observedAtMs: Date.parse('2026-11-15T10:00:00.000Z'),
};
export const reply = (value: unknown) => new Response(JSON.stringify(value), {
    status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const accessResponses = () => [
    reply({ authenticated: true, uid: UID, emailVerified: true, fenceEpoch: 1,
        healthConsentRevision: 1 }),
    reply(signedConsent),
    reply({ authenticated: true, uid: UID, emailVerified: true, fenceEpoch: 1,
        healthConsentRevision: 1 }),
];
export function mockedAccess(includeWitness: boolean, repeat = 1) {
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
export function mockedGuestModeHandoffAccess() {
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


export function registerKindeGuestEscrowFixture() {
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
}


export async function stageGuestMarker() {
    const source = await inspectKindeGuestTransferSource();
    const intent = await reserveKindeGuestTransferIntent(source, 'register');
    await stageKindeGuestTransferHandoff({
        source, intent, send: mockedAccess(true),
        browserCookies: cookie, stillCurrent: () => true,
    });
    return intent;
}
export async function emptyGuestBusinessFixture() {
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
export const escrowRequest = () => ({
    stillCurrent: () => true, browserCookies: cookie,
    send: mockedAccess(true, 2),
});

export async function preparedGuestD1Batch({
    extraGuestMonths = 0, skipBatchStage = false, skipBusinessImport = false, unchangedLateBusiness = false,
}: { extraGuestMonths?: number; skipBatchStage?: boolean; skipBusinessImport?: boolean; unchangedLateBusiness?: boolean } = {}) {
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
    // Model a pre-fence tab that persisted a real authenticated guest edit,
    // not a malformed ciphertext stub rejected at the decoder boundary.
    const lateBusiness = unchangedLateBusiness ? originalGuest.data : {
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


export async function preparedGuestD1Readback(unchangedLateBusiness = false) {
    const fixture = await preparedGuestD1Batch({ unchangedLateBusiness });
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


export async function preparedGuestPartialD1Readback(extraGuestMonths = 10) {
    // Build an authenticated partial import through the production
    // durable-stage, receipt and ACK boundaries.
    const fixture = await preparedGuestD1Batch({
        extraGuestMonths, skipBatchStage: true,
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


export async function preparedGuestNextD1Staging() {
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


export async function preparedGuestD1Orchestration(extraGuestMonths = 10) {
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


export async function readCompletionFixture() {
    const grant = await unlockVaultForOwner(OWNER);
    try {
        return {
            local: await readLocal(OWNER),
            escrow: await readGuestKindeAccountEscrow(OWNER),
        };
    } finally { grant.release(); }
}

export async function divergentAccount(partial = false, unchangedLateBusiness = false, extraGuestMonths = 10) {
    const f = partial ? await preparedGuestPartialD1Readback(extraGuestMonths) : await preparedGuestD1Readback(unchangedLateBusiness);
    useAppStore.getState().resetStore({ force: true });
    await set(guestKey, f.lateGuestCopy);
    const accountBytes = await get('logbook:v2:' + OWNER);
    const escrowBytes = await get(ESCROW_KEY);
    const grant = await unlockVaultForOwner(OWNER);
    const priorAccount = await readLocal(OWNER);
    grant.release();
    if (!priorAccount) throw new Error('Missing fixture account');
    const access = mockedAccess(false, 2);
    const witness = vi.fn(async () => reply({
        status: 'matched', uid: principal.uid, fenceEpoch: principal.fenceEpoch,
    }));
    const send: typeof fetch = (route, init) => {
        if (route !== '/api/auth/kinde/transfer/status') return access(route, init);
        expect(new Headers(init?.headers).get('X-Logbook-Guest-Transfer-Intent'))
            .toBe(f.escrow.handoff.intentId);
        return witness();
    };
    return { ...f, accountBytes, escrowBytes, priorAccount, witness, request: {
        expected: principal, stillCurrent: () => true, browserCookies: cookie, send,
    } };
}
