import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkoutSetMutations } from '../../../src/hooks/workout/useWorkoutSetMutations';
import type { SessionExercise, SessionExerciseSet, WorkoutSession } from '../../../src/types';

let workout: WorkoutSession | null;
let current = true;
const showConfirm = vi.fn(async () => true);
const scope = { read: () => workout, capture: () => () => current };
const setLocalWorkout = (update: (previous: WorkoutSession | null) => WorkoutSession | null) => { workout = update(workout); };
const mount = () => renderHook(() => useWorkoutSetMutations({ setLocalWorkout, showConfirm, scope })).result.current;

const set = (id: string, fields: Partial<SessionExerciseSet> = {}): SessionExerciseSet => ({ id, kg: '', reps: '', ...fields });
const exercise = (id: string, sets: SessionExerciseSet[], fields: Partial<SessionExercise> = {}) => ({ id, exId: id, sessionNote: '', sets, ...fields }) as SessionExercise;
const sets = (index = 0) => workout!.exercises[index].sets;
const ids = () => workout!.exercises.map(item => item.id);

beforeEach(() => {
    current = true;
    showConfirm.mockReset().mockResolvedValue(true);
    workout = { id: 'w', date: '2026-08-16', exercises: [
        exercise('a', [set('a1', { kg: '80', reps: '8' }), set('a2')]), exercise('b', [set('b1')]),
    ] };
});

describe('techniques', () => {
    it('one set can hold several, named after the first real one', () => {
        const edit = mount();
        const close = vi.fn();
        edit.addSpecialSet(0, 'a2', 'isometry', close);
        expect(sets()[1].segments).toEqual([{ id: expect.any(String), kg: '', reps: '', time: '', technique: 'isometry' }]);
        expect(sets()[1]).not.toHaveProperty('technique');
        edit.addSpecialSet(0, 'a2', 'rep_match', close);
        edit.addSpecialSet(0, 'a2', 'dropset', close);
        expect(close).toHaveBeenCalledTimes(3);
        expect(sets()[1].technique).toBe('rep_match');
        // The repetitions to match are those of the set before.
        expect(sets()[1].segments?.map(({ id: _id, ...segment }) => segment)).toEqual([
            { kg: '', reps: '', time: '', technique: 'isometry' },
            { kg: '', reps: '', technique: 'rep_match', target: { type: 'reps', reps: 8, sourceSetId: 'a1' } },
            { kg: '', reps: '', technique: 'dropset' },
        ]);
        expect(sets()[0]).toEqual(set('a1', { kg: '80', reps: '8' }));

        edit.addSpecialSet(0, 'a1', 'rep_match');
        expect(sets()[0].segments?.[0]).not.toHaveProperty('target');
        const before = workout;
        edit.addSpecialSet(0, 'a2', 'inventata', close);
        expect(workout).toBe(before);
        expect(close).toHaveBeenCalledTimes(3);
    });

    it('removing segments leaves the right technique, then a plain set', () => {
        workout!.exercises[0].sets[1] = set('a2', { kg: '60', technique: 'rep_match', target: { type: 'reps', reps: 8 }, segments: [
            { id: 's1', kg: '', reps: '8' }, { id: 's2', kg: '50', reps: '6', technique: 'dropset' }, { id: 's3', kg: '', reps: '', technique: 'isometry' },
        ] } as Partial<SessionExerciseSet>);
        const edit = mount();
        const before = workout;
        edit.removeSpecialSet(0, 'a2', 'segments', 'mancante');
        edit.removeSpecialSet(1, 'a2', 'segments', 's1');
        expect(workout).toBe(before);
        edit.removeSpecialSet(0, 'a2', 'segments', 's3');
        expect(sets()[1]).toMatchObject({ technique: 'rep_match', target: { type: 'reps', reps: 8 } });
        edit.removeSpecialSet(0, 'a2', 'segments', 's1');
        expect(sets()[1]).toEqual(set('a2', { kg: '60', technique: 'dropset', segments: [{ id: 's2', kg: '50', reps: '6', technique: 'dropset' }] } as Partial<SessionExerciseSet>));
        edit.removeSpecialSet(0, 'a2', 'segments', 's2');
        expect(sets()[1]).toEqual(set('a2', { kg: '60' }));
    });

    it('a set left with an isometric hold alone has no other technique', () => {
        workout!.exercises[0].sets = [set('a1', { technique: 'dropset', segments: [
            { id: 's1', kg: '', reps: '' }, { id: 's2', kg: '', reps: '', technique: 'isometry' },
        ] } as Partial<SessionExerciseSet>)];
        mount().removeSpecialSet(0, 'a1', 'segments', 's1');
        expect(sets()[0]).not.toHaveProperty('technique');
        expect(sets()[0].segments).toHaveLength(1);
    });

    it('a segment is edited by its own id, and a cleared field disappears', () => {
        const segments = [{ id: 's1', kg: '1', reps: '1' }, { id: 's2', kg: '2', reps: '2', rir: 1 }];
        workout!.exercises[0].sets = [set('a1', { segments } as Partial<SessionExerciseSet>)];
        const edit = mount();
        edit.updateSpecialSet(0, 'a1', 'segments', 's2', 'kg', '30');
        edit.updateSpecialSet(0, 'a1', 'segments', 's2', 'rir', undefined);
        expect(sets()[0].segments).toEqual([segments[0], { id: 's2', kg: '30', reps: '2' }]);
        const before = workout;
        edit.updateSpecialSet(0, 'a1', 'segments', 'mancante', 'kg', '9');
        expect(workout).toBe(before);
    });

    it.each([
        ['dropset', 'dropset', [{ kg: '', reps: '' }]], ['cluster', 'cluster', [{ kg: '', reps: '' }]],
        ['isometrics', undefined, [{ kg: '', reps: '', time: '', technique: 'isometry' }]], [undefined, undefined, undefined],
    ])('a new set follows the default technique %s', (defaultTechnique, technique, segments) => {
        workout!.exercises[1] = exercise('b', [], { defaultTechnique } as Partial<SessionExercise>);
        mount().addSet(1);
        const [added] = sets(1);
        expect(added).toMatchObject({ kg: '', reps: '' });
        expect(added.technique).toBe(technique);
        expect(added.segments?.map(({ id: _id, ...segment }) => segment)).toEqual(segments);
        expect(sets(0)).toHaveLength(2);
    });
});

