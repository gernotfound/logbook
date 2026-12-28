import { afterEach, describe, expect, it, vi } from 'vitest';
import { deviceKey, WORKOUT_GRANT_NAME } from '../sync/deviceStorageKeys';
import { requiresKindeStorageRecheck, withKindeOnlineEditConnection } from './kindeBrowserLifecycle';
import { KINDE_SIGN_OUT_REQUEST } from './kindeSignOutRequest';

afterEach(() => { vi.restoreAllMocks(); });

describe('changes seen from another tab', () => {
    const changed = (key: string | null) => requiresKindeStorageRecheck(new StorageEvent('storage', { key }));

    it('ignores the workout permission, which every opening rewrites', () => {
        expect(changed(deviceKey(WORKOUT_GRANT_NAME, 'user:k_' + 'A'.repeat(43)))).toBe(false);
    });

    it('ignores a sign-out request, which precedes its answer', () => {
        expect(changed(KINDE_SIGN_OUT_REQUEST)).toBe(false);
    });

    it('checks again after any other change and after a complete clearing', () => {
        expect(changed('logbook:altro')).toBe(true);
        expect(changed(null)).toBe(true);
    });
});

describe('bulk edit under one connection', () => {
    const offline = () => { window.dispatchEvent(new Event('offline')); };

    it('stays interrupted after a disconnection, even when the network is back', async () => {
        await withKindeOnlineEditConnection(async connected => {
            expect(connected()).toBe(true);
            offline();
            expect(connected()).toBe(false);
        });
        await withKindeOnlineEditConnection(async connected => {
            const line = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
            expect(connected()).toBe(false);
            line.mockReturnValue(true);
            expect(connected()).toBe(false);
        });
    });

    it('is not connected when it starts without the network', async () => {
        const line = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
        await withKindeOnlineEditConnection(async connected => {
            line.mockReturnValue(true);
            expect(connected()).toBe(false);
        });
    });

    it('stops listening at the end, also after a failure', async () => {
        const removed = vi.spyOn(window, 'removeEventListener');
        await expect(withKindeOnlineEditConnection(async () => { throw new Error('interrotto'); })).rejects.toThrow('interrotto');
        expect(removed).toHaveBeenCalledWith('offline', expect.any(Function));
    });
});
