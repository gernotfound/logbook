import 'fake-indexeddb/auto';
import { get, set } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
import { LEGAL_VERSIONS } from '../legalVersions';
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
import { invalidateSession } from '../sync/session';
import { parseGuestKindeAccountEscrowRecord } from '../sync/guestKindeAccountEscrowRecord';
import { purgeOwnerLocalData } from '../db/ownerLocalPurge';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { stageKindeGuestAccountEscrow, stageKindeGuestAccountBusinessImport } from './kindeCandidateGuestTransferAccountEscrow';
import { registerKindeGuestEscrowFixture, UID, OWNER, ESCROW_KEY, cookie, guestKey, principal, signedConsent, mockedAccess, stageGuestMarker, escrowRequest, preparedGuestD1Batch } from './kindeCandidateGuestTransferAccountEscrowFixture';

registerKindeGuestEscrowFixture();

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
