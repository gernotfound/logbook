import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useWorkoutSession } from '../../../src/hooks/useWorkoutSession';
import { UserDataSchema } from '../../../src/lib/schema';
import { initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { captureSession } from '../../../src/lib/sync/session';
import { protectedDeviceKey, readDeviceValueStrict } from '../../../src/lib/sync/deviceStorage';
import { markTabSnapshotClean } from '../../../src/lib/sync/tabSnapshotCausality';
import { useAppStore } from '../../../src/store/useAppStore';
import { useDialogStore } from '../../../src/store/useDialogStore';
import type { UserData } from '../../../src/types';
import { startGuestSession } from '../../guestSession';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { idbStore } from '../../setup';
import { renderOwnedWorkoutSession } from './workoutLifecycleFixture';

it('a planned workout is started, extended, finished and stored encrypted on the device', async () => {
    startGuestSession();
    const owner = captureSession().owner;
    await prepareUnlockedTestArchive(owner);
    const initial = UserDataSchema.parse({
        library: [{ id: 'bench', name: 'Panca piana', setsCount: 3 }, { id: 'squat', name: 'Squat', setsCount: 3 }],
        routines: [{ id: 'push', name: 'Push Day', exercises: [{ exId: 'bench', setsCount: 3 }, { exId: 'squat', setsCount: 3 }] }],
        trainingCycles: [{ id: 'cycle', name: 'Fase 1', durationWeeks: 4, sessionsPerWeek: 3, routines: [{ routineId: 'push', frequencyPerWeek: 1 }] }],
        activeCycleId: 'cycle',
        history: ['2026-08-20', '2026-08-13', '2026-08-06'].map((date, index) => ({
            id: `past-${index}`, date, routineName: 'Vecchia', exercises: [{ exId: 'bench', sessionNote: `Nota ${index}`, sets: [{ id: `s${index}`, kg: `${81 + index}`, reps: '8' }] }],
        })),
    }) as UserData;
    await initializeLocal(owner, initial);
    markTabSnapshotClean(captureSession(), initial);
    useAppStore.setState({ userData: initial, dataOwner: owner, localWorkout: null, localPersistenceBlocked: false, syncHealth: 'synced' });
    vi.spyOn(useDialogStore.getState(), 'showConfirm').mockResolvedValue(true);
    const stored = () => idbStore['logbook:v2:' + owner];
    const beforeWorkout = stored();

    renderOwnedWorkoutSession();
    fireEvent.click(screen.getByText(/Avvia Push Day \(Seduta/i));
    fireEvent.click(await screen.findByRole('button', { name: 'Salta check-in e inizia' }));
    await act(async () => { await useAppStore.getState().flushPendingSyncs(); });
    await screen.findByRole('heading', { name: 'Panca piana' }, { timeout: 5000 });
    expect(screen.getByRole('heading', { name: 'Squat' })).toBeDefined();
    const startedAt = useAppStore.getState().localWorkout?.globalStartTime;
    expect(startedAt).toBeGreaterThan(0);
    await waitFor(async () => expect((await readLocal(owner))?.data.activeWorkout?.globalStartTime).toBe(startedAt));

    // Only the last note is shown, and only the last two sessions are listed.
    expect(screen.getByText(/Nota 0/)).toBeDefined();
    expect(screen.queryByText(/Nota 1/)).toBeNull();
    fireEvent.click(screen.getAllByText('Storico')[0]);
    expect(screen.getByText(/81/)).toBeDefined();
    expect(screen.getByText(/82/)).toBeDefined();
    expect(screen.queryByText(/83/)).toBeNull();

    fireEvent.click(screen.getAllByText('+ Aggiungi serie')[0]);
    await waitFor(() => expect(useAppStore.getState().localWorkout?.exercises[0].sets).toHaveLength(4));
    const weight = screen.getAllByPlaceholderText<HTMLInputElement>('Kg')[0];
    const select = vi.spyOn(weight, 'select');
    fireEvent.focus(weight);
    expect(select).toHaveBeenCalledOnce();
    fireEvent.change(weight, { target: { value: '85' } });
    fireEvent.blur(weight);
    const note = screen.getAllByPlaceholderText(/Note per la prossima volta/)[0];
    fireEvent.focus(note);
    fireEvent.change(note, { target: { value: 'Spalla a posto' } });
    fireEvent.blur(note);

    fireEvent.click(screen.getByRole('button', { name: 'Termina allenamento' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Salva e termina' })); });
    await waitFor(() => expect(useAppStore.getState().localWorkout).toBeNull(), { timeout: 5000 });

    const saved = (await readLocal(owner))?.data;
    expect(saved?.activeWorkout).toBeNull();
    expect(saved?.history).toHaveLength(4);
    const finished = saved?.history?.find(workout => workout.routineName === 'Push Day');
    expect(finished?.exercises.map(exercise => exercise.sets.length)).toEqual([4, 3]);
    expect(finished?.exercises[0]).toMatchObject({ sessionNote: 'Spalla a posto', sets: [{ kg: '85' }, {}, {}, {}] });
    expect(stored()).toMatch(/^tlb-sealed:v1:/);
    expect(stored()).not.toBe(beforeWorkout);
    expect(stored()).not.toContain('Push Day');
});

it('exercises swapped during the session are saved in history, and the routine stays as planned', async () => {
    startGuestSession();
    const owner = captureSession().owner;
    await prepareUnlockedTestArchive(owner);
    const initial = UserDataSchema.parse({
        library: [{ id: 'squat', name: 'Squat' }, { id: 'press', name: 'Leg press' }, { id: 'treadmill', name: 'Tapis roulant', trackingType: 'cardio' }],
        routines: [{ id: 'legs', name: 'Gambe', exercises: [{ exId: 'squat', setsCount: 1 }, { exId: 'press', setsCount: 1 }] }],
    }) as UserData;
    await initializeLocal(owner, initial);
    markTabSnapshotClean(captureSession(), initial);
    useAppStore.setState({ userData: initial, dataOwner: owner, localWorkout: null, localPersistenceBlocked: false });
    vi.spyOn(useDialogStore.getState(), 'showConfirm').mockResolvedValue(true);
    const { result } = renderHook(() => useWorkoutSession());
    const exercises = () => useAppStore.getState().localWorkout!.exercises;

    await act(async () => { await result.current.startWorkout('legs'); });
    await act(async () => { expect(await result.current.confirmWorkoutStart()).toBe(true); });
    await act(async () => { await result.current.removeActiveExercise(1); });
    act(() => { result.current.addExtraExercise('treadmill'); });
    act(() => { result.current.reorderExercises(1, 0); });
    const [cardio, squat] = exercises().map(exercise => exercise.sets[0].id);
    act(() => {
        for (const [field, value] of [['time', '20'], ['distance', '3.5'], ['speed', '10.5'], ['incline', '2.0'], ['kcal', '210']]) result.current.updateSet(0, cardio, field, value);
        result.current.updateSet(1, squat, 'kg', '100');
        result.current.updateSet(1, squat, 'reps', '8');
        result.current.addSpecialSet(1, squat, 'dropset');
    });
    act(() => { result.current.updateSpecialSet(1, squat, 'segments', exercises()[1].sets[0].segments![0].id, 'kg', '70'); });
    await act(async () => { await result.current.endWorkout(); });

    expect(useAppStore.getState().localWorkout).toBeNull();
    const saved = (await readLocal(owner))?.data;
    expect(saved?.history).toHaveLength(1);
    expect(saved?.history?.[0].exercises).toMatchObject([
        { exId: 'treadmill', sets: [{ time: '20', distance: '3.5', speed: '10.5', incline: '2.0', kcal: '210' }] },
        { exId: 'squat', sets: [{ kg: '100', reps: '8', segments: [{ kg: '70', technique: 'dropset' }] }] },
    ]);
    expect(saved?.routines).toEqual(initial.routines);
});

it('cancelling the edit of a past session leaves history as it was', async () => {
    startGuestSession();
    const owner = captureSession().owner;
    await prepareUnlockedTestArchive(owner);
    const initial = UserDataSchema.parse({ history: [{ id: 'past', date: '2026-08-20', exercises: [{ exId: 'squat', sets: [] }] }] }) as UserData;
    await initializeLocal(owner, initial);
    markTabSnapshotClean(captureSession(), initial);
    useAppStore.setState({ userData: initial, dataOwner: owner, localWorkout: null, localPersistenceBlocked: false });
    const { result } = renderHook(() => useWorkoutSession());

    await act(async () => { expect(await result.current.startEditHistoricalWorkout(initial.history![0])).toBe(true); });
    expect(readDeviceValueStrict('history-editor-context', owner)).not.toBeNull();
    expect(localStorage.getItem(protectedDeviceKey('history-editor-context', owner))).toMatch(/^tlb-sealed:v1:/);
    act(() => { result.current.addExtraExercise('press'); });
    expect(useAppStore.getState().localWorkout).toMatchObject({ isEditingHistory: true, exercises: [{ exId: 'squat' }, { exId: 'press' }] });
    await act(async () => { expect(await result.current.cancelHistoryEdit()).toBe(true); });

    expect(useAppStore.getState().localWorkout).toBeNull();
    expect(useAppStore.getState().userData?.history).toEqual(initial.history);
    expect((await readLocal(owner))?.data.history).toEqual(initial.history);
    expect(localStorage.getItem(protectedDeviceKey('history-editor-context', owner))).toBeNull();
});
