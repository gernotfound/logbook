import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestDurableStorage } from '../../../src/lib/storageStatus';

const originalStorage = navigator.storage;
const setStorage = (value: unknown) => Object.defineProperty(navigator, 'storage', { value, configurable: true, writable: true });
const answers = (value: boolean) => vi.fn(async () => value);
const fails = () => vi.fn(async () => { throw new Error('refused'); });

describe('request to keep the data on the device', () => {
    afterEach(() => { setStorage(originalStorage); vi.restoreAllMocks(); });

    it.each([
        ['no storage manager', undefined],
        ['no status check', { persist: answers(true) }],
        ['no request', { persisted: answers(true) }],
    ])('is not supported with %s', async (_name, storage) => {
        setStorage(storage);
        await expect(requestDurableStorage()).resolves.toEqual({ supported: false, persistent: false });
    });

    it('does not ask again when already granted', async () => {
        const persist = answers(true);
        setStorage({ persisted: answers(true), persist, estimate: async () => ({ usage: 128, quota: 1024 }) });
        await expect(requestDurableStorage()).resolves.toEqual({ supported: true, persistent: true, usage: 128, quota: 1024 });
        expect(persist).not.toHaveBeenCalled();
    });

    it.each([true, false])('reports the browser decision: %s', async (granted) => {
        setStorage({ persisted: answers(false), persist: answers(granted) });
        await expect(requestDurableStorage()).resolves.toMatchObject({ supported: true, persistent: granted });
    });

    it.each([
        ['the check', { persisted: fails(), persist: answers(true) }],
        ['the request', { persisted: answers(false), persist: fails() }],
    ])('does not stop the app when %s fails', async (_name, storage) => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        setStorage(storage);
        await expect(requestDurableStorage()).resolves.toEqual({ supported: true, persistent: false });
        expect(log).toHaveBeenCalledOnce();
    });

    it('keeps the grant when only the space estimate fails', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        setStorage({ persisted: answers(true), persist: answers(true), estimate: fails() });
        await expect(requestDurableStorage()).resolves.toMatchObject({ supported: true, persistent: true });
    });
});
