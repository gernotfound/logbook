import { describe, expect, it, vi } from 'vitest';
import { applyPWAUpdate, checkForAvailablePWAUpdate, checkForWaitingServiceWorker, checkForWaitingReplacement, PWA_UPDATE_DEADLINE_MS } from '../../src/lib/pwaUpdate';
import * as pwaRelease from '../../src/lib/pwaRelease';

class FakeServiceWorker extends EventTarget {
  state: ServiceWorkerState = 'installing';
}

describe('PWA update settling', () => {
  it('never advertises a first install as an update, including its transient waiting state', async () => {
    const first = Object.assign(new FakeServiceWorker(), { state: 'installed' as ServiceWorkerState });
    const registration = {
      active: null as FakeServiceWorker | null, waiting: first as FakeServiceWorker | null,
      installing: null, update: vi.fn(async () => undefined),
    };
    const detect = () => checkForWaitingReplacement(registration as unknown as ServiceWorkerRegistration);
    await expect(detect()).resolves.toBe(false);
    expect(registration.update).not.toHaveBeenCalled();
    first.state = 'activated';
    registration.active = first;
    registration.waiting = Object.assign(new FakeServiceWorker(), { state: 'installed' as ServiceWorkerState });
    await expect(detect()).resolves.toBe(true);
    expect(registration.update).not.toHaveBeenCalled();
  });

  it('waits for an installing worker before deciding that an update is waiting', async () => {
    const worker = new FakeServiceWorker();
    const registration = {
      waiting: null,
      installing: null,
      update: vi.fn(async () => {
        (registration as any).installing = worker;
        queueMicrotask(() => {
          (registration as any).waiting = worker;
          worker.state = 'installed';
          worker.dispatchEvent(new Event('statechange'));
        });
        return registration;
      }),
    } as unknown as ServiceWorkerRegistration;

    await expect(checkForWaitingServiceWorker(registration, 100)).resolves.toBe(true);
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it('returns false when the update check produces no installing or waiting worker', async () => {
    const registration = {
      waiting: null,
      installing: null,
      update: vi.fn(async () => registration),
    } as unknown as ServiceWorkerRegistration;

    await expect(checkForWaitingServiceWorker(registration, 10)).resolves.toBe(false);
  });

  it('does not trigger a redundant update when a worker is already waiting', async () => {
    const registration = {
      waiting: new FakeServiceWorker(),
      installing: null,
      update: vi.fn(),
    } as unknown as ServiceWorkerRegistration;

    await expect(checkForWaitingServiceWorker(registration, 10)).resolves.toBe(true);
    expect(registration.update).not.toHaveBeenCalled();
  });
  it('returns false when an installing worker becomes redundant without waiting', async () => {
    const worker = new FakeServiceWorker();
    const registration = {
      waiting: null,
      installing: worker,
      update: vi.fn(async () => registration),
    } as unknown as ServiceWorkerRegistration;
    const check = checkForWaitingServiceWorker(registration, 100);
    await Promise.resolve();
    worker.state = 'redundant';
    worker.dispatchEvent(new Event('statechange'));
    await expect(check).resolves.toBe(false);
    expect(registration.update).not.toHaveBeenCalled();
  });

  it('discovers a replacement waiting worker even when the detached installer never reports a terminal state', async () => {
    vi.useFakeTimers();
    try {
      const obsolete = new FakeServiceWorker();
      const replacement = Object.assign(new FakeServiceWorker(), { state: 'installed' as ServiceWorkerState });
      const registration = {
        waiting: null as FakeServiceWorker | null, installing: obsolete as FakeServiceWorker | null,
        update: vi.fn(),
      };
      const pending = checkForWaitingServiceWorker(registration as unknown as ServiceWorkerRegistration, 5_000);
      registration.installing = null;
      registration.waiting = replacement;
      await vi.advanceTimersByTimeAsync(500);
      await expect(pending).resolves.toBe(true);
      expect(obsolete.state).toBe('installing');
      expect(registration.update).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('settles a stalled installation at the timeout rather than hanging the update screen', async () => {
    vi.useFakeTimers();
    try {
      const worker = new FakeServiceWorker();
      const registration = {
        waiting: null,
        installing: worker,
        update: vi.fn(async () => registration),
      } as unknown as ServiceWorkerRegistration;

      const check = checkForWaitingServiceWorker(registration, 50);
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(50);
      await expect(check).resolves.toBe(false);
      expect(registration.update).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('propagates a service-worker update rejection to the caller', async () => {
    const failure = new Error('network unavailable');
    const registration = {
      waiting: null,
      installing: null,
      update: vi.fn().mockRejectedValue(failure),
    } as unknown as ServiceWorkerRegistration;
    await expect(checkForWaitingServiceWorker(registration, 50)).rejects.toBe(failure);
  });

});

describe('looking for an update by request', () => {
  const worker = (state: ServiceWorkerState) => Object.assign(new FakeServiceWorker(), { state });
  const replaced = { active: worker('activated'), waiting: worker('installed'), installing: null };
  const alone = { active: worker('activated'), waiting: null, installing: null, update: async () => undefined };
  type Status = Awaited<ReturnType<typeof pwaRelease.observePublishedRelease>>;
  it.each<[string, Status['kind'], () => Promise<unknown>, string, number]>([
    ['a new version is already on the device', 'unknown', async () => replaced, 'available', 1],
    ['a new version is only published', 'available', async () => alone, 'available', 0],
    ['nothing is new', 'current', async () => alone, 'current', 0],
    ['the publication cannot be read', 'unknown', async () => undefined, 'unknown', 0],
    ['the browser fails but the publication is newer', 'available', async () => { throw new Error('no worker'); }, 'available', 0],
    ['the browser fails and the publication is the same', 'current', async () => { throw new Error('no worker'); }, 'current', 0],
  ])('%s', async (_name, kind, getRegistration, expected, notices) => {
    const published = vi.spyOn(pwaRelease, 'observePublishedRelease').mockResolvedValue({ kind } as Status);
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration } });
    const notice = vi.fn();
    window.addEventListener('logbook:pwa-update-waiting', notice);
    try {
      await expect(checkForAvailablePWAUpdate()).resolves.toBe(expected);
      expect(notice).toHaveBeenCalledTimes(notices);
    } finally {
      window.removeEventListener('logbook:pwa-update-waiting', notice);
      vi.unstubAllGlobals();
      published.mockRestore();
    }
  });
});

describe('PWA update activation and navigation', () => {
  function fakeContainer(registration: ServiceWorkerRegistration) {
    const container = new EventTarget() as ServiceWorkerContainer & EventTarget;
    Object.defineProperty(container, 'getRegistration', {
      value: vi.fn(async () => registration), configurable: true,
    });
    return container;
  }

  it('activates a waiting worker discovered outside Workbox and reloads only after confirmation', async () => {
    const worker = new FakeServiceWorker() as FakeServiceWorker & { postMessage: ReturnType<typeof vi.fn> };
    worker.state = 'installed';
    worker.postMessage = vi.fn();
    const registration = { waiting: worker, installing: null, update: vi.fn() } as unknown as ServiceWorkerRegistration;
    const container = fakeContainer(registration);
    const reload = vi.fn();
    const update = applyPWAUpdate(container, reload, 1000);
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' }));
    expect(reload).not.toHaveBeenCalled();
    worker.state = 'activated';
    worker.dispatchEvent(new Event('statechange'));
    await update;
    expect(reload).toHaveBeenCalledOnce();
    expect(registration.update).not.toHaveBeenCalled();
  });

  it('handles a stale manual prompt when no worker is waiting by safely reloading the shell', async () => {
    const registration = { waiting: null, installing: null, update: vi.fn(async () => registration) } as unknown as ServiceWorkerRegistration;
    const reload = vi.fn();
    await applyPWAUpdate(fakeContainer(registration), reload);
    expect(registration.update).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('requires an exact installed release witness even when no replacement is waiting', async () => {
    const worker = new FakeServiceWorker();
    worker.state = 'activated';
    const registration = { active: worker, waiting: null, installing: null, update: vi.fn(async () => registration) } as unknown as ServiceWorkerRegistration;
    const container = fakeContainer(registration);
    const expectedRelease = { version: '9.99.0', sha: 'b'.repeat(40) };
    const reload = vi.fn();
    const witness = vi.spyOn(pwaRelease, 'workerMatchesRelease');
    try {
      witness.mockResolvedValue(false);
      await expect(applyPWAUpdate(container, reload, 1000, { expectedRelease })).rejects.toThrow('non è ancora stata scaricata');
      expect(reload).not.toHaveBeenCalled();
      witness.mockResolvedValueOnce(true);
      await applyPWAUpdate(container, reload, 1000, { expectedRelease });
      expect(witness).toHaveBeenLastCalledWith(worker, expectedRelease, undefined);
      expect(reload).toHaveBeenCalledOnce();
    } finally { witness.mockRestore(); }
  });

  it('attests the waiting worker and rechecks its shell only after complete activation', async () => {
    const worker = new FakeServiceWorker() as FakeServiceWorker & { postMessage: ReturnType<typeof vi.fn> };
    worker.state = 'installed';
    worker.postMessage = vi.fn();
    const registration = { active: null as ServiceWorker | null, waiting: worker, update: vi.fn() };
    const container = fakeContainer(registration as unknown as ServiceWorkerRegistration);
    const expectedRelease = { version: '9.99.0', sha: 'b'.repeat(40) };
    const reload = vi.fn();
    const witness = vi.spyOn(pwaRelease, 'workerMatchesRelease').mockResolvedValue(true);
    try {
      const result = applyPWAUpdate(container, reload, 1000, { expectedRelease });
      await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' }));
      worker.state = 'activating';
      registration.active = worker as unknown as ServiceWorker;
      Object.defineProperty(container, 'controller', { value: worker, configurable: true });
      container.dispatchEvent(new Event('controllerchange'));
      await Promise.resolve();
      expect(witness).toHaveBeenCalledExactlyOnceWith(worker, expectedRelease, undefined, 'installed');
      expect(reload).not.toHaveBeenCalled();
      worker.state = 'activated';
      worker.dispatchEvent(new Event('statechange'));
      await result;
      expect(witness).toHaveBeenCalledTimes(2);
      expect(witness).toHaveBeenLastCalledWith(worker, expectedRelease, undefined);
      expect(reload).toHaveBeenCalledOnce();
    } finally { witness.mockRestore(); }
  });


  it('uses the newly installed startup worker even if it appears during the old active release probe', async () => {
    vi.useFakeTimers();
    const previous = Object.assign(new FakeServiceWorker(), { state: 'activated' as ServiceWorkerState });
    const target = Object.assign(new FakeServiceWorker(), { postMessage: vi.fn() });
    const registration = {
      active: previous, waiting: null as FakeServiceWorker | null, installing: target as FakeServiceWorker | null,
      update: vi.fn(() => new Promise<void>(() => {})),
    };
    const expectedRelease = { version: '9.99.0', sha: 'b'.repeat(40) };
    const reload = vi.fn();
    let finishPreviousProbe!: (result: boolean) => void;
    const witness = vi.spyOn(pwaRelease, 'workerMatchesRelease').mockImplementation(async worker => {
      if (worker === previous as unknown as ServiceWorker) {
        return new Promise<boolean>(resolve => { finishPreviousProbe = resolve; });
      }
      return worker === target as unknown as ServiceWorker;
    });
    try {
      const result = applyPWAUpdate(fakeContainer(registration as unknown as ServiceWorkerRegistration), reload, 80, {
        expectedRelease, signal: new AbortController().signal,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(witness).toHaveBeenCalledWith(previous, expectedRelease, expect.any(AbortSignal));
      expect(reload).not.toHaveBeenCalled();
      registration.installing = null;
      registration.waiting = target;
      target.state = 'installed';
      finishPreviousProbe(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(registration.update).not.toHaveBeenCalled();
      expect(target.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'SKIP_WAITING' });
      expect(reload).not.toHaveBeenCalled();
      registration.waiting = null;
      registration.active = target;
      target.state = 'activated';
      target.dispatchEvent(new Event('statechange'));
      await result;
      expect(witness).toHaveBeenLastCalledWith(target, expectedRelease, expect.any(AbortSignal));
      expect(reload).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally { witness.mockRestore(); vi.useRealTimers(); }
  });

  it('adopts the expected worker activated by another tab during the previous active release probe', async () => {
    vi.useFakeTimers();
    const previous = Object.assign(new FakeServiceWorker(), { state: 'activated' as ServiceWorkerState });
    const target = Object.assign(new FakeServiceWorker(), { state: 'activated' as ServiceWorkerState, postMessage: vi.fn() });
    const registration = { active: previous, waiting: null, installing: null, update: vi.fn(() => new Promise<void>(() => {})) };
    const expectedRelease = { version: '9.99.0', sha: 'b'.repeat(40) };
    const reload = vi.fn();
    let finishPreviousProbe!: (result: boolean) => void;
    const witness = vi.spyOn(pwaRelease, 'workerMatchesRelease').mockImplementation(async worker => {
      if (worker === previous as unknown as ServiceWorker) return new Promise<boolean>(resolve => { finishPreviousProbe = resolve; });
      return worker === target as unknown as ServiceWorker;
    });
    try {
      const result = applyPWAUpdate(fakeContainer(registration as unknown as ServiceWorkerRegistration), reload, 80, {
        expectedRelease, signal: new AbortController().signal,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(witness).toHaveBeenCalledWith(previous, expectedRelease, expect.any(AbortSignal));
      registration.active = target;
      finishPreviousProbe(false);
      await vi.advanceTimersByTimeAsync(0);
      await result;
      expect(registration.update).not.toHaveBeenCalled();
      expect(target.postMessage).not.toHaveBeenCalled();
      expect(reload).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally { witness.mockRestore(); vi.useRealTimers(); }
  });

  it('does not activate a stale waiting worker; requests a replacement and verifies it instead', async () => {
    const stale = Object.assign(new FakeServiceWorker(), { state: 'installed' as ServiceWorkerState, postMessage: vi.fn() });
    const latest = Object.assign(new FakeServiceWorker(), { state: 'installed' as ServiceWorkerState, postMessage: vi.fn() });
    const active = Object.assign(new FakeServiceWorker(), { state: 'activated' as ServiceWorkerState });
    const registration = {
      waiting: stale, active, installing: null,
      update: vi.fn(async () => { registration.waiting = latest; }),
    };
    const container = fakeContainer(registration as unknown as ServiceWorkerRegistration);
    const expectedRelease = { version: '9.99.0', sha: 'b'.repeat(40) };
    const reload = vi.fn();
    const witness = vi.spyOn(pwaRelease, 'workerMatchesRelease')
      .mockImplementation(async worker => worker === latest as unknown as ServiceWorker);
    try {
      const apply = applyPWAUpdate(container, reload, 1000, { expectedRelease });
      await vi.waitFor(() => expect(latest.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' }));
      expect(stale.postMessage).not.toHaveBeenCalled();
      expect(registration.update).toHaveBeenCalledOnce();
      expect(reload).not.toHaveBeenCalled();
      registration.active = latest;
      latest.state = 'activated';
      latest.dispatchEvent(new Event('statechange'));
      await apply;
      expect(reload).toHaveBeenCalledOnce();
    } finally { witness.mockRestore(); }
  });

  it('does not activate an incompatible waiting worker when the published target cannot be installed', async () => {
    const stale = Object.assign(new FakeServiceWorker(), { state: 'installed' as ServiceWorkerState, postMessage: vi.fn() });
    const registration = { waiting: stale, active: null, installing: null, update: vi.fn(async () => undefined) };
    const witness = vi.spyOn(pwaRelease, 'workerMatchesRelease').mockResolvedValue(false);
    try {
      const reload = vi.fn();
      await expect(applyPWAUpdate(fakeContainer(registration as unknown as ServiceWorkerRegistration), reload, 1000, {
        expectedRelease: { version: '9.99.0', sha: 'b'.repeat(40) },
      })).rejects.toThrow('non è ancora stata scaricata');
      expect(stale.postMessage).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
      expect(registration.update).toHaveBeenCalledOnce();
    } finally { witness.mockRestore(); }
  });

  it('can use an already-installed matching release offline and fences a later worker change', async () => {
    const worker = new FakeServiceWorker();
    worker.state = 'activated';
    const registration = { active: worker, waiting: null, update: vi.fn().mockRejectedValue(new Error('offline')) };
    const container = fakeContainer(registration as unknown as ServiceWorkerRegistration);
    const expectedRelease = { version: '9.99.0', sha: 'b'.repeat(40) };
    const witness = vi.spyOn(pwaRelease, 'workerMatchesRelease').mockResolvedValue(true);
    const online = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    try {
      const reload = vi.fn();
      await applyPWAUpdate(container, reload, 1000, { expectedRelease });
      expect(reload).toHaveBeenCalledOnce();
      expect(registration.update).not.toHaveBeenCalled();
      await expect(applyPWAUpdate(container, async assertInstalled => {
        const replacement = new FakeServiceWorker();
        replacement.state = 'activated';
        registration.active = replacement;
        expect(assertInstalled).toBeTypeOf('function');
        assertInstalled?.();
        reload();
      }, 1000, { expectedRelease })).rejects.toThrow('non è ancora stata scaricata');
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      witness.mockRestore();
      if (online) Object.defineProperty(navigator, 'onLine', online);
      else Reflect.deleteProperty(navigator, 'onLine');
    }
  });

  it('waits for an installing worker to become waiting before activating', async () => {
    const worker = new FakeServiceWorker() as FakeServiceWorker & { postMessage: ReturnType<typeof vi.fn> };
    worker.postMessage = vi.fn();
    const registration = {
      waiting: null as ServiceWorker | null,
      installing: worker,
      update: vi.fn(async () => registration),
    } as unknown as ServiceWorkerRegistration;
    const reload = vi.fn();
    const apply = applyPWAUpdate(fakeContainer(registration), reload, 1000);
    await Promise.resolve();
    await Promise.resolve();
    (registration as any).waiting = worker;
    worker.state = 'installed';
    worker.dispatchEvent(new Event('statechange'));
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledOnce());
    expect(reload).not.toHaveBeenCalled();
    worker.state = 'activated';
    worker.dispatchEvent(new Event('statechange'));
    await apply;
    expect(reload).toHaveBeenCalledOnce();
  });

  it('does not mistake an unrelated controllerchange for target worker activation', async () => {
    const worker = new FakeServiceWorker() as FakeServiceWorker & { postMessage: ReturnType<typeof vi.fn> };
    worker.state = 'installed';
    worker.postMessage = vi.fn();
    const anotherWorker = new FakeServiceWorker();
    const registration = { waiting: worker, installing: null } as unknown as ServiceWorkerRegistration;
    const container = fakeContainer(registration);
    Object.defineProperty(container, 'controller', { value: anotherWorker, configurable: true });
    const reload = vi.fn();
    const result = applyPWAUpdate(container, reload, 1000);
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' }));
    container.dispatchEvent(new Event('controllerchange'));
    expect(reload).not.toHaveBeenCalled();
    worker.state = 'activating';
    Object.defineProperty(container, 'controller', { value: worker, configurable: true });
    container.dispatchEvent(new Event('controllerchange'));
    await Promise.resolve();
    expect(reload).not.toHaveBeenCalled();
    worker.state = 'activated';
    worker.dispatchEvent(new Event('statechange'));
    await result;
    expect(reload).toHaveBeenCalledOnce();
  });

  it('preserves offline tab when a stale update notice has no waiting worker', async () => {
    const registration = { waiting: null, installing: null, update: vi.fn(async () => registration) } as unknown as ServiceWorkerRegistration;
    const container = fakeContainer(registration);
    const reload = vi.fn();
    const online = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    try {
      await expect(applyPWAUpdate(container, reload)).rejects.toThrow('serve la connessione');
      expect(reload).not.toHaveBeenCalled();
    } finally {
      if (online) Object.defineProperty(navigator, 'onLine', online);
      else Reflect.deleteProperty(navigator, 'onLine');
    }
  });

  it('does not reload offline when service worker registration is missing or unsupported', async () => {
    const online = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    try {
      const container = new EventTarget() as ServiceWorkerContainer;
      const getRegistration = vi.fn(async () => undefined);
      Object.defineProperty(container, 'getRegistration', { value: getRegistration });

      const missingReload = vi.fn();
      await expect(applyPWAUpdate(container, missingReload))
        .rejects.toThrow('serve la connessione');
      expect(getRegistration).toHaveBeenCalledOnce();
      expect(missingReload).not.toHaveBeenCalled();

      const unsupportedReload = vi.fn();
      await expect(applyPWAUpdate(undefined, unsupportedReload))
        .rejects.toThrow('serve la connessione');
      expect(unsupportedReload).not.toHaveBeenCalled();
    } finally {
      if (online) Object.defineProperty(navigator, 'onLine', online);
      else Reflect.deleteProperty(navigator, 'onLine');
    }
  });

  it('can reload offline after a replacement worker has actually activated', async () => {
    const online = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    try {
      const worker = new FakeServiceWorker() as FakeServiceWorker & { postMessage: ReturnType<typeof vi.fn> };
      worker.state = 'installed';
      worker.postMessage = vi.fn();
      const registration = { waiting: worker, installing: null } as unknown as ServiceWorkerRegistration;
      const reload = vi.fn();
      const apply = applyPWAUpdate(fakeContainer(registration), reload, 1000);
      await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' }));
      expect(reload).not.toHaveBeenCalled();
      worker.state = 'activated';
      worker.dispatchEvent(new Event('statechange'));
      await apply;
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      if (online) Object.defineProperty(navigator, 'onLine', online);
      else Reflect.deleteProperty(navigator, 'onLine');
    }
  });

  it('keeps waiting after the slow-activation notice and reloads only when that worker activates', async () => {
    vi.useFakeTimers();
    try {
      const worker = new FakeServiceWorker() as FakeServiceWorker & { postMessage: ReturnType<typeof vi.fn> };
      worker.state = 'installed';
      worker.postMessage = vi.fn();
      const registration = { waiting: worker, installing: null } as unknown as ServiceWorkerRegistration;
      const reload = vi.fn();
      const onActivationDelayed = vi.fn();
      const result = applyPWAUpdate(fakeContainer(registration), reload, 80, { onActivationDelayed });
      await vi.advanceTimersByTimeAsync(80);
      expect(onActivationDelayed).toHaveBeenCalledOnce();
      expect(reload).not.toHaveBeenCalled();
      worker.state = 'activated';
      worker.dispatchEvent(new Event('statechange'));
      await result;
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels an unconfirmed activation without reloading if the worker activates later', async () => {
    vi.useFakeTimers();
    try {
      const worker = new FakeServiceWorker() as FakeServiceWorker & { postMessage: ReturnType<typeof vi.fn> };
      worker.state = 'installed';
      worker.postMessage = vi.fn();
      const registration = { waiting: worker } as unknown as ServiceWorkerRegistration;
      const reload = vi.fn();
      const abort = new AbortController();
      const onActivationDelayed = vi.fn();
      const result = applyPWAUpdate(fakeContainer(registration), reload, 80, {
        signal: abort.signal, onActivationDelayed,
      });
      const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(80);
      expect(onActivationDelayed).toHaveBeenCalledOnce();
      abort.abort();
      await rejected;
      worker.state = 'activated';
      worker.dispatchEvent(new Event('statechange'));
      await vi.advanceTimersByTimeAsync(100);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects worker replacement and failed skipWaiting without navigating', async () => {
    const worker = new FakeServiceWorker() as FakeServiceWorker & { postMessage: ReturnType<typeof vi.fn> };
    worker.state = 'installed';
    worker.postMessage = vi.fn();
    const registration = { waiting: worker } as unknown as ServiceWorkerRegistration;
    const reload = vi.fn();
    const result = applyPWAUpdate(fakeContainer(registration), reload, 100);
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledOnce());
    worker.state = 'redundant';
    worker.dispatchEvent(new Event('statechange'));
    await expect(result).rejects.toThrow('sostituito');
    expect(reload).not.toHaveBeenCalled();

    const failingWorker = new FakeServiceWorker() as FakeServiceWorker & { postMessage: ReturnType<typeof vi.fn> };
    failingWorker.state = 'installed';
    failingWorker.postMessage = vi.fn(() => { throw new Error('postMessage blocked'); });
    const failingRegistration = { waiting: failingWorker } as unknown as ServiceWorkerRegistration;
    await expect(applyPWAUpdate(fakeContainer(failingRegistration), reload, 100))
      .rejects.toThrow('postMessage blocked');
    expect(reload).not.toHaveBeenCalled();
  });

  it('awaits the final reload barrier and propagates its failure', async () => {
    const worker = new FakeServiceWorker() as FakeServiceWorker & { postMessage: ReturnType<typeof vi.fn> };
    worker.state = 'activated';
    worker.postMessage = vi.fn();
    const registration = { waiting: worker } as unknown as ServiceWorkerRegistration;
    const reload = vi.fn(async () => { throw new Error('data changed during activation'); });
    await expect(applyPWAUpdate(fakeContainer(registration), reload)).rejects.toThrow('data changed');
    expect(reload).toHaveBeenCalledOnce();
  });

  it('fails visibly when the browser cannot resolve its registration', async () => {
    vi.useFakeTimers();
    try {
      const container = new EventTarget() as ServiceWorkerContainer;
      Object.defineProperty(container, 'getRegistration', {
        value: vi.fn(() => new Promise(() => {})),
      });
      const reload = vi.fn();
      const result = applyPWAUpdate(container, reload, 80);
      const rejection = expect(result).rejects.toThrow('Verifica aggiornamento');
      await vi.advanceTimersByTimeAsync(80);
      await rejection;
      expect(reload).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('treats a slow registration lookup as cancellable waiting, not as an update failure', async () => {
    vi.useFakeTimers();
    try {
      const registration = {
        waiting: null,
        installing: null,
        update: vi.fn(async () => registration),
      } as unknown as ServiceWorkerRegistration;
      let finishLookup!: (value: ServiceWorkerRegistration) => void;
      const container = new EventTarget() as ServiceWorkerContainer;
      Object.defineProperty(container, 'getRegistration', {
        value: vi.fn(() => new Promise<ServiceWorkerRegistration>(resolve => { finishLookup = resolve; })),
      });
      const reload = vi.fn();
      const delayed = vi.fn();
      const abort = new AbortController();
      const result = applyPWAUpdate(container, reload, 80, { signal: abort.signal, onActivationDelayed: delayed });

      await vi.advanceTimersByTimeAsync(80);
      expect(delayed).toHaveBeenCalledOnce();
      expect(reload).not.toHaveBeenCalled();

      finishLookup(registration);
      await result;
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits through a slow update check and installation before requesting worker activation', async () => {
    vi.useFakeTimers();
    try {
      const worker = new FakeServiceWorker() as FakeServiceWorker & { postMessage: ReturnType<typeof vi.fn> };
      worker.postMessage = vi.fn();
      const registration = {
        waiting: null as ServiceWorker | null,
        installing: null as ServiceWorker | null,
        update: vi.fn(() => new Promise<ServiceWorkerRegistration>(resolve => {
          setTimeout(() => {
            registration.installing = worker as unknown as ServiceWorker;
            resolve(registration as unknown as ServiceWorkerRegistration);
          }, 120);
        })),
      };
      const reload = vi.fn();
      const delayed = vi.fn();
      const abort = new AbortController();
      const result = applyPWAUpdate(
        fakeContainer(registration as unknown as ServiceWorkerRegistration),
        reload, 80, { signal: abort.signal, onActivationDelayed: delayed },
      );

      await vi.advanceTimersByTimeAsync(120);
      expect(delayed).toHaveBeenCalledOnce();
      expect(reload).not.toHaveBeenCalled();
      expect(worker.postMessage).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(100);
      expect(reload).not.toHaveBeenCalled();
      registration.waiting = worker as unknown as ServiceWorker;
      worker.state = 'installed';
      worker.dispatchEvent(new Event('statechange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      expect(reload).not.toHaveBeenCalled();

      worker.state = 'activated';
      worker.dispatchEvent(new Event('statechange'));
      await result;
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels a stalled registration lookup and never reloads after a late response', async () => {
    vi.useFakeTimers();
    try {
      let finishLookup!: (value: ServiceWorkerRegistration) => void;
      const container = new EventTarget() as ServiceWorkerContainer;
      Object.defineProperty(container, 'getRegistration', {
        value: vi.fn(() => new Promise<ServiceWorkerRegistration>(resolve => { finishLookup = resolve; })),
      });
      const reload = vi.fn();
      const delayed = vi.fn();
      const abort = new AbortController();
      const result = applyPWAUpdate(container, reload, 80, { signal: abort.signal, onActivationDelayed: delayed });
      const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });

      await vi.advanceTimersByTimeAsync(80);
      expect(delayed).toHaveBeenCalledOnce();
      abort.abort();
      await rejected;
      finishLookup({ waiting: null, installing: null, update: vi.fn() } as unknown as ServiceWorkerRegistration);
      await vi.advanceTimersByTimeAsync(100);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels a stalled update check without navigating after its late completion', async () => {
    vi.useFakeTimers();
    try {
      let finishUpdate!: () => void;
      const registration = {
        waiting: null,
        installing: null,
        update: vi.fn(() => new Promise<void>(resolve => { finishUpdate = resolve; })),
      } as unknown as ServiceWorkerRegistration;
      const reload = vi.fn();
      const delayed = vi.fn();
      const abort = new AbortController();
      const result = applyPWAUpdate(fakeContainer(registration), reload, 80, {
        signal: abort.signal, onActivationDelayed: delayed,
      });
      const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(80);
      expect(delayed).toHaveBeenCalledOnce();
      abort.abort();
      await rejected;
      finishUpdate();
      await vi.advanceTimersByTimeAsync(100);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('recovers a missed statechange and retries activation only on the same waiting worker', async () => {
    vi.useFakeTimers();
    try {
      const worker = Object.assign(new FakeServiceWorker(), { state: 'installed' as ServiceWorkerState, postMessage: vi.fn() });
      const registration = { waiting: worker } as unknown as ServiceWorkerRegistration;
      const reload = vi.fn();
      const phases = vi.fn();
      const update = applyPWAUpdate(fakeContainer(registration), reload, 80, {
        signal: new AbortController().signal, onPhase: phases,
      });
      await vi.advanceTimersByTimeAsync(80);
      expect(worker.postMessage).toHaveBeenCalledTimes(2);
      expect(phases).toHaveBeenCalledWith('activating');
      expect(reload).not.toHaveBeenCalled();
      worker.state = 'activated'; // WebKit does not deliver either event in this regression.
      await vi.advanceTimersByTimeAsync(500);
      await update;
      expect(reload).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(PWA_UPDATE_DEADLINE_MS);
      expect(worker.postMessage).toHaveBeenCalledTimes(2);
      expect(reload).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it('bounds a stuck activation and ignores late success; retry can adopt an attested active worker', async () => {
    vi.useFakeTimers();
    const witness = vi.spyOn(pwaRelease, 'workerMatchesRelease').mockResolvedValue(true);
    try {
      const worker = Object.assign(new FakeServiceWorker(), { state: 'installed' as ServiceWorkerState, postMessage: vi.fn() });
      const registration = { waiting: worker as FakeServiceWorker | null, active: null as FakeServiceWorker | null };
      const container = fakeContainer(registration as unknown as ServiceWorkerRegistration);
      const reload = vi.fn();
      const expectedRelease = { version: '9.99.0', sha: 'b'.repeat(40) };
      const attempt = applyPWAUpdate(container, reload, 80, { signal: new AbortController().signal, expectedRelease });
      const rejected = expect(attempt).rejects.toThrow('non ha completato');
      await vi.advanceTimersByTimeAsync(PWA_UPDATE_DEADLINE_MS);
      await rejected;
      expect(worker.postMessage).toHaveBeenCalledTimes(2);
      worker.state = 'activated';
      registration.active = worker;
      registration.waiting = null;
      worker.dispatchEvent(new Event('statechange'));
      expect(reload).not.toHaveBeenCalled();
      await applyPWAUpdate(container, reload, 80, { signal: new AbortController().signal, expectedRelease });
      expect(reload).toHaveBeenCalledOnce();
      expect(worker.postMessage).toHaveBeenCalledTimes(2);
    } finally { witness.mockRestore(); vi.useRealTimers(); }
  });

  it('continues a proven replacement when update() is still pending and no lifecycle event arrives', async () => {
    vi.useFakeTimers();
    const witness = vi.spyOn(pwaRelease, 'workerMatchesRelease').mockResolvedValue(true);
    try {
      const worker = Object.assign(new FakeServiceWorker(), { postMessage: vi.fn() });
      let finishNative!: () => void;
      const registration = {
        waiting: null as FakeServiceWorker | null, installing: null as FakeServiceWorker | null,
        active: null as FakeServiceWorker | null,
        update: vi.fn(() => new Promise<void>(resolve => { finishNative = resolve; })),
      };
      const reload = vi.fn();
      const phase = vi.fn();
      const result = applyPWAUpdate(fakeContainer(registration as unknown as ServiceWorkerRegistration), reload, 80, {
        signal: new AbortController().signal, expectedRelease: { version: '9.99.0', sha: 'b'.repeat(40) }, onPhase: phase,
      });
      await vi.advanceTimersByTimeAsync(0);
      registration.installing = worker;
      await vi.advanceTimersByTimeAsync(500);
      expect(phase).toHaveBeenCalledWith('installing');
      expect(worker.postMessage).not.toHaveBeenCalled();
      registration.installing = null;
      registration.waiting = worker;
      worker.state = 'installed';
      await vi.advanceTimersByTimeAsync(500);
      expect(worker.postMessage).toHaveBeenCalledOnce();
      expect(reload).not.toHaveBeenCalled();
      registration.active = worker;
      registration.waiting = null;
      worker.state = 'activated';
      await vi.advanceTimersByTimeAsync(500);
      await result;
      expect(reload).toHaveBeenCalledOnce();
      expect(registration.update).toHaveBeenCalledOnce();
      finishNative();
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).toHaveBeenCalledOnce();
    } finally { witness.mockRestore(); vi.useRealTimers(); }
  });

  it('a slow download that still advances does not expire; without progress the deadline applies', async () => {
    vi.useFakeTimers();
    try {
      const worker = new FakeServiceWorker();
      const registration = { waiting: null, installing: worker, update: vi.fn() };
      const container = fakeContainer(registration as unknown as ServiceWorkerRegistration);
      const onInstallProgress = vi.fn();
      const reload = vi.fn();
      const settled = vi.fn();
      const failed = expect(applyPWAUpdate(container, reload, 80, {
        signal: new AbortController().signal, onInstallProgress,
      }).finally(settled)).rejects.toThrow('non ha completato');
      const send = (completed: number) => container.dispatchEvent(new MessageEvent('message', {
        data: { type: 'LOGBOOK_INSTALL_PROGRESS', completed, total: 9 },
      }));
      for (const completed of [1, 2, 3]) {
        await vi.advanceTimersByTimeAsync(PWA_UPDATE_DEADLINE_MS - 1_000);
        send(completed);
      }
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(PWA_UPDATE_DEADLINE_MS - 1_000);
      send(2); // A late duplicate is not progress and cannot extend the wait.
      await vi.advanceTimersByTimeAsync(1_000);
      await failed;
      send(4);
      expect(onInstallProgress.mock.calls.map(([progress]) => progress.completed)).toEqual([1, 2, 3]);
      expect(reload).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('bounds a hanging native update and coalesces retry until that browser request settles', async () => {
    vi.useFakeTimers();
    try {
      let finish!: () => void;
      const registration = { waiting: null, installing: null, update: vi.fn(() => new Promise<void>(resolve => { finish = resolve; })) };
      const container = fakeContainer(registration as unknown as ServiceWorkerRegistration);
      const reload = vi.fn();
      const attempt = () => applyPWAUpdate(container, reload, 80, { signal: new AbortController().signal });
      for (let i = 0; i < 2; i++) {
        const failed = expect(attempt()).rejects.toThrow('non ha completato');
        await vi.advanceTimersByTimeAsync(PWA_UPDATE_DEADLINE_MS);
        await failed;
        expect(registration.update).toHaveBeenCalledOnce();
        expect(reload).not.toHaveBeenCalled();
      }
      finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).not.toHaveBeenCalled();
      registration.update.mockResolvedValueOnce(undefined);
      await attempt();
      expect(registration.update).toHaveBeenCalledTimes(2);
      expect(reload).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it('never retries activation on a replaced waiting worker', async () => {
    vi.useFakeTimers();
    try {
      const original = Object.assign(new FakeServiceWorker(), { state: 'installed' as ServiceWorkerState, postMessage: vi.fn() });
      const replacement = Object.assign(new FakeServiceWorker(), { state: 'installed' as ServiceWorkerState, postMessage: vi.fn() });
      const registration = { waiting: original };
      const reload = vi.fn();
      const abort = new AbortController();
      const pending = applyPWAUpdate(fakeContainer(registration as unknown as ServiceWorkerRegistration), reload, 80, { signal: abort.signal });
      const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(0);
      registration.waiting = replacement;
      await vi.advanceTimersByTimeAsync(80);
      expect(original.postMessage).toHaveBeenCalledOnce();
      expect(replacement.postMessage).not.toHaveBeenCalled();
      abort.abort();
      await rejected;
      expect(reload).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('falls back to a protected reload when no service worker is supported', async () => {
    const reload = vi.fn();
    await applyPWAUpdate(undefined, reload);
    expect(reload).toHaveBeenCalledOnce();
  });
});
