import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useAppStore } from '../../../src/store/useAppStore';
import type { UserData } from '../../../src/types';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { createDefaultNutritionPlanning } from '../../../src/lib/nutritionDefaults';
import { readLocal } from '../../../src/lib/sync/localRepository';
import { evaluateGuestJournal } from '../../../src/lib/sync/guestJournalStatus';
import { idbStore } from '../../setup';
import { UNEXPECTED_FAILURE } from '../../../src/lib/userMessage';

describe('Zustand saveUserData Error Rejection & Debouncing Suite', () => {
    const mockUserData1: UserData = {
        profile: { height: '175' },
        library: [{ id: 'ex1', name: 'Bench Press', setsCount: 3, sets: [] }],
        routines: [],
        history: [],
        nutrition: {},
        customFoods: [],
        trainingCycles: [],
        supplements: [],
        activeWorkout: null,
        nutritionPlanning: createDefaultNutritionPlanning()
    };

    const mockUserData2: UserData = {
        ...mockUserData1,
        profile: { height: '180' }
    };

    const mockUserData3: UserData = {
        ...mockUserData1,
        profile: { height: '185' }
    };

    beforeEach(async () => {
        useAppStore.getState().resetStore();
        await prepareUnlockedTestArchive('guest');
        vi.useFakeTimers();
        vi.clearAllMocks();
    });

    afterEach(() => {
        useAppStore.getState().resetStore();
        vi.restoreAllMocks();
        vi.useRealTimers();
        lockAllVaults();
    });

    describe('Single Save Flow', () => {
        it('resolves saveUserData promise with SyncResult when evaluateGuestJournal succeeds', async () => {
            const saveSpy = vi.mocked(evaluateGuestJournal).mockResolvedValueOnce({ ok: true, status: 'synced' });

            const savePromise = useAppStore.getState().saveUserData(mockUserData1);
            expect(useAppStore.getState().syncing).toBe(true);
            expect(useAppStore.getState().saveError).toBeNull();

            await vi.advanceTimersByTimeAsync(1100);
            const result = await savePromise;

            expect(result.ok).toBe(true);
            expect(result.status).toBe('synced');
            expect(saveSpy).toHaveBeenCalledTimes(1);
            expect(useAppStore.getState().userData?.profile?.height).toBe('175');
            expect(useAppStore.getState().syncing).toBe(false);
            expect(useAppStore.getState().saveError).toBeNull();
        });

        it('rejects a failed save outcome while keeping the local snapshot durable', async () => {
            const networkError = new Error('Guest archive unavailable');
            const saveSpy = vi.mocked(evaluateGuestJournal).mockResolvedValueOnce({
                ok: false, status: 'failed', error: networkError,
            });

            const savePromise = useAppStore.getState().saveUserData(mockUserData1);
            const assertion = expect(savePromise).rejects.toThrow('Guest archive unavailable');
            expect(useAppStore.getState().syncing).toBe(true);

            await vi.advanceTimersByTimeAsync(1100);
            await assertion;

            expect(saveSpy).toHaveBeenCalledTimes(1);
            expect(useAppStore.getState().syncHealth).toBe('failed');
            expect(useAppStore.getState().saveError).toBe(UNEXPECTED_FAILURE);
            expect(useAppStore.getState().syncing).toBe(false);
            // A failed outcome must not be mistaken for a failed local commit.
            expect((await readLocal('guest'))?.data.profile?.height).toBe('175');
        });

        it('fails closed if the DB adapter unexpectedly rejects instead of returning SyncResult', async () => {
            // Fault injection beyond the adapter contract: keep the store's
            // last-resort rejection path covered without confusing it with an ordinary failure.
            const unexpectedError = new Error('Unexpected adapter rejection');
            const saveSpy = vi.mocked(evaluateGuestJournal).mockRejectedValueOnce(unexpectedError);

            const savePromise = useAppStore.getState().saveUserData(mockUserData1);
            const assertion = expect(savePromise).rejects.toThrow(unexpectedError.message);
            expect(useAppStore.getState().syncing).toBe(true);

            await vi.advanceTimersByTimeAsync(1100);
            await assertion;

            expect(saveSpy).toHaveBeenCalledTimes(1);
            expect(useAppStore.getState().syncHealth).toBe('failed');
            expect(useAppStore.getState().saveError).toBe(UNEXPECTED_FAILURE);
            expect(useAppStore.getState().syncing).toBe(false);
            expect((await readLocal('guest'))?.data.profile?.height).toBe('175');
        });

        it('supports updater function syntax and resolves with SyncResult on success', async () => {
            vi.mocked(evaluateGuestJournal).mockResolvedValueOnce({ ok: true, status: 'synced' });
            useAppStore.setState({ userData: mockUserData1, dataOwner: 'guest' });

            const savePromise = useAppStore.getState().saveUserData((prev) => ({
                ...(prev as UserData),
                profile: { ...(prev?.profile || {}), height: '190' }
            }));

            await vi.advanceTimersByTimeAsync(1100);
            const result = await savePromise;

            expect(result.ok).toBe(true);
            expect(useAppStore.getState().userData?.profile?.height).toBe('190');
            expect(useAppStore.getState().syncing).toBe(false);
        });
    });

    describe('Concurrent & Debounced Calls Flow', () => {
        it('debounces multiple rapid calls into 1 DB write and resolves all caller promises on success', async () => {
            const saveSpy = vi.mocked(evaluateGuestJournal).mockResolvedValue({ ok: true, status: 'synced' });

            const p1 = useAppStore.getState().saveUserData(mockUserData1);
            await vi.advanceTimersByTimeAsync(200);

            const p2 = useAppStore.getState().saveUserData(mockUserData2);
            await vi.advanceTimersByTimeAsync(200);

            const p3 = useAppStore.getState().saveUserData(mockUserData3);
            expect(useAppStore.getState().syncing).toBe(true);

            // Advance past 1000ms debounce
            await vi.advanceTimersByTimeAsync(1100);

            const results = await Promise.all([p1, p2, p3]);
            expect(results).toEqual([
                { ok: true, status: 'synced' },
                { ok: true, status: 'synced' },
                { ok: true, status: 'synced' },
            ]);

            // Only ONE DB save call was executed with the freshest data (mockUserData3)
            expect(saveSpy).toHaveBeenCalledTimes(1);
            expect(useAppStore.getState().userData?.profile?.height).toBe('185');
            expect(useAppStore.getState().syncing).toBe(false);
            expect(useAppStore.getState().saveError).toBeNull();
            expect((await readLocal('guest'))?.data.profile?.height).toBe('185');
        });

    });

    describe('Null User Data & Error Recovery', () => {
        it('cancels pending callers on saveUserData(null) without claiming a save', async () => {
            const p1 = useAppStore.getState().saveUserData(mockUserData1);
            expect(useAppStore.getState().syncing).toBe(true);

            // Nullify while save is pending
            const canceled = expect(p1).rejects.toThrow('cambio sessione');
            const p2 = useAppStore.getState().saveUserData(null);
            expect(useAppStore.getState().syncing).toBe(false);
            expect(useAppStore.getState().userData).toBeNull();
            expect(useAppStore.getState().saveError).toBeNull();

            await Promise.all([canceled, p2]);
        });

        it('subsequent successful save clears previous saveError', async () => {
            // A structured failure leaves the local snapshot available for retry.
            const saveSpy = vi.mocked(evaluateGuestJournal).mockResolvedValueOnce({
                ok: false, status: 'failed', error: new Error('First fail'),
            });
            const p1 = useAppStore.getState().saveUserData(mockUserData1);
            const a1 = expect(p1).rejects.toThrow('First fail');
            await vi.advanceTimersByTimeAsync(1100);
            await a1;
            expect(useAppStore.getState().saveError).toBe(UNEXPECTED_FAILURE);

            // Second save succeeds
            saveSpy.mockResolvedValueOnce({ ok: true, status: 'synced' });
            const p2 = useAppStore.getState().saveUserData(mockUserData2);
            // Starting second save resets saveError to null
            expect(useAppStore.getState().saveError).toBeNull();

            await vi.advanceTimersByTimeAsync(1100);
            const result = await p2;
            expect(result).toEqual({ ok: true, status: 'synced' });
            expect(useAppStore.getState().saveError).toBeNull();
            expect(useAppStore.getState().syncing).toBe(false);
            expect((await readLocal('guest'))?.data.profile?.height).toBe('180');
        });

        it('rejects every grouped save and keeps the previous data when the device refuses the write', async () => {
            const first = useAppStore.getState().saveUserData(mockUserData1);
            await vi.advanceTimersByTimeAsync(1100);
            await first;
            const key = 'logbook:v2:guest';
            const previous = idbStore[key];
            const refused = new Error('Device storage full');
            Object.defineProperty(idbStore, key, {
                configurable: true, enumerable: true, get: () => previous, set: () => { throw refused; },
            });
            try {
                const calls = Promise.allSettled([mockUserData2, mockUserData3].map(data => useAppStore.getState().saveUserData(data)));
                await vi.advanceTimersByTimeAsync(1100);
                expect(await calls).toEqual([{ status: 'rejected', reason: refused }, { status: 'rejected', reason: refused }]);
                expect(useAppStore.getState()).toMatchObject({ saveError: UNEXPECTED_FAILURE, syncHealth: 'failed', syncing: false });
            } finally {
                delete idbStore[key];
                idbStore[key] = previous;
            }
            expect((await readLocal('guest'))?.data.profile?.height).toBe('175');
        });

        it('cancels a pending save on exit, without showing the data again later', async () => {
            const pending = Promise.allSettled([useAppStore.getState().saveUserData(mockUserData1)]);
            await vi.advanceTimersByTimeAsync(500);
            useAppStore.getState().resetStore();
            await vi.advanceTimersByTimeAsync(1500);
            expect((await pending)[0].status).toBe('rejected');
            expect(useAppStore.getState()).toMatchObject({ userData: null, syncing: false });
        });

        it('keeps the workout in progress when other data arrive', () => {
            const localWorkout = { id: 'live', exercises: [{ id: 'one', exId: 'ex1', sessionNote: '', sets: [{ id: 's1', kg: '90', reps: '8' }] }] };
            useAppStore.setState({ localWorkout, dataOwner: 'guest' });
            useAppStore.getState().setUserData({ ...mockUserData1, activeWorkout: null });
            expect(useAppStore.getState().localWorkout).toEqual(localWorkout);
        });
    });
});
