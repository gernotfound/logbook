import 'fake-indexeddb/auto';
import { clear, get, set } from 'idb-keyval';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../store/useAppStore';
import { readLocal } from '../sync/localArchiveBootstrap';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { lockAllVaults } from '../sync/secureArchiveSession';
import { GUEST_REVOCATION_KEY, GUEST_SESSION_KEY, invalidateSession, isActiveGuestSession } from '../sync/session';
import { guestKey, generation, registerKindeGuestEscrowFixture, stageGuestMarker } from './kindeCandidateGuestTransferAccountEscrowFixture';
import { hasUnlinkedGuestDiary, reopenUnlinkedGuestDiary } from './unlinkedGuestDiary';

const CONTROL = 'logbook:v2:guest:secure-vault-control';
const INTENT = 'logbook:v2:guest:kinde-transfer-intent';
/** The account side of a device where nothing says whose diary this is. */
function leaveUnlinked() {
    localStorage.setItem('logbook_is_guest', 'false');
    lockAllVaults();
    invalidateSession();
    useAppStore.getState().resetStore();
}

describe('a guest diary left on the device', () => {
    registerKindeGuestEscrowFixture();
    beforeEach(leaveUnlinked);

    it.each<[string, () => void]>([
        ['its mode only', () => {}],
        ['its session identifier', () => { localStorage.removeItem(GUEST_SESSION_KEY); localStorage.removeItem('logbook_is_guest'); }],
        ['every record outside the archive', () => { localStorage.clear(); }],
    ])('is the same and editable again after losing %s', async (_lost, lose) => {
        const bytes = await get(guestKey);
        lose();
        expect(await hasUnlinkedGuestDiary()).toBe(true);
        await reopenUnlinkedGuestDiary();
        expect(isActiveGuestSession()).toBe(true);
        expect(await get(guestKey)).toBe(bytes);
        expect(localStorage.getItem(CONTROL)).not.toBeNull();
        await updateArchiveRecord<LocalEnvelope>('guest', current => current
            && { ...current, data: { ...current.data, profile: { ...current.data.profile, height: '188' } } });
        expect((await readLocal('guest'))?.data.profile?.height).toBe('188');
    });

    it.each<[string, () => void | Promise<void>]>([
        ['its deletion was requested', () => { localStorage.setItem(GUEST_REVOCATION_KEY, 'a'.repeat(32)); }],
        ['a transfer still owns it', () => { localStorage.setItem(INTENT, 'pending'); }],
        ['its bytes cannot be opened', () => set(guestKey, 'tlb-sealed:v1:damaged')],
        ['this page already holds data', () => { useAppStore.setState({ syncing: true }); }],
    ])('stays closed and untouched when %s', async (_reason, prepare) => {
        await prepare();
        const bytes = await get(guestKey);
        await expect(reopenUnlinkedGuestDiary()).rejects.toThrow();
        expect(await get(guestKey)).toBe(bytes);
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(localStorage.getItem(GUEST_SESSION_KEY)).toBe(generation);
        expect(isActiveGuestSession()).toBe(false);
    });

    it('returns to the account when the person leaves meanwhile', async () => {
        localStorage.removeItem(GUEST_SESSION_KEY);
        let checks = 0;
        await expect(reopenUnlinkedGuestDiary(() => ++checks < 3)).rejects.toThrow();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(localStorage.getItem(GUEST_SESSION_KEY)).toBeNull();
    });

    it('is not on a device without an archive', async () => {
        await clear();
        expect(await hasUnlinkedGuestDiary()).toBe(false);
        await expect(reopenUnlinkedGuestDiary()).rejects.toThrow();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
    });
});

describe('a guest diary marked for a transfer whose reservation was lost', () => {
    registerKindeGuestEscrowFixture();
    it('is not reopened as an ordinary diary', async () => {
        await stageGuestMarker();
        leaveUnlinked();
        localStorage.removeItem(INTENT);
        const bytes = await get(guestKey);
        // A crash after this write would restart into a diary that cannot be left.
        const write = vi.spyOn(Storage.prototype, 'setItem');
        await expect(reopenUnlinkedGuestDiary()).rejects.toThrow();
        expect(write).not.toHaveBeenCalledWith('logbook_is_guest', 'true');
        expect(await get(guestKey)).toBe(bytes);
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
    });
});
