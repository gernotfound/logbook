import 'fake-indexeddb/auto';
import { get, set, del } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
import { readLocal } from '../sync/localArchiveBootstrap';
import * as checkpointBridge from '../sync/kindeCandidateCheckpointBridge';
import type { CloudReplicaBatch } from '../sync/cloudReplicaTransport';
import { deliverKindeGuestImportD1Batch } from './kindeCandidateGuestTransferD1Delivery';
import { inspectKindeGuestImportD1Readback } from './kindeCandidateGuestTransferD1Readback';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { lockAllVaults, unlockVaultForOwner } from '../sync/secureArchiveSession';
import { vaultControlMirrorId } from '../sync/secureArchiveControlRecovery';
import { stageKindeGuestAccountEscrow } from './kindeCandidateGuestTransferAccountEscrow';
import { registerKindeGuestEscrowFixture, UID, OWNER, ESCROW_KEY, cookie, guestKey, principal, mockedAccess, stageGuestMarker, escrowRequest, preparedGuestD1Batch } from './kindeCandidateGuestTransferAccountEscrowFixture';

registerKindeGuestEscrowFixture();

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
        const { commit, ciphertext, guestCopy } = await preparedGuestD1Batch();
        await set(guestKey, 'tlb-sealed:v1:modified-after-import');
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
                    await set(guestKey, 'tlb-sealed:v1:guest-resealed-during-final-access');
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
            ? f.guestCopy : 'tlb-sealed:v1:guest-resealed-during-final-access');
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
        const { commit, guestCopy } = await preparedGuestD1Batch();
        const originalCommit = commit.getMockImplementation()!;
        commit.mockImplementationOnce(async (batch: CloudReplicaBatch, csrf: string) => {
            const result = await originalCommit(batch, csrf);
            await set(guestKey, 'tlb-sealed:v1:guest-resealed-during-commit');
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
