import 'fake-indexeddb/auto';
import { clear, get, set } from 'idb-keyval';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    recoverKindeCandidateDeletion, rememberKindeCandidateDeletion,
} from '../../../src/lib/auth/kindeCandidateAccountDeletion';
import { isLocalPurgePending } from '../../../src/lib/sync/localPurgeFence';

const uid = 'k_' + 'A'.repeat(43);
const otherOwner = 'user:k_' + 'B'.repeat(43);
const owner = 'user:' + uid;
const ownerArchive = 'logbook:v2:' + owner;
const otherArchive = 'logbook:v2:' + otherOwner;
const guestArchive = 'logbook:v2:guest';
const ownerSnapshot = ownerArchive + ':draft';
const otherSnapshot = otherArchive + ':draft';
const markerKey = 'logbook:kinde-account-deletion:v1';
const bindingHeader = 'x-logbook-deletion-receipt-binding';
const binding = 'ab'.repeat(32);
const receipt = { state: 'complete', receipt: binding.slice(0, 16), completedAtMs: 42 };
const archiveBytes = 'synthetic encrypted bytes';

function json(body: unknown, status = 200, bound = false) {
    return Response.json(body, { status, headers: {
        'cache-control': 'no-store',
        ...(bound && { [bindingHeader]: binding }),
    } });
}

function recovery(send: typeof fetch, browserCookies: () => string = () => '') {
    return recoverKindeCandidateDeletion({ stillCurrent: () => true, browserCookies, send });
}

beforeEach(async () => {
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, options: unknown, callback?: () => unknown) => {
        const run = typeof options === 'function' ? options : callback;
        if (!run) throw new Error('Missing test lock callback');
        return run();
    } } });
    localStorage.clear();
    await clear();
    await Promise.all([ownerArchive, otherArchive, guestArchive].map(key => set(key, archiveBytes)));
    localStorage.setItem(ownerSnapshot, archiveBytes);
    localStorage.setItem(otherSnapshot, archiveBytes);
});

afterEach(() => vi.unstubAllGlobals());

