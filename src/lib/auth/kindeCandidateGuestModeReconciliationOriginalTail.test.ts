import 'fake-indexeddb/auto';
import equal from 'fast-deep-equal';
import type { CloudReplicaCommitOutcome } from '../sync/cloudReplicaTransport';
import { readAccountCloudDocument } from '../sync/cloudDocumentRead';
import { reconcileCloudflareDeliveryReceiptOnly, resumeCloudflareDelivery } from '../sync/cloudReplicaDurableDelivery';
import * as transportModule from '../sync/cloudReplicaTransport';
import { get } from 'idb-keyval';
import { prepareEncryptedDocumentChanges } from '../sync/cloudMergeEngine';
import { diffDocuments } from '../sync/semanticProjection';
import { describe, expect, it, vi } from 'vitest';
import { readLocal } from '../sync/localArchiveBootstrap';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import { inspectKindeGuestReconciliationCandidate } from './kindeCandidateGuestReconciliationInspection';
import { lockAllVaults, unlockVaultForOwner } from '../sync/secureArchiveSession';
import { advanceLocalConsentRevisionIfClean } from '../sync/localConsentReconciliation';
import { adoptReplicaCheckpoint } from '../sync/localReplicaCheckpoint';
import { stageCloudflareReplicaClaim } from '../sync/cloudReplicaClaimRecovery';
import { stageCloudflareReplicaRetirement } from '../sync/cloudReplicaRetirementRecovery';
import { reopenKindeGuestViewForReconciliation } from './kindeCandidateGuestModeRecovery';
import { registerKindeGuestEscrowFixture, OWNER, ESCROW_KEY, cookie, guestKey, principal, mockedAccess, divergentAccount } from './kindeCandidateGuestTransferAccountEscrowFixture';

registerKindeGuestEscrowFixture();

