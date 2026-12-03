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
import { stageKindeGuestImportD1Batch } from './kindeCandidateGuestTransferD1Stage';
import { inspectKindeGuestImportD1Preflight } from './kindeCandidateGuestTransferD1Preflight';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { lockAllVaults, unlockVaultForOwner } from '../sync/secureArchiveSession';
import { activateGuestSession, GUEST_SESSION_KEY, invalidateSession } from '../sync/session';
import { userOwner } from '../sync/owner';
import {
    guestKindeAccountEscrowStorageKey, parseGuestKindeAccountEscrowRecord,
} from '../sync/guestKindeAccountEscrowRecord';
import { stageGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { importRecordForEscrow } from '../sync/guestKindeAccountImportRecord';
import { vaultControlMirrorId } from '../sync/secureArchiveControlRecovery';
import { purgeOwnerLocalData } from '../db/ownerLocalPurge';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { useAppStore } from '../../store/useAppStore';
import { inspectKindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import { reserveKindeGuestTransferIntent } from './kindeCandidateGuestTransferIntent';
import {
    stageKindeGuestTransferHandoff, retireStagedKindeGuestHandoffExplicitly,
} from './kindeCandidateGuestTransferHandoff';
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
const escrowRequest = () => ({
    stillCurrent: () => true, browserCookies: cookie,
    send: mockedAccess(true, 2),
});

describe('guest→Kinde owner-vault encrypted escrow (candidate only)', () => {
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

    it('cannot stage when the guest snapshot or health consent changed', async () => {
        await stageGuestMarker();
        await updateArchiveRecord<LocalEnvelope>('guest', record => {
            if (!record) throw new Error('Missing guest');
            return { ...record, data: { ...record.data,
                profile: { ...record.data.profile, height: '190' } } };
        });
        const retained = await get(guestKey);
        await expect(stageKindeGuestAccountEscrow(escrowRequest())).rejects.toThrow();
        expect(await get(guestKey)).toBe(retained);
        expect(await get(ESCROW_KEY)).toBeUndefined();
        // Fresh guest handoff cannot be created after withdrawal either.
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        await expect(stageKindeGuestAccountEscrow(escrowRequest())).rejects.toThrow();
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

    it('detects an authenticated guest edit after escrow when the account reopens', async () => {
        await stageGuestMarker();
        const escrow = await stageKindeGuestAccountEscrow(escrowRequest());
        const accountCopy = await get(ESCROW_KEY);
        const guestCopy = await get(guestKey);
        await updateArchiveRecord<LocalEnvelope>('guest', record => {
            if (!record) throw new Error('Missing guest');
            return { ...record, revision: record.revision + 1,
                data: { ...record.data, profile: { ...record.data.profile, height: '196' } } };
        });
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
});
