import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SessionExerciseAccordion from '../../../src/components/Training/session/SessionExerciseAccordion';
import SessionExerciseCard from '../../../src/components/Training/session/SessionExerciseCard';
import TrainingSession from '../../../src/components/Training/TrainingSession';
import { initializeLocal } from '../../../src/lib/sync/localRepository';
import { captureSession, invalidateSession } from '../../../src/lib/sync/session';
import { useAppStore } from '../../../src/store/useAppStore';
import { useDialogStore } from '../../../src/store/useDialogStore';
import type { Exercise, SessionExerciseSet, WorkoutSession } from '../../../src/types';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { emptyUserData, renderWithReadyGuest } from '../../setup';

type CardProps = Parameters<typeof SessionExerciseCard>[0];
const bench: Exercise = { id: 'bench', name: 'Panca piana', setsCount: 3, sets: [], trackingType: 'weight_reps' };
const treadmill: Exercise = { id: 'treadmill', name: 'Tapis roulant', setsCount: 1, sets: [], trackingType: 'cardio' };
const showConfirm = vi.mocked(useDialogStore.getState().showConfirm);
beforeEach(() => { showConfirm.mockReset().mockResolvedValue(true); });

function cardProps(sets: SessionExerciseSet[], libDef: Exercise = bench): CardProps {
    const ignored = vi.fn();
    return {
        exItem: { id: 'item', exId: libDef.id, sets, sessionNote: '' }, exIndex: 0, libDef, pastWorkouts: [],
        isHistoryOpen: false, isSetupOpen: false, openSpecialMenuId: null,
        onToggleHistory: ignored, onToggleSetup: ignored, onRemoveExercise: ignored, onUpdateSetupNote: ignored,
        onUpdateSessionNote: ignored, onUpdateTechnicalStandard: ignored, onAddSet: ignored, onRemoveSet: vi.fn(),
        onUpdateSet: ignored, onAddSpecialSet: ignored, onUpdateSpecialSet: ignored, onRemoveSpecialSet: ignored,
        onUpdateSetTarget: ignored, onToggleSpecialMenu: ignored,
    };
}
const removeLast = () => act(async () => { fireEvent.click(screen.getByText('- Rimuovi serie')); });

describe('removing the last set from the card', () => {
    const segment = { id: 'g1', kg: '', reps: '' };
    it.each<[string, Partial<SessionExerciseSet>]>([
        ['nothing', {}],
        ['zeros, also with a comma', { kg: '0,0', reps: '0.00' }],
        ['techniques never filled in', { kg: '0', segments: [
            { ...segment, technique: 'dropset', reps: '0' }, { ...segment, id: 'g2', technique: 'isometry', time: '' },
        ] }],
    ])('does not ask when it holds %s', async (_name, fields) => {
        const props = cardProps([{ id: 'first', kg: '80', reps: '10' }, { id: 'last', kg: '', reps: '', ...fields }]);
        render(<SessionExerciseCard {...props} />);
        await removeLast();
        expect(showConfirm).not.toHaveBeenCalled();
        expect(vi.mocked(props.onRemoveSet).mock.calls.map(call => call.slice(0, 3))).toEqual([[0, 1, 'last']]);
    });

    it.each<[string, Partial<SessionExerciseSet>, Exercise?]>([
        ['weight and reps', { kg: '2,5', reps: '10' }],
        ['a time', { time: '60s' }, { ...bench, trackingType: 'time' }],
        ['a filled dropset', { segments: [{ ...segment, technique: 'dropset', kg: '50', reps: '6' }] }],
        ['an isometric hold', { segments: [{ ...segment, technique: 'isometry', time: '20' }] }],
        ['a RIR of zero', { rir: 0 }],
    ])('asks when it holds %s, and keeps it if refused', async (_name, fields, exercise) => {
        const props = cardProps([{ id: 'last', kg: '', reps: '', ...fields }], exercise);
        render(<SessionExerciseCard {...props} />);
        showConfirm.mockResolvedValueOnce(false);
        await removeLast();
        expect(showConfirm).toHaveBeenCalledOnce();
        expect(props.onRemoveSet).not.toHaveBeenCalled();
        await removeLast();
        expect(vi.mocked(props.onRemoveSet).mock.calls.map(call => call.slice(0, 3))).toEqual([[0, 0, 'last']]);
    });

    it('is off without sets, and leaves the question to the session when it handles it', async () => {
        render(<SessionExerciseCard {...cardProps([])} />);
        expect((screen.getByText('- Rimuovi serie') as HTMLButtonElement).disabled).toBe(true);
        cleanup();
        const props = { ...cardProps([{ id: 'last', kg: '100', reps: '5' }]), onRemoveLastSet: vi.fn() };
        render(<SessionExerciseCard {...props} />);
        await removeLast();
        expect(props.onRemoveLastSet).toHaveBeenCalledOnce();
        expect(props.onRemoveSet).not.toHaveBeenCalled();
        expect(showConfirm).not.toHaveBeenCalled();
    });
});

