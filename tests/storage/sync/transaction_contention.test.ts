import 'fake-indexeddb/auto';
import { vi } from 'vitest';

// Check write contention against real IndexedDB transactions,
// independently of the shared jsdom test adapter.
vi.unmock('idb-keyval');
import { beforeEach, describe, expect, it } from 'vitest';
import { UserDataSchema } from '../../../src/lib/schema';
import type { UserData } from '../../../src/types';

describe('Transaction contention', () => {
    beforeEach(async () => {
        // Re-import after resetting the graph so production modules use the
        // genuine IndexedDB implementation rather than the UI adapter.
        vi.resetModules();
        const { clear } = await import('idb-keyval');
        await clear();
        localStorage.clear();
        const { lockAllVaults } = await import('../../../src/lib/sync/secureArchiveSession');
        lockAllVaults();
    });

    it('keeps every concurrent commit in order', async () => {
        const { commitLocal, initializeLocal, readLocal } = await import('../../../src/lib/sync/localRepository');
        const { createAndMigrateVault } = await import('../../../src/lib/sync/secureArchiveMigration');
        await createAndMigrateVault('user:a');
        const base = UserDataSchema.parse({}) as unknown as UserData;
        await initializeLocal('user:a', base);

        const data1 = UserDataSchema.parse({ profile: { height: '170' } }) as unknown as UserData;
        const data2 = UserDataSchema.parse({ profile: { height: '170', gender: 'M' } }) as unknown as UserData;
        const data3 = UserDataSchema.parse({ profile: { height: '171', gender: 'M' } }) as unknown as UserData;

        // Perform concurrent commits
        await Promise.all([
            commitLocal('user:a', data1, base),
            commitLocal('user:a', data2, base),
            commitLocal('user:a', data3, base)
        ]);

        const finalState = await readLocal('user:a');
        expect(finalState).toBeDefined();
        if (!finalState) throw new Error('The durable envelope was not created');

        // Three distinct intents must pass through the IDB transaction queue.
        expect(finalState.revision).toBe(3);
        expect(finalState.data.profile?.height).toBe('171');
        expect(finalState.data.profile?.gender).toBe('M');

        // Re-read the serialized envelope rather than accepting the Promise results
        // or a potentially optimistic in-memory view as proof of persistence.
        const reopened = await readLocal('user:a');
        expect(reopened?.data).toEqual(finalState.data);
    });
});
