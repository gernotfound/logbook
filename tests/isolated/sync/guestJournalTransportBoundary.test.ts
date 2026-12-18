import 'fake-indexeddb/auto';
import { clear, get } from 'idb-keyval';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../fixtures/accountReplica/accountClient', () => {
    throw new Error('Guest journal must not initialize Account');
});

const readGate = vi.hoisted(() => ({
    entered: null as null | (() => void),
    wait: null as null | Promise<void>,
    failure: null as null | Error,
}));
vi.mock('../../../src/lib/sync/localArchiveBootstrap', async importOriginal => {
    const original = await importOriginal<typeof import('../../../src/lib/sync/localArchiveBootstrap')>();
    return {
        ...original,
        readLocal: async (owner: string) => {
            readGate.entered?.();
            if (readGate.wait) await readGate.wait;
            if (readGate.failure) throw readGate.failure;
            return original.readLocal(owner);
        },
    };
});

import { DB } from '../../fixtures/accountReplica/db';
import { UserDataSchema } from '../../../src/lib/schema';
import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { activateGuestSession, captureSession, GUEST_SESSION_KEY, invalidateSession, revokeGuestSession } from '../../../src/lib/sync/session';
import { evaluateGuestJournal } from '../../../src/lib/sync/guestJournalStatus';
import { saveOwnerJournal } from '../../../src/lib/sync/journalTransport';
import { initializeLocal, readLocal } from '../../../src/lib/sync/localArchiveBootstrap';
import { getGuestHealthConsentStatus, markGuestHealthConsentWithdrawn } from '../../../src/lib/guestHealthConsent';

const initialData = UserDataSchema.parse({ profile: { height: '175' } });

beforeEach(async () => {
    readGate.entered = null;
    readGate.wait = null;
    readGate.failure = null;
    await clear();
    localStorage.clear();
    lockAllVaults();
    vi.stubGlobal('navigator', { locks: {
        request: async (_name: string, _options: unknown, run: () => Promise<unknown>) => run(),
    } });
    const generation = 'guest-transport-boundary';
    localStorage.setItem('logbook_is_guest', 'true');
    localStorage.setItem(GUEST_SESSION_KEY, generation);
    activateGuestSession(generation);
    await createAndMigrateVault('guest');
});

afterEach(() => {
    lockAllVaults();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('Guest journal status without Account', () => {
    it('reports local success only after reading an encrypted durable archive', async () => {
        expect(await DB.saveUserData(initialData)).toMatchObject({ ok: false, status: 'failed' });
        await initializeLocal('guest', initialData);
        expect(await DB.saveUserData(initialData)).toEqual({ ok: true, status: 'synced' });
    });

    it('keeps the archive when consent is withdrawn, without remote acknowledgement', async () => {
        await initializeLocal('guest', initialData);
        expect(getGuestHealthConsentStatus()).toBe('active');
        markGuestHealthConsentWithdrawn();
        expect(await DB.saveUserData(initialData)).toMatchObject({ ok: false, status: 'local-pending' });
    });

    it('fails closed when the guest generation is revoked', async () => {
        await initializeLocal('guest', initialData);
        revokeGuestSession();
        expect(await DB.saveUserData(initialData)).toMatchObject({ ok: false, status: 'local-pending' });
    });

    it('does not turn an in-flight archive read into success after consent changes', async () => {
        await initializeLocal('guest', initialData);
        let entered!: () => void;
        let release!: () => void;
        const started = new Promise<void>(resolve => { entered = resolve; });
        readGate.wait = new Promise<void>(resolve => { release = resolve; });
        readGate.entered = entered;

        const saving = DB.saveUserData(initialData);
        await started;
        markGuestHealthConsentWithdrawn();
        release();

        expect(await saving).toMatchObject({ ok: false, status: 'failed' });
    });
    it('routes the actual store journal entry through the encrypted guest archive and local consent gate', async () => {
        await initializeLocal('guest', initialData);
        expect(await saveOwnerJournal(initialData)).toEqual({ ok: true, status: 'synced' });
        markGuestHealthConsentWithdrawn();
        expect(await saveOwnerJournal(initialData)).toMatchObject({ ok: false, status: 'local-pending' });
        expect((await readLocal('guest'))?.data.profile?.height).toBe('175');
    });

    it('refuses to open the guest archive for a stale snapshot even when the guest is still active', async () => {
        await initializeLocal('guest', initialData);
        const snapshot = captureSession();
        invalidateSession();
        const entered = vi.fn();
        readGate.entered = entered;
        expect(await evaluateGuestJournal(snapshot)).toMatchObject({ ok: false, status: 'failed' });
        expect(entered).not.toHaveBeenCalled();
        readGate.entered = null;
        expect(await saveOwnerJournal(initialData)).toEqual({ ok: true, status: 'synced' });
    });

    it('never reports an ACK when IndexedDB fails to read a durable guest archive', async () => {
        await initializeLocal('guest', initialData);
        const failure = new Error('IndexedDB read failure');
        readGate.failure = failure;
        const outcome = await DB.saveUserData(initialData);
        expect(outcome).toMatchObject({ ok: false, status: 'failed', error: failure });
        // The failure is not an empty archive or permission to reinitialize it.
        readGate.failure = null;
        expect((await readLocal('guest'))?.data.profile?.height).toBe('175');
    });

    it('does not accept an archive read from a guest generation replaced by another tab', async () => {
        await initializeLocal('guest', initialData);
        let entered!: () => void;
        let release!: () => void;
        const started = new Promise<void>(resolve => { entered = resolve; });
        readGate.wait = new Promise<void>(resolve => { release = resolve; });
        readGate.entered = entered;

        const saving = DB.saveUserData(initialData);
        await started;
        const encryptedBefore = await get('logbook:v2:guest');
        expect(encryptedBefore).toEqual(expect.any(String));
        localStorage.setItem(GUEST_SESSION_KEY, 'replacement-by-other-tab');
        release();

        expect(await saving).toMatchObject({ ok: false, status: 'failed' });
        readGate.wait = null;
        // The revoked realm must lose the ability to decrypt its vault,
        // but an aborted read must not destroy the protected durable bytes.
        await expect(readLocal('guest')).rejects.toMatchObject({ code: 'local-vault-locked' });
        expect(await get('logbook:v2:guest')).toEqual(encryptedBefore);
    });

});
