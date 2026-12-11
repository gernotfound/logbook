import 'fake-indexeddb/auto';
import equal from 'fast-deep-equal';
import type { CloudReplicaBatch, CloudReplicaCommitOutcome } from '../sync/cloudReplicaTransport';
import { restageUncommittedCloudflareDelivery } from '../sync/cloudReplicaDeliveryRecovery';
import { readAccountCloudDocument } from '../sync/cloudDocumentRead';
import { reconcileCloudflareDeliveryReceiptOnly, resumeCloudflareDelivery } from '../sync/cloudReplicaDurableDelivery';
import * as transportModule from '../sync/cloudReplicaTransport';
import { get } from 'idb-keyval';
import { prepareEncryptedDocumentChanges } from '../sync/cloudMergeEngine';
import { diffDocuments, parseSyncMeta } from '../sync/semanticProjection';
import { describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../store/useAppStore';
import { readLocal } from '../sync/localArchiveBootstrap';
import { inspectKindeGuestReconciliationCandidate } from './kindeCandidateGuestReconciliationInspection';
import { lockAllVaults, unlockVaultForOwner } from '../sync/secureArchiveSession';
import { captureSession } from '../sync/session';
import { markTabSnapshotClean } from '../sync/tabSnapshotCausality';
import { inspectKindeGuestImportCompletionLocal } from './kindeCandidateGuestTransferCompletion';
import { advanceLocalConsentRevisionIfClean } from '../sync/localConsentReconciliation';
import { reopenKindeGuestViewForReconciliation } from './kindeCandidateGuestModeRecovery';
import { registerKindeGuestEscrowFixture, OWNER, ESCROW_KEY, cookie, guestKey, principal, mockedAccess, divergentAccount } from './kindeCandidateGuestTransferAccountEscrowFixture';

registerKindeGuestEscrowFixture();

describe('candidate guest mode recovery after divergent D1 import', () => {
    it.each(['same', 'before', 'before-commit', 'before-commit-conflict',
        'before-commit-revoked', 'before-commit-session-lost',
        'committed-status-no-receipt', 'committed-status-receipt', 'after-receipt', 'after-pivot-crash'] as const)(
        'preserves the guest journal and exact receipt across D1 changes (%s)', async advanceAt => {
        const f = await divergentAccount();
        await reopenKindeGuestViewForReconciliation(f.request);
        const initial = transportModule.createCloudflareReplicaTransport(mockedAccess(false, 1));
        const documents = new Map(f.committed.documents.map(item => [
            item.path, { ...item, revision: f.control.revision },
        ]));
        let committed: CloudReplicaBatch | undefined;
        let allowReceipt = false;
        let revision = f.control.revision;
        let lastSeq = f.committed.lastSeq;
        const month = 'history_months/2026-12';
        const peer = { ...f.control.replicas.s00,
            replicaId: 'independent-test-replica', lastSeq: 1 };
        let peerActive = false;
        const advancePeer = (path = month) => {
            const original = f.documents.get(path)!;
            const peerWorkout = { ...(original.business['guest-workout'] as object), id: 'peer-workout' };
            const after = path === '' ? { ...original.business,
                profile: { ...(original.business.profile as object), height: '185' } }
                : { ...original.business, 'peer-workout': peerWorkout };
            const ops = diffDocuments(new Map([[path, original.business]]), new Map([[path, after]]),
                's01', 1, { ...parseSyncMeta(original.sync).clock, s01: 1 });
            const adk = new Uint8Array(32).fill(37);
            const edited = prepareEncryptedDocumentChanges(principal.uid, ops,
                new Map([[path, documents.get(path)!.document]]), {},
                { slot: 's01', replicaId: peer.replicaId, generation: peer.generation,
                    seq: 1, consentRevision: 1 }, adk);
            adk.fill(0);
            revision++;
            documents.set(path, { path, revision, document: edited.sealedDocuments.get(path)! });
            peerActive = true;
        };
        if (advanceAt === 'before') advancePeer();
        const stageRevision = revision;
        let receiptRevision = stageRevision + 1;
        let allowReplacement = false;
        const committedStatus = advanceAt === 'committed-status-no-receipt' || advanceAt === 'committed-status-receipt';
        const commitOutcome = vi.fn<() => Promise<CloudReplicaCommitOutcome>>(async () => {
            if (committedStatus && committed) {
                allowReceipt = advanceAt === 'committed-status-receipt';
                return { outcome: 'committed', currentRevision: revision };
            }
            return allowReplacement
                ? { outcome: 'not-committed', currentRevision: revision }
                : { outcome: 'inconclusive', currentRevision: stageRevision };
        });
        f.controlRead.mockImplementation(async () => ({
            ...f.control, revision, replicas: { s00: { ...f.control.replicas.s00, lastSeq },
                ...(peerActive ? { s01: peer } : {}) },
        }));
        f.receipt.mockImplementation(async batch => committed && equal(committed, batch) && allowReceipt
            ? { revision: receiptRevision, lastSeq } : null);
        f.commit.mockImplementationOnce(async (batch, csrf) => {
            expect(csrf).toBe(cookie().split('=')[1]);
            expect(batch.expectedRevision).toBe(revision);
            expect(batch.lastSeq).toBe(lastSeq + 1);
            expect(batch.documents.map(item => item.path)).toEqual(['']);
            committed = structuredClone(batch);
            revision++;
            receiptRevision = revision;
            lastSeq = batch.lastSeq;
            for (const item of batch.documents) documents.set(item.path, { ...item, revision });
            if (committedStatus) throw new transportModule.CloudReplicaTransportError(409);
            throw new Error('Synthetic response lost after D1 commit');
        });
        vi.mocked(transportModule.createCloudflareReplicaTransport).mockReturnValue({ ...initial, commitOutcome,
            scanAll: vi.fn().mockImplementation(async () => ({ revision, fenceEpoch: 1, consentRevision: 1,
                documents: [...documents.values()] })),
        });
        const guestGrant = await unlockVaultForOwner('guest');
        let sameSession = true;
        const request = { stillCurrent: () => sameSession, browserCookies: cookie };
        let batchId = '';
        try {
            const observed = await inspectKindeGuestReconciliationCandidate({
                ...request, send: mockedAccess(true, 2), verifyCurrentD1Checkpoint: true,
            });
            const staged = await inspectKindeGuestReconciliationCandidate({
                ...request, send: mockedAccess(true, 2), verifyCurrentD1Checkpoint: true,
                stageForCheckpointDigest: observed.currentD1Checkpoint!.checkpointDigest,
            });
            expect(staged.reconciliationBatch?.baseRevision).toBe(stageRevision);
            batchId = staged.reconciliationBatch!.batchId;
            if (advanceAt.startsWith('before-commit')) {
                const stagedGrant = await unlockVaultForOwner(OWNER);
                const before = (await readLocal(OWNER))!;
                const stagedAdk = new Uint8Array(32).fill(37);
                try {
                    await expect(restageUncommittedCloudflareDelivery(
                        OWNER, stagedAdk, initial, cookie().split('=')[1], () => true,
                    )).rejects.toThrow(/intento D1 non recuperabile/i);
                } finally { stagedAdk.fill(0); stagedGrant.release(); }
                const bytes = await get('logbook:v2:' + OWNER);
                advancePeer(advanceAt === 'before-commit-conflict' ? '' : month);
                await expect(inspectKindeGuestReconciliationCandidate({
                    ...request, send: mockedAccess(true, 3), resumeForBatchId: batchId,
                })).rejects.toThrow();
                expect(commitOutcome).toHaveBeenLastCalledWith(before.cloudflareDelivery!.batch, cookie().split('=')[1]);
                expect(await get('logbook:v2:' + OWNER)).toBe(bytes);
                allowReplacement = true;
                if (advanceAt === 'before-commit-revoked' || advanceAt === 'before-commit-session-lost') {
                    commitOutcome.mockImplementationOnce(async () => {
                        if (advanceAt === 'before-commit-revoked') {
                            localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
                        } else {
                            sameSession = false;
                        }
                        return { outcome: 'not-committed', currentRevision: revision };
                    });
                    await expect(inspectKindeGuestReconciliationCandidate({
                        ...request, send: mockedAccess(true, 3), resumeForBatchId: batchId,
                    })).rejects.toThrow();
                    expect(await get('logbook:v2:' + OWNER)).toBe(bytes);
                    expect(await get(guestKey)).toBe(f.lateGuestCopy);
                    expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
                    expect(f.commit).toHaveBeenCalledOnce();
                    return;
                }
                if (advanceAt === 'before-commit-conflict') {
                    await expect(inspectKindeGuestReconciliationCandidate({
                        ...request, send: mockedAccess(true, 3), resumeForBatchId: batchId,
                    })).rejects.toThrow(/Dati D1 non riproducibili/);
                    expect(await get('logbook:v2:' + OWNER)).toBe(bytes);
                    expect(await get(guestKey)).toBe(f.lateGuestCopy);
                    expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
                    expect(f.commit).toHaveBeenCalledOnce();
                    return;
                }
                const replaced = await inspectKindeGuestReconciliationCandidate({
                    ...request, send: mockedAccess(true, 3), resumeForBatchId: batchId,
                });
                expect(replaced.reconciliationBatch).toMatchObject({ baseRevision: revision, lastSeq: lastSeq + 1 });
                expect(replaced.reconciliationBatch?.batchId).not.toBe(batchId);
                expect(replaced.reconciliationReadbackCurrent).toBeUndefined();
                expect(f.commit).toHaveBeenCalledOnce();
                batchId = replaced.reconciliationBatch!.batchId;
                const replacementGrant = await unlockVaultForOwner(OWNER);
                try {
                    const replacement = (await readLocal(OWNER))!;
                    expect(replacement.pending).toEqual(before.pending);
                    expect(replacement.guestKindeD1Acknowledgement).toEqual(before.guestKindeD1Acknowledgement);
                    expect(replacement.baseline.history?.some(item => item.id === 'peer-workout')).toBe(true);
                } finally { replacementGrant.release(); }
            }
            const readsBeforeSubmit = f.controlRead.mock.calls.length;
            const submit = () => inspectKindeGuestReconciliationCandidate({
                ...request, send: mockedAccess(true, committedStatus ? 5 : 3), resumeForBatchId: batchId,
            });
            if (advanceAt === 'committed-status-receipt') {
                const result = await submit();
                expect(result.reconciliationBatch).toMatchObject({ batchId, receiptRevision: revision, verifiedRevision: revision });
                expect(result.reconciliationReadbackCurrent).toBe(true);
                expect(commitOutcome).toHaveBeenCalledOnce();
                expect(f.controlRead.mock.calls.length - readsBeforeSubmit).toBe(4);
                expect(f.commit).toHaveBeenCalledTimes(2);
                expect(await get(guestKey)).toBe(f.lateGuestCopy);
                expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
                return;
            }
            if (committedStatus) {
                await expect(submit()).rejects.toThrow();
                expect(commitOutcome).toHaveBeenCalledOnce();
                expect(f.controlRead.mock.calls.length - readsBeforeSubmit).toBe(2);
                expect(f.commit).toHaveBeenCalledTimes(2);
            } else {
                await expect(submit()).rejects.toThrow('Synthetic response lost');
            }
        } finally { guestGrant.release(); }
        const accountGrant = await unlockVaultForOwner(OWNER);
        const adk = new Uint8Array(32).fill(37);
        try {
            const saved = (await readLocal(OWNER))!;
            expect(saved.guestKindeD1Acknowledgement).toEqual(f.priorAccount.guestKindeD1Acknowledgement);
            expect(saved.cloudflareDelivery?.batch).toEqual(committed);
            expect(saved.pending.length).toBeGreaterThan(0);
            expect(saved.guestKindeReconciliationBatch?.receiptRevision).toBeUndefined();
            await expect(resumeCloudflareDelivery(OWNER, adk, initial, cookie().split('=')[1], () => true))
                .rejects.toThrow(/percorso esplicito dedicato/);
            await expect(reconcileCloudflareDeliveryReceiptOnly(OWNER, adk, initial, () => true, {
                trustedLegalConsent: saved.data.legalConsent!, expectedFenceEpoch: 1,
            })).rejects.toThrow(/percorso esplicito dedicato/);
        } finally { adk.fill(0); accountGrant.release(); }
        lockAllVaults();
        allowReceipt = true;
        const reloaded = await unlockVaultForOwner('guest');
        try {
            if (advanceAt === 'after-receipt') {
                advancePeer();
                // An authenticated but older root cannot erase the causal
                // witness from the exact confirmation just recovered.
                const committedRoot = documents.get('')!;
                const staleRoot = f.committed.documents.find(item => item.path === '')!;
                documents.set('', { ...staleRoot, revision: f.control.revision });
                try {
                    await expect(inspectKindeGuestReconciliationCandidate({
                        ...request, send: mockedAccess(true, 3), resumeForBatchId: batchId,
                    })).rejects.toThrow(/Dati D1 non riproducibili/);
                } finally { documents.set('', committedRoot); }
                const afterRejectedRead = await inspectKindeGuestReconciliationCandidate({
                    ...request, send: mockedAccess(true, 2),
                });
                expect(afterRejectedRead.reconciliationBatch).toMatchObject({ batchId, receiptRevision });
                expect(afterRejectedRead.reconciliationBatch?.verifiedRevision).toBeUndefined();
                expect(f.commit).toHaveBeenCalledTimes(2);
            }
            const result = await inspectKindeGuestReconciliationCandidate({
                ...request, send: mockedAccess(true, 3), resumeForBatchId: batchId,
            });
            expect(result.reconciliationReadbackCurrent).toBe(true);
            expect(result.reconciliationBatch).toMatchObject({
                batchId, receiptRevision, verifiedRevision: revision,
            });
            const historical = await inspectKindeGuestReconciliationCandidate({
                ...request, send: mockedAccess(true, 2),
            });
            expect(historical.reconciliationReadbackCurrent).toBeUndefined();
            expect(historical.reconciliationBatch).toEqual(result.reconciliationBatch);
        } finally { reloaded.release(); }
        const finalGrant = await unlockVaultForOwner(OWNER);
        try {
            const saved = (await readLocal(OWNER))!;
            expect(saved.guestKindeD1Acknowledgement).toEqual(f.priorAccount.guestKindeD1Acknowledgement);
            expect(saved.pending).toEqual([]);
            expect(saved.cloudflareDelivery).toBeUndefined();
            expect(saved.data.profile?.height).toBe('184');
            expect(saved.baseline.profile?.height).toBe('184');
            expect(saved.data.history?.some(item => item.id === 'peer-workout')).toBe(peerActive);
            expect(saved.baseline.history?.some(item => item.id === 'peer-workout')).toBe(peerActive);
            const decodedMonth = readAccountCloudDocument(documents.get(month)!.document,
                'synthetic readback', principal.uid, month, new Uint8Array(32).fill(37));
            expect(Object.hasOwn(decodedMonth.business, 'peer-workout')).toBe(peerActive);
            expect(saved.guestKindeCompletion).toBeUndefined();
            const beforeConsent = await get('logbook:v2:' + OWNER);
            expect(await advanceLocalConsentRevisionIfClean(OWNER, 2, () => true)).toBe(false);
            expect(await get('logbook:v2:' + OWNER)).toBe(beforeConsent);
            expect(await readLocal(OWNER)).toEqual(saved);
            const decoded = readAccountCloudDocument(documents.get('')!.document,
                'synthetic readback', principal.uid, '', new Uint8Array(32).fill(37));
            expect(decoded.business.profile).toMatchObject({ height: '184' });
        } finally { finalGrant.release(); }
        // A crash between the owner-vault completion and mode flag write
        // preserves the completed proof. Retry performs a fresh readback,
        // never a new D1 commit or a replacement of the original ACK.
        const pivotGrant = await unlockVaultForOwner('guest');
        try {
            const source = (await readLocal('guest'))!;
            useAppStore.setState({ userData: source.data, dataOwner: 'guest' });
            markTabSnapshotClean(captureSession(), source.data);
            // The test runner supplies an own-property Storage mock rather than
            // the browser Storage prototype. Preserve its implementation for other writes.
            const storageWrite = vi.mocked(localStorage.setItem);
            const setItem = storageWrite.getMockImplementation()!;
            storageWrite.mockImplementation((key, value) => {
                if (key === 'logbook_is_guest' && value === 'false') throw new Error('Synthetic pivot interruption');
                setItem(key, value);
            });
            try {
                await expect(inspectKindeGuestReconciliationCandidate({
                    ...request, send: mockedAccess(true, 3), resumeForBatchId: batchId,
                    selectAccountAfterReadback: true,
                })).rejects.toThrow(/Browser storage write failed/);
                expect(localStorage.getItem('logbook_is_guest')).toBe('true');
            } finally { storageWrite.mockImplementation(setItem); }
            if (advanceAt === 'after-pivot-crash') advancePeer();
            const result = await inspectKindeGuestReconciliationCandidate({
                ...request, send: mockedAccess(true, 3), resumeForBatchId: batchId,
                selectAccountAfterReadback: true,
            });
            expect(result.accountModeSelected).toBe(true);
        } finally { pivotGrant.release(); }
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        const completion = await inspectKindeGuestImportCompletionLocal({
            expected: principal, stillCurrent: () => true,
        });
        expect(completion).toMatchObject({
            batchId: f.committed.batchId, d1Revision: f.control.revision,
            reconciliation: { batchId, d1Revision: receiptRevision, lastSeq },
        });
        expect(completion?.reconciliation?.readbackRevision).toBe(
            revision > receiptRevision ? revision : undefined,
        );
        const completedGrant = await unlockVaultForOwner(OWNER);
        try {
            const saved = (await readLocal(OWNER))!;
            expect(saved.data.history?.some(item => item.id === 'peer-workout')).toBe(peerActive);
            expect(saved.baseline.history).toEqual(saved.data.history);
        } finally { completedGrant.release(); }
        expect(f.commit).toHaveBeenCalledTimes(2);
        expect(await get(guestKey)).toBe(f.lateGuestCopy);
        expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
    });
});
