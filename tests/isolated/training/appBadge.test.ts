import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkoutSession } from '../../../src/types';

const workout = { id: 'live', routineName: 'Spinta', date: '2026-08-20', exercises: [] } as WorkoutSession;
const setAppBadge = vi.fn(async () => {});
const clearAppBadge = vi.fn(async () => {});

beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    setAppBadge.mockReset().mockResolvedValue(undefined);
    clearAppBadge.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...globalThis.navigator, setAppBadge, clearAppBadge });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const openStore = async () => (await import('../../../src/store/useAppStore')).useAppStore;

it('marks the app icon while a workout is open, once per workout', async () => {
    const store = await openStore();
    store.setState({ localWorkout: workout });
    store.setState({ localWorkout: { ...workout, routineName: 'Tirata' } });
    expect(setAppBadge).toHaveBeenCalledExactlyOnceWith(1);
    expect(clearAppBadge).not.toHaveBeenCalled();
    store.setState({ localWorkout: null });
    expect(clearAppBadge).toHaveBeenCalledOnce();
});

it('at startup removes a mark left by a closed workout, and restores the one of an open workout', async () => {
    await openStore();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(clearAppBadge).toHaveBeenCalledOnce();
    vi.resetModules();
    clearAppBadge.mockClear();
    const store = await openStore();
    store.setState({ localWorkout: workout });
    setAppBadge.mockClear();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(setAppBadge).toHaveBeenCalledExactlyOnceWith(1);
    expect(clearAppBadge).not.toHaveBeenCalled();
});

it('a device that refuses the mark does not disturb the workout', async () => {
    const store = await openStore();
    setAppBadge.mockRejectedValueOnce(new Error('denied'));
    store.setState({ localWorkout: workout });
    clearAppBadge.mockImplementationOnce(() => { throw new Error('unsupported'); });
    expect(() => store.setState({ localWorkout: null })).not.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().localWorkout).toBeNull();
});
