import { act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initializeApp } from '../../../src/appBootstrap';
import { getCachedCatalog, getSeedCatalog } from '../../../src/lib/catalog/catalogService';
import { UserDataSchema } from '../../../src/lib/schema';
import { getStorageMarker } from '../../../src/lib/storageIntegrity';
import { initializeLocal } from '../../../src/lib/sync/localRepository';
import { isVaultUnlocked, lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { invalidateSession } from '../../../src/lib/sync/session';
import { useAppStore } from '../../../src/store/useAppStore';
import type { UserData } from '../../../src/types';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';

vi.mock(import('../../../src/lib/catalog/catalogService'), async importOriginal => ({
    ...await importOriginal(), getCachedCatalog: vi.fn(),
}));

const catalog = UserDataSchema.parse({
    library: [{ id: 'catalog-squat', name: 'Squat' }, { id: 'catalog-hidden', name: 'Nascosto' }],
    customFoods: [{ id: 'catalog-rice', name: 'Riso', kcal: 130, pro: 2.7, carb: 28, fat: 0.3 }],
}) as UserData;
const catalogCache = () => ({ ...getSeedCatalog(), exercises: catalog.library!, foods: catalog.customFoods! }) as Awaited<ReturnType<typeof getCachedCatalog>>;
const saved = UserDataSchema.parse({
    profile: { height: '180' },
    library: [{ id: 'mine', name: 'Mio esercizio' }],
    catalogOverrides: { exercises: {}, foods: {}, hiddenExerciseIds: ['catalog-hidden'], hiddenFoodIds: [] },
    activeWorkout: { id: 'running', date: '2026-08-16', exercises: [] },
    history: [{ id: 'old', date: '2026-08-10', exercises: [] }],
}) as UserData;

const page = () => document.getElementById('root')!.textContent;
const start = () => act(async () => { await initializeApp(<p>Diario aperto</p>); });

beforeEach(async () => {
    localStorage.clear();
    document.body.innerHTML = '<div id="root"></div>';
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(getCachedCatalog).mockImplementation(async () => catalogCache());
    useAppStore.getState().resetStore();
    useAppStore.setState({ localPersistenceBlocked: false });
    await prepareUnlockedTestArchive('guest');
});
afterEach(() => { cleanup(); lockAllVaults(); document.body.innerHTML = ''; });

it('opens the closed archive with the diary, the running workout and the visible catalog', async () => {
    await initializeLocal('guest', saved);
    lockAllVaults();
    await start();
    const { userData, localWorkout, dataOwner } = useAppStore.getState();
    expect(page()).toBe('Diario aperto');
    expect(isVaultUnlocked('guest')).toBe(true);
    expect(dataOwner).toBe('guest');
    expect(userData?.profile?.height).toBe('180');
    expect(userData?.history?.map(workout => workout.id)).toEqual(['old']);
    expect(userData?.library?.map(exercise => exercise.id).sort()).toEqual(['catalog-squat', 'mine']);
    expect(userData?.customFoods?.map(food => food.id)).toEqual(['catalog-rice']);
    expect(localWorkout?.id).toBe('running');
    expect(getStorageMarker(undefined, 'guest')).not.toBeNull();
});

it('opens an empty app, without declaring a saved diary, the first time', async () => {
    await start();
    expect(page()).toBe('Diario aperto');
    expect(useAppStore.getState().userData).toBeNull();
    expect(getStorageMarker(undefined, 'guest')).toBeNull();
});

it('shows no diary when the guest session ends while it is being opened', async () => {
    await initializeLocal('guest', saved);
    vi.mocked(getCachedCatalog).mockImplementation(async () => { invalidateSession(); return catalogCache(); });
    await start();
    expect(page()).toContain('I dati su questo dispositivo non si aprono');
    expect(useAppStore.getState()).toMatchObject({ userData: null, localPersistenceBlocked: true });
});
