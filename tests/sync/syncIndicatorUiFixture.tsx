import { vi, type Mock } from 'vitest';
import { act, cleanup } from '@testing-library/react';
import { renderWithProviders, defaultMockUserData, type RenderOptions } from '../setup';
import { prepareUnlockedTestArchive } from '../secureVaultFixture';
import { useAppStore } from '../../src/store/useAppStore';
import { clearSyncTimers } from '../../src/store/slices/createSyncSlice';
import App from '../../src/App';
import ReloadPrompt from '../../src/components/UI/ReloadPrompt';
import { evaluateGuestJournal } from '../../src/lib/sync/guestJournalStatus';

type ReloadBoundaryMocks = { requiredUpdateHardReload: Mock; safeHardReload: Mock };

export async function setupSyncUiTest(reloadMocks: ReloadBoundaryMocks) {
  await prepareUnlockedTestArchive();
  vi.useFakeTimers();
  clearSyncTimers();
  vi.mocked(evaluateGuestJournal).mockReset();
  vi.mocked(evaluateGuestJournal).mockResolvedValue({ ok: true, status: 'synced' });
  for (const mock of [reloadMocks.requiredUpdateHardReload, reloadMocks.safeHardReload]) {
    mock.mockReset();
    mock.mockResolvedValue(undefined);
  }
  useAppStore.setState({
    userData: { ...defaultMockUserData },
    localWorkout: null,
    syncing: false,
    syncHealth: 'synced',
    syncPresentation: 'normal',
    saveError: null,
  });
  vi.clearAllMocks();
}

export function teardownSyncUiTest() {
  cleanup();
  act(() => {
    clearSyncTimers();
    useAppStore.getState().resetStore();
  });
  vi.mocked(evaluateGuestJournal).mockReset();
  vi.mocked(evaluateGuestJournal).mockResolvedValue({ ok: true, status: 'synced' });
  vi.useRealTimers();
  vi.restoreAllMocks();
}

export async function renderSettledApp(options: RenderOptions = {}) {
  const result = renderWithProviders(<><ReloadPrompt /><App /></>, options);
  // These specs immediately exercise sync transitions under fake timers. Resolve
  // the real lazy Home view inside act so its Suspense reveal cannot race them.
  await act(async () => { await import('../../src/components/Home/HomeView'); });
  if (!result.container.querySelector('#view-home')) {
    throw new Error('Sync UI fixture: lazy Home view did not finish rendering');
  }
  // Home mounts two independently lazy charts after the view itself resolves.
  // Wait for their real modules too, before advancing timers or changing sync state.
  await act(async () => {
    await Promise.all([
      import('../../src/components/analytics/WeeklyVolumeChart'),
      import('../../src/components/analytics/VolumeCaloriesCorrelationChart'),
    ]);
  });
  return result;
}

export function querySyncErrorToast(container: HTMLElement) {
  return container.querySelector('.sync-error-toast') || document.querySelector('.sync-error-toast');
}

export function querySyncIndicator(container: HTMLElement) {
  return container.querySelector('.sync-indicator') || document.querySelector('.sync-indicator');
}