describe('candidate guest mode recovery after divergent D1 import', () => {
    it.each(['normal', 'lost-receipt', 'multiple-prefixes', 'advanced-before-stage',
        'advanced-before-send', 'advanced-before-readback', 'advanced-observed-before-stage',
        'advanced-with-changed-document', 'advanced-with-independent-document', 'advanced-with-pending-collision',
        'advanced-with-duplicate-identity', 'advanced-with-deleted-identity', 'stale-recovery-proof', 'stale-advanced-recovery-proof',
        'advanced-restage-peer', 'advanced-restage', 'advanced-committed-without-receipt',
        'advanced-committed-receipt'] as const)(
        'recovers the immutable original tail without overwriting authenticated peer documents (%s)', async scenario => {
        const f = await divergentAccount(true, false, scenario === 'multiple-prefixes' ? 20 : 10);
        await reopenKindeGuestViewForReconciliation(f.request);
        const transport = transportModule.createCloudflareReplicaTransport(mockedAccess(false, 1));
        const documents = new Map(f.committed.documents.map(item => [item.path, {
            ...item, revision: f.control.revision,
        }]));
        const receipts = new Map([[f.committed.batchId, f.committed]]);
        let revision = f.control.revision;
        let lastSeq = f.committed.lastSeq;
        let receiptUnavailable = scenario === 'lost-receipt'
            || scenario === 'advanced-committed-without-receipt' || scenario === 'advanced-committed-receipt';
        const commitOutcome = vi.fn<() => Promise<CloudReplicaCommitOutcome>>(async () => {
            if (scenario === 'advanced-restage' || scenario === 'advanced-restage-peer') {
                return { outcome: 'not-committed', currentRevision: revision };
            }
            if (scenario === 'advanced-committed-without-receipt' || scenario === 'advanced-committed-receipt') {
                receiptUnavailable = scenario === 'advanced-committed-without-receipt';
                return { outcome: 'committed', currentRevision: revision };
            }
            return { outcome: 'inconclusive', currentRevision: revision };
        });
        const peer = { ...f.control.replicas.s00, replicaId: 'independent-test-replica', lastSeq: 1 };
        let peerActive = false;
        f.controlRead.mockImplementation(async () => ({ ...f.control, revision,
            replicas: { s00: { ...f.control.replicas.s00, lastSeq }, ...(peerActive ? { s01: peer } : {}) } }));
        f.receipt.mockImplementation(async batch => {
            const saved = receipts.get(batch.batchId);
            if (!saved || !equal(saved, batch) || (receiptUnavailable && batch.batchId !== f.committed.batchId)) return null;
            return { revision: saved.expectedRevision + 1, lastSeq: saved.lastSeq };
        });
        f.commit.mockImplementation(async batch => {
            expect(batch.expectedRevision).toBe(revision);
            expect(batch.lastSeq).toBeGreaterThan(lastSeq);
            expect(batch.documents.every(item => !documents.has(item.path))).toBe(true);
            revision++;
            lastSeq = batch.lastSeq;
            for (const item of batch.documents) documents.set(item.path, { ...item, revision });
            receipts.set(batch.batchId, structuredClone(batch));
            if (receiptUnavailable) throw new Error('lost original tail receipt');
            return { revision, lastSeq, replayed: false };
        });
        vi.mocked(transportModule.createCloudflareReplicaTransport).mockReturnValue({ ...transport, commitOutcome,
            scanAll: vi.fn(async () => ({ revision, fenceEpoch: 1, consentRevision: 1,
                documents: [...documents.values()] })) });
        const request = { stillCurrent: () => true, browserCookies: cookie };
        const inspect = (extra: Partial<Parameters<typeof inspectKindeGuestReconciliationCandidate>[0]> = {}) =>
            inspectKindeGuestReconciliationCandidate({ ...request, send: mockedAccess(true, 5), ...extra });
        let grant = await unlockVaultForOwner('guest');
        try {
            const peerScenario = ['advanced-with-changed-document', 'advanced-with-independent-document',
                'advanced-with-pending-collision', 'advanced-with-duplicate-identity',
                'advanced-with-deleted-identity', 'advanced-restage-peer'].includes(scenario);
            if (scenario === 'advanced-observed-before-stage' || scenario === 'stale-advanced-recovery-proof'
                || (peerScenario && scenario !== 'advanced-restage-peer')) revision++;
            peerActive = peerScenario && scenario !== 'advanced-restage-peer';
            if (scenario === 'advanced-with-changed-document') {
                const root = f.documents.get('')!;
                const actor = 's01';
                const ops = diffDocuments(new Map([['', root.business]]),
                    new Map([['', { ...root.business, profile: { ...root.business.profile as object, height: '185' } }]]),
                    actor, 1, { ...parseSyncMeta(root.sync).clock, [actor]: 1 });
                const rawRoot = documents.get('')!;
                const updated = prepareEncryptedDocumentChanges(principal.uid, ops,
                    new Map([['', rawRoot.document]]), {},
                    { slot: actor, replicaId: 'independent-test-replica', generation: 1, seq: 1, consentRevision: 1 },
                    new Uint8Array(32).fill(37));
                documents.set('', { path: '', revision, document: updated.sealedDocuments.get('')! });
            }
            let peerPath: string | undefined;
            let peerBytes: unknown;
            const addPeerWorkout = (path: string, id: string) => {
                peerPath = path;
                const month = peerPath.split('/')[1]!;
                const workout = { ...f.escrow.data.history![0], id, date: month + '-01' };
                const actor = 's01';
                const ops = diffDocuments(new Map(), new Map([[peerPath, { [id]: workout }]]),
                    actor, 1, { [actor]: 1 });
                const updated = prepareEncryptedDocumentChanges(principal.uid, ops, new Map(), {},
                    { slot: actor, replicaId: 'independent-test-replica', generation: 1, seq: 1, consentRevision: 1 },
                    new Uint8Array(32).fill(37));
                const sealed = updated.sealedDocuments.get(peerPath)!;
                peerBytes = sealed;
                documents.set(peerPath, { path: peerPath, revision, document: sealed });
                peerActive = true;
            };
            const pendingPath = f.priorAccount.pending.find(op => op.docPath.startsWith('history_months/'))!.docPath;
            if (scenario === 'advanced-with-pending-collision') addPeerWorkout(pendingPath, 'peer-workout');
            if (scenario === 'advanced-with-independent-document') addPeerWorkout('history_months/2020-01', 'peer-workout');
            if (scenario === 'advanced-with-duplicate-identity' || scenario === 'advanced-with-deleted-identity') {
                const pendingId = f.escrow.data.history?.find(
                    workout => workout.date?.startsWith(pendingPath.split('/')[1]!),
                )?.id;
                if (!pendingId) throw new Error('Missing fixture workout identity in residual month');
                addPeerWorkout('history_months/2020-01', pendingId);
                if (scenario === 'advanced-with-deleted-identity') {
                    const path = peerPath!;
                    const stored = documents.get(path)!;
                    const deleted = prepareEncryptedDocumentChanges(principal.uid,
                        [{ docPath: path, path: [pendingId], actorId: 's01', seq: 2,
                            clock: { s01: 2 }, isDelete: true }],
                        new Map([[path, stored.document]]), {},
                        { slot: 's01', replicaId: peer.replicaId, generation: peer.generation, seq: 2, consentRevision: 1 },
                        new Uint8Array(32).fill(37));
                    expect(deleted.documents.get(path)).toEqual({});
                    expect(Object.values(deleted.syncMeta[path]!.fields).some(stamp => stamp.deleted)).toBe(true);
                    revision++;
                    peer.lastSeq = 2;
                    documents.set(path, { path, revision, document: deleted.sealedDocuments.get(path)! });
                }
            }
            let observed = await inspect({ verifyCurrentD1Checkpoint: true });
            expect(observed.currentD1Checkpoint?.comparison.kind).toBe('incomplete-original');
            if (scenario === 'advanced-with-pending-collision' || scenario === 'advanced-with-duplicate-identity'
                || scenario === 'advanced-with-deleted-identity') {
                expect(observed.originalImportCanStage).toBeUndefined();
                const before = await get('logbook:v2:' + OWNER);
                await expect(inspect({ originalImportAction: { kind: 'stage',
                    checkpointDigest: observed.currentD1Checkpoint!.checkpointDigest } })).rejects.toThrow();
                expect(await get('logbook:v2:' + OWNER)).toBe(before);
                expect(f.commit).toHaveBeenCalledOnce();
                return;
            }
            expect(observed.originalImportCanStage).toBe(true);
            if (peerScenario && scenario !== 'advanced-restage-peer') expect(observed.currentD1Checkpoint?.originalSuccessor).toBe(true);
            const peerRoot = documents.get('')!.document;
            let recoveredBatchId: string | undefined;
            let recoveredCount = 0;
            const expectBlockedAtAdvancedRevision = async (action: NonNullable<Parameters<typeof inspectKindeGuestReconciliationCandidate>[0]['originalImportAction']>) => {
                const before = await Promise.all([get(guestKey), get('logbook:v2:' + OWNER), get(ESCROW_KEY)]);
                const writes = f.commit.mock.calls.length;
                // A revision-only advance is enough to invalidate the exact
                // original prefix, even if all decrypted business still matches.
                revision++;
                await expect(inspect({ originalImportAction: action })).rejects.toThrow();
                expect(f.commit).toHaveBeenCalledTimes(writes);
                expect(await Promise.all([get(guestKey), get('logbook:v2:' + OWNER), get(ESCROW_KEY)])).toEqual(before);
                expect(localStorage.getItem('logbook_is_guest')).toBe('true');
            };
            for (let step = 0; step < 3 && observed.historicalD1Readback?.coverage === 'prefix'; step++) {
                const stage = { kind: 'stage' as const, checkpointDigest: observed.currentD1Checkpoint!.checkpointDigest };
                if (scenario === 'advanced-before-stage') {
                    await expectBlockedAtAdvancedRevision(stage);
                    return;
                }
                const staged = await inspect({ originalImportAction: stage });
                const recovery = staged.originalImportRecovery;
                if (recovery?.kind !== 'staged') throw new Error('Missing staged original tail');
                expect(f.commit).toHaveBeenCalledTimes(1 + recoveredCount);
                let action = { kind: 'resume' as const, batchId: recovery.batchId };
                const accountGrant = await unlockVaultForOwner(OWNER);
                try {
                    const originalLocal = (await readLocal(OWNER))!;
                    if (scenario === 'stale-recovery-proof' || scenario === 'stale-advanced-recovery-proof') {
                        await updateArchiveRecord<LocalEnvelope>(OWNER, saved => {
                            if (!saved) throw new Error('Missing fixture archive');
                            return { ...saved, revision: saved.revision + 1 };
                        });
                    }
                    const local = (await readLocal(OWNER))!;
                    const before = await get('logbook:v2:' + OWNER);
                    const networkCalls = f.receipt.mock.calls.length;
                    await expect(resumeCloudflareDelivery(OWNER, new Uint8Array(32).fill(37),
                        transport, cookie().split('=')[1], () => true, local.data.legalConsent!,
                        { expectedFenceEpoch: 1 })).rejects.toThrow(/percorso esplicito di recupero/);
                    await expect(reconcileCloudflareDeliveryReceiptOnly(OWNER, new Uint8Array(32).fill(37),
                        transport, () => true, { trustedLegalConsent: local.data.legalConsent!, expectedFenceEpoch: 1 }))
                        .rejects.toThrow(/percorso esplicito di recupero/);
                    expect(await get('logbook:v2:' + OWNER)).toBe(before);
                    expect(f.receipt).toHaveBeenCalledTimes(networkCalls);
                    if (scenario === 'stale-recovery-proof' || scenario === 'stale-advanced-recovery-proof') {
                        expect(local.revision).toBe(originalLocal.revision + 1);
                        await expect(inspect({ originalImportAction: action })).rejects.toThrow();
                        expect(await get('logbook:v2:' + OWNER)).toBe(before);
                        expect(f.commit).toHaveBeenCalledOnce();
                        return;
                    }
                } finally { accountGrant.release(); }
                if (scenario === 'advanced-before-send') {
                    await expectBlockedAtAdvancedRevision(action);
                    return;
                }
                if (scenario === 'advanced-restage' || scenario === 'advanced-restage-peer') {
                    revision++;
                    if (scenario === 'advanced-restage-peer') addPeerWorkout('history_months/2020-01', 'peer-workout');
                    const replaced = await inspect({ originalImportAction: action });
                    const newRecovery = replaced.originalImportRecovery;
                    if (newRecovery?.kind !== 'staged') throw new Error('Missing replacement original batch');
                    expect(newRecovery.batchId).not.toBe(recovery.batchId);
                    expect(commitOutcome).toHaveBeenCalledOnce();
                    expect(f.commit).toHaveBeenCalledTimes(1 + recoveredCount);
                    expect(replaced.currentD1Checkpoint).toBeUndefined();
                    action = { kind: 'resume', batchId: newRecovery.batchId };
                    await expect(inspect({ originalImportAction: { kind: 'resume', batchId: recovery.batchId } })).rejects.toThrow();
                }
                if (receiptUnavailable) {
                    const before = await get('logbook:v2:' + OWNER);
                    await expect(inspect({ originalImportAction: action })).rejects.toThrow(/lost original tail receipt/);
                    expect(await get('logbook:v2:' + OWNER)).toBe(before);
                    if (scenario === 'advanced-committed-without-receipt' || scenario === 'advanced-committed-receipt') {
                        // Model a lost response followed by an independent
                        // revision advance; the original ID has committed.
                        revision++;
                        if (scenario === 'advanced-committed-without-receipt') {
                            await expect(inspect({ originalImportAction: action })).rejects.toThrow();
                            expect(await get('logbook:v2:' + OWNER)).toBe(before);
                            expect(f.commit).toHaveBeenCalledTimes(2);
                        }
                    } else receiptUnavailable = false;
                }
                grant.release();
                lockAllVaults();
                grant = await unlockVaultForOwner('guest');
                expect((await inspect()).originalImportRecovery).toEqual({ kind: 'staged', batchId: action.batchId });
                if (scenario === 'advanced-committed-without-receipt') receiptUnavailable = false;
                const delivered = await inspect({ originalImportAction: action });
                expect(delivered.originalImportRecovery).toEqual({ kind: 'verify' });
                expect(delivered.currentD1Checkpoint).toBeUndefined();
                recoveredBatchId = action.batchId;
                recoveredCount++;
                expect(f.commit).toHaveBeenCalledTimes(1 + recoveredCount);
                grant.release();
                lockAllVaults();
                grant = await unlockVaultForOwner('guest');
                expect((await inspect()).originalImportRecovery).toEqual({ kind: 'verify' });
                const verify = { kind: 'verify' as const };
                if (scenario === 'advanced-before-readback') revision++;
                observed = await inspect({ originalImportAction: verify });
                const advancedAfterReceipt = ['advanced-before-readback', 'advanced-committed-without-receipt',
                    'advanced-committed-receipt'].includes(scenario);
                expect(observed.historicalD1Readback?.d1Revision).toBe(revision - (advancedAfterReceipt ? 1 : 0));
                expect(observed.currentD1Checkpoint?.revision).toBe(revision);
                expect(observed.accountModeSelected).toBeUndefined();
                expect(await get(guestKey)).toBe(f.lateGuestCopy);
                expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
            }
            expect(recoveredCount).toBe(scenario === 'multiple-prefixes' ? 2 : 1);
            const complete = observed;
            expect(complete.historicalD1Readback).toEqual({
                d1Revision: revision - (['advanced-before-readback', 'advanced-committed-without-receipt',
                    'advanced-committed-receipt'].includes(scenario) ? 1 : 0), coverage: 'complete' });
            expect(complete.currentD1Checkpoint?.revision).toBe(revision);
            expect(complete.currentD1Checkpoint?.comparison).toMatchObject(scenario === 'advanced-with-changed-document'
                ? { kind: 'conflicts', conflictingGuestChanges: 1, independentGuestChanges: 0 }
                : { kind: 'no-collisions', independentGuestChanges: 1 });
            if (peerScenario) {
                expect(complete.currentD1Checkpoint?.originalSuccessor).toBe(true);
                expect(documents.get('')!.document).toEqual(peerRoot);
                if (peerPath) expect(documents.get(peerPath)!.document).toEqual(peerBytes);
                const repeated = await inspect({ verifyCurrentD1Checkpoint: true });
                expect(repeated.currentD1Checkpoint).toEqual(complete.currentD1Checkpoint);
                if (scenario === 'advanced-with-independent-document' || scenario === 'advanced-restage-peer') {
                    const checkpoint = repeated.currentD1Checkpoint!;
                    const before = f.commit.mock.calls.length;
                    const staged = await inspect({ verifyCurrentD1Checkpoint: true,
                        stageForCheckpointDigest: checkpoint.checkpointDigest });
                    expect(staged.reconciliationBatch).toBeDefined();
                    expect(f.commit).toHaveBeenCalledTimes(before);
                    const accountGrant = await unlockVaultForOwner(OWNER);
                    try {
                        const saved = (await readLocal(OWNER))!;
                        expect(saved.baseline.history?.some(workout => workout.id === 'peer-workout')).toBe(true);
                        expect(saved.data.history?.some(workout => workout.id === 'peer-workout')).toBe(true);
                        expect(saved.data.profile?.height).toBe('184');
                        expect(saved.cloudflareDelivery?.batch.documents.map(doc => doc.path)).toEqual(['']);
                        expect(saved.guestKindeCompletion).toBeUndefined();
                    } finally { accountGrant.release(); }
                    expect(documents.get(peerPath!)!.document).toEqual(peerBytes);
                    return;
                }
            }
            expect(complete.accountModeSelected).toBeUndefined();
            const accountGrant = await unlockVaultForOwner(OWNER);
            try {
                const saved = (await readLocal(OWNER))!;
                expect(saved.pending).toHaveLength(0);
                expect(saved.cloudflareDelivery).toBeUndefined();
                expect(saved.guestKindeD1Acknowledgement?.batchId).toBe(recoveredBatchId);
                expect(saved.guestKindeD1Acknowledgement?.revision).toBe(complete.historicalD1Readback?.d1Revision);
                expect(saved.guestKindeCompletion).toBeUndefined();
                const beforeLifecycle = await get('logbook:v2:' + OWNER);
                expect(await advanceLocalConsentRevisionIfClean(OWNER, 2, () => true)).toBe(false);
                const control = await f.controlRead();
                const verified = { revision: control.revision, fenceEpoch: control.fenceEpoch,
                    consentRevision: control.consentRevision,
                    documents: new Map([...documents].map(([path, doc]) => [path,
                        readAccountCloudDocument(doc.document, 'fixture checkpoint', principal.uid, path, new Uint8Array(32).fill(37))])) };
                await expect(stageCloudflareReplicaClaim(OWNER, verified, control,
                    'independent-test-replica', () => true)).rejects.toThrow(/Claim D1 non installabile/);
                await expect(adoptReplicaCheckpoint(OWNER, { identity: saved.replica!, baseSeq: saved.actorSeq },
                    { clock: saved.clock, syncMetaByDocument: saved.syncMetaByDocument }, () => true))
                    .rejects.toThrow(/checkpoint replica sospeso/);
                const target = { slot: 's01', replicaId: peer.replicaId, generation: peer.generation };
                await expect(stageCloudflareReplicaRetirement(OWNER, { ...control,
                    replicas: { ...control.replicas, s01: peer } }, target, () => true, {
                    lastSeq: peer.lastSeq, checkpointAtMs: peer.checkpointAtMs, leaseUntilMs: peer.leaseUntilMs,
                })).rejects.toThrow(/Retirement D1 non installabile/);
                expect(await get('logbook:v2:' + OWNER)).toBe(beforeLifecycle);
                expect(saved.data.history).toEqual(f.escrow.data.history);
                expect(saved.data.profile?.height).toBe(f.escrow.data.profile?.height);
            } finally { accountGrant.release(); }
        } finally { grant.release(); }
        expect(await get(guestKey)).toBe(f.lateGuestCopy);
        expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(f.commit).toHaveBeenCalledTimes(scenario === 'multiple-prefixes' ? 3 : 2);
    });
});
