import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertPurgeIdentitySafe } from '../../../src/lib/db/ownerPurgeIdentityFence';

const ACCOUNT = 'user:k_' + 'A'.repeat(43);

function storage(values: Record<string, string> = {}) {
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => values[key] ?? null,
    });
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('local purge ownership fence', () => {
    it('refuses an account purge while a guest owns the shared device state', () => {
        storage({ logbook_is_guest: 'true' });
        expect(() => assertPurgeIdentitySafe(ACCOUNT, false)).toThrow('Un altro account');
        expect(() => assertPurgeIdentitySafe(ACCOUNT, true)).toThrow('Un altro account');
        storage();
        expect(() => assertPurgeIdentitySafe(ACCOUNT, false)).not.toThrow();
    });

    it('resumes a guest purge only for a revoked or absent generation', () => {
        storage({ logbook_is_guest: 'true' });
        expect(() => assertPurgeIdentitySafe('guest', false)).not.toThrow();
        expect(() => assertPurgeIdentitySafe('guest', true)).toThrow('Un altro account');
        storage({ logbook_is_guest: 'true', logbook_guest_revoked_v1: 'revoked' });
        expect(() => assertPurgeIdentitySafe('guest', true)).not.toThrow();
        storage();
        expect(() => assertPurgeIdentitySafe('guest', true)).not.toThrow();
    });

    it('fails closed when owner storage cannot be read', () => {
        vi.stubGlobal('localStorage', { getItem: () => { throw new Error('storage-blocked'); } });
        expect(() => assertPurgeIdentitySafe('guest', false)).toThrow();
        expect(() => assertPurgeIdentitySafe(ACCOUNT, false)).toThrow();
    });
});
