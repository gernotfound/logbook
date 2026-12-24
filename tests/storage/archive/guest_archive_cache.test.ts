import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveUserDataToCache } from '../../../src/store/slices/createDataSlice';
import { readLocal } from '../../../src/lib/sync/localRepository';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import type { UserData } from '../../../src/types';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { idbStore } from '../../setup';

describe('guest archive cache', () => {
    beforeEach(() => prepareUnlockedTestArchive('guest'));
    afterEach(() => lockAllVaults());

    it('stores an encrypted owner envelope and refuses incidental cache deletion', async () => {
        const testData: UserData = {
            profile: { height: '176' },
            library: [],
            routines: [],
            history: [],
            nutrition: {},
            customFoods: [],
            activeWorkout: null,
        };

        await saveUserDataToCache(testData);
        const owner = 'guest';
        const storageKey = 'logbook:v2:' + owner;
        const ciphertext = idbStore[storageKey];
        // Short plaintext fragments may occur by chance in randomized base64url ciphertext.
        expect(ciphertext).toMatch(/^tlb-sealed:v1:[A-Za-z0-9_-]{32}\.[A-Za-z0-9_-]+$/);
        expect((await readLocal(owner))?.data.profile?.height).toBe('176');

        // A null cache update is not verified account deletion: keep ciphertext.
        await expect(saveUserDataToCache(null)).rejects.toThrow('percorso verificato di cancellazione');
        expect(idbStore[storageKey]).toBe(ciphertext);
        expect((await readLocal(owner))?.data.profile?.height).toBe('176');

        // The IndexedDB control mirror can outlive a lost localStorage primary.
        const controlKey = storageKey + ':secure-vault-control';
        const control = localStorage.getItem(controlKey);
        expect(control).not.toBeNull();
        localStorage.removeItem(controlKey);
        await expect(saveUserDataToCache(null)).rejects.toThrow('percorso verificato di cancellazione');
        expect(idbStore[storageKey]).toBe(ciphertext);
        localStorage.setItem(controlKey, control!);
        expect((await readLocal(owner))?.data.profile?.height).toBe('176');
    });
});
