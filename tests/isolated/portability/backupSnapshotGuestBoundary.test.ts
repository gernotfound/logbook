import 'fake-indexeddb/auto';
import { clear } from 'idb-keyval';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/lib/firebase', () => {
    throw new Error('Device-only backup must not initialize Firebase');
});

const legacyLoad = vi.hoisted(() => ({
    opened: 0,
    entered: null as null | (() => void),
    wait: null as null | Promise<void>,
    collect: vi.fn(),
}));
vi.mock('../../../src/lib/db/backupSnapshotLegacy', async () => {
    legacyLoad.opened += 1;
    legacyLoad.entered?.();
    if (legacyLoad.wait) await legacyLoad.wait;
    return { collectBackupSnapshot: legacyLoad.collect };
});

const readGate = vi.hoisted(() => ({
    entered: null as null | (() => void),
    wait: null as null | Promise<void>,
}));
vi.mock('../../../src/lib/sync/localRepository', async importOriginal => {
    const original = await importOriginal<typeof import('../../../src/lib/sync/localRepository')>();
    return {
        ...original,
        readLocal: async (owner: string) => {
            readGate.entered?.();
            if (readGate.wait) await readGate.wait;
            return original.readLocal(owner);
        },
    };
});

import { collectBackupSnapshot } from '../../../src/lib/db/backupSnapshot';
import { collectDeviceBackupSnapshot } from '../../../src/lib/db/deviceBackupSnapshot';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';
import { UserDataSchema } from '../../../src/lib/schema';
import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { initializeLocal } from '../../../src/lib/sync/localRepository';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { activateGuestSession, GUEST_SESSION_KEY, revokeGuestSession } from '../../../src/lib/sync/session';
import { writeDeviceValue } from '../../../src/lib/sync/deviceStorage';

const data = UserDataSchema.parse({ profile: { height: '174' } });

beforeEach(async () => {
    readGate.entered = null;
    readGate.wait = null;
    legacyLoad.entered = null;
    legacyLoad.wait = null;
    await clear();
    localStorage.clear();
    lockAllVaults();
    vi.stubGlobal('navigator', { locks: {
        request: async (_name: string, _options: unknown, run: () => Promise<unknown>) => run(),
    } });
    localStorage.setItem('logbook_is_guest', 'true');
    localStorage.setItem(GUEST_SESSION_KEY, 'device-backup-generation');
    activateGuestSession('device-backup-generation');
    await createAndMigrateVault('guest');
});

afterEach(() => {
    lockAllVaults();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('Device-only backup without Firebase', () => {
    it('exports an encrypted guest archive and recovery witness with device-only coverage', async () => {
        await initializeLocal('guest', data);
        writeDeviceValue('workout-intent:' + 'a'.repeat(32), '{"sequence":1}', 'guest');

        const snapshot = await collectDeviceBackupSnapshot(data);
        expect(snapshot.owner).toBe('guest');
        expect(snapshot.data.profile?.height).toBe('174');
        expect(snapshot.coverage).toMatchObject({ scope: 'device' });
        expect(snapshot.recovery.cloudDocuments).toEqual({});
        expect(snapshot.recovery.device).toMatchObject({ ['workout-intent:' + 'a'.repeat(32)]: '{"sequence":1}' });
        expect(snapshot.recovery.envelope?.data.profile?.height).toBe('174');
    });

    it('does not replace an absent local archive with a fabricated cloud snapshot', async () => {
        const snapshot = await collectDeviceBackupSnapshot(data);
        expect(snapshot.recovery.envelope).toBeUndefined();
        expect(snapshot.recovery.cloudDocuments).toEqual({});
        expect(snapshot.coverage).toEqual({ scope: 'device', months: [] });
    });

    it('rejects a guest-generation change during an in-flight device read', async () => {
        await initializeLocal('guest', data);
        let enter!: () => void;
        let release!: () => void;
        const entered = new Promise<void>(resolve => { enter = resolve; });
        readGate.wait = new Promise<void>(resolve => { release = resolve; });
        readGate.entered = enter;

        const pending = collectDeviceBackupSnapshot(data);
        await entered;
        revokeGuestSession();
        release();
        // The vault may reject the stale read before the facade reaches its
        // session check; neither error is allowed to produce a backup.
        await expect(pending).rejects.toThrow();
    });

    it('rejects a cloud backup requested by a guest before loading the legacy reader', async () => {
        expect(legacyLoad.opened).toBe(0);
        await expect(collectBackupSnapshot(data, true)).rejects.toThrow('Un archivio guest non ha una copia cloud.');
        expect(legacyLoad.opened).toBe(0);
        expect(legacyLoad.collect).not.toHaveBeenCalled();
    });

    it('rejects a stale authenticated session while the cloud-only transport is loading', async () => {
        expect(legacyLoad.opened).toBe(0);
        let enter!: () => void;
        let release!: () => void;
        const entered = new Promise<void>(resolve => { enter = resolve; });
        legacyLoad.wait = new Promise<void>(resolve => { release = resolve; });
        legacyLoad.entered = enter;

        localStorage.removeItem('logbook_is_guest');
        let uid = 'test-a';
        const dispose = authenticatedIdentitySource.install(() => ({ uid }));
        try {
            const pending = collectBackupSnapshot(data, true);
            await entered;
            uid = 'test-b';
            release();

            await expect(pending).rejects.toThrow('Sessione cambiata durante il backup.');
            expect(legacyLoad.opened).toBe(1);
            expect(legacyLoad.collect).not.toHaveBeenCalled();
        } finally {
            dispose();
        }
    });
});
