import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/App';
import ReloadPrompt from '../../src/components/UI/ReloadPrompt';
import { useRegisterSW } from '../../src/lib/pwaRegistration';
import { evaluateGuestJournal } from '../../src/lib/sync/guestJournalStatus';
import { readLocal } from '../../src/lib/sync/localRepository';
import { activateGuestSession, captureSession, GUEST_SESSION_KEY } from '../../src/lib/sync/session';
import { clearSyncTimers } from '../../src/store/slices/createSyncSlice';
import { useAppStore } from '../../src/store/useAppStore';
import type { UserData } from '../../src/types';
import { prepareUnlockedTestArchive } from '../secureVaultFixture';
import { defaultMockUserData, renderWithProviders } from '../setup';
import { UNEXPECTED_FAILURE, UPDATE_FAILED } from '../../src/lib/userMessage';

const reload = vi.hoisted(() => ({ requiredUpdateHardReload: vi.fn(), safeHardReload: vi.fn() }));
vi.mock('../../src/lib/sync/safeReload', () => reload);

const store = () => useAppStore.getState();
const set = (state: Partial<ReturnType<typeof store>>) => act(() => { useAppStore.setState(state); });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const indicator = () => screen.queryByRole('status', { name: 'Salvataggio in corso' });
const toast = () => document.querySelector('.sync-error-toast');
const closeButton = () => document.querySelector<HTMLElement>('.sync-error-close');

/** Resolve the lazy views first, so that their reveal cannot race the fake timers. */
async function openApp() {
  const view = renderWithProviders(<><ReloadPrompt /><App /></>);
  await act(async () => { await import('../../src/components/Home/HomeView'); });
  await act(async () => {
    await Promise.all([import('../../src/components/analytics/WeeklyVolumeChart'), import('../../src/components/analytics/VolumeCaloriesCorrelationChart')]);
  });
  expect(view.container.querySelector('#view-home')).not.toBeNull();
  return view;
}

beforeEach(async () => {
  await prepareUnlockedTestArchive();
  vi.useFakeTimers();
  clearSyncTimers();
  vi.mocked(evaluateGuestJournal).mockReset().mockResolvedValue({ ok: true, status: 'synced' });
  reload.requiredUpdateHardReload.mockReset().mockResolvedValue(undefined);
  useAppStore.setState({ userData: { ...defaultMockUserData }, localWorkout: null, syncing: false, syncHealth: 'synced', syncPresentation: 'normal', saveError: null });
});

