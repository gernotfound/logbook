import { act, renderHook } from '@testing-library/react';
import { del, set } from 'idb-keyval';
import { beforeEach, expect, it, vi } from 'vitest';
import { useGuestLogin } from '../../../src/contexts/auth/useGuestLogin';
import { getCachedCatalog } from '../../../src/lib/catalog/catalogService';
import { UserDataSchema } from '../../../src/lib/schema';
import { activateGuestSession, captureSession, GUEST_REVOCATION_KEY, GUEST_SESSION_KEY, invalidateSession } from '../../../src/lib/sync/session';
import { hasUnlinkedGuestDiary, reopenUnlinkedGuestDiary } from '../../../src/lib/auth/unlinkedGuestDiary';
import { useDialogStore } from '../../../src/store/useDialogStore';
import { useAppStore } from '../../../src/store/useAppStore';
import type { CachedGlobalCatalog, UserData } from '../../../src/types';

// The shared setup already loaded the hook with the real catalog.
vi.hoisted(() => vi.resetModules());
vi.mock('../../../src/lib/catalog/catalogService', async original => ({
    ...await original<typeof import('../../../src/lib/catalog/catalogService')>(), getCachedCatalog: vi.fn(),
}));

vi.mock('../../../src/lib/auth/unlinkedGuestDiary', async original => ({
    ...await original<typeof import('../../../src/lib/auth/unlinkedGuestDiary')>(),
    hasUnlinkedGuestDiary: vi.fn(async () => false), reopenUnlinkedGuestDiary: vi.fn(async () => {}),
}));

const catalog = {
    exercises: [{ id: 'squat', name: 'Squat', setsCount: 3, sets: [] }],
    foods: [{ id: 'rice', name: 'Riso', kcal: 350, carbs: 78, pro: 7, fat: 1 }],
} as unknown as CachedGlobalCatalog;
const store = () => useAppStore.getState();
const own = (fields: Partial<UserData> = {}) => UserDataSchema.parse({ profile: { height: '180' }, ...fields }) as unknown as UserData;

function login() {
    const deps = {
        authRunRef: { current: 1 }, isGuestRef: { current: false }, setIsGuest: vi.fn(),
        purgeGuest: vi.fn(async () => {}), guardGuestActivation: vi.fn(async () => {}),
        setUserData: vi.fn(store().setUserData), reloadDocument: vi.fn(),
    };
    const { result } = renderHook(() => useGuestLogin(deps));
    return { deps, enter: () => act(async () => { await result.current(); }) };
}

beforeEach(async () => {
    await del('logbook:v2:guest');
    invalidateSession();
    localStorage.clear();
    store().resetStore();
    vi.mocked(getCachedCatalog).mockReset().mockResolvedValue(catalog);
});

it('a first visit starts from the catalog', async () => {
    const { deps, enter } = login();
    await enter();
    expect(captureSession().owner).toBe('guest');
    expect(localStorage.getItem(GUEST_SESSION_KEY)).toMatch(/^[0-9a-f]{32}$/);
    expect(deps.isGuestRef.current).toBe(true);
    expect(deps.setIsGuest).toHaveBeenCalledExactlyOnceWith(true);
    expect(store().userData?.library?.map(item => item.id)).toEqual(['squat']);
    expect(store().userData?.customFoods?.map(item => item.id)).toEqual(['rice']);
    expect(deps.purgeGuest).not.toHaveBeenCalled();
});

it('data already open keeps the personal items and receives only the missing catalog', async () => {
    const { deps, enter } = login();
    useAppStore.setState({ dataOwner: 'guest', userData: own({
        library: [{ id: 'mine', name: 'Mio', setsCount: 3, sets: [], isDefault: false }],
        customFoods: [{ id: 'bread', name: 'Pane', kcal: 260, carbs: 50, pro: 8, fat: 2, isCustom: false }],
    }) });
    await enter();
    const data = deps.setUserData.mock.calls[0][0] as UserData;
    expect(data.profile?.height).toBe('180');
    expect(data.library?.map(item => item.id).sort()).toEqual(['mine', 'squat']);
    expect(data.customFoods?.map(item => item.id)).toEqual(['bread']);
});

