import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePublishedReleaseNotice } from '../../src/hooks/usePublishedReleaseNotice';
import { checkPublishedRelease, PUBLISHED_RELEASE_OBSERVED_EVENT, RELEASE_CHECK_INTERVAL_MS, type PublishedReleaseStatus } from '../../src/lib/pwaRelease';

const release = { version: '9.99.0', sha: 'b'.repeat(40) };
const available: PublishedReleaseStatus = { kind: 'available', release };
const unknown: PublishedReleaseStatus = { kind: 'unknown' };

describe('PWA release notice lifecycle', () => {
  let visibility: PropertyDescriptor | undefined;
  let serviceWorker: PropertyDescriptor | undefined;
  let worker: EventTarget;
  beforeEach(() => {
    visibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    serviceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    worker = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
    vi.mocked(checkPublishedRelease).mockReset().mockResolvedValue(unknown);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    if (visibility) Object.defineProperty(document, 'visibilityState', visibility);
    else Reflect.deleteProperty(document, 'visibilityState');
    if (serviceWorker) Object.defineProperty(navigator, 'serviceWorker', serviceWorker);
    else Reflect.deleteProperty(navigator, 'serviceWorker');
    vi.mocked(checkPublishedRelease).mockReset().mockResolvedValue(unknown);
  });

  it('checks on startup, restored pages, online, controller changes and the visible timer', async () => {
    vi.useFakeTimers();
    const check = vi.mocked(checkPublishedRelease);
    const view = renderHook(() => usePublishedReleaseNotice());
    await act(async () => {});
    expect(check).toHaveBeenCalledTimes(1);

    check.mockResolvedValueOnce(available);
    await act(async () => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
    expect(view.result.current.release).toEqual(release);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(view.result.current.release).toEqual(release); // unknown is not current
    await act(async () => { worker.dispatchEvent(new Event('controllerchange')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(RELEASE_CHECK_INTERVAL_MS); });
    expect(check).toHaveBeenCalledTimes(5);

    view.unmount();
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      worker.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(RELEASE_CHECK_INTERVAL_MS);
    });
    expect(check).toHaveBeenCalledTimes(5);
  });

  it('detects a release on focus without visibility change and coalesces immediate focus events', async () => {
    vi.useFakeTimers();
    const check = vi.mocked(checkPublishedRelease);
    const view = renderHook(() => usePublishedReleaseNotice());
    await act(async () => {});
    expect(check).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    check.mockResolvedValueOnce(available);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(check).toHaveBeenCalledTimes(2);
    expect(view.result.current.release).toEqual(release);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(check).toHaveBeenCalledTimes(2);
    view.unmount();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('does not reopen a dismissed notice from a late request and retries on a new foreground event', async () => {
    let finish!: (status: PublishedReleaseStatus) => void;
    const check = vi.mocked(checkPublishedRelease);
    check.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const view = renderHook(() => usePublishedReleaseNotice());
    act(() => view.result.current.dismiss());
    await act(async () => { finish(available); });
    expect(view.result.current.release).toBeNull();
    check.mockResolvedValueOnce(available);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(view.result.current.release).toEqual(release);
  });

  it('a manual current observation clears an obsolete notice and invalidates an older pending probe', async () => {
    let finish!: (status: PublishedReleaseStatus) => void;
    const check = vi.mocked(checkPublishedRelease);
    check.mockResolvedValueOnce(available);
    const view = renderHook(() => usePublishedReleaseNotice());
    await act(async () => {});
    expect(view.result.current.release).toEqual(release);
    check.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    act(() => { window.dispatchEvent(new Event('online')); });
    act(() => {
      window.dispatchEvent(new CustomEvent(PUBLISHED_RELEASE_OBSERVED_EVENT, {
        detail: { version: __APP_VERSION__, sha: __BUILD_SHA__ },
      }));
    });
    expect(view.result.current.release).toBeNull();
    await act(async () => { finish(available); });
    expect(view.result.current.release).toBeNull();
  });

  it('coalesces a burst of controller and reconnect events into one trailing probe', async () => {
    let finish!: (status: PublishedReleaseStatus) => void;
    const check = vi.mocked(checkPublishedRelease);
    check.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const view = renderHook(() => usePublishedReleaseNotice());
    act(() => {
      window.dispatchEvent(new Event('online'));
      worker.dispatchEvent(new Event('controllerchange'));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    expect(check).toHaveBeenCalledOnce();
    check.mockResolvedValueOnce(available);
    await act(async () => { finish(unknown); });
    expect(check).toHaveBeenCalledTimes(2);
    expect(view.result.current.release).toEqual(release);
  });

  it('does not lose a foreground check while the previous hidden request is outstanding', async () => {
    let finish!: (status: PublishedReleaseStatus) => void;
    const check = vi.mocked(checkPublishedRelease);
    check.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const view = renderHook(() => usePublishedReleaseNotice());
    act(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(check).toHaveBeenCalledOnce();
    check.mockResolvedValueOnce(available);
    await act(async () => { finish(unknown); });
    expect(check).toHaveBeenCalledTimes(2);
    expect(view.result.current.release).toEqual(release);
  });
});