describe('removing a set during a live session', () => {
    const sets = () => useAppStore.getState().localWorkout?.exercises[0]?.sets;
    async function start(initial: SessionExerciseSet[]) {
        localStorage.clear();
        const { owner } = captureSession();
        await prepareUnlockedTestArchive(owner);
        const activeWorkout: WorkoutSession = {
            id: 'live', routineName: 'Petto', date: '2026-08-20', globalStartTime: Date.now(),
            exercises: [{ id: 'instance', exId: 'bench', sets: initial, sessionNote: '' }],
        };
        const userData = { ...emptyUserData, library: [bench], activeWorkout };
        await initializeLocal(owner, userData);
        renderWithReadyGuest(<TrainingSession />, { localWorkout: activeWorkout, userData });
    }
    /** Opens the confirmation for the first set and leaves it unanswered. */
    async function askToRemoveFirst() {
        let answer!: (accepted: boolean) => void;
        showConfirm.mockReturnValueOnce(new Promise<boolean>(resolve => { answer = resolve; }));
        await act(async () => { fireEvent.click(screen.getByLabelText('Rimuovi serie 1')); });
        expect(showConfirm).toHaveBeenCalledOnce();
        return () => act(async () => { answer(true); });
    }
    const changeWeight = (index: number, value: string) => act(async () => {
        const input = screen.getAllByPlaceholderText('Kg')[index]!;
        fireEvent.change(input, { target: { value } });
        fireEvent.blur(input);
    });
    const first = { id: 'one', kg: '80', reps: '10' };
    const second = { id: 'two', kg: '70', reps: '12' };

    it('adds an empty set and removes sets down to none', async () => {
        await start([first]);
        await act(async () => { fireEvent.click(screen.getByText('+ Aggiungi serie')); });
        expect(sets()).toHaveLength(2);
        await removeLast();
        expect(showConfirm).not.toHaveBeenCalled();
        expect(sets()).toEqual([expect.objectContaining(first)]);
        await removeLast();
        expect(showConfirm).toHaveBeenCalledOnce();
        await waitFor(() => expect(sets()).toEqual([]));
    });

    it('keeps a set edited while the question was open', async () => {
        await start([first]);
        const accept = await askToRemoveFirst();
        await changeWeight(0, '85');
        await waitFor(() => expect(sets()?.[0]?.kg).toBe('85'));
        await accept();
        expect(sets()).toEqual([expect.objectContaining({ ...first, kg: '85' })]);
    });

    it('removes the confirmed set when only another one changed', async () => {
        await start([first, second]);
        const accept = await askToRemoveFirst();
        await changeWeight(1, '75');
        await waitFor(() => expect(sets()?.[1]?.kg).toBe('75'));
        await accept();
        expect(sets()).toEqual([expect.objectContaining({ ...second, kg: '75' })]);
    });

    it('removes nothing when the session changed before the answer', async () => {
        await start([first]);
        const accept = await askToRemoveFirst();
        act(() => { invalidateSession(); invalidateSession(); });
        await accept();
        expect(sets()).toEqual([expect.objectContaining(first)]);
    });
});

it('two cards of the same cardio exercise never share a field or a label', () => {
    const props = { ...cardProps([{ id: 'set-one', kg: '', reps: '' }], treadmill), totalExercises: 2, initiallyExpanded: true };
    const item = (setId: string) => ({ exId: 'treadmill', sessionNote: '', sets: [{ id: setId, kg: '', reps: '' }] });
    const { container } = render(<>
        <SessionExerciseAccordion {...props} exItem={item('set-one')} isCurrent />
        <SessionExerciseAccordion {...props} exItem={item('set-two')} exIndex={1} isCurrent={false} />
    </>);
    for (const label of ['Durata (min)', 'Distanza (km)', 'Velocità media', 'Inclinazione (%)', 'Kcal stimate']) {
        expect(screen.getAllByRole('textbox', { name: label })).toHaveLength(2);
    }
    const ids = [...container.querySelectorAll('[id]')].map(element => element.id);
    expect(new Set(ids).size).toBe(ids.length);
    const summaries = [...container.querySelectorAll('.session-exercise-summary')];
    expect(summaries.map(summary => container.querySelector(`[id="${summary.getAttribute('aria-controls')}"]`)))
        .toEqual([...container.querySelectorAll('.session-exercise-shell-body')]);
});