describe('Kinde terminal deletion and device archive', () => {
    it('removes only the original owner after a bound terminal receipt and signed-out proof', async () => {
        await rememberKindeCandidateDeletion(uid, binding, () => true);
        const send = vi.fn<typeof fetch>().mockResolvedValueOnce(json(receipt, 200, true))
            .mockResolvedValueOnce(json({ error: 'unauthorized' }, 401));
        await expect(recovery(send)).resolves.toEqual({ receipt, localPurgePerformed: true });
        expect(send).toHaveBeenNthCalledWith(1, '/api/auth/kinde/deletion/status', expect.objectContaining({
            method: 'GET', headers: { Accept: 'application/json', [bindingHeader]: binding },
        }));
        expect(send).toHaveBeenNthCalledWith(2, '/api/auth/session', expect.objectContaining({ method: 'POST' }));
        expect(await get(ownerArchive)).toBeUndefined();
        expect(await get(otherArchive)).toBe(archiveBytes);
        expect(await get(guestArchive)).toBe(archiveBytes);
        expect(localStorage.getItem(ownerSnapshot)).toBeNull();
        expect(localStorage.getItem(otherSnapshot)).toBe(archiveBytes);
        expect(localStorage.getItem(markerKey)).toBeNull();
        expect(isLocalPurgePending(owner)).toBe(true);
    });

    it('keeps the archive when no local attempt exists even if status says complete', async () => {
        await expect(recovery(async () => json(receipt))).resolves.toEqual({ receipt, localPurgePerformed: false });
        expect(await get(ownerArchive)).toBe(archiveBytes);
    });

    it('retains the original marker if a complete response lacks its binding', async () => {
        await rememberKindeCandidateDeletion(uid, binding, () => true);
        const marker = localStorage.getItem(markerKey);
        await expect(recovery(async () => json(receipt))).rejects.toThrow();
        expect(await get(ownerArchive)).toBe(archiveBytes);
        expect(localStorage.getItem(markerKey)).toBe(marker);
        expect(isLocalPurgePending(owner)).toBe(false);
    });

    it('retains the original marker while D1 reports processing', async () => {
        await rememberKindeCandidateDeletion(uid, binding, () => true);
        const marker = localStorage.getItem(markerKey);
        const progress = { state: 'processing', receipt: binding.slice(0, 16) };
        const send = vi.fn<typeof fetch>().mockResolvedValue(json(progress));
        await expect(recovery(send)).resolves.toEqual({ receipt: progress, localPurgePerformed: false });
        expect(send).toHaveBeenCalledOnce();
        expect(await get(ownerArchive)).toBe(archiveBytes);
        expect(localStorage.getItem(markerKey)).toBe(marker);
    });

    it('purges the deleted owner even if logout left the previous CSRF cookie', async () => {
        await rememberKindeCandidateDeletion(uid, binding, () => true);
        const leftover = () => '__Host-logbook_csrf=' + 'A'.repeat(43);
        const send = vi.fn<typeof fetch>().mockResolvedValueOnce(json(receipt, 200, true))
            .mockResolvedValueOnce(json({ error: 'unauthorized' }, 401));
        await expect(recovery(send, leftover)).resolves.toEqual({ receipt, localPurgePerformed: true });
        expect(await get(ownerArchive)).toBeUndefined();
        expect(localStorage.getItem(markerKey)).toBeNull();
    });

    it('does not erase when the browser signs into another account while checking the receipt', async () => {
        await rememberKindeCandidateDeletion(uid, binding, () => true);
        let cookies = '';
        await expect(recovery(async () => {
            cookies = '__Host-logbook_csrf=' + 'A'.repeat(43);
            return json(receipt, 200, true);
        }, () => cookies)).rejects.toThrow();
        expect(await get(ownerArchive)).toBe(archiveBytes);
        expect(await get(otherArchive)).toBe(archiveBytes);
        expect(isLocalPurgePending(owner)).toBe(false);
    });

    it('keeps every deletion receipt and purges only the archive bound to a completed one', async () => {
        const otherUid = 'k_' + 'B'.repeat(43);
        const otherBinding = 'cd'.repeat(32);
        await rememberKindeCandidateDeletion(uid, binding, () => true);
        await rememberKindeCandidateDeletion(otherUid, otherBinding, () => true);
        const marker = localStorage.getItem(markerKey);
        expect(marker).toContain(binding);
        expect(marker).toContain(otherBinding);
        const send = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
            if (String(input) === '/api/auth/session') return json({ error: 'unauthorized' }, 401);
            const headers = new Headers(init?.headers);
            const requested = headers.get(bindingHeader);
            if (requested === binding) return json(receipt, 200, true);
            if (requested === otherBinding) {
                return json({ state: 'processing', receipt: otherBinding.slice(0, 16) });
            }
            return json({ error: 'deletion-receipt-not-found' }, 404);
        });
        const result = await recovery(send);
        expect(result.localPurgePerformed).toBe(true);
        expect(await get(ownerArchive)).toBeUndefined();
        expect(await get(otherArchive)).toBe(archiveBytes);
        expect(localStorage.getItem(markerKey)).toContain(otherBinding);
        expect(localStorage.getItem(markerKey)).not.toContain(binding);
    });

    it('does not erase while the guest owns local storage', async () => {
        await rememberKindeCandidateDeletion(uid, binding, () => true);
        localStorage.setItem('logbook_is_guest', 'true');
        const send = vi.fn<typeof fetch>().mockResolvedValueOnce(json(receipt, 200, true))
            .mockResolvedValueOnce(json({ error: 'unauthorized' }, 401));
        await expect(recovery(send)).rejects.toThrow();
        expect(await get(ownerArchive)).toBe(archiveBytes);
        expect(await get(guestArchive)).toBe(archiveBytes);
        expect(isLocalPurgePending(owner)).toBe(false);
    });
});
