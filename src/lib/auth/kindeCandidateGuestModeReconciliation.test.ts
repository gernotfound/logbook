import 'fake-indexeddb/auto';
import equal from 'fast-deep-equal';
import type { CloudReplicaBatch, CloudReplicaCommitOutcome } from '../sync/cloudReplicaTransport';
import { restageUncommittedCloudflareDelivery } from '../sync/cloudReplicaDeliveryRecovery';
import { readAccountCloudDocument } from '../sync/cloudDocumentRead';
import { reconcileCloudflareDeliveryReceiptOnly, resumeCloudflareDelivery } from '../sync/cloudReplicaDurableDelivery';
import * as transportModule from '../sync/cloudReplicaTransport';
import { get, set } from 'idb-keyval';
import { prepareEncryptedDocumentChanges } from '../sync/cloudMergeEngine';
import { diffDocuments, parseSyncMeta } from '../sync/semanticProjection';
import { describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../store/useAppStore';
import { readLocal } from '../sync/localArchiveBootstrap';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import { inspectKindeGuestReconciliationCandidate } from './kindeCandidateGuestReconciliationInspection';
import { lockAllVaults, unlockVaultForOwner } from '../sync/secureArchiveSession';
import { assertGuestTransferDeviceWriteAllowed } from '../sync/guestKindeTransferMutationFence';
import { captureSession, isActiveGuestSession } from '../sync/session';
import { markTabSnapshotClean } from '../sync/tabSnapshotCausality';
import { inspectKindeGuestImportCompletionLocal } from './kindeCandidateGuestTransferCompletion';
import { advanceLocalConsentRevisionIfClean } from '../sync/localConsentReconciliation';
import { adoptReplicaCheckpoint } from '../sync/localReplicaCheckpoint';
import { stageCloudflareReplicaClaim } from '../sync/cloudReplicaClaimRecovery';
import { stageCloudflareReplicaRetirement } from '../sync/cloudReplicaRetirementRecovery';
import { reopenKindeGuestViewForReconciliation,
    reopenOriginalKindeGuestViewCandidate } from './kindeCandidateGuestModeRecovery';
import { registerKindeGuestEscrowFixture, OWNER, ESCROW_KEY, cookie, guestKey,
    principal, mockedAccess, preparedGuestD1Readback, preparedGuestPartialD1Readback,
    reply } from './kindeCandidateGuestTransferAccountEscrowFixture';

registerKindeGuestEscrowFixture();

async function divergentAccount(partial = false, unchangedLateBusiness = false, extraGuestMonths = 10) {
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

describe('candidate guest mode recovery after divergent D1 import', () => {
    it.each([false, true])('reopens the original generation from an authenticated D1 readback (partial=%s)', async (partial) => {
        const f = await divergentAccount(partial);
        await expect(reopenOriginalKindeGuestViewCandidate()).rejects.toThrow();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');

        await expect(reopenKindeGuestViewForReconciliation(f.request)).resolves.toEqual({
            kind: 'original-guest-mode-restored-reload-required',
            generation: f.escrow.handoff.guestGeneration,
            intentId: f.escrow.handoff.intentId,
        });
        expect(f.controlRead).toHaveBeenCalledTimes(2);
        expect(f.witness).toHaveBeenCalledOnce();
        expect(f.commit).toHaveBeenCalledOnce();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(isActiveGuestSession()).toBe(true);
        // Drop in-memory keys as a reload would. The ordinary guest local
        // read can reopen the same ciphertext but the reservation denies edits.
        lockAllVaults();
        const grant = await unlockVaultForOwner('guest');
        try {
            expect((await readLocal('guest'))?.data.profile?.height).toBe('184');
            expect(() => assertGuestTransferDeviceWriteAllowed('guest')).toThrow();
            const access = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie, send: mockedAccess(true, 2),
            });
            expect(access.historicalD1Readback).toEqual({
                d1Revision: f.control.revision, coverage: partial ? 'prefix' : 'complete',
            });
        } finally {
            grant.release();
        }

        expect(await get(guestKey)).toBe(f.lateGuestCopy);
        expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
        const accountGrant = await unlockVaultForOwner(OWNER);
        try {
            expect(await readLocal(OWNER)).toEqual({
                ...f.priorAccount, revision: f.priorAccount.revision + 1,
                guestKindeReconciliationProof: expect.objectContaining({
                    intentId: f.escrow.handoff.intentId,
                    d1Revision: f.control.revision,
                    coverage: partial ? 'prefix' : 'complete',
                }),
            });
        } finally {
            accountGrant.release();
        }
    });

    it('finalizes a resealed but unchanged guest without inventing a new D1 receipt', async () => {
        const f = await divergentAccount(false, true);
        const resealed = f.lateGuestCopy;
        await reopenKindeGuestViewForReconciliation(f.request);
        const transport = transportModule.createCloudflareReplicaTransport(mockedAccess(false, 1));
        vi.mocked(transportModule.createCloudflareReplicaTransport).mockReturnValue({ ...transport,
            scanAll: vi.fn().mockResolvedValue({ revision: f.control.revision, fenceEpoch: 1, consentRevision: 1,
                documents: f.committed.documents.map(item => ({ ...item, revision: f.control.revision })) }),
        });
        const grant = await unlockVaultForOwner('guest');
        try {
            const source = (await readLocal('guest'))!;
            useAppStore.setState({ userData: source.data, dataOwner: 'guest' });
            markTabSnapshotClean(captureSession(), source.data);
            const request = { stillCurrent: () => true, browserCookies: cookie, verifyCurrentD1Checkpoint: true };
            const observed = await inspectKindeGuestReconciliationCandidate({ ...request, send: mockedAccess(true, 2) });
            expect(observed.comparison.kind).toBe('business-identical');
            expect(observed.guestCiphertextMatchesEscrow).toBe(false);
            expect(observed.currentD1Checkpoint?.comparison.independentGuestChanges).toBe(0);
            const digest = observed.currentD1Checkpoint!.checkpointDigest;
            const storageWrite = vi.mocked(localStorage.setItem);
            const setItem = storageWrite.getMockImplementation()!;
            storageWrite.mockImplementation((key, value) => {
                if (key === 'logbook_is_guest' && value === 'false') throw new Error('Synthetic pivot interruption');
                setItem(key, value);
            });
            try {
                await expect(inspectKindeGuestReconciliationCandidate({ ...request, send: mockedAccess(true, 2),
                    selectEquivalentForCheckpointDigest: digest })).rejects.toThrow(/Browser storage write failed/);
                expect(localStorage.getItem('logbook_is_guest')).toBe('true');
            } finally { storageWrite.mockImplementation(setItem); }
            const result = await inspectKindeGuestReconciliationCandidate({ ...request, send: mockedAccess(true, 2),
                selectEquivalentForCheckpointDigest: digest });
            expect(result.accountModeSelected).toBe(true);
        } finally { grant.release(); }
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        const completion = await inspectKindeGuestImportCompletionLocal({ expected: principal, stillCurrent: () => true });
        expect(completion).toMatchObject({ batchId: f.committed.batchId, d1Revision: f.control.revision,
            equivalentGuestCiphertextDigest: expect.stringMatching(/^[0-9a-f]{64}$/) });
        expect(completion?.reconciliation).toBeUndefined();
        const accountGrant = await unlockVaultForOwner(OWNER);
        try {
            const account = (await readLocal(OWNER))!;
            expect(account.guestKindeD1Acknowledgement).toEqual(f.priorAccount.guestKindeD1Acknowledgement);
            expect(account.pending).toEqual([]);
            expect(account.cloudflareDelivery).toBeUndefined();
        } finally { accountGrant.release(); }
        expect(f.commit).toHaveBeenCalledOnce();
        expect(await get(guestKey)).toBe(resealed);
        expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
    });

    it('drops the historical readback after the same account receives a different session', async () => {
        const f = await divergentAccount();
        await reopenKindeGuestViewForReconciliation(f.request);
        const guestGrant = await unlockVaultForOwner('guest');
        try {
            const comparison = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: () => '__Host-logbook_csrf=' + 'I'.repeat(43),
                send: mockedAccess(true, 2),
            });
            expect(comparison.historicalD1Readback).toBeUndefined();
            expect(comparison.guestCiphertextMatchesEscrow).toBe(false);
        } finally {
            guestGrant.release();
        }
    });

    it('drops the historical readback when account business changes at the same local revision', async () => {
        const f = await divergentAccount();
        await reopenKindeGuestViewForReconciliation(f.request);
        const accountGrant = await unlockVaultForOwner(OWNER);
        try {
            await updateArchiveRecord<LocalEnvelope>(OWNER, saved => {
                if (!saved) throw new Error('Missing fixture account');
                return { ...saved, data: { ...saved.data, profile: { ...saved.data.profile, height: '185' } } };
            });
        } finally {
            accountGrant.release();
        }
        const guestGrant = await unlockVaultForOwner('guest');
        try {
            const comparison = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie, send: mockedAccess(true, 2),
            });
            expect(comparison.historicalD1Readback).toBeUndefined();
        } finally {
            guestGrant.release();
        }
    });

    it('drops the historical readback when the guest ciphertext is replaced', async () => {
        const f = await divergentAccount();
        await reopenKindeGuestViewForReconciliation(f.request);
        await set(guestKey, f.guestCopy);
        const guestGrant = await unlockVaultForOwner('guest');
        try {
            const comparison = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie, send: mockedAccess(true, 2),
            });
            expect(comparison.historicalD1Readback).toBeUndefined();
            expect(comparison.guestCiphertextMatchesEscrow).toBe(true);
        } finally {
            guestGrant.release();
        }
    });

    it('does not restore the guest using an old ACK after the D1 checkpoint has advanced', async () => {
        const f = await divergentAccount();
        f.controlRead.mockResolvedValueOnce({ ...f.control, revision: f.control.revision + 1 });
        await expect(reopenKindeGuestViewForReconciliation(f.request)).rejects.toThrow();
        expect(f.witness).not.toHaveBeenCalled();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(await get(guestKey)).toBe(f.lateGuestCopy);
        expect(await get('logbook:v2:' + OWNER)).toBe(f.accountBytes);
        expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
    });

    it('does not restore a guest under a session that lost the original Kinde intent', async () => {
        const f = await divergentAccount();
        f.witness.mockResolvedValueOnce(reply({ status: 'unmatched' }));
        await expect(reopenKindeGuestViewForReconciliation(f.request)).rejects.toThrow();
        expect(f.witness).toHaveBeenCalledOnce();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(await get(guestKey)).toBe(f.lateGuestCopy);
        expect(await get('logbook:v2:' + OWNER)).toBe(f.accountBytes);
    });

    it('keeps account mode if another tab changes the guest after the D1 proof', async () => {
        const f = await divergentAccount();
        f.witness.mockImplementationOnce(async () => {
            await set(guestKey, f.guestCopy);
            return reply({ status: 'matched', uid: principal.uid, fenceEpoch: principal.fenceEpoch });
        });
        await expect(reopenKindeGuestViewForReconciliation(f.request)).rejects.toThrow();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(await get('logbook:v2:' + OWNER)).toBe(f.accountBytes);
        expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
    });
    it.each([false, true])('authenticates current D1 documents and persists only checkpoint evidence (advanced=%s)', async (advanced) => {
        const f = await divergentAccount();
        await reopenKindeGuestViewForReconciliation(f.request);
        const accountBytes = await get('logbook:v2:' + OWNER);
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        const revision = f.control.revision + (advanced ? 1 : 0);
        f.controlRead.mockResolvedValue({ ...f.control, revision });
        const transport = transportModule.createCloudflareReplicaTransport(mockedAccess(false, 1));
        vi.mocked(transportModule.createCloudflareReplicaTransport).mockReturnValue({ ...transport,
            scanAll: vi.fn().mockResolvedValue({ revision, fenceEpoch: 1, consentRevision: 1,
                documents: f.committed.documents.map(item => ({ ...item, revision })) }),
        });
        const grant = await unlockVaultForOwner('guest');
        try {
            const observed = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie,
                send: mockedAccess(true, 2), verifyCurrentD1Checkpoint: true,
            });
            expect(observed.historicalD1Readback).toMatchObject({
                d1Revision: f.control.revision, coverage: 'complete',
            });
            expect(observed.currentD1Checkpoint).toMatchObject({
                revision, documentCount: f.committed.documents.length,
                comparison: { kind: 'no-collisions', independentGuestChanges: 1 },
                checkpointDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
            });
            const reloaded = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie, send: mockedAccess(true, 2),
            });
            expect(reloaded.currentD1Checkpoint).toBeUndefined();
            expect(reloaded.savedD1Checkpoint).toEqual(observed.currentD1Checkpoint);
        } finally {
            grant.release();
        }
        expect(f.controlRead).toHaveBeenCalledTimes(4);
        expect(f.commit).toHaveBeenCalledOnce();
        expect(await get('logbook:v2:' + OWNER)).not.toBe(accountBytes);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        const accountGrant = await unlockVaultForOwner(OWNER);
        try {
            expect(await readLocal(OWNER)).toMatchObject({
                ...f.priorAccount, revision: f.priorAccount.revision + 2,
                guestKindeReconciliationProof: expect.objectContaining({
                    currentCheckpoint: expect.objectContaining({ revision }),
                }),
            });
        } finally { accountGrant.release(); }
    });

    it.each([
        ['185', 'conflicts', 'conflictingGuestChanges'],
        ['184', 'no-collisions', 'alreadyPresentInCloud'],
        ['restore', 'causal-review-required', 'causallyUncertainGuestChanges'],
    ] as const)('compares a real subsequent D1 edit (%s)', async (height, kind, count) => {
        const f = await divergentAccount();
        await reopenKindeGuestViewForReconciliation(f.request);
        const original = f.documents.get('')!;
        const root = original.business;
        const adk = new Uint8Array(32).fill(37);
        const actor = 's01';
        const writer = { slot: actor, replicaId: 'independent-test-replica',
            generation: 1, seq: 1, consentRevision: 1 };
        const before = new Map([['', root]]);
        const edited = { ...root, profile: { ...root.profile as object,
            height: height === 'restore' ? '185' : height } };
        const remote = new Map(f.committed.documents.map(item => [item.path, item.document]));
        const originalClock = parseSyncMeta(original.sync).clock;
        const ops = diffDocuments(before, new Map([['', edited]]), actor, 1,
            { ...originalClock, [actor]: 1 });
        let result = prepareEncryptedDocumentChanges(principal.uid, ops, remote,
            {}, writer, adk);
        if (height === 'restore') {
            const restoreOps = diffDocuments(result.documents, before, actor, 2,
                { ...result.syncMeta[''].clock, [actor]: 2 });
            result = prepareEncryptedDocumentChanges(principal.uid, restoreOps,
                result.sealedDocuments, {}, { ...writer, seq: 2 }, adk);
        }
        adk.fill(0);
        const revision = f.control.revision + (height === 'restore' ? 2 : 1);
        f.controlRead.mockResolvedValue({ ...f.control, revision });
        const transport = transportModule.createCloudflareReplicaTransport(mockedAccess(false, 1));
        vi.mocked(transportModule.createCloudflareReplicaTransport).mockReturnValue({ ...transport,
            scanAll: vi.fn().mockResolvedValue({ revision, fenceEpoch: 1, consentRevision: 1,
                documents: f.committed.documents.map(item => ({
                    ...item, revision: item.path === '' ? revision : f.control.revision,
                    document: item.path === '' ? result.sealedDocuments.get('')! : item.document,
                })) }),
        });
        const guestGrant = await unlockVaultForOwner('guest');
        try {
            const observation = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie,
                send: mockedAccess(true, 2), verifyCurrentD1Checkpoint: true,
            });
            expect(observation.currentD1Checkpoint?.comparison).toMatchObject({
                kind, independentGuestChanges: 0, [count]: 1,
            });
        } finally { guestGrant.release(); }
        expect(f.commit).toHaveBeenCalledOnce();
        expect(await get(guestKey)).toBe(f.lateGuestCopy);
        expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
    });

    it('never classifies an acknowledged prefix as a complete merge ancestor', async () => {
        const f = await divergentAccount(true);
        await reopenKindeGuestViewForReconciliation(f.request);
        const transport = transportModule.createCloudflareReplicaTransport(mockedAccess(false, 1));
        vi.mocked(transportModule.createCloudflareReplicaTransport).mockReturnValue({ ...transport,
            scanAll: vi.fn().mockResolvedValue({ revision: f.control.revision, fenceEpoch: 1,
                consentRevision: 1, documents: f.committed.documents.map(item => ({
                    ...item, revision: f.control.revision,
                })) }),
        });
        const grant = await unlockVaultForOwner('guest');
        try {
            const observation = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie,
                send: mockedAccess(true, 2), verifyCurrentD1Checkpoint: true,
            });
            expect(observation.currentD1Checkpoint?.comparison).toEqual({
                kind: 'incomplete-original', independentGuestChanges: 0,
                alreadyPresentInCloud: 0, conflictingGuestChanges: 0,
                causallyUncertainGuestChanges: 0,
            });
        } finally { grant.release(); }
        const accountGrant = await unlockVaultForOwner(OWNER);
        try {
            expect((await readLocal(OWNER))?.pending).toEqual(f.priorAccount.pending);
        } finally { accountGrant.release(); }
        expect(f.commit).toHaveBeenCalledOnce();
        expect(await get(guestKey)).toBe(f.lateGuestCopy);
    });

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

    it.each(['missing', 'invalid-ciphertext'] as const)(
        'rejects a %s confirmed document without changing any local ciphertext', async invalid => {
            const f = await divergentAccount();
            await reopenKindeGuestViewForReconciliation(f.request);
            const bytes = await Promise.all([get(guestKey), get('logbook:v2:' + OWNER), get(ESCROW_KEY)]);
            const transport = transportModule.createCloudflareReplicaTransport(mockedAccess(false, 1));
            const documents = f.committed.documents.map(item => ({ ...item, revision: f.control.revision }));
            vi.mocked(transportModule.createCloudflareReplicaTransport).mockReturnValue({ ...transport,
                scanAll: vi.fn().mockResolvedValue({ revision: f.control.revision, fenceEpoch: 1,
                    consentRevision: 1, documents: invalid === 'missing'
                        ? documents.filter(item => item.path !== '')
                        : documents.map(item => item.path === '' ? { ...item, document: null } : item),
                }),
            });
            const grant = await unlockVaultForOwner('guest');
            try {
                await expect(inspectKindeGuestReconciliationCandidate({
                    stillCurrent: () => true, browserCookies: cookie,
                    send: mockedAccess(true, 2), verifyCurrentD1Checkpoint: true,
                })).rejects.toThrow();
            } finally { grant.release(); }
            expect(await Promise.all([get(guestKey), get('logbook:v2:' + OWNER), get(ESCROW_KEY)])).toEqual(bytes);
            expect(f.commit).toHaveBeenCalledOnce();
        },
    );

    it('stages an explicit independent delta atomically without sending or replacing the original ACK', async () => {
        const f = await divergentAccount();
        await reopenKindeGuestViewForReconciliation(f.request);
        const transport = transportModule.createCloudflareReplicaTransport(mockedAccess(false, 1));
        vi.mocked(transportModule.createCloudflareReplicaTransport).mockReturnValue({ ...transport,
            scanAll: vi.fn().mockResolvedValue({ revision: f.control.revision, fenceEpoch: 1, consentRevision: 1,
                documents: f.committed.documents.map(item => ({ ...item, revision: f.control.revision })) }),
        });
        const grant = await unlockVaultForOwner('guest');
        try {
            const observed = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie,
                send: mockedAccess(true, 2), verifyCurrentD1Checkpoint: true,
            });
            const checkpoint = observed.currentD1Checkpoint!;
            await expect(inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie,
                send: mockedAccess(true, 2), verifyCurrentD1Checkpoint: true,
                stageForCheckpointDigest: 'f'.repeat(64),
            })).rejects.toThrow();
            const staged = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie,
                send: mockedAccess(true, 2), verifyCurrentD1Checkpoint: true,
                stageForCheckpointDigest: checkpoint.checkpointDigest,
            });
            expect(staged.reconciliationBatch).toMatchObject({
                baseRevision: f.control.revision, lastSeq: f.committed.lastSeq + 1,
            });
            const restored = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie, send: mockedAccess(true, 2),
            });
            expect(restored.reconciliationBatch).toEqual(staged.reconciliationBatch);
        } finally { grant.release(); }
        const accountGrant = await unlockVaultForOwner(OWNER);
        try {
            const account = (await readLocal(OWNER))!;
            expect(account.guestKindeD1Acknowledgement).toEqual(f.priorAccount.guestKindeD1Acknowledgement);
            expect(account.data.profile?.height).toBe('184');
            expect(account.pending.length).toBeGreaterThan(0);
            expect(account.cloudflareDelivery?.operations).toEqual(account.pending);
            expect(account.cloudflareDelivery?.batch.batchId).toBe(account.guestKindeReconciliationBatch?.batchId);
            expect(account.baseline).toEqual(f.priorAccount.baseline);
        } finally { accountGrant.release(); }
        expect(f.commit).toHaveBeenCalledOnce();
        expect(await get(guestKey)).toBe(f.lateGuestCopy);
        expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
    });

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

    it.each(['foreign-owner', 'regressed-revision'] as const)(
        'rejects a %s in the current D1 control', async invalid => {
            const f = await divergentAccount();
            await reopenKindeGuestViewForReconciliation(f.request);
            const bytes = await Promise.all([
                get(guestKey), get('logbook:v2:' + OWNER), get(ESCROW_KEY),
            ]);
            f.controlRead.mockResolvedValue(invalid === 'foreign-owner'
                ? { ...f.control, uid: 'k_' + 'B'.repeat(43) }
                : { ...f.control, revision: f.control.revision - 1 });
            const grant = await unlockVaultForOwner('guest');
            try {
                await expect(inspectKindeGuestReconciliationCandidate({
                    stillCurrent: () => true, browserCookies: cookie,
                    send: mockedAccess(true, 2), verifyCurrentD1Checkpoint: true,
                })).rejects.toThrow();
            } finally {
                grant.release();
            }
            expect(await Promise.all([
                get(guestKey), get('logbook:v2:' + OWNER), get(ESCROW_KEY),
            ])).toEqual(bytes);
        },
    );

    it('rejects control changes between the two read-only reads', async () => {
        const f = await divergentAccount();
        await reopenKindeGuestViewForReconciliation(f.request);
        const bytes = await Promise.all([
            get(guestKey), get('logbook:v2:' + OWNER), get(ESCROW_KEY),
        ]);
        f.controlRead.mockResolvedValueOnce(f.control)
            .mockResolvedValueOnce({ ...f.control, revision: f.control.revision + 1 });
        const transport = transportModule.createCloudflareReplicaTransport(mockedAccess(false, 1));
        vi.mocked(transportModule.createCloudflareReplicaTransport).mockReturnValue({ ...transport,
            scanAll: vi.fn().mockResolvedValue({ revision: f.control.revision,
                fenceEpoch: 1, consentRevision: 1,
                documents: f.committed.documents.map(item => ({ ...item, revision: f.control.revision })) }),
        });
        const grant = await unlockVaultForOwner('guest');
        try {
            await expect(inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie,
                send: mockedAccess(true, 2), verifyCurrentD1Checkpoint: true,
            })).rejects.toThrow();
        } finally {
            grant.release();
        }
        expect(await Promise.all([
            get(guestKey), get('logbook:v2:' + OWNER), get(ESCROW_KEY),
        ])).toEqual(bytes);
    });

    it('refuses to inspect current D1 if the persisted historical witness no longer matches', async () => {
        const f = await divergentAccount();
        await reopenKindeGuestViewForReconciliation(f.request);
        const accountGrant = await unlockVaultForOwner(OWNER);
        try {
            await updateArchiveRecord<LocalEnvelope>(OWNER, saved => {
                if (!saved) throw new Error('Missing fixture account');
                return { ...saved, data: {
                    ...saved.data, profile: { ...saved.data.profile, height: '185' },
                } };
            });
        } finally {
            accountGrant.release();
        }
        const guestGrant = await unlockVaultForOwner('guest');
        try {
            await expect(inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie,
                send: mockedAccess(true, 2), verifyCurrentD1Checkpoint: true,
            })).rejects.toThrow();
        } finally {
            guestGrant.release();
        }
        // Only the two reads made by the original D1 proof are present.
        expect(f.controlRead).toHaveBeenCalledTimes(2);
    });

});
