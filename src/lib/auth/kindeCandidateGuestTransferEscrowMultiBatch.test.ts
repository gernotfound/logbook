import 'fake-indexeddb/auto';
import { get, set } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { readLocal } from '../sync/localArchiveBootstrap';
import * as checkpointBridge from '../sync/kindeCandidateCheckpointBridge';
import type { CloudReplicaBatch } from '../sync/cloudReplicaTransport';
import { deliverKindeGuestImportD1Batch } from './kindeCandidateGuestTransferD1Delivery';
import { restageUncommittedCloudflareDelivery } from '../sync/cloudReplicaDeliveryRecovery';
import { inspectKindeGuestImportD1Readback } from './kindeCandidateGuestTransferD1Readback';
import { readAccountCloudDocument } from '../sync/cloudDocumentRead';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { parseSyncMeta } from '../sync/semanticProjection';
import equal from 'fast-deep-equal';
import { projectDocuments, applyRemoteDocuments } from '../sync/documentProjection';
import { diffDocuments } from '../sync/semanticProjection';
import { enforceMonthlyEntityTombstones } from '../sync/monthlyEntityTombstones';
import { sequenceOperationsForBoundedTransactions } from '../sync/syncBatching';
import { sanitizeDocumentValues } from '../utils/object';
import { defaultUserDataFallback } from '../schema';
import { getCachedCatalog } from '../catalog/catalogService';
import { stageKindeGuestImportD1Batch, stageNextKindeGuestImportD1Batch } from './kindeCandidateGuestTransferD1Stage';
import { inspectKindeGuestImportD1Preflight } from './kindeCandidateGuestTransferD1Preflight';
import { planGuestKindeImportBatches } from '../sync/guestKindeImportBatchSchedule';
import { unlockVaultForOwner } from '../sync/secureArchiveSession';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { registerKindeGuestEscrowFixture, UID, OWNER, ESCROW_KEY, cookie, guestKey, principal, mockedAccess, preparedGuestD1Batch, preparedGuestPartialD1Readback, preparedGuestNextD1Staging } from './kindeCandidateGuestTransferAccountEscrowFixture';

registerKindeGuestEscrowFixture();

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


    it.each(['first', 'next'] as const)('rejects ordinary restaging of an unfinished original guest import (%s)', async stage => {
        const f = stage === 'first' ? await preparedGuestD1Batch() : await preparedGuestNextD1Staging();
        const keys = [guestKey, 'logbook:v2:' + OWNER, ESCROW_KEY];
        const before = await Promise.all(keys.map(key => get(key)));
        const transport = {
            commitOutcome: vi.fn(async () => { throw new Error('unexpected ordinary commit status'); }),
            control: vi.fn(async () => { throw new Error('unexpected ordinary control'); }),
            scanAll: vi.fn(async () => { throw new Error('unexpected ordinary scan'); }),
        };
        const grant = await unlockVaultForOwner(OWNER);
        const adk = new Uint8Array(32).fill(37);
        try {
            const local = (await readLocal(OWNER))!;
            expect(local.guestKindeImport).toBeDefined();
            expect(local.guestKindeCompletion).toBeUndefined();
            expect(local.cloudflareDelivery).toBeDefined();
            expect(Boolean(local.guestKindeD1Acknowledgement)).toBe(stage === 'next');
            await expect(restageUncommittedCloudflareDelivery(
                OWNER, adk, transport, cookie().split('=')[1], () => true,
            )).rejects.toThrow(/intento D1 non recuperabile/i);
        } finally { adk.fill(0); grant.release(); }
        expect(transport.commitOutcome).not.toHaveBeenCalled();
        expect(transport.control).not.toHaveBeenCalled();
        expect(transport.scanAll).not.toHaveBeenCalled();
        expect(f.commit).toHaveBeenCalledTimes(stage === 'first' ? 0 : 1);
        expect(await Promise.all(keys.map(key => get(key)))).toEqual(before);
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
