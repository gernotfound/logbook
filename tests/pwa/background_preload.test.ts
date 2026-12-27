import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pauseBackgroundPreload, scheduleSequentialIdlePreload } from '../../src/lib/backgroundPreload';

describe('background preload during an application update', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const options = { initialDelayMs: 10, fallbackIdleDelayMs: 10, isConstrainedNetwork: () => false };
  const elapse = () => vi.advanceTimersByTimeAsync(1_000);

  it('waits for the running file, starts no other one and continues after a failed update', async () => {
    let finish!: () => void;
    const first = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const second = vi.fn(async () => undefined);
    const stop = scheduleSequentialIdlePreload([first, second], options);
    try {
      await elapse();
      expect(first).toHaveBeenCalledOnce();
      const pause = pauseBackgroundPreload();
      const settled = vi.fn();
      void pause.settled.then(settled);
      await elapse();
      expect(settled).not.toHaveBeenCalled();
      finish();
      await elapse();
      expect(settled).toHaveBeenCalledOnce();
      expect(second).not.toHaveBeenCalled();
      pause.resume();
      pause.resume();
      await elapse();
      expect(second).toHaveBeenCalledOnce();
    } finally { stop(); }
  });

  it('a pause before the first preload also holds it, until every pause has ended', async () => {
    const task = vi.fn(async () => undefined);
    const stop = scheduleSequentialIdlePreload([task], options);
    try {
      const pauses = [pauseBackgroundPreload(), pauseBackgroundPreload()];
      await elapse();
      pauses[0].resume();
      await elapse();
      expect(task).not.toHaveBeenCalled();
      pauses[1].resume();
      await elapse();
      expect(task).toHaveBeenCalledOnce();
    } finally { stop(); }
  });

  it('a file that never arrives cannot block the update', async () => {
    const stop = scheduleSequentialIdlePreload([() => new Promise(() => undefined)], options);
    await elapse();
    const pause = pauseBackgroundPreload();
    const settled = vi.fn();
    void pause.settled.then(settled);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(settled).toHaveBeenCalledOnce();
    pause.resume();
    stop();
  });
});
