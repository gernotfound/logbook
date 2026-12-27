import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import ReloadPrompt from '../../../src/components/UI/ReloadPrompt';
import { scheduleSequentialIdlePreload } from '../../../src/lib/backgroundPreload';
import { useRegisterSW } from '../../../src/lib/pwaRegistration';
import * as pwaUpdateModule from '../../../src/lib/pwaUpdate';
import { useAppStore } from '../../../src/store/useAppStore';
import { endTestGuestSession } from '../../setup';
import { mockSetNeedRefresh, mockUpdateServiceWorker, setupReloadPromptTest, teardownReloadPromptTest } from './reloadPromptTestFixture';

// In its own file: a requested reload keeps the preload paused for the page.
describe('PWA update and background preload', () => {
  beforeEach(setupReloadPromptTest);
  afterEach(teardownReloadPromptTest);

  test('the new worker is activated only after the running background preload has ended', async () => {
    endTestGuestSession();
    useAppStore.setState({ userData: null, dataOwner: null, localWorkout: null, syncing: false, localPersistenceBlocked: false });
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });
    let finish!: () => void;
    const next = vi.fn(async () => undefined);
    const started = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const stop = scheduleSequentialIdlePreload([started, next], {
      initialDelayMs: 0, fallbackIdleDelayMs: 0, isConstrainedNetwork: () => false,
    });
    try {
      await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
      render(<ReloadPrompt />);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' })); });
      expect(pwaUpdateModule.applyPWAUpdate).not.toHaveBeenCalled();
      vi.mocked(pwaUpdateModule.applyPWAUpdate).mockImplementationOnce(async () => {
        expect(next).not.toHaveBeenCalled();
        throw new Error('Aggiornamento interrotto');
      });
      await act(async () => { finish(); });
      await vi.waitFor(() => expect(pwaUpdateModule.applyPWAUpdate).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(next).toHaveBeenCalledOnce());
    } finally { stop(); }
  });
});
