import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auth, signOut } from '../../fixtures/firebaseReplica/firebase';
import { activateGuestSession, GUEST_SESSION_KEY } from '../../../src/lib/sync/session';
import { deleteAccount } from '../../fixtures/firebaseReplica/db/db_account';
import { idbStore } from '../../setup';

vi.mock('../../fixtures/firebaseReplica/appCheck', async importOriginal => ({
    ...await importOriginal<typeof import('../../fixtures/firebaseReplica/appCheck')>(),
    getLimitedUseAppCheckToken: vi.fn(async () => 'limited-use-test-token'),
}));

const context = {
    purgeAllLocalUserData: vi.fn(async (_owner: string) => undefined),
    resetStore: vi.fn(),
    cancelPendingSyncs: vi.fn(),
};

const makeUser = (uid: string) => ({
    uid,
    getIdTokenResult: vi.fn(async () => ({
        token: 'firebase-test-id-token',
        authTime: new Date().toISOString(),
    })),
});

const mutableAuth = auth as { currentUser: typeof auth.currentUser };
let priorUser: typeof auth.currentUser;

beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    priorUser = auth.currentUser;
    mutableAuth.currentUser = makeUser('pre-consent-account') as unknown as typeof auth.currentUser;
    localStorage.setItem('logbook_is_guest', 'true');
    localStorage.setItem(GUEST_SESSION_KEY, 'guest-pre-consent-session');
    activateGuestSession('guest-pre-consent-session');
    idbStore['logbook:v2:guest'] = { sentinel: 'guest-archive-must-survive' };
});

afterEach(() => {
    mutableAuth.currentUser = priorUser;
    vi.unstubAllGlobals();
});

describe('account deletion before guest-to-account migration', () => {
    it('uses the authenticated UID and never invokes guest purge after server acceptance', async () => {
        const fetchMock = vi.fn(async (_url: RequestInfo | URL, options: RequestInit) =>
            Response.json(options.method === 'POST'
                ? { uid: 'pre-consent-account', status: 'requested' }
                : { uid: 'pre-consent-account', status: 'complete' },
                { status: options.method === 'POST' ? 202 : 200 }));
        vi.stubGlobal('fetch', fetchMock);

        const result = await deleteAccount(context);

        expect(result.status).toBe('pending');
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
            authorization: 'Bearer firebase-test-id-token',
            'x-firebase-appcheck': 'limited-use-test-token',
        });
        expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toHaveProperty('receiptToken');
        expect(context.purgeAllLocalUserData).not.toHaveBeenCalled();
        expect(context.cancelPendingSyncs).not.toHaveBeenCalled();
        expect(context.resetStore).not.toHaveBeenCalled();
        expect(idbStore['logbook:v2:guest']).toEqual({ sentinel: 'guest-archive-must-survive' });
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(localStorage.getItem(GUEST_SESSION_KEY)).toBe('guest-pre-consent-session');
        expect(localStorage.getItem('logbook:v2:user:pre-consent-account:account-deletion')).not.toBeNull();
        expect(vi.mocked(signOut)).toHaveBeenCalledTimes(1);
    });

    it('keeps the deletion receipt and untouched guest storage stub when Firebase sign-out fails', async () => {
        const fetchMock = vi.fn(async (_url: RequestInfo | URL, options: RequestInit) =>
            Response.json({ uid: 'pre-consent-account', status: options.method === 'POST' ? 'requested' : 'complete' },
                { status: options.method === 'POST' ? 202 : 200 }));
        vi.stubGlobal('fetch', fetchMock);
        vi.mocked(signOut).mockRejectedValueOnce(new Error('Firebase sign-out unavailable'));

        const result = await deleteAccount(context);

        expect(result).toMatchObject({ status: 'pending', message: expect.stringContaining('ricevuta account') });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(context.purgeAllLocalUserData).not.toHaveBeenCalled();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(idbStore['logbook:v2:guest']).toBeDefined();
        expect(localStorage.getItem('logbook:v2:user:pre-consent-account:account-deletion')).not.toBeNull();
    });

    it('does not abandon guest storage when a new deletion request is rejected by the backend', async () => {
        const fetchMock = vi.fn(async () => Response.json({ error: 'Verifica non valida.' }, { status: 403 }));
        vi.stubGlobal('fetch', fetchMock);

        await expect(deleteAccount(context)).rejects.toThrow('Verifica non valida.');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(context.purgeAllLocalUserData).not.toHaveBeenCalled();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(idbStore['logbook:v2:guest']).toBeDefined();
        expect(vi.mocked(signOut)).not.toHaveBeenCalled();
    });

    it('refuses a guest session revoked by another tab before touching the server', async () => {
        localStorage.setItem('logbook_guest_revoked_v1', 'remote-revocation');
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        await expect(deleteAccount(context)).rejects.toThrow('Sessione non valida');
        expect(fetchMock).not.toHaveBeenCalled();
        expect(context.purgeAllLocalUserData).not.toHaveBeenCalled();
        expect(idbStore['logbook:v2:guest']).toBeDefined();
    });

    it('rejects an authenticated UID change while preparing deletion', async () => {
        const signedIn = makeUser('pre-consent-account');
        signedIn.getIdTokenResult.mockImplementation(async () => {
            mutableAuth.currentUser = makeUser('other-account') as unknown as typeof auth.currentUser;
            return { token: 'firebase-test-id-token', authTime: new Date().toISOString() };
        });
        mutableAuth.currentUser = signedIn as unknown as typeof auth.currentUser;
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        await expect(deleteAccount(context)).rejects.toThrow('Sessione cambiata');
        expect(fetchMock).not.toHaveBeenCalled();
        expect(context.purgeAllLocalUserData).not.toHaveBeenCalled();
    });
});