afterEach(() => {
  cleanup();
  act(() => { clearSyncTimers(); store().resetStore(); });
  vi.mocked(evaluateGuestJournal).mockReset().mockResolvedValue({ ok: true, status: 'synced' });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('saving indicator', () => {
  it('is announced while saving, and the app stays usable', async () => {
    await openApp();
    expect(indicator()).toBeNull();
    set({ syncing: true });
    expect(indicator()?.getAttribute('aria-live')).toBe('polite');
    expect(indicator()?.textContent).toContain('Salvataggio in corso...');

    const training = within(screen.getByRole('navigation', { name: 'Navigazione principale' })).getByRole('button', { name: 'Allenamento' });
    fireEvent.click(training);
    expect(training.getAttribute('aria-current')).toBe('page');
    expect(indicator()).not.toBeNull();

    set({ syncing: false });
    expect(indicator()).toBeNull();
  });

  it('is shown together with the update notice, the guest notice and an error', async () => {
    localStorage.setItem('logbook_is_guest', 'true');
    localStorage.setItem(GUEST_SESSION_KEY, 'sync-status-guest');
    activateGuestSession('sync-status-guest');
    vi.mocked(useRegisterSW).mockReturnValue({ needRefresh: [true, vi.fn()], offlineReady: [false, vi.fn()], updateServiceWorker: vi.fn() });
    await openApp();
    set({ syncing: true, saveError: 'Memoria quasi piena' });
    expect(screen.getByText(/Nuova versione disponibile/i)).toBeDefined();
    expect(screen.getAllByText(/Modalità locale/i).length).toBeGreaterThan(0);
    expect(indicator()).not.toBeNull();
    expect(toast()?.textContent).toContain('Memoria quasi piena');
  });

  it('is hidden for the set-by-set saves of a workout, which its completion ends', async () => {
    await openApp();
    const workout = { id: 'live', routineName: 'Test', exercises: [] };
    const dispatch = (operation: Parameters<ReturnType<typeof store>['dispatchDomainOperation']>[0]) => act(() => {
      void store().dispatchDomainOperation(operation).catch(() => {});
    });
    dispatch({ type: 'active-workout.set', workout });
    expect(store()).toMatchObject({ syncing: true, syncPresentation: 'quiet-workout' });
    expect(indicator()).toBeNull();

    act(() => { clearSyncTimers(); useAppStore.setState({ syncing: false, syncPresentation: 'normal' }); });
    dispatch({ type: 'workout.complete', workout, expectedActiveWorkoutId: 'live', activePains: [] });
    expect(store().syncPresentation).toBe('normal');
    await act(async () => { await Promise.resolve(); });
  });
});

describe('error message', () => {
  it('goes away five seconds after the last change', async () => {
    await openApp();
    set({ saveError: 'Primo errore' });
    expect(toast()?.getAttribute('role')).toBe('alert');
    await pass(3000);
    set({ saveError: 'Secondo errore' });
    expect(screen.queryByText('Primo errore')).toBeNull();
    await pass(4900);
    expect(screen.getByText('Secondo errore')).toBeDefined();
    await pass(200);
    expect(store().saveError).toBeNull();
    expect(toast()).toBeNull();
  });

  it('closed by hand, does not shorten the next one', async () => {
    await openApp();
    set({ saveError: 'Da chiudere' });
    fireEvent.click(closeButton()!);
    expect(store().saveError).toBeNull();
    expect(toast()).toBeNull();
    await pass(2500);
    set({ saveError: 'Nuovo errore' });
    await pass(2900);
    expect(screen.getByText('Nuovo errore')).toBeDefined();
    await pass(2200);
    expect(store().saveError).toBeNull();
  });

  it.each([
    ['the archive on the device is blocked', { localPersistenceBlocked: true, syncHealth: 'failed' as const }],
    ['the last save failed', { localPersistenceBlocked: false, syncHealth: 'failed' as const }],
    ['a workout save failed', { syncHealth: 'failed' as const, syncPresentation: 'quiet-workout' as const }],
  ])('stays, without a close button, while %s', async (_case, state) => {
    await openApp();
    set({ ...state, saveError: 'Dati non salvati' });
    expect(closeButton()).toBeNull();
    await pass(10_000);
    // Being online again is no proof that the save went through.
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(store().saveError).toBe('Dati non salvati');
    expect(screen.getByText('Dati non salvati')).toBeDefined();

    set({ localPersistenceBlocked: false, syncHealth: 'synced', syncPresentation: 'normal', saveError: null });
    expect(toast()).toBeNull();
  });

  it('is hidden while the sets of a workout only wait to be sent', async () => {
    await openApp();
    set({ syncHealth: 'local-pending', syncPresentation: 'quiet-workout', saveError: 'Sincronizzazione in attesa.' });
    expect(toast()).toBeNull();
  });
});

it('a failed reload for a required update is explained and can be tried again', async () => {
  await openApp();
  reload.requiredUpdateHardReload.mockRejectedValueOnce(new Error('quota update snapshot'));
  set({ localWorkout: { id: 'live', exercises: [] }, compatibilityStatus: 'update-required', compatibilityError: 'Versione dati futura.' });
  const button = screen.getByRole<HTMLButtonElement>('button', { name: /Ricarica TheLogBook/i });
  fireEvent.click(button);
  await pass(0);
  expect(reload.requiredUpdateHardReload).toHaveBeenCalledOnce();
  expect(screen.getByText(UPDATE_FAILED)).toBeDefined();
  expect(button.disabled).toBe(false);
});

describe('real saves', () => {
  const save = (change: Partial<UserData>) => {
    let outcome!: Promise<unknown>;
    act(() => { outcome = store().saveUserData(previous => ({ ...previous!, ...change })).catch((error: unknown) => error); });
    return outcome;
  };
  const workout = (routineName: string) => ({ history: [{ id: 'w1', date: '2026-08-22', routineName, exercises: [] }] });

  it('a failure stays visible until a save really succeeds', async () => {
    vi.mocked(evaluateGuestJournal).mockRejectedValueOnce(new Error('Rete assente')).mockRejectedValueOnce(new Error('Rete ancora assente'));
    await openApp();
    for (const message of ['Rete assente', 'Rete ancora assente']) {
      const outcome = save(workout(message));
      expect(store()).toMatchObject({ syncing: true, syncHealth: 'saving' });
      expect(indicator()).not.toBeNull();
      await pass(1100);
      expect(await outcome).toBeInstanceOf(Error);
      expect(indicator()).toBeNull();
      await pass(5100);
      expect(store()).toMatchObject({ syncing: false, syncHealth: 'failed', saveError: UNEXPECTED_FAILURE });
      expect(screen.getByText(UNEXPECTED_FAILURE)).toBeDefined();
    }
    const outcome = save(workout('Gambe'));
    await pass(1100);
    expect(await outcome).toHaveProperty('ok', true);
    expect(store()).toMatchObject({ syncing: false, saveError: null });
    expect(toast()).toBeNull();
  });

  it('close edits of a day are verified once and all kept', async () => {
    await openApp();
    const meals = [['colazione', 500, 30], ['pranzo', 600, 40], ['cena', 700, 50]].map(([meal, kcal, pro]) => (
      { id: `meal-${meal}`, name: `${meal}`, meal: `${meal}`, quantity: 1, baseQty: 1, kcal: Number(kcal), pro: Number(pro), carbs: 60, fat: 20 }));
    const outcomes: Promise<unknown>[] = [];
    for (const count of [1, 2, 3]) {
      outcomes.push(save({ nutrition: { '2026-08-22': { date: '2026-08-22', kcal: 0, pro: 0, carbs: 0, fat: 0, meals: meals.slice(0, count) } } }));
      await pass(100);
    }
    await pass(1100);
    await Promise.all(outcomes);
    expect(evaluateGuestJournal).toHaveBeenCalledOnce();
    const day = (await readLocal(captureSession().owner))?.data.nutrition?.['2026-08-22'];
    // The totals come from the meals, not from the values sent with the day.
    expect(day).toMatchObject({ kcal: 1800, pro: 120, carbs: 180, fat: 60 });
    expect(day?.meals?.map(meal => meal.id)).toEqual(meals.map(meal => meal.id));
  });
});
