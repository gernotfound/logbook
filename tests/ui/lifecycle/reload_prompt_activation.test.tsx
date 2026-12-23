import React from 'react';
import type { UserData } from '../../../src/types';
import { beforeEach, afterEach, describe, test, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import ReloadPrompt from '../../../src/components/UI/ReloadPrompt';
import { useRegisterSW } from '../../../src/lib/pwaRegistration';
import { idbStore, localStorageMock, testAccountSession } from '../../setup';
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
    expect(event.defaultPrevented).toBe(true);
    screen.getByText('Aggiornamento richiesto per caricare questa schermata');
    expect(mockUpdateServiceWorker).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Chiudi/i }));
    expect(screen.queryByText('Aggiornamento richiesto per caricare questa schermata')).toBeNull();
  });

  test('a chunk failure verifies local data and activates the new worker via the same update path', async () => {
    await prepareUnlockedTestArchive('user:test-user-id');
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
    const owner = 'user:test-user-id';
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
    const owner = 'user:test-user-id';
    await prepareUnlockedTestArchive(owner);
    localStorage.setItem(`logbook:v2:${owner}:health-consent-generation`, '3');
    const update = vi.fn();
    const { unmount } = render(<BufferedInput id="recoverable-draft" value="" onChange={update} aria-label="Recoverable" />);
    fireEvent.change(screen.getByLabelText('Recoverable'), { target: { value: '82,5' } });
    const name = 'draft:buffered:input:recoverable-draft';
    const ciphertext = localStorage.getItem(protectedDeviceKey(name, owner));
    expect(ciphertext).toMatch(/^tlb-sealed:v1:/);
    expect(JSON.parse(readDeviceValueStrict(name, owner)!)).toMatchObject({
      __logbookBufferedDraft: 1, owner, name, consentRevision: 3, value: '82,5',
    });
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
    await prepareUnlockedTestArchive('user:test-user-id');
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
    testAccountSession.currentUser = null;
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
    testAccountSession.currentUser = null;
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
    testAccountSession.currentUser = null;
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
    testAccountSession.currentUser = null;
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

  test('a Kinde fitness realm closing during IndexedDB verification cannot activate the waiting worker', async () => {
    testAccountSession.currentUser = null;
    useAppStore.setState({ userData: null, dataOwner: null, localWorkout: null,
      syncing: false, localPersistenceBlocked: false });
    let started!: () => void;
    let complete!: () => void;
    const began = new Promise<void>(resolve => { started = resolve; });
    const heldReadback = new Promise<void>(resolve => { complete = resolve; });
    const close = registerKindeCandidateReloadGuard({ current: () => true, verifyDurable: async () => {
      started();
      await heldReadback;
    } });
    try {
      vi.mocked(useRegisterSW).mockReturnValue({
        needRefresh: [true, mockSetNeedRefresh],
        offlineReady: [false, vi.fn()],
        updateServiceWorker: mockUpdateServiceWorker,
      });
      render(<ReloadPrompt />);
      fireEvent.click(screen.getByRole('button', { name: /Aggiorna applicazione/i }));
      await began;
      await act(async () => {
        close();
        complete();
      });
      expect(pwaUpdateModule.applyPWAUpdate).not.toHaveBeenCalled();
      expect(screen.getByText(/Archivio account in verifica/i)).not.toBeNull();
    } finally {
      close();
      complete();
    }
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
    await prepareUnlockedTestArchive('user:test-user-id');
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
    const progress = screen.getByRole('progressbar', { name: 'Avanzamento delle fasi di aggiornamento' });
    expect(progress.getAttribute('aria-valuenow')).toBe('50');
    expect(progress.getAttribute('aria-valuetext')).toBe('2 di 4 fasi completate');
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
    testAccountSession.currentUser = null;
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
      expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50');
      expect(screen.getByRole('button', { name: 'Annulla aggiornamento' })).toHaveProperty('disabled', false);
    }
    await act(async () => fail(new Error('Il browser non ha completato l’aggiornamento.')));
    expect(screen.getByRole('button', { name: 'Riprova aggiornamento' }).textContent).toBe('Riprova');
    expect(screen.getByRole('button', { name: 'Riprova aggiornamento' })).toHaveProperty('disabled', false);
    expect(screen.getByText('Il browser non ha completato l’aggiornamento.').classList.contains('ui-reload-prompt-error')).toBe(true);
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  test('advances only after the actual four milestones and retains completion when navigation is requested', async () => {
    testAccountSession.currentUser = null;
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
    vi.mocked(pwaUpdateModule.applyPWAUpdate).mockImplementationOnce((_container, navigate) =>
      new Promise<void>((resolve, reject) => {
        activate = () => { void Promise.resolve().then(() => navigate(assertInstalled)).then(resolve, reject); };
      }));
    render(<ReloadPrompt reloadDocument={reloadDocument} />);
    const progress = () => screen.getByRole('progressbar').getAttribute('aria-valuenow');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Aggiorna applicazione' })); });
    expect(progress()).toBe('0');
    await act(async () => { finishInitial(); });
    expect(progress()).toBe('25');
    await act(async () => { resolveTarget(); });
    expect(progress()).toBe('50');
    await act(async () => { activate(); });
    expect(progress()).toBe('75');
    expect(reloadDocument).not.toHaveBeenCalled();
    await act(async () => { finishFinal(); });
    expect(progress()).toBe('100');
    expect(reloadDocument).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Ricarica applicazione' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi notifica' }));
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  test('does not report 100 percent if the final worker proof or navigation fails', async () => {
    testAccountSession.currentUser = null;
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
    testAccountSession.currentUser = null;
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
