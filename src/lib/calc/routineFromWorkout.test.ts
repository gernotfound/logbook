import { describe, expect, it } from 'vitest';
import type { WorkoutSession } from '../../types';
import { routineFromWorkout } from './routineFromWorkout';

describe('completed workout to reusable routine', () => {
    it('keeps observed set counts, min/max repetitions and does not mutate the completed session', () => {
        const workout: WorkoutSession = { id: 'done', exercises: [
            { exId: 'squat', sessionNote: '', sets: [
                { id: 'a', kg: '80', reps: '10' },
                { id: 'b', kg: '90', reps: '8' },
                { id: 'c', kg: '90', reps: '' },
            ] },
            { exId: 'empty', sessionNote: '', sets: [] },
        ] };
        const snapshot = structuredClone(workout);
        expect(routineFromWorkout(workout, 'r-new', 'Nuova scheda')).toEqual({
            id: 'r-new', name: 'Nuova scheda', exercises: [
                { exId: 'squat', setsCount: 3, minReps: 8, maxReps: 10 },
                { exId: 'empty', setsCount: 1 },
            ],
        });
        expect(workout).toEqual(snapshot);
    });

    it('preserves a pure isometry segment as the exercise default technique', () => {
        const workout: WorkoutSession = { exercises: [{ exId: 'hold', sessionNote: '', sets: [{
            id: 'a', kg: '20', reps: '', segments: [{ technique: 'isometry' as const, reps: '', id: 'iso', kg: '20', time: '30' }],
        }] }] };
        expect(routineFromWorkout(workout, 'r-iso', 'Isometria').exercises).toEqual([
            { exId: 'hold', setsCount: 1, defaultTechnique: 'isometrics' },
        ]);
    });

    it('does not invent an advanced plan for mixed techniques', () => {
        const workout: WorkoutSession = { exercises: [{ exId: 'mixed', sessionNote: '', sets: [{
            id: 'a', kg: '60', reps: '8', technique: 'rest_pause', segments: [
                { id: 's1', kg: '50', reps: '4', technique: 'rest_pause' },
                { id: 's2', kg: '40', reps: '2', technique: 'dropset' },
            ],
        }] }] };
        expect(routineFromWorkout(workout, 'r-mixed', 'Mista').exercises).toEqual([
            { exId: 'mixed', setsCount: 1, minReps: 8, maxReps: 8 },
        ]);
    });

    it('does not extend the technique of one set to the whole exercise', () => {
        const hold = { technique: 'isometry' as const, id: 'iso', kg: '20', reps: '', time: '30' };
        const drop = { technique: 'dropset' as const, id: 'drop', kg: '15', reps: '4' };
        const workout: WorkoutSession = { exercises: [
            { exId: 'one-hold', sessionNote: '', sets: [{ id: 'a', kg: '20', reps: '8' }, { id: 'b', kg: '20', reps: '8', segments: [hold] }] },
            { exId: 'hold-and-drop', sessionNote: '', sets: [{ id: 'a', kg: '20', reps: '8', segments: [hold, drop] }] },
        ] };
        const [first, second] = routineFromWorkout(workout, 'r', 'Una').exercises;
        expect(first).toEqual({ exId: 'one-hold', setsCount: 2, minReps: 8, maxReps: 8 });
        expect(second).toEqual({ exId: 'hold-and-drop', setsCount: 1, minReps: 8, maxReps: 8 });
    });

    it('preserves representable advanced set plans in their original order', () => {
        const workout: WorkoutSession = { exercises: [{ exId: 'press', sessionNote: '', sets: [
            { id: 'a', kg: '70', reps: '8', technique: 'rest_pause', segments: [
                { id: 'extra', kg: '70', reps: '3', technique: 'rest_pause', restBeforeSeconds: 25 },
            ] },
            { id: 'b', kg: '80', reps: '6' },
        ] }] };
        expect(routineFromWorkout(workout, 'r-plan', 'Piano').exercises).toEqual([
            { exId: 'press', setsCount: 2, minReps: 6, maxReps: 8, setPlans: [
                { technique: 'rest_pause', segmentCount: 2, restSeconds: 25 },
                { technique: 'straight' },
            ] },
        ]);
    });
    it('does not convert partial, non-integer or non-positive repetitions into a routine target', () => {
        const workout: WorkoutSession = {
            exercises: [{ exId: 'exercise', sessionNote: '', sets: [
                { id: 's1', reps: '8reps', kg: '20' },
                { id: 's2', reps: '8.5', kg: '20' },
                { id: 's3', reps: '-2', kg: '20' },
                { id: 's4', reps: '0', kg: '20' },
                { id: 's5', reps: '12', kg: '20' },
            ] }],
        };
        const result = routineFromWorkout(workout, 'routine', 'Pulita');
        expect(result.exercises).toEqual([{ exId: 'exercise', setsCount: 5, minReps: 12, maxReps: 12 }]);
    });

});
