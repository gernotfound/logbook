import { beforeEach, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({ ordinary: vi.fn(async (_owner: string) => {}) }));
vi.mock('../../../src/lib/_dbBase', () => {
    throw new Error('Legacy Firebase backend must not be loaded for ordinary local purge');
});
vi.mock('../../../src/lib/db/ordinaryAccountLocalPurge', () => ({
    purgeAllLocalUserData: boundary.ordinary,
}));
import { DB } from '../../../src/lib/db';

beforeEach(() => vi.clearAllMocks());

it('purges an account local archive without importing Firebase', async () => {
    const owner = 'user:k_' + 'C'.repeat(43);
    await expect(DB.purgeAllLocalUserData(owner)).resolves.toBeUndefined();
    expect(boundary.ordinary).toHaveBeenCalledExactlyOnceWith(owner);
});
