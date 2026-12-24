import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTrainingExercises } from '../../../src/hooks/useTrainingExercises';
import { useTrainingRoutines } from '../../../src/hooks/useTrainingRoutines';
import { useWorkoutSession } from '../../../src/hooks/useWorkoutSession';
import { UserDataSchema } from '../../../src/lib/schema';
import { initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { captureSession } from '../../../src/lib/sync/session';
import { useAppStore } from '../../../src/store/useAppStore';
import { useDialogStore } from '../../../src/store/useDialogStore';
import type { UserData } from '../../../src/types';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';

const dialogs = vi.mocked(useDialogStore.getState());
const click = { stopPropagation: vi.fn() };
const initial = () => UserDataSchema.parse({
    library: [{ id: 'row', name: 'Rematore', notes: 'Presa larga' }, { id: 'curl', name: 'Curl' }],
    routines: [{ id: 'pull', name: 'Trazione', exercises: [{ exId: 'row', setsCount: 3 }] }],
}) as UserData;
const realDispatch = useAppStore.getState().dispatchDomainOperation;
let owner: string;
const saved = async () => (await readLocal(owner))!.data;
const failSaving = () => useAppStore.setState({
    dispatchDomainOperation: vi.fn(async () => ({ ok: false as const, status: 'blocked' as const, error: new Error('memoria piena') })),
} as unknown as Partial<ReturnType<typeof useAppStore.getState>>);

beforeEach(async () => {
    localStorage.clear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    dialogs.showAlert.mockClear();
    dialogs.showConfirm.mockReset().mockResolvedValue(true);
    useAppStore.getState().resetStore();
    owner = captureSession().owner;
    await prepareUnlockedTestArchive(owner);
    const data = initial();
    await initializeLocal(owner, data);
    useAppStore.setState({ userData: data, dataOwner: owner, localPersistenceBlocked: false });
});
afterEach(() => {
    cleanup();
    useAppStore.setState({ dispatchDomainOperation: realDispatch });
    useAppStore.getState().resetStore();
});

describe('routines', () => {
    it('a copy has its own name and leaves the original alone', async () => {
        const { result } = renderHook(() => useTrainingRoutines());
        await act(() => result.current.handleDuplicate(result.current.routines[0]));
        const [original, copy] = (await saved()).routines!;
        expect(original).toMatchObject({ id: 'pull', name: 'Trazione' });
        expect(copy.id).not.toBe('pull');
        expect(copy.name).not.toBe('Trazione');
        expect(copy.exercises).toEqual(original.exercises);
    });

    it('an edit replaces name and exercises, then the form is empty again', async () => {
        const { result } = renderHook(() => useTrainingRoutines());
        act(() => result.current.handleEditClick(result.current.routines[0]));
        expect(result.current).toMatchObject({ editingRoutineId: 'pull', routineName: 'Trazione' });
        act(() => { result.current.setRoutineName('  Schiena  '); result.current.handleAddExerciseToRoutine('curl'); });
        await act(async () => { expect(await result.current.handleSave()).toBe(true); });
        const { routines } = await saved();
        expect(routines).toHaveLength(1);
        expect(routines![0]).toMatchObject({ id: 'pull', name: 'Schiena' });
        expect(routines![0].exercises!.map(exercise => exercise.exId)).toEqual(['row', 'curl']);
        expect(result.current).toMatchObject({ editingRoutineId: null, routineName: '', routineExercises: [] });
    });

    it('a routine is deleted only after confirmation, closing its form', async () => {
        const { result } = renderHook(() => useTrainingRoutines());
        act(() => result.current.handleEditClick(result.current.routines[0]));
        dialogs.showConfirm.mockResolvedValueOnce(false);
        await act(() => result.current.handleDelete('pull', click));
        expect((await saved()).routines).toHaveLength(1);
        await act(() => result.current.handleDelete('pull', click));
        expect((await saved()).routines).toEqual([]);
        expect(result.current.editingRoutineId).toBeNull();
    });

    it('says when a copy or a deletion was not saved', async () => {
        failSaving();
        const { result } = renderHook(() => useTrainingRoutines());
        await act(() => result.current.handleDuplicate(result.current.routines[0]));
        expect(dialogs.showAlert).toHaveBeenLastCalledWith('Errore durante la duplicazione della scheda.');
        await act(() => result.current.handleDelete('pull', click));
        expect(dialogs.showAlert).toHaveBeenLastCalledWith("Errore durante l'eliminazione della scheda.");
        expect(result.current.routines).toHaveLength(1);
    });
});

describe('exercises', () => {
    it.each([
        ['   ', "Inserisci un nome per l'esercizio."],
        ['rematore', "Esiste già un esercizio con questo nome nell'archivio."],
    ])('refuses the name "%s"', async (name, message) => {
        const { result } = renderHook(() => useTrainingExercises());
        act(() => result.current.setExName(name));
        await act(async () => { expect(await result.current.handleSaveExercise()).toBe(false); });
        expect(dialogs.showAlert).toHaveBeenCalledExactlyOnceWith(message);
        expect((await saved()).library).toHaveLength(2);
    });

    it('warns that a deleted exercise also leaves the routines using it', async () => {
        const { result } = renderHook(() => useTrainingExercises());
        await act(async () => { expect(await result.current.handleDelete('row', click)).toBe(true); });
        expect(dialogs.showConfirm).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('usato in 1 scheda/e'));
        const data = await saved();
        expect(data.library!.map(exercise => exercise.id)).toEqual(['curl']);
        expect(data.routines![0].exercises).toEqual([]);
    });

    it('says when an edit or a deletion was not saved, keeping the form', async () => {
        failSaving();
        const { result } = renderHook(() => useTrainingExercises());
        act(() => result.current.handleEditClick(result.current.library[0]));
        act(() => result.current.setExName('Rematore basso'));
        await act(async () => { expect(await result.current.handleSaveExercise()).toBe(false); });
        expect(dialogs.showAlert).toHaveBeenLastCalledWith("Errore durante il salvataggio dell'esercizio.");
        await act(async () => { expect(await result.current.handleDelete('row', click)).toBe(false); });
        expect(dialogs.showAlert).toHaveBeenLastCalledWith("Errore durante l'eliminazione dell'esercizio.");
        expect(result.current).toMatchObject({ editingExId: 'row', exName: 'Rematore basso' });
    });

    it('the setup note written during a workout stays on the exercise', async () => {
        const { result } = renderHook(() => useWorkoutSession());
        await act(() => result.current.updateSetupNote('row', 'Panca a 30 gradi'));
        expect((await saved()).library!.find(exercise => exercise.id === 'row')).toMatchObject({ id: 'row', name: 'Rematore', notes: 'Panca a 30 gradi' });
        expect(dialogs.showAlert).not.toHaveBeenCalled();
        await act(() => result.current.updateSetupNote('mancante', 'x'));
        expect(dialogs.showAlert).toHaveBeenCalledExactlyOnceWith('Errore durante il salvataggio della nota.');
    });
});

it('ratings, water, duration and pains go into the workout being edited', () => {
    useAppStore.setState({ localWorkout: { id: 'past', date: '2026-08-10', isEditingHistory: true, exercises: [] } });
    const { result } = renderHook(() => useWorkoutSession());
    act(() => {
        result.current.setMood('4');
        result.current.setPump('3');
        result.current.setFatigue('2');
        result.current.setWater('1,5');
        result.current.setManualDuration('01:10:00');
        result.current.togglePain('petto');
        result.current.togglePain('dorso');
        result.current.togglePain('petto');
    });
    expect(result.current).toMatchObject({
        mood: '4', pump: '3', fatigue: '2', water: '1,5', manualDuration: '01:10:00', pains: ['dorso'],
    });
    expect(useAppStore.getState().localWorkout).toMatchObject({
        moodRating: '4', pumpRating: '3', fatigueRating: '2', waterLiters: '1,5', manualDurationStr: '01:10:00', pains: ['dorso'],
    });
});