it('complete data is left as it is, without reading the catalog', async () => {
    const { deps, enter } = login();
    useAppStore.setState({ dataOwner: 'guest', userData: own({
        library: [{ id: 'squat', name: 'Squat', setsCount: 3, sets: [], isDefault: true }],
        customFoods: [{ id: 'bread', name: 'Pane', kcal: 260, carbs: 50, pro: 8, fat: 2, isCustom: false }],
    }) });
    await enter();
    expect(deps.setIsGuest).toHaveBeenCalledWith(true);
    expect(getCachedCatalog).not.toHaveBeenCalled();
    expect(deps.setUserData).not.toHaveBeenCalled();
});

it.each<[string, () => void, number]>([
    ['another account', () => { useAppStore.setState({ dataOwner: 'account-a', userData: own() }); }, 0],
    ['a guest who left', () => { localStorage.setItem(GUEST_REVOCATION_KEY, 'true'); useAppStore.setState({ dataOwner: 'guest', userData: own() }); }, 1],
])('data of %s never reaches the new guest', async (_case, prepare, purges) => {
    const { deps, enter } = login();
    prepare();
    await enter();
    expect(deps.purgeGuest).toHaveBeenCalledTimes(purges);
    expect(localStorage.getItem(GUEST_REVOCATION_KEY)).toBeNull();
    expect(store().userData?.profile?.height).not.toBe('180');
    expect(store().userData?.library?.map(item => item.id)).toEqual(['squat']);
});

it('a cleanup that fails stops the entry and is explained', async () => {
    localStorage.setItem(GUEST_REVOCATION_KEY, 'true');
    const { deps, enter } = login();
    deps.purgeGuest.mockRejectedValueOnce(new Error('disk'));
    await enter();
    expect(deps.setIsGuest).not.toHaveBeenCalled();
    expect(localStorage.getItem(GUEST_SESSION_KEY)).toBeNull();
    expect(localStorage.getItem(GUEST_REVOCATION_KEY)).toBe('true');
    expect(useDialogStore.getState().showAlert).toHaveBeenCalledWith(expect.stringContaining('Non è stato possibile aprire il diario senza account'));
});

it('a session that ends while the catalog is read publishes nothing', async () => {
    vi.mocked(getCachedCatalog).mockImplementationOnce(async () => { invalidateSession(); return catalog; });
    const { deps, enter } = login();
    await enter();
    expect(deps.isGuestRef.current).toBe(false);
    expect(deps.setIsGuest).not.toHaveBeenCalled();
    expect(deps.setUserData).not.toHaveBeenCalled();
});

it('a diary already on the device is reopened by a reload, never replaced by a new one', async () => {
    const { deps, enter } = login();
    vi.mocked(hasUnlinkedGuestDiary).mockResolvedValueOnce(true);
    await enter();
    expect(reopenUnlinkedGuestDiary).toHaveBeenCalledOnce();
    expect(deps.reloadDocument).toHaveBeenCalledOnce();
    expect(deps.guardGuestActivation).not.toHaveBeenCalled();
    expect(localStorage.getItem(GUEST_SESSION_KEY)).toBeNull();
    expect(deps.setIsGuest).not.toHaveBeenCalled();
});

it('a diary opened meanwhile in another tab is shown by a reload, without a second session', async () => {
    const { deps, enter } = login();
    localStorage.setItem('logbook_is_guest', 'true');
    await set('logbook:v2:guest', 'tlb-sealed:v1:synthetic');
    localStorage.setItem(GUEST_SESSION_KEY, 'b'.repeat(32));
    // A page that never was a guest adopts the identifier it finds.
    activateGuestSession('b'.repeat(32));
    await enter();
    expect(deps.reloadDocument).toHaveBeenCalledOnce();
    expect(localStorage.getItem(GUEST_SESSION_KEY)).toBe('b'.repeat(32));
    expect(deps.guardGuestActivation).not.toHaveBeenCalled();
});
