import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeGuestLocalData } from '../../../src/lib/db/guestLocalPurge';
import { resumeInterruptedLocalPurge } from '../../../src/lib/db/localPurgeRecovery';
import { purgeOwnerLocalData } from '../../../src/lib/db/ownerLocalPurge';

vi.mock('../../../src/lib/db/ownerLocalPurge', () => ({ purgeOwnerLocalData: vi.fn() }));
vi.mock('../../fixtures/accountReplica/accountClient', () => {
    throw new Error('Guest purge must not import Account');
});

const GUEST_FENCE = 'logbook:local-purge-fence:v1:guest';

beforeEach(() => {
    localStorage.clear();
    vi.resetAllMocks();
    vi.mocked(purgeOwnerLocalData).mockImplementation(async (_owner, _resume, guard) => {
        await guard?.preflight();
        await guard?.afterFence();
        guard?.assertStillSafe?.();
    });
});
afterEach(() => vi.restoreAllMocks());

describe('Guest-only purge without account identity SDK', () => {
    it('never replays a completed purge or acquires its destructive lifecycle lock', async () => {
        localStorage.setItem(GUEST_FENCE, 'purge-complete:v1');
        await expect(resumeInterruptedLocalPurge('guest')).resolves.toBeUndefined();
        expect(purgeOwnerLocalData).not.toHaveBeenCalled();
    });

    it('rechecks the incomplete purge under the guest lifecycle lock', async () => {
        localStorage.setItem(GUEST_FENCE, 'purge-in-progress:v1');
        const request = vi.fn(async (_name: string, _options: unknown, action: () => Promise<void>) => {
            localStorage.removeItem(GUEST_FENCE); // a previous lock holder completed recovery
            await action();
        });
        const original = Object.getOwnPropertyDescriptor(navigator, 'locks');
        Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
        try {
            await expect(resumeInterruptedLocalPurge('guest')).resolves.toBeUndefined();
            expect(request).toHaveBeenCalledWith('thelogbook:guest-lifecycle', { mode: 'exclusive' }, expect.any(Function));
            expect(purgeOwnerLocalData).not.toHaveBeenCalled();
        } finally {
            if (original) Object.defineProperty(navigator, 'locks', original);
            else Reflect.deleteProperty(navigator, 'locks');
        }
    });

    it('uses owner-scoped physical purge with all normal preflight and post-lock guards', async () => {
        localStorage.setItem('logbook_is_guest', 'true');
        await expect(purgeGuestLocalData()).resolves.toBeUndefined();
        expect(purgeOwnerLocalData).toHaveBeenCalledOnce();
        expect(purgeOwnerLocalData).toHaveBeenCalledWith('guest', false, expect.objectContaining({
            preflight: expect.any(Function), afterFence: expect.any(Function),
            assertStillSafe: expect.any(Function),
        }));
    });

    it('protects guest ciphertext during a malformed or incomplete Kinde transfer', async () => {
        localStorage.setItem('logbook_is_guest', 'true');
        localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', 'unreadable-original-intent');
        await expect(purgeGuestLocalData()).rejects.toThrow('Trasferimento ospite in corso');
        const guards = vi.mocked(purgeOwnerLocalData).mock.calls[0]?.[2];
        expect(guards).toBeDefined();
        await expect(guards?.afterFence()).rejects.toThrow('Trasferimento ospite in corso');
        expect(() => guards?.assertStillSafe?.()).toThrow('Trasferimento ospite in corso');
    });

    it('rejects a transfer that arrives between purge preflight and the guarded phase', async () => {
        localStorage.setItem('logbook_is_guest', 'true');
        let preflightPassed = false;
        vi.mocked(purgeOwnerLocalData).mockImplementationOnce(async (_owner, _resume, guard) => {
            await guard?.preflight();
            preflightPassed = true;
            localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', 'arrived-during-purge');
            await guard?.afterFence();
        });
        await expect(purgeGuestLocalData()).rejects.toThrow('Trasferimento ospite in corso');
        expect(preflightPassed).toBe(true);
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent'))
            .toBe('arrived-during-purge');
    });

    it('does not resume a pending guest purge over a later transfer reservation', async () => {
        localStorage.setItem(GUEST_FENCE, 'purge-in-progress:v1');
        localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', 'preserve-escrow');
        await expect(purgeGuestLocalData()).rejects.toThrow('Trasferimento ospite in corso');
        expect(purgeOwnerLocalData).toHaveBeenCalledWith('guest', true, expect.any(Object));
    });

    it('rejects an unresolved guest health withdrawal without purging', async () => {
        localStorage.setItem('logbook_is_guest', 'true');
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'pending:0');
        await expect(purgeGuestLocalData()).rejects.toThrow('revoca');
        expect(purgeOwnerLocalData).toHaveBeenCalledOnce();
    });

    it('does not erase guest data when a different owner hint remains', async () => {
        localStorage.setItem('logbook_authenticated_owner', 'user:other');
        await expect(purgeGuestLocalData()).rejects.toThrow('Un altro account');
    });

    it('cannot treat an absent guest flag as clearance of a pending account deletion', async () => {
        localStorage.setItem('logbook:v2:user:a:account-deletion', JSON.stringify({
            owner: 'user:a', uid: 'a', startedAt: 12345,
        }));
        await expect(purgeGuestLocalData()).rejects.toThrow('Recupero cancellazione account');
    });

    it('preserves the crash-resume pathway without reading a possibly removed consent record', async () => {
        localStorage.setItem(GUEST_FENCE, 'purge-in-progress:v1');
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'pending:0');
        await expect(purgeGuestLocalData()).resolves.toBeUndefined();
        expect(purgeOwnerLocalData).toHaveBeenCalledWith('guest', true, expect.any(Object));
    });

    it('refuses to resume a prior purge into a newly active guest generation', async () => {
        localStorage.setItem(GUEST_FENCE, 'purge-in-progress:v1');
        localStorage.setItem('logbook_is_guest', 'true');
        await expect(purgeGuestLocalData()).rejects.toThrow('Un altro account');
    });
});