it('targets and the technical standard are set and removed on one exercise only', () => {
    const edit = mount();
    edit.updateSetTarget(0, 'a2', 10);
    expect(sets()[1].target).toEqual({ type: 'reps', reps: 10 });
    edit.updateSetTarget(0, 'a2', undefined);
    expect(sets()[1]).toEqual(set('a2'));
    edit.updateTechnicalStandard(0, 'Fermo al petto');
    expect(workout!.exercises.map(item => item.technicalStandard)).toEqual(['Fermo al petto', undefined]);
    edit.updateTechnicalStandard(0, '  ');
    expect(workout!.exercises[0]).not.toHaveProperty('technicalStandard');
});

it('an extra exercise starts with one empty set', () => {
    const edit = mount();
    edit.addExtraExercise('c');
    edit.addExtraExercise({ exId: 'd' });
    edit.addExtraExercise('');
    expect(workout!.exercises.slice(2)).toEqual(['c', 'd'].map(exId => (
        { id: expect.any(String), exId, sessionNote: '', sets: [set(expect.any(String))] })));
});

describe('reordering', () => {
    beforeEach(() => { workout!.exercises.push(exercise('c', [set('c1', { time: '20', distance: '3.5' })], { sessionNote: 'nota' })); });

    it('moves whole exercises, one change after the other', () => {
        const [a, b, c] = workout!.exercises;
        const edit = mount();
        edit.reorderExercises(0, 2);
        expect(workout!.exercises).toEqual([b, c, a]);
        edit.reorderExercises(1, 0);
        expect(workout!.exercises).toEqual([c, b, a]);
        edit.moveExercise(0, 'down');
        expect(ids()).toEqual(['b', 'c', 'a']);
        edit.moveExercise(2, 'up');
        expect(ids()).toEqual(['b', 'a', 'c']);
    });

    it('ignores moves outside the list', () => {
        const edit = mount();
        const before = workout;
        edit.moveExercise(0, 'up');
        edit.moveExercise(2, 'down');
        for (const [from, to] of [[1, 1], [-1, 0], [3, 0], [0, 3]]) edit.reorderExercises(from, to);
        expect(workout).toBe(before);
    });
});

