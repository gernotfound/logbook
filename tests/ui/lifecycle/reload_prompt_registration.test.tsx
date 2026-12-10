import React from 'react';
import { beforeEach, afterEach, describe, test, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import ReloadPrompt from '../../../src/components/UI/ReloadPrompt';
import { useRegisterSW } from '../../../src/lib/pwaRegistration';
import * as pwaUpdateModule from '../../../src/lib/pwaUpdate';
import { setupReloadPromptTest, teardownReloadPromptTest, mockSetNeedRefresh, mockUpdateServiceWorker } from './reloadPromptTestFixture';

describe('service worker registration and visibility checks', () => {
  beforeEach(setupReloadPromptTest);
  afterEach(teardownReloadPromptTest);

  test('R1: Checks for service worker update when tab visibility changes to visible', async () => {
    const mockUpdate = vi.fn().mockResolvedValue(undefined);
    const mockGetRegistration = vi.fn().mockResolvedValue({
      active: { state: 'activated' },
      update: mockUpdate,
    });

    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        getRegistration: mockGetRegistration,
      },
      writable: true,
      configurable: true,
    });

    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [false, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });

    const { unmount } = render(<ReloadPrompt />);

    // Simulate tab becoming visible
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(mockGetRegistration).toHaveBeenCalled();
    expect(mockUpdate).toHaveBeenCalled();

    unmount();
  });

  test('R1: a waiting worker on foreground restores the update prompt', async () => {
    const mockUpdate = vi.fn().mockResolvedValue(undefined);
    const mockGetRegistration = vi.fn().mockResolvedValue({
      active: { state: 'activated' },
      update: mockUpdate,
      waiting: {},
    });

    Object.defineProperty(navigator, 'serviceWorker', {
      value: { getRegistration: mockGetRegistration },
      writable: true,
      configurable: true,
    });

    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [false, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });

    const { unmount } = render(<ReloadPrompt />);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(mockSetNeedRefresh).toHaveBeenCalledWith(true);
    expect(mockUpdate).not.toHaveBeenCalled();
    unmount();
  });

  test('initial registration is not an update and periodic discovery resumes after activation', async () => {
    vi.useFakeTimers();
    let onRegistered: ((scriptUrl: string, registration: ServiceWorkerRegistration | undefined) => void) | undefined;
    vi.mocked(useRegisterSW).mockImplementation(options => {
      onRegistered = options?.onRegisteredSW;
      return { needRefresh: [false, mockSetNeedRefresh], offlineReady: [false, vi.fn()], updateServiceWorker: mockUpdateServiceWorker };
    });
    const first = { state: 'installed' as ServiceWorkerState };
    const registration = {
      active: null as { state: ServiceWorkerState } | null,
      waiting: first as { state: ServiceWorkerState } | null,
      installing: null,
      update: vi.fn(async () => { registration.waiting = { state: 'installed' }; }),
    };
    const view = render(<ReloadPrompt />);
    try {
      await act(async () => { onRegistered?.('/sw.js', registration as unknown as ServiceWorkerRegistration); });
      expect(registration.update).not.toHaveBeenCalled();
      expect(mockSetNeedRefresh).not.toHaveBeenCalled();
      registration.active = first;
      first.state = 'activated';
      registration.waiting = null;
      await act(async () => { await vi.advanceTimersByTimeAsync(60 * 60 * 1000); });
      expect(registration.update).toHaveBeenCalledOnce();
      expect(mockSetNeedRefresh).toHaveBeenCalledExactlyOnceWith(true);
    } finally { view.unmount(); vi.useRealTimers(); }
  });

  test('R1: manual update waiting event restores the update prompt', () => {
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [false, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });

    const { unmount } = render(<ReloadPrompt />);
    act(() => {
      window.dispatchEvent(new Event('logbook:pwa-update-waiting'));
    });

    expect(mockSetNeedRefresh).toHaveBeenCalledWith(true);
    unmount();
  });

  test('dismissal prevents an older foreground registration check from reopening the update banner', async () => {
    let completeLookup!: (registration: ServiceWorkerRegistration) => void;
    const getRegistration = vi.fn(() => new Promise<ServiceWorkerRegistration>(resolve => { completeLookup = resolve; }));
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { getRegistration },
      configurable: true,
    });
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [true, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });

    const view = render(<ReloadPrompt />);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(getRegistration).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi notifica' }));

    const registration = { active: { state: 'activated' }, waiting: {}, update: vi.fn() } as unknown as ServiceWorkerRegistration;
    await act(async () => { completeLookup(registration); });
    expect(registration.update).not.toHaveBeenCalled();
    expect(mockSetNeedRefresh).toHaveBeenCalledWith(false);
    expect(mockSetNeedRefresh).not.toHaveBeenCalledWith(true);
    view.unmount();
  });

  test('a foreground worker check completing after unmount cannot update the removed prompt', async () => {
    let finishUpdate!: () => void;
    const registration = {
      active: { state: 'activated' },
      waiting: null as ServiceWorker | null,
      installing: null,
      update: vi.fn(() => new Promise<void>(resolve => { finishUpdate = resolve; })),
    };
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { getRegistration: vi.fn().mockResolvedValue(registration) },
      configurable: true,
    });
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [false, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });

    const view = render(<ReloadPrompt />);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(registration.update).toHaveBeenCalledOnce();
    view.unmount();

    await act(async () => {
      registration.waiting = {} as ServiceWorker;
      finishUpdate();
    });
    expect(mockSetNeedRefresh).not.toHaveBeenCalledWith(true);
  });

  test('R1 Edge Case: Does NOT trigger update when visibility changes to hidden', async () => {
    const mockUpdate = vi.fn().mockResolvedValue(undefined);
    const mockGetRegistration = vi.fn().mockResolvedValue({
      active: { state: 'activated' },
      update: mockUpdate,
    });

    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        getRegistration: mockGetRegistration,
      },
      writable: true,
      configurable: true,
    });

    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [false, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });

    const { unmount } = render(<ReloadPrompt />);

    // Simulate tab becoming hidden
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(mockGetRegistration).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();

    unmount();
  });

  test('R1 Edge Case: Safely handles environment without navigator.serviceWorker', async () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      value: undefined,
      writable: true,
      configurable: true,
    });

    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [false, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });

    const { unmount } = render(<ReloadPrompt />);

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(mockUpdateServiceWorker).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();

    unmount();
  });

  test('closing the prompt invalidates a waiting registration check started before dismissal', async () => {
    let onRegistered: ((scriptUrl: string, registration: ServiceWorkerRegistration | undefined) => void) | undefined;
    vi.mocked(useRegisterSW).mockImplementation(options => {
      onRegistered = options?.onRegisteredSW;
      return { needRefresh: [true, mockSetNeedRefresh], offlineReady: [false, vi.fn()], updateServiceWorker: mockUpdateServiceWorker };
    });
    let finishUpdate!: () => void;
    const registration = {
      active: { state: 'activated' },
      waiting: null as ServiceWorker | null,
      installing: null,
      update: vi.fn(() => new Promise<void>(resolve => {
        finishUpdate = () => {
          registration.waiting = { state: 'installed' } as ServiceWorker;
          resolve();
        };
      })),
    };
    const view = render(<ReloadPrompt />);
    act(() => { onRegistered?.('/sw.js', registration as unknown as ServiceWorkerRegistration); });
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi notifica' }));
    await act(async () => { finishUpdate(); });
    expect(mockSetNeedRefresh).toHaveBeenCalledWith(false);
    expect(mockSetNeedRefresh).not.toHaveBeenCalledWith(true);
    view.unmount();
  });

  test('registration exposes an already-waiting worker without activating or reloading it', async () => {
    let onRegistered: ((scriptUrl: string, registration: ServiceWorkerRegistration | undefined) => void) | undefined;
    vi.mocked(useRegisterSW).mockImplementation(options => {
      onRegistered = options?.onRegisteredSW;
      return { needRefresh: [false, mockSetNeedRefresh], offlineReady: [false, vi.fn()], updateServiceWorker: mockUpdateServiceWorker };
    });
    const view = render(<ReloadPrompt />);
    const registration = {
      active: { state: 'activated' },
      waiting: { state: 'installed' },
      update: vi.fn().mockResolvedValue(undefined),
    } as unknown as ServiceWorkerRegistration;

    await act(async () => {
      onRegistered?.('/sw.js', registration);
      await Promise.resolve();
    });

    expect(mockSetNeedRefresh).toHaveBeenCalledExactlyOnceWith(true);
    expect(registration.update).not.toHaveBeenCalled();
    expect(pwaUpdateModule.applyPWAUpdate).not.toHaveBeenCalled();
    view.unmount();
  });

  test('periodic registration check reveals a worker that became waiting after the first check', async () => {
    vi.useFakeTimers();
    let onRegistered: ((scriptUrl: string, registration: ServiceWorkerRegistration | undefined) => void) | undefined;
    vi.mocked(useRegisterSW).mockImplementation(options => {
      onRegistered = options?.onRegisteredSW;
      return { needRefresh: [false, mockSetNeedRefresh], offlineReady: [false, vi.fn()], updateServiceWorker: mockUpdateServiceWorker };
    });
    const registration = {
      active: { state: 'activated' },
      waiting: null as ServiceWorker | null,
      installing: null,
      update: vi.fn(async () => {
        if (registration.update.mock.calls.length === 2) {
          registration.waiting = { state: 'installed' } as ServiceWorker;
        }
      }),
    };
    const view = render(<ReloadPrompt />);
    try {
      await act(async () => { onRegistered?.('/sw.js', registration as unknown as ServiceWorkerRegistration); await Promise.resolve(); });
      expect(mockSetNeedRefresh).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(60 * 60 * 1000); });
      expect(registration.update).toHaveBeenCalledTimes(2);
      expect(mockSetNeedRefresh).toHaveBeenCalledExactlyOnceWith(true);
      expect(pwaUpdateModule.applyPWAUpdate).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  test('an outstanding registration check cannot reopen the prompt after unmount', async () => {
    let onRegistered: ((scriptUrl: string, registration: ServiceWorkerRegistration | undefined) => void) | undefined;
    vi.mocked(useRegisterSW).mockImplementation(options => {
      onRegistered = options?.onRegisteredSW;
      return { needRefresh: [false, mockSetNeedRefresh], offlineReady: [false, vi.fn()], updateServiceWorker: mockUpdateServiceWorker };
    });
    let finishUpdate!: () => void;
    const registration = {
      active: { state: 'activated' },
      waiting: null as ServiceWorker | null,
      installing: null,
      update: vi.fn(() => new Promise<void>(resolve => {
        finishUpdate = () => {
          registration.waiting = { state: 'installed' } as ServiceWorker;
          resolve();
        };
      })),
    };
    const view = render(<ReloadPrompt />);
    act(() => { onRegistered?.('/sw.js', registration as unknown as ServiceWorkerRegistration); });
    view.unmount();
    await act(async () => { finishUpdate(); });
    expect(mockSetNeedRefresh).not.toHaveBeenCalled();
  });

  test('a foreground check does not publish a waiting result after the tab becomes hidden', async () => {
    const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    let finishLookup!: (registration: ServiceWorkerRegistration) => void;
    const lookup = vi.fn(() => new Promise<ServiceWorkerRegistration>(resolve => { finishLookup = resolve; }));
    const registration = {
      active: { state: 'activated' },
      waiting: { state: 'installed' },
      update: vi.fn(),
    } as unknown as ServiceWorkerRegistration;
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { getRegistration: lookup }, writable: true, configurable: true,
    });
    vi.mocked(useRegisterSW).mockReturnValue({
      needRefresh: [false, mockSetNeedRefresh],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mockUpdateServiceWorker,
    });
    const view = render(<ReloadPrompt />);
    try {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(lookup).toHaveBeenCalledOnce();
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      await act(async () => { finishLookup(registration); });
      expect(registration.update).not.toHaveBeenCalled();
      expect(mockSetNeedRefresh).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      if (originalVisibility) Object.defineProperty(document, 'visibilityState', originalVisibility);
      else Reflect.deleteProperty(document, 'visibilityState');
    }
  });

  test('R1: onRegistered checks immediately, keeps the periodic timer and handles errors gracefully', async () => {
    vi.useFakeTimers();
    let registeredCallback: ((scriptUrl: string, r: any) => void) | undefined;
    let registerErrorCallback: ((error: any) => void) | undefined;

    vi.mocked(useRegisterSW).mockImplementation((options) => {
      registeredCallback = options?.onRegisteredSW;
      registerErrorCallback = options?.onRegisterError;
      return {
        needRefresh: [false, mockSetNeedRefresh],
        offlineReady: [false, vi.fn()],
        updateServiceWorker: mockUpdateServiceWorker,
      };
    });

    const { unmount } = render(<ReloadPrompt />);

    expect(registeredCallback).toBeDefined();
    expect(registerErrorCallback).toBeDefined();

    const mockRegistration = {
      active: { state: 'activated' },
      update: vi.fn().mockResolvedValue(undefined),
    };

    // Trigger onRegisteredSW
    act(() => {
      registeredCallback!('/sw.js', mockRegistration);
    });

    // Registration performs an immediate check.
    expect(mockRegistration.update).toHaveBeenCalledTimes(1);

    // Let the browser promise settle before advancing an hour of wall time.
    await act(async () => { await vi.advanceTimersByTimeAsync(60 * 60 * 1000); });

    expect(mockRegistration.update).toHaveBeenCalledTimes(2);

    // Trigger onRegisterError
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    act(() => {
      registerErrorCallback!(new Error('Test SW error'));
    });
    expect(consoleSpy).toHaveBeenCalledWith('SW registration error:', expect.any(Error));
    consoleSpy.mockRestore();

    unmount();
    vi.useRealTimers();
  });
  test('teardown restores browser property descriptors after hidden SW and fake-timer simulations', () => {
    const originalWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
    const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { getRegistration: vi.fn() }, configurable: true,
    });
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    const beforeFakeClock = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2010-01-01T00:00:00.000Z'));
    expect(Date.now()).toBe(Date.parse('2010-01-01T00:00:00.000Z'));

    teardownReloadPromptTest();

    expect(Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')).toEqual(originalWorker);
    expect(Object.getOwnPropertyDescriptor(document, 'visibilityState')).toEqual(originalVisibility);
    expect(Date.now()).toBeGreaterThan(beforeFakeClock - 60_000);
  });

});
