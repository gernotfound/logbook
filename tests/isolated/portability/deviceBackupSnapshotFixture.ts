import 'fake-indexeddb/auto';
import { clear } from 'idb-keyval';
import { afterEach, beforeEach, vi } from 'vitest';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';
import { initializeLocal } from '../../../src/lib/sync/localRepository';
import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { UserDataSchema } from '../../../src/lib/schema';
import { invalidateSession } from '../../../src/lib/sync/session';
import type { UserData } from '../../../src/types';
// Device snapshot tests exercise persistence and witness integrity with a
// synthetic, active owner. Consent authorization itself has dedicated tests.
vi.mock('../../../src/lib/healthConsent', async () => ({
    ...await vi.importActual<typeof import('../../../src/lib/healthConsent')>('../../../src/lib/healthConsent'),
    currentHealthConsentStatus: () => 'active',
    requireHealthConsentWritable: () => undefined,
    getVerifiedHealthConsentRevision: () => 0,
}));

export const parse = (value: unknown) => UserDataSchema.parse(value) as unknown as UserData;
export const initializeSealedLocal = async (data: UserData) => {
    await createAndMigrateVault('user:a');
    await initializeLocal('user:a', data);
};

export function copyDeviceStorage(): Map<string, string> {
    const values = new Map<string, string>();
    for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index);
        if (key === null) throw new Error('Incomplete device fixture inventory');
        const value = localStorage.getItem(key);
        if (value === null) throw new Error('Missing device fixture value');
        values.set(key, value);
    }
    return values;
}

export function stubConcurrentStorage(values: Map<string, string>, overrides: Partial<Pick<Storage, 'key' | 'getItem'>> = {}): void {
    vi.stubGlobal('localStorage', {
        get length() { return values.size; },
        key: (index: number) => [...values.keys()][index] ?? null,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => { values.set(key, String(value)); },
        removeItem: (key: string) => { values.delete(key); },
        clear: () => { values.clear(); },
        ...overrides,
    });
}


const identity = () => ({ uid: 'a' });
let releaseIdentity: (() => void) | null = null;
beforeEach(() => { releaseIdentity = authenticatedIdentitySource.install(identity); });
beforeEach(async () => {
    lockAllVaults();
    await clear();
    invalidateSession();
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
        get length() { return storage.size; },
        key: (index: number) => [...storage.keys()][index] ?? null,
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => { storage.set(key, String(value)); },
        removeItem: (key: string) => { storage.delete(key); },
        clear: () => { storage.clear(); },
    });
    vi.stubGlobal('navigator', {
        locks: { request: async (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
    });
});
afterEach(() => {
    lockAllVaults();
    releaseIdentity?.();
    releaseIdentity = null;
    vi.unstubAllGlobals();
});
