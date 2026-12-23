import { beforeEach, expect, it, vi } from 'vitest';

const isolated = vi.hoisted(() => ({
    ordinary: vi.fn(async (_owner: string) => {}),
    completed: vi.fn(async (_owner: string) => {}),
}));
vi.mock('../../fixtures/accountReplica/_dbBase', () => {
    throw new Error('Purge locale non deve caricare il backend Account');
});
vi.mock('../../fixtures/accountReplica/db/ordinaryAccountLocalPurge', () => ({
    purgeAllLocalUserData: isolated.ordinary,
}));
vi.mock('../../../src/lib/db/completedAccountLocalPurge', () => ({
    purgeCompletedAccountLocalData: isolated.completed,
}));

import { DB } from '../../fixtures/accountReplica/db';

beforeEach(() => vi.resetAllMocks());

it('routes ordinary account purge to the sole local adapter without Account import', async () => {
    const owner = 'user:k_' + 'C'.repeat(43);
    await expect(DB.purgeAllLocalUserData(owner)).resolves.toBeUndefined();
    expect(isolated.ordinary).toHaveBeenCalledExactlyOnceWith(owner);
    expect(isolated.completed).not.toHaveBeenCalled();
});

it('routes server-confirmed account purge to a distinct local adapter without Account import', async () => {
    const owner = 'user:k_' + 'D'.repeat(43);
    await expect(DB.purgeCompletedAccountLocalData(owner)).resolves.toBeUndefined();
    expect(isolated.completed).toHaveBeenCalledExactlyOnceWith(owner);
    expect(isolated.ordinary).not.toHaveBeenCalled();
});
