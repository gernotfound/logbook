import type { ComponentProps } from 'react';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { RoutineEditor } from '../../../src/components/Training/routines/RoutineEditor';
import { useTrainingRoutines } from '../../../src/hooks/useTrainingRoutines';
import { initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { captureSession } from '../../../src/lib/sync/session';
import { useAppStore } from '../../../src/store/useAppStore';
import { useDialogStore } from '../../../src/store/useDialogStore';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { emptyUserData, idbStore } from '../../setup';
import { mockLibrary } from './exerciseSearchTestFixture';

type Props = ComponentProps<typeof RoutineEditor>;
const editor = (props: Partial<Props> = {}) => render(<RoutineEditor
    routineName="Dorso" setRoutineName={vi.fn()} editingRoutineId={null} routineExercises={[]}
    library={[{ id: 'pullup', name: 'Trazioni', setsCount: 3, sets: [] }, { id: 'curl', name: 'Curl', setsCount: 3, sets: [] }] as Props['library']}
    editMuscles={[]} editSecMuscles={[]} onAddExercise={vi.fn()} onMoveExercise={vi.fn()} onRemoveExercise={vi.fn()}
    onUpdateSetsCount={vi.fn()} onUpdateReps={vi.fn()} onUpdateSetPlan={vi.fn()} onUpdateSetPlanField={vi.fn()}
    onUpdateExerciseMetadata={vi.fn()} onSave={vi.fn()} onCancel={vi.fn()} {...props} />);

it('lists the chosen exercises in order, or says there are none', () => {
    const { container, unmount } = editor({ routineExercises: [{ exId: 'curl', setsCount: 3 }, { exId: 'pullup', setsCount: 4 }] });
    expect(container.textContent).toMatch(/Esercizi nella scheda \(2\).*1\. Curl.*2\. Trazioni/s);
    unmount();
    expect(editor({ library: [] }).container.textContent).toContain('Nessun esercizio presente');
});

it('names the muscles of the figure to screen readers only', () => {
    const { container } = editor({ editMuscles: ['chest'], editSecMuscles: ['calves'] });
    const names = container.querySelector('.routine-editor-muscle-map .sr-only');
    expect(names?.textContent).toBe('Primari: Petto. Secondari: Polpacci.');
    expect(container.querySelector('.muscle-legend')).toBeNull();
    expect(screen.getByRole('img').getAttribute('aria-describedby')).toBe(names?.id);
});

it('adds the exercise found in the archive, even with a typing mistake', () => {
    const onAddExercise = vi.fn();
    editor({ onAddExercise, library: mockLibrary as Props['library'] });
    const search = screen.getByRole('combobox', { name: 'Aggiungi esercizio' });
    expect(screen.getByText('Aggiungi esercizio').getAttribute('for')).toBe(search.id);
    fireEvent.change(search, { target: { value: 'squatt' } });
    fireEvent.click(screen.getByRole('option', { name: /Squat con Bilanciere/ }));
    expect(onAddExercise).toHaveBeenCalledExactlyOnceWith('ex_squat');
});

it.each(['Chiudi', 'Annulla'])('«%s» asks only when the form differs from the saved routine', async leave => {
    const onCancel = vi.fn();
    const saved = { id: 'r1', name: 'Dorso', exercises: [{ exId: 'curl', setsCount: 3 }] };
    const show = (props: Partial<Props>) => editor({ editingRoutineId: 'r1', savedRoutine: saved, onCancel, ...props });
    const showConfirm = vi.mocked(useDialogStore.getState().showConfirm);
    showConfirm.mockClear().mockResolvedValue(false);
    const close = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: leave })); });
    // An editor may leave behind a field that a stored record does not have.
    const same = show({ routineExercises: [{ exId: 'curl', setsCount: 3, technicalStandard: undefined }] });
    await close();
    expect(showConfirm).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledOnce();
    same.unmount();
    show({ routineExercises: [] });
    await close();
    expect(showConfirm).toHaveBeenCalledOnce();
    expect(onCancel).toHaveBeenCalledOnce();
});

it('removes an exercise only after a confirmation', async () => {
    const onRemoveExercise = vi.fn();
    const routineExercises = [{ exId: 'curl', setsCount: 3 }];
    editor({ routineExercises, onRemoveExercise });
    const showConfirm = vi.mocked(useDialogStore.getState().showConfirm);
    showConfirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const remove = screen.getByRole('button', { name: 'Rimuovi esercizio' });
    await act(async () => { fireEvent.click(remove); });
    expect(showConfirm).toHaveBeenCalledWith(expect.stringContaining('Curl'), 'Rimuovi esercizio');
    expect(onRemoveExercise).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(remove); });
    expect(onRemoveExercise).toHaveBeenCalledExactlyOnceWith(0, routineExercises[0]);
});

it('the same exercise twice is refused with an explanation, without blocking the archive', async () => {
    await prepareUnlockedTestArchive('guest');
    const owner = captureSession().owner;
    const initialData = { ...emptyUserData, routines: [] };
    delete idbStore['logbook:v2:' + owner];
    await initializeLocal(owner, initialData);
    useAppStore.setState({ userData: initialData, dataOwner: owner });

    const { result } = renderHook(() => useTrainingRoutines());
    act(() => {
        result.current.setRoutineName('Dorso');
        result.current.handleAddExerciseToRoutine('pullup');
        result.current.handleAddExerciseToRoutine('pullup');
    });
    let saved: boolean | undefined;
    await act(async () => { saved = await result.current.handleSave(); });

    expect(saved).toBe(false);
    expect(useDialogStore.getState().showAlert).toHaveBeenCalledWith(expect.stringContaining('presente due volte'));
    expect(result.current.routineExercises).toHaveLength(2);
    expect(useAppStore.getState().localPersistenceBlocked).toBe(false);
    expect((await readLocal(owner))?.data.routines).toEqual([]);
});
