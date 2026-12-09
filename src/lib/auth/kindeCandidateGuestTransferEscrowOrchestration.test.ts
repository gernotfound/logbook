import 'fake-indexeddb/auto';
import { get, set } from 'idb-keyval';
import { describe, expect, it } from 'vitest';
import { readLocal } from '../sync/localArchiveBootstrap';
import type { CloudReplicaBatch } from '../sync/cloudReplicaTransport';
import { deliverKindeGuestImportD1Batch } from './kindeCandidateGuestTransferD1Delivery';
import { runKindeGuestImportD1Candidate } from './kindeCandidateGuestTransferD1Orchestrator';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { unlockVaultForOwner } from '../sync/secureArchiveSession';
import { registerKindeGuestEscrowFixture, OWNER, ESCROW_KEY, cookie, guestKey, principal, mockedAccess, preparedGuestD1Batch, preparedGuestD1Orchestration } from './kindeCandidateGuestTransferAccountEscrowFixture';

registerKindeGuestEscrowFixture();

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
            await set(guestKey, 'tlb-sealed:v1:concurrent-guest-after-first-ack');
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
        await set(guestKey, 'tlb-sealed:v1:guest-resealed-by-other-tab');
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
