import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { UserDataSchema } from '../../../src/lib/schema';
import { initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { captureSession } from '../../../src/lib/sync/session';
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
