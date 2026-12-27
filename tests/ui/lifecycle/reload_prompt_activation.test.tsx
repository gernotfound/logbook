import type { UserData } from '../../../src/types';
import { beforeEach, afterEach, describe, test, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import ReloadPrompt from '../../../src/components/UI/ReloadPrompt';
import { useRegisterSW } from '../../../src/lib/pwaRegistration';
import { idbStore, localStorageMock, endTestGuestSession } from '../../setup';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { protectedDeviceKey, readDeviceValueStrict } from '../../../src/lib/sync/deviceStorage';
import { initializeLocal } from '../../../src/lib/sync/localRepository';
import { vaultControlKey } from '../../../src/lib/sync/secureArchiveSession';
import { UserDataSchema } from '../../../src/lib/schema';
import { useAppStore } from '../../../src/store/useAppStore';
import { BufferedInput } from '../../../src/components/UI/BufferedInput';
import { invalidateSession } from '../../../src/lib/sync/session';
import * as pwaUpdateModule from '../../../src/lib/pwaUpdate';
import { checkPublishedRelease, observePublishedRelease, PUBLISHED_RELEASE_OBSERVED_EVENT } from '../../../src/lib/pwaRelease';
import * as reloadBarrierModule from '../../../src/lib/sync/reloadBarrier';
import { registerKindeCandidateReloadGuard } from '../../../src/lib/sync/kindeCandidateReloadFence';
import { setupReloadPromptTest, teardownReloadPromptTest, mockSetNeedRefresh, mockUpdateServiceWorker } from './reloadPromptTestFixture';

describe('PWA reload activation and data barriers', () => {
  beforeEach(setupReloadPromptTest);
  afterEach(teardownReloadPromptTest);

  test('R1: ReloadPrompt does not render anything when needRefresh is false', () => {
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [false, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });

    const { container } = render(<ReloadPrompt />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByText(/Nuova versione disponibile/i)).toBeNull();
  });

  test('a chunk failure opens a dismissible prompt instead of reloading automatically', () => {
    vi.mocked(useRegisterSW).mockReturnValue({ needRefresh: [false, mockSetNeedRefresh], offlineReady: [false, vi.fn()], updateServiceWorker: mockUpdateServiceWorker });
    render(<ReloadPrompt />);
    const event = new Event('vite:preloadError', { cancelable: true });
    act(() => { window.dispatchEvent(event); });
    // A prevented event makes Vite resolve the import empty and crash the section.
    expect(event.defaultPrevented).toBe(false);
    screen.getByText('Aggiornamento richiesto per caricare questa schermata');
    expect(mockUpdateServiceWorker).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Chiudi/i }));
    expect(screen.queryByText('Aggiornamento richiesto per caricare questa schermata')).toBeNull();
  });

  test('a chunk failure verifies local data and activates the new worker via the same update path', async () => {
    await prepareUnlockedTestArchive('guest');
    const barrier = vi.spyOn(reloadBarrierModule, 'prepareForReload');
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [false, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });
    render(<ReloadPrompt />);
    act(() => { window.dispatchEvent(new Event('vite:preloadError', { cancelable: true })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' })); });
    expect(barrier).toHaveBeenCalledOnce();
    expect(pwaUpdateModule.applyPWAUpdate).toHaveBeenCalledOnce();
    expect(mockUpdateServiceWorker).not.toHaveBeenCalled();
  });

  test('never activates an update when an existing encrypted archive loses its vault control', async () => {
    const owner = 'guest';
    await prepareUnlockedTestArchive(owner);
    const userData = UserDataSchema.parse({ profile: { height: '181' } }) as unknown as UserData;
    await initializeLocal(owner, userData);
    const storageKey = 'logbook:v2:' + owner;
    const preservedCiphertext = idbStore[storageKey] as string;
    expect(preservedCiphertext).toMatch(/^tlb-sealed:v1:/);

    // Simulate a lost control record without removing the owner's ciphertext.
    localStorage.removeItem(vaultControlKey(owner));
    useAppStore.setState({
      userData, dataOwner: owner, localWorkout: null,
      syncing: false, localPersistenceBlocked: false,
    });
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });
    render(<ReloadPrompt />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Aggiorna applicazione/i }));
    });

    screen.getByText(/Archivio protetto non pronto.*dati locali sono conservati/i);
    expect(pwaUpdateModule.applyPWAUpdate).not.toHaveBeenCalled();
    expect(mockUpdateServiceWorker).not.toHaveBeenCalled();
    expect(idbStore[storageKey]).toBe(preservedCiphertext);
  });

  test('a rejected chunk-failure reload barrier keeps the update prompt visible', async () => {
    vi.spyOn(reloadBarrierModule, 'prepareForReload').mockRejectedValueOnce(new Error('Ultime modifiche non salvate'));
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [false, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });
    render(<ReloadPrompt />);
    act(() => { window.dispatchEvent(new Event('vite:preloadError', { cancelable: true })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' })); });
    screen.getByText('Ultime modifiche non salvate');
    screen.getByText('Aggiornamento richiesto per caricare questa schermata');
    expect(pwaUpdateModule.applyPWAUpdate).not.toHaveBeenCalled();
    expect(mockUpdateServiceWorker).not.toHaveBeenCalled();
  });

  test('unmount flushes a buffered input only in its original session', () => {
    const update = vi.fn();
    const first = render(<BufferedInput value="" onChange={update} aria-label="Bozza" />);
    fireEvent.change(screen.getByLabelText('Bozza'), { target: { value: '7,5' } });
    first.unmount();
    expect(update).toHaveBeenCalledExactlyOnceWith('7,5');
    update.mockClear();
    const second = render(<BufferedInput value="" onChange={update} aria-label="Bozza" />);
    fireEvent.change(screen.getByLabelText('Bozza'), { target: { value: 'private' } });
    invalidateSession(); second.unmount();
    expect(update).not.toHaveBeenCalled();
  });

  test('rerendering a buffered input does not repeat strict owner storage reads', () => {
    const update = vi.fn();
    const view = render(<BufferedInput id="stable-session-draft" value="" onChange={update} aria-label="Stable" />);
    useAppStore.setState({ localPersistenceBlocked: false, saveError: null });
    localStorageMock.getItem.mockImplementation(() => { throw new Error('storage unavailable after mount'); });

    expect(() => view.rerender(
      <BufferedInput id="stable-session-draft" value="remote" onChange={update} aria-label="Stable" />,
    )).not.toThrow();
    expect(useAppStore.getState().localPersistenceBlocked).toBe(false);
    view.unmount();
  });

  test('a dirty buffered field leaves a sealed owner-scoped recovery copy before session invalidation', async () => {
    const owner = 'guest';
    await prepareUnlockedTestArchive(owner);
    const update = vi.fn();
    const { unmount } = render(<BufferedInput id="recoverable-draft" value="" onChange={update} aria-label="Recoverable" />);
    fireEvent.change(screen.getByLabelText('Recoverable'), { target: { value: '82,5' } });
    const name = 'draft:buffered:input:recoverable-draft';
    const ciphertext = localStorage.getItem(protectedDeviceKey(name, owner));
    expect(ciphertext).toMatch(/^tlb-sealed:v1:/);
    expect(readDeviceValueStrict(name, owner)).toBe('82,5');
    invalidateSession();
    unmount();
    expect(localStorage.getItem(protectedDeviceKey(name, owner))).toBe(ciphertext);
    expect(update).not.toHaveBeenCalled();
  });

  test('R1 & R2: ReloadPrompt renders non-invasive dark glassmorphic banner when needRefresh is true', () => {
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });

    render(<ReloadPrompt />);

    // Check alert role for accessibility
    const alertElement = screen.getByRole('alert');
    expect(alertElement).toBeDefined();
    expect(alertElement.className).toContain('reload-prompt-toast');

    // Verify Sentence case typography and message
    screen.getByText('Nuova versione disponibile');

    // Verify buttons exist
    const updateBtn = screen.getByRole('button', { name: 'Aggiorna applicazione' });
    const closeBtn = screen.getByRole('button', { name: /Chiudi/i });
    expect(updateBtn).toBeDefined();
    expect(closeBtn).toBeDefined();
  });

  test('R2: Clicking "Aggiorna" uses the explicit SW activation and durable reload path', async () => {
    await prepareUnlockedTestArchive('guest');
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });

    render(<ReloadPrompt />);

    const updateBtn = screen.getByRole('button', { name: 'Aggiorna applicazione' });
    await act(async () => {
      fireEvent.click(updateBtn);
    });

    expect(pwaUpdateModule.applyPWAUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdateServiceWorker).not.toHaveBeenCalled();
  });

  test('updates from the login screen without reporting a changed guest session', async () => {
    endTestGuestSession();
    useAppStore.setState({ userData: null, dataOwner: null, localWorkout: null, syncing: false, localPersistenceBlocked: false });
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });

    render(<ReloadPrompt />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' }));
    });

    expect(pwaUpdateModule.applyPWAUpdate).toHaveBeenCalledOnce();
    expect(screen.queryByText(/Sessione cambiata/i)).toBeNull();
  });

  test('a native waiting signal also resolves the latest published release before activation', async () => {
    endTestGuestSession();
    useAppStore.setState({ userData: null, dataOwner: null, localWorkout: null, syncing: false, localPersistenceBlocked: false });
    const target = { version: '9.99.0', sha: 'b'.repeat(40) };
    vi.mocked(observePublishedRelease).mockResolvedValueOnce({ kind: 'available', release: target });
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });
    render(<ReloadPrompt />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' })); });
    expect(pwaUpdateModule.applyPWAUpdate).toHaveBeenCalledExactlyOnceWith(
      navigator.serviceWorker, expect.any(Function), undefined, expect.objectContaining({ expectedRelease: target }),
    );
  });

  test('an independently discovered release is refreshed on click and the progress/error survives a current observation', async () => {
    endTestGuestSession();
    useAppStore.setState({ userData: null, dataOwner: null, localWorkout: null, syncing: false, localPersistenceBlocked: false });
    const oldTarget = { version: '9.98.0', sha: 'a'.repeat(40) };
    const latest = { version: '9.99.0', sha: 'b'.repeat(40) };
    vi.mocked(checkPublishedRelease).mockResolvedValueOnce({ kind: 'available', release: oldTarget });
    vi.mocked(observePublishedRelease).mockResolvedValueOnce({ kind: 'available', release: latest });
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [false, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });
    let fail!: (error: Error) => void;
    vi.mocked(pwaUpdateModule.applyPWAUpdate).mockImplementationOnce(() =>
      new Promise<void>((_resolve, reject) => { fail = reject; }));
    render(<ReloadPrompt />);
    await act(async () => {});
    expect(screen.getByText(/Versione 9\.98\.0 pubblicata/)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' })); });
    expect(pwaUpdateModule.applyPWAUpdate).toHaveBeenCalledWith(
      navigator.serviceWorker, expect.any(Function), undefined, expect.objectContaining({ expectedRelease: latest }),
    );
    act(() => {
      window.dispatchEvent(new CustomEvent(PUBLISHED_RELEASE_OBSERVED_EVENT, {
        detail: { version: __APP_VERSION__, sha: __BUILD_SHA__ },
      }));
    });
    expect(screen.getByRole('button', { name: 'Aggiorna applicazione' })).toHaveProperty('disabled', true);
    await act(async () => { fail(new Error('Release sostituita')); });
    expect(screen.getByText('Release sostituita')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi notifica' }));
    expect(screen.queryByText('Release sostituita')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Aggiorna applicazione' })).toBeNull();
  });

  test('a Kinde fitness realm with unreadable ciphertext blocks the real PWA button on an otherwise empty login page', async () => {
    endTestGuestSession();
    useAppStore.setState({ userData: null, dataOwner: null, localWorkout: null,
      syncing: false, localPersistenceBlocked: false });
    const readback = vi.fn().mockRejectedValue(new Error('Archivio Kinde non leggibile'));
    const close = registerKindeCandidateReloadGuard({ current: () => true, verifyDurable: readback });
    try {
      vi.mocked(useRegisterSW).mockReturnValue({
        needRefresh: [true, mockSetNeedRefresh],
        offlineReady: [false, vi.fn()],
        updateServiceWorker: mockUpdateServiceWorker,
      });
      render(<ReloadPrompt />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Aggiorna applicazione/i }));
      });
      expect(readback).toHaveBeenCalledOnce();
      screen.getByText('Archivio Kinde non leggibile');
      expect(pwaUpdateModule.applyPWAUpdate).not.toHaveBeenCalled();
    } finally { close(); }
  });

  const accountPage = () => {
    endTestGuestSession();
    useAppStore.setState({ userData: null, dataOwner: null, localWorkout: null,
      syncing: false, localPersistenceBlocked: false });
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });
  };

  test('a Kinde fitness realm replaced during IndexedDB verification activates only after the new realm is proved', async () => {
    accountPage();
    let started!: () => void;
    let complete!: () => void;
    const began = new Promise<void>(resolve => { started = resolve; });
    const heldReadback = new Promise<void>(resolve => { complete = resolve; });
    const closeFirst = registerKindeCandidateReloadGuard({ current: () => true, verifyDurable: async () => {
      started();
      await heldReadback;
      // The real realm rejects its own readback once it has been closed.
      throw new Error('Realm chiuso');
    } });
    let closeSecond = () => {};
    try {
      render(<ReloadPrompt />);
      fireEvent.click(screen.getByRole('button', { name: /Aggiorna applicazione/i }));
      await began;
      const replacement = vi.fn(async () => { expect(pwaUpdateModule.applyPWAUpdate).not.toHaveBeenCalled(); });
      closeFirst();
      closeSecond = registerKindeCandidateReloadGuard({ current: () => true, verifyDurable: replacement });
      await act(async () => { complete(); });
      expect(pwaUpdateModule.applyPWAUpdate).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(pwaUpdateModule.applyPWAUpdate).toHaveBeenCalledOnce());
      expect(replacement).toHaveBeenCalledOnce();
      expect(screen.queryByText(/in verifica|Realm chiuso|Sessione cambiata/i)).toBeNull();
    } finally {
      closeFirst();
      closeSecond();
      complete();
    }
  });

  test('a realm that never settles blocks the update after a bounded wait', async () => {
    accountPage();
    vi.useFakeTimers();
    let settled = true;
    const readback = vi.fn().mockResolvedValue(undefined);
    const close = registerKindeCandidateReloadGuard({ current: () => settled, verifyDurable: readback });
    settled = false;
    try {
      render(<ReloadPrompt />);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' })); });
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(screen.queryByText(/Archivio account in verifica/i)).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      screen.getByText(/Archivio account in verifica/i);
      expect(readback).not.toHaveBeenCalled();
      expect(pwaUpdateModule.applyPWAUpdate).not.toHaveBeenCalled();
    } finally { close(); }
  });

  test.each([
    ['opens', false], ['reopens', true],
  ])('the update completes at the first attempt when the diary %s during activation, after proving the new realm', async (_label, openBefore) => {
    accountPage();
    let close = openBefore
      ? registerKindeCandidateReloadGuard({ current: () => true, verifyDurable: async () => {} }) : () => {};
    const readback = vi.fn().mockResolvedValue(undefined);
    const reloadDocument = vi.fn(() => { expect(readback).toHaveBeenCalledOnce(); });
    vi.mocked(pwaUpdateModule.applyPWAUpdate).mockImplementationOnce(async (_container, navigate) => {
      close();
      close = registerKindeCandidateReloadGuard({ current: () => true, verifyDurable: readback });
      await navigate(() => {});
    });
    try {
      render(<ReloadPrompt reloadDocument={reloadDocument} />);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' })); });
      expect(reloadDocument).toHaveBeenCalledOnce();
      expect(screen.queryByText(/Sessione cambiata/i)).toBeNull();
    } finally { close(); }
  });

  test('a diary opened during activation with an unreadable archive still blocks the navigation', async () => {
    accountPage();
    let close = () => {};
    const reloadDocument = vi.fn();
    vi.mocked(pwaUpdateModule.applyPWAUpdate).mockImplementationOnce(async (_container, navigate) => {
      close = registerKindeCandidateReloadGuard({ current: () => true, verifyDurable: async () => {
        throw new Error('Archivio Kinde non leggibile');
      } });
      await navigate(() => {});
    });
    try {
      render(<ReloadPrompt reloadDocument={reloadDocument} />);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' })); });
      screen.getByText('Archivio Kinde non leggibile');
      expect(reloadDocument).not.toHaveBeenCalled();
    } finally { close(); }
  });

  test.each([
    ['a second release published during the download is installed in the same attempt', 'c', 2],
    ['a release that is simply not installed yet is not retried', 'b', 1],
  ])('%s', async (_label, latestSha, attempts) => {
    accountPage();
    const target = { version: '9.98.0', sha: 'b'.repeat(40) };
    const latest = { version: latestSha === 'b' ? '9.98.0' : '9.99.0', sha: latestSha.repeat(40) };
    vi.mocked(observePublishedRelease)
      .mockResolvedValueOnce({ kind: 'available', release: target })
      .mockResolvedValueOnce({ kind: 'available', release: latest });
    const reloadDocument = vi.fn();
    vi.mocked(pwaUpdateModule.applyPWAUpdate)
      .mockRejectedValueOnce(new pwaUpdateModule.PWAReleaseNotInstalledError())
      .mockImplementationOnce(async (_container, navigate) => { await navigate(() => {}); });
    render(<ReloadPrompt reloadDocument={reloadDocument} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' })); });
    const calls = vi.mocked(pwaUpdateModule.applyPWAUpdate).mock.calls;
    expect(calls.map(call => call[3]?.expectedRelease)).toEqual([target, latest].slice(0, attempts));
    expect(reloadDocument).toHaveBeenCalledTimes(attempts - 1);
    expect(screen.queryAllByText(/non è ancora installata/)).toHaveLength(2 - attempts);
  });

  test('a diary opened during the network check is proved before the worker is activated', async () => {
    accountPage();
    let close = () => {};
    vi.mocked(observePublishedRelease).mockImplementationOnce(async () => {
      close = registerKindeCandidateReloadGuard({ current: () => true, verifyDurable: async () => {
        throw new Error('Archivio Kinde non leggibile');
      } });
      return { kind: 'unknown' };
    });
    try {
      render(<ReloadPrompt />);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' })); });
      screen.getByText('Archivio Kinde non leggibile');
      expect(pwaUpdateModule.applyPWAUpdate).not.toHaveBeenCalled();
    } finally { close(); }
  });

  test('a failed durable reload barrier never attempts worker activation', async () => {
    vi.spyOn(reloadBarrierModule, 'prepareForReload').mockRejectedValueOnce(new Error('Bozza non salvata'));
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });
    render(<ReloadPrompt />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' })); });
    screen.getByText('Bozza non salvata');
    expect(pwaUpdateModule.applyPWAUpdate).not.toHaveBeenCalled();
  });

  test('Workbox controlling events cannot bypass the explicit safe reload path', () => {
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });
    render(<ReloadPrompt />);
    const options = vi.mocked(useRegisterSW).mock.calls.at(-1)?.[0];
    expect(options?.onNeedReload).toBeTypeOf('function');
    options?.onNeedReload?.();
    expect(pwaUpdateModule.applyPWAUpdate).not.toHaveBeenCalled();
    expect(mockUpdateServiceWorker).not.toHaveBeenCalled();
  });

  test('slow worker activation offers cancellation without a false failure', async () => {
    await prepareUnlockedTestArchive('guest');
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });
    let wasAborted = false;
    vi.spyOn(pwaUpdateModule, 'applyPWAUpdate').mockImplementation((_container, _reload, _timeout, options) =>
      new Promise<void>((_resolve, reject) => {
        options?.onActivationDelayed?.();
        options?.signal?.addEventListener('abort', () => {
          wasAborted = true;
          reject(new DOMException('Aggiornamento annullato.', 'AbortError'));
        }, { once: true });
      }),
    );
    render(<ReloadPrompt />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Aggiorna applicazione/i }));
    });
    const progress = screen.getByRole('progressbar', { name: 'Avanzamento dell’aggiornamento' });
    expect(progress.hasAttribute('aria-valuenow')).toBe(false);
    expect(progress.getAttribute('aria-valuetext')).toBe('Verifica installazione…');
    expect(screen.queryByText(/Il browser sta impiegando più tempo/i)).toBeNull();
    expect(screen.queryByText(/non confermata/i)).toBeNull();
    const close = screen.getByRole('button', { name: 'Annulla aggiornamento' }) as HTMLButtonElement;
    expect(close.disabled).toBe(false);
    await act(async () => { fireEvent.click(close); });
    expect(wasAborted).toBe(true);
    // This hook is mocked with a spy, not a stateful React setter.
    expect(mockSetNeedRefresh).toHaveBeenCalledWith(false);
    expect(mockUpdateServiceWorker).not.toHaveBeenCalled();
  });

  test('reports real browser phases and offers retry after a bounded update failure', async () => {
    endTestGuestSession();
    useAppStore.setState({ userData: null, dataOwner: null, localWorkout: null, syncing: false, localPersistenceBlocked: false });
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });
    let progress!: (phase: pwaUpdateModule.PWAUpdatePhase) => void;
    let fail!: (error: Error) => void;
    vi.mocked(pwaUpdateModule.applyPWAUpdate).mockImplementationOnce((_container, _reload, _timeout, options) =>
      new Promise<void>((_resolve, reject) => {
        progress = phase => options?.onPhase?.(phase);
        fail = reject;
      }));
    render(<ReloadPrompt />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' })); });
    for (const [phase, label] of [['downloading', 'Ricerca e download…'], ['installing', 'Installazione…'], ['activating', 'Attivazione…'], ['verifying', 'Verifica installazione…']] as const) {
      act(() => progress(phase));
      expect(screen.getByRole('button', { name: 'Aggiorna applicazione' }).textContent).toBe(label);
      expect(screen.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false);
      expect(screen.getByRole('progressbar').textContent).toBe('');
      expect(screen.getByRole('button', { name: 'Annulla aggiornamento' })).toHaveProperty('disabled', false);
    }
    await act(async () => fail(new Error('Il browser non ha completato l’aggiornamento.')));
    expect(screen.getByRole('button', { name: 'Riprova aggiornamento' }).textContent).toBe('Riprova');
    expect(screen.getByRole('button', { name: 'Riprova aggiornamento' })).toHaveProperty('disabled', false);
    expect(screen.getByText('Il browser non ha completato l’aggiornamento.').classList.contains('ui-reload-prompt-2')).toBe(true);
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  test('shows a percentage only for the files really downloaded, from the first to the reload', async () => {
    endTestGuestSession();
    useAppStore.setState({ userData: null, dataOwner: null, localWorkout: null, syncing: false, localPersistenceBlocked: false });
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });
    let finishInitial!: () => void;
    let finishFinal!: () => void;
    let resolveTarget!: () => void;
    let activate!: () => void;
    let downloaded!: (completed: number) => void;
    const initial = new Promise<void>(resolve => { finishInitial = resolve; });
    const final = new Promise<void>(resolve => { finishFinal = resolve; });
    const originalPrepare = reloadBarrierModule.prepareForReload;
    const barrier = vi.spyOn(reloadBarrierModule, 'prepareForReload')
      .mockImplementationOnce(async () => { await initial; return originalPrepare(); })
      .mockImplementationOnce(async () => { await final; return originalPrepare(); });
    vi.mocked(observePublishedRelease).mockImplementationOnce(() => new Promise(resolve => {
      resolveTarget = () => resolve({ kind: 'available', release: { version: '9.99.0', sha: 'b'.repeat(40) } });
    }));
    const assertInstalled = vi.fn();
    const reloadDocument = vi.fn(() => {
      expect(assertInstalled).toHaveBeenCalledOnce();
      expect(barrier).toHaveBeenCalledTimes(2);
    });
    vi.mocked(pwaUpdateModule.applyPWAUpdate).mockImplementationOnce((_container, navigate, _timeout, options) =>
      new Promise<void>((resolve, reject) => {
        downloaded = completed => options?.onInstallProgress?.({ completed, total: 48 });
        activate = () => { void Promise.resolve().then(() => navigate(assertInstalled)).then(resolve, reject); };
      }));
    render(<ReloadPrompt reloadDocument={reloadDocument} />);
    const progress = () => screen.getByRole('progressbar').getAttribute('aria-valuenow');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' })); });
    expect(progress()).toBeNull();
    await act(async () => { finishInitial(); });
    expect(progress()).toBeNull();
    await act(async () => { resolveTarget(); });
    expect(progress()).toBeNull();
    for (const [completed, percent] of [[1, '2'], [12, '25'], [47, '97'], [48, '100']] as const) {
      act(() => downloaded(completed));
      expect(progress()).toBe(percent);
      expect(screen.getByRole('progressbar').textContent).toBe(`${percent}%`);
      expect(screen.getByRole('progressbar').getAttribute('aria-valuetext')).toBe(`${completed} di 48 file scaricati`);
    }
    await act(async () => { activate(); });
    expect(reloadDocument).not.toHaveBeenCalled();
    await act(async () => { finishFinal(); });
    expect(progress()).toBe('100');
    expect(reloadDocument).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Ricarica applicazione' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi notifica' }));
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  test('does not report completion if the final worker proof or navigation fails', async () => {
    endTestGuestSession();
    useAppStore.setState({ userData: null, dataOwner: null, localWorkout: null, syncing: false, localPersistenceBlocked: false });
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });
    const reloadDocument = vi.fn(() => { throw new Error('Ricaricamento non riuscito'); });
    vi.mocked(pwaUpdateModule.applyPWAUpdate)
      .mockImplementationOnce(async (_container, navigate) => { await navigate(() => { throw new Error('Worker sostituito'); }); })
      .mockImplementationOnce(async (_container, navigate) => { await navigate(() => {}); });
    render(<ReloadPrompt reloadDocument={reloadDocument} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' })); });
    expect(screen.getByText('Worker sostituito')).toBeDefined();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(reloadDocument).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Riprova aggiornamento' })); });
    expect(screen.getByText('Ricaricamento non riuscito')).toBeDefined();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(reloadDocument).toHaveBeenCalledOnce();
  });

  test('revalidates local data immediately before navigating after activation', async () => {
    endTestGuestSession();
    useAppStore.setState({ userData: null, dataOwner: null, localWorkout: null, syncing: false, localPersistenceBlocked: false });
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });
    const originalPrepare = reloadBarrierModule.prepareForReload;
    const barrier = vi.spyOn(reloadBarrierModule, 'prepareForReload')
      .mockImplementationOnce(() => originalPrepare())
      .mockRejectedValueOnce(new Error('Bozza modificata durante l’attivazione'));
    vi.spyOn(pwaUpdateModule, 'applyPWAUpdate').mockImplementation(async (_container, reload) => {
      await reload();
    });
    render(<ReloadPrompt />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Aggiorna applicazione/i }));
    });
    expect(barrier).toHaveBeenCalledTimes(2);
    screen.getByText('Bozza modificata durante l’attivazione');
  });

  test('R2: Clicking "Chiudi" button dismisses prompt via setNeedRefresh(false)', () => {
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });

    render(<ReloadPrompt />);

    const closeBtn = screen.getByRole('button', { name: /Chiudi/i });
    act(() => {
      fireEvent.click(closeBtn);
    });

    expect(mockSetNeedRefresh).toHaveBeenCalledWith(false);
  });
});
