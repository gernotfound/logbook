import { beforeEach, expect, it, vi } from 'vitest';

const isolated = vi.hoisted(() => ({ purge: vi.fn(async (_owner: string) => {}) }));
vi.mock('../../../src/lib/_dbBase', () => {
    throw new Error('Legacy Firebase backend must not be loaded by local account purge');
});
vi.mock('../../../src/lib/db/completedAccountLocalPurge', () => ({
    purgeCompletedAccountLocalData: isolated.purge,
}));
import { DB } from '../../../src/lib/db';

beforeEach(() => vi.clearAllMocks());

it('routes server-confirmed local purge directly to the pure adapter without importing Firebase', async () => {
    const owner = 'user:k_' + 'C'.repeat(43);
    await expect(DB.purgeCompletedAccountLocalData(owner)).resolves.toBeUndefined();
    expect(isolated.purge).toHaveBeenCalledExactlyOnceWith(owner);
});
