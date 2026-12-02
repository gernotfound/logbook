import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    assertNoOpenKindeCandidateRealmForSynchronousReload,
    isKindeCandidateReloadCurrent,
    registerKindeCandidateReloadGuard,
    verifyKindeCandidateReload,
} from '../../../src/lib/sync/kindeCandidateReloadFence';

const releases: Array<() => void> = [];
afterEach(() => {
    while (releases.length) releases.pop()?.();
});

const register = (guard: Parameters<typeof registerKindeCandidateReloadGuard>[0]) => {
    const release = registerKindeCandidateReloadGuard(guard);
    releases.push(release);
    return release;
};

describe('Kinde candidate PWA reload fence', () => {
    it('never treats a registered account vault as a legacy accountless page', async () => {
        const empty = await verifyKindeCandidateReload();
        expect(isKindeCandidateReloadCurrent(empty)).toBe(true);
        const verifyDurable = vi.fn().mockResolvedValue(undefined);
        const release = register({ current: () => true, verifyDurable });
        expect(isKindeCandidateReloadCurrent(empty)).toBe(false);
        expect(isKindeCandidateReloadCurrent(undefined)).toBe(false);
        expect(() => assertNoOpenKindeCandidateRealmForSynchronousReload()).toThrow();
        const active = await verifyKindeCandidateReload();
        expect(verifyDurable).toHaveBeenCalledOnce();
        expect(isKindeCandidateReloadCurrent(active)).toBe(true);
        release();
        release();
        expect(isKindeCandidateReloadCurrent(active)).toBe(false);
        expect(isKindeCandidateReloadCurrent(await verifyKindeCandidateReload())).toBe(true);
        expect(() => assertNoOpenKindeCandidateRealmForSynchronousReload()).not.toThrow();
    });

    it('fails closed on unreadable ciphertext or invalid session even with a matching epoch', async () => {
        let sessionValid = true;
        register({ current: () => sessionValid, verifyDurable: async () => {
            throw new Error('device key or IndexedDB failed');
        } });
        await expect(verifyKindeCandidateReload()).rejects.toThrow('device key or IndexedDB failed');
        sessionValid = false;
        await expect(verifyKindeCandidateReload()).rejects.toThrow();
        expect(isKindeCandidateReloadCurrent(undefined)).toBe(false);
    });

    it('rejects a realm close/replacement during the asynchronous durable readback', async () => {
        let entered!: () => void;
        let finish!: () => void;
        const started = new Promise<void>(resolve => { entered = resolve; });
        const pending = new Promise<void>(resolve => { finish = resolve; });
        const release = register({ current: () => true, verifyDurable: async () => {
            entered();
            await pending;
        } });
        const verification = verifyKindeCandidateReload();
        await started;
        release();
        const newer = register({ current: () => true, verifyDurable: async () => undefined });
        finish();
        await expect(verification).rejects.toThrow();
        expect(isKindeCandidateReloadCurrent(await verifyKindeCandidateReload())).toBe(true);
        newer();
    });

    it('requires every active owner realm to prove its own durable state', async () => {
        const first = vi.fn().mockResolvedValue(undefined);
        const second = vi.fn().mockRejectedValue(new Error('second owner storage unavailable'));
        register({ current: () => true, verifyDurable: first });
        register({ current: () => true, verifyDurable: second });
        await expect(verifyKindeCandidateReload()).rejects.toThrow('second owner storage unavailable');
        expect(first).toHaveBeenCalledOnce();
        expect(second).toHaveBeenCalledOnce();
    });

    it('rejects a write in progress without accepting an unrelated completed read', async () => {
        let busy = false;
        const read = vi.fn().mockResolvedValue(undefined);
        register({ current: () => !busy, verifyDurable: read });
        expect(isKindeCandidateReloadCurrent(await verifyKindeCandidateReload())).toBe(true);
        busy = true;
        expect(isKindeCandidateReloadCurrent(undefined)).toBe(false);
        await expect(verifyKindeCandidateReload()).rejects.toThrow();
        expect(read).toHaveBeenCalledOnce();
        busy = false;
        await expect(verifyKindeCandidateReload()).resolves.toEqual(expect.any(Number));
        expect(read).toHaveBeenCalledTimes(2);
    });
});
