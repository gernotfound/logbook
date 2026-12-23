import 'fake-indexeddb/auto';
import { clear, set } from 'idb-keyval';
import { afterEach, beforeEach, vi } from 'vitest';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';

const boundary = vi.hoisted(() => ({
    auth: { currentUser: null as any, signOut: vi.fn() },
}));

vi.mock('../../fixtures/accountReplica/accountClient', () => ({
    auth: boundary.auth,
}));

import { invalidateSession } from '../../../src/lib/sync/session';

export const deletionMocks = { boundary };

export let disk: Map<string, string>;

export function replaceDisk(next: Map<string, string>): void {
    disk = next;
}

beforeEach(() => authenticatedIdentitySource.install(() => boundary.auth.currentUser));
beforeEach(async () => {
    vi.resetAllMocks();
    await clear();
    invalidateSession();
    disk = new Map();
    vi.stubGlobal('localStorage', {
        get length() { return disk.size; },
        key: (index: number) => [...disk.keys()][index] ?? null,
        getItem: (key: string) => disk.get(key) ?? null,
        setItem: (key: string, value: string) => disk.set(key, value),
        removeItem: (key: string) => disk.delete(key),
    });
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, action: () => Promise<unknown>) => action() } });
    boundary.auth.signOut.mockResolvedValue(undefined);
    boundary.auth.currentUser = { uid: 'a' };
    await set('logbook:v2:user:a', { original: 'recoverable' });
    await set('logbook:v2:user:b', { original: 'other owner' });
});

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