describe('removing the last set', () => {
    it('asks only when it holds data', async () => {
        const edit = mount();
        await act(() => edit.removeLastSet(0));
        expect(showConfirm).not.toHaveBeenCalled();
        expect(sets().map(item => item.id)).toEqual(['a1']);
        showConfirm.mockResolvedValueOnce(false);
        await act(() => edit.removeLastSet(0));
        expect(sets()).toHaveLength(1);
        await act(() => edit.removeLastSet(0));
        expect(sets()).toHaveLength(0);
        await act(() => edit.removeLastSet(0));
        expect(showConfirm).toHaveBeenCalledTimes(2);
        expect(sets(1)).toHaveLength(1);
    });

    it.each<[string, () => void]>([
        ['the set was filled in', () => { workout!.exercises[0].sets[1].kg = '99'; }],
        ['another set was added', () => { workout!.exercises[0].sets.push(set('a3')); }],
        ['the exercise was removed', () => { workout = { ...workout!, exercises: workout!.exercises.slice(1) }; }],
        ['another workout was opened', () => { workout = { ...workout!, id: 'other' }; }],
        ['the session ended', () => { current = false; }],
        ['the workout was closed', () => { workout = null; }],
    ])('removes nothing if, before the answer, %s', async (_case, change) => {
        workout!.exercises[0].sets[1] = set('a2', { kg: '70' });
        let expected: WorkoutSession | null = null;
        showConfirm.mockImplementationOnce(async () => { workout = structuredClone(workout); change(); expected = structuredClone(workout); return true; });
        const edit = mount();
        await act(() => edit.removeLastSet(0));
        expect(showConfirm).toHaveBeenCalledOnce();
        expect(workout).toEqual(expected);
    });
});

describe('removing an exercise', () => {
    it('follows it if the order changed before the answer, and closes its panels', async () => {
        const close = vi.fn();
        showConfirm.mockImplementationOnce(async () => { workout = { ...workout!, exercises: [...workout!.exercises].reverse() }; return true; });
        const edit = mount();
        await act(() => edit.removeActiveExercise(0, close));
        expect(ids()).toEqual(['b']);
        expect(close).toHaveBeenCalledExactlyOnceWith(1);
    });

    it.each<[string, () => void]>([
        ['the answer is no', () => {}],
        ['the session ended', () => { current = false; }],
        ['another workout was opened', () => { workout = { ...workout!, id: 'other' }; }],
        ['the past version was opened', () => { workout = { ...workout!, isEditingHistory: true }; }],
    ])('removes nothing when %s', async (name, change) => {
        const close = vi.fn();
        showConfirm.mockImplementationOnce(async () => { change(); return name !== 'the answer is no'; });
        const edit = mount();
        await act(() => edit.removeActiveExercise(0, close));
        expect(ids()).toEqual(['a', 'b']);
        expect(close).not.toHaveBeenCalled();
    });
});

it('does nothing without a workout', async () => {
    workout = null;
    const edit = mount();
    edit.addSet(0); edit.addExtraExercise('a'); edit.addSpecialSet(0, 'a1', 'dropset'); edit.reorderExercises(0, 1);
    edit.updateSet(0, 'a1', 'kg', '1'); edit.updateSpecialSet(0, 'a1', 'segments', 's', 'kg', '1'); edit.removeSpecialSet(0, 'a1', 'segments', 's');
    edit.updateSetTarget(0, 'a1', 1); edit.updateSessionNote(0, 'x'); edit.updateTechnicalStandard(0, 'x'); edit.removeSet(0, 0, 'a1');
    await act(async () => { await edit.removeLastSet(0); await edit.removeActiveExercise(0); });
    expect(workout).toBeNull();
    expect(showConfirm).not.toHaveBeenCalled();
});
