import { describe, expect, it } from 'vitest';
import { computeWorkoutReport } from './workoutReport';
import type { WorkoutSession } from '../../types';
import type { ProgressionExerciseRef } from './progression';

const libraryMap = new Map<string, ProgressionExerciseRef>([
    { id: 'ex-bench', name: 'Panca piana', isBodyweight: false, equipmentWeight: 0 },
    { id: 'ex-pullup', name: 'Trazioni', isBodyweight: true, equipmentWeight: 0 },
    { id: 'ex-squat', name: 'Squat con bilanciere', isBodyweight: false, equipmentWeight: 20 },
].map(item => [item.id, item]));
const userWeight = 80;
/** Past bodyweight comes from a dated measurement, never from the current weight. */
const measured = { nutrition: { '2026-08-20': { date: '2026-08-20', weight: 80, kcal: 0, carbs: 0, pro: 0, fat: 0 } } };

type Entry = [exId: string, kg: string, reps: string, rir?: number];
const session = (id: string, date: string, ...entries: Entry[]): WorkoutSession => ({
    id, date, routineId: 'upper',
    exercises: entries.map(([exId, kg, reps, rir], index) => ({ exId, sessionNote: '', sets: [{ id: `${id}-${index}`, kg, reps, rir }] })),
});
const report = (current: WorkoutSession, ...history: WorkoutSession[]) => computeWorkoutReport(current, history, libraryMap, userWeight, measured);
/** Tonnage and repetitions of each exercise, now and in the comparable earlier session. */
const work = ({ exerciseComparisons }: ReturnType<typeof report>) => exerciseComparisons.map(({ progression: { current, previousComparable: before }, isPR }) =>
    [current.tonnageKg, before?.tonnageKg, current.totalReps, before?.totalReps, isPR]);

describe('workout report', () => {
    it('adds bodyweight, equipment and drops to the total', () => {
        const drop = (id: string, kg: string, reps: string) => ({ technique: 'dropset' as const, id, kg, reps });
        const current = session('now', '2026-09-02', ['ex-squat', '60', '10'], ['ex-pullup', '20', '5'], ['ex-bench', '20', '10']);
        current.exercises[1].sets[0].segments = [drop('p1', '10', '5'), drop('p2', '0', '5')];
        current.exercises[2].sets[0].segments = [drop('b1', '15', '8'), drop('b2', '10', '8')];
        const { totalVolume, totalVolumeIsComplete, exerciseComparisons } = report(current);
        expect(exerciseComparisons.map(item => [item.exName, item.progression.current.tonnageKg, item.progression.current.totalReps])).toEqual([
            ['Squat con bilanciere', 800, 10], ['Trazioni', 1350, 15], ['Panca piana', 400, 26],
        ]);
        expect([totalVolume, totalVolumeIsComplete]).toEqual([2550, true]);
    });

    it('the first time is a starting point, never a record', () => {
        const first = report(session('now', '2026-09-01', ['ex-bench', '200', '10', 2]));
        expect(first).toMatchObject({ isFirstSession: true, newPRs: [] });
        expect(first.exerciseComparisons[0].progression.previousComparable).toBeUndefined();
        // The same holds for an exercise added to a known routine.
        const added = report(session('now', '2026-09-01', ['ex-bench', '80', '12', 2], ['ex-pullup', '50', '12', 2]), session('past', '2026-08-25', ['ex-bench', '80', '10', 2]));
        expect(added.isFirstSession).toBe(false);
        expect(added.newPRs.map(item => item.exId)).toEqual(['ex-bench']);
        expect(added.exerciseComparisons[1]).toMatchObject({ exId: 'ex-pullup', isPR: false });
        expect(added.exerciseComparisons[1].progression.previousComparable).toBeUndefined();
    });

    it('a record needs more work at the same declared effort', () => {
        const past = session('past', '2026-08-25', ['ex-bench', '100', '10', 2], ['ex-pullup', '10', '10', 2], ['ex-squat', '30', '10', 2]);
        const result = (...entries: Entry[]) => work(report(session('now', '2026-09-01', ...entries), past));
        expect(result(['ex-bench', '100', '11', 2], ['ex-pullup', '15', '10', 2], ['ex-squat', '30', '10', 2]))
            .toEqual([[1100, 1000, 11, 10, true], [950, 900, 10, 10, true], [500, 500, 10, 10, false]]);
        expect(result(['ex-bench', '90', '8', 2], ['ex-pullup', '10', '8', 2], ['ex-squat', '28', '9', 2]))
            .toEqual([[720, 1000, 8, 10, false], [720, 900, 8, 10, false], [432, 500, 9, 10, false]]);
    });

    it('compares with the latest earlier session, not with later ones', () => {
        const past = (id: string, date: string, kg: string) => session(id, date, ['ex-bench', kg, '10', 2]);
        const result = report(past('now', '2026-08-25', '99'),
            past('later', '2026-09-05', '150'), past('before', '2026-08-15', '90'), past('first', '2026-08-01', '80'));
        expect(work(result)).toEqual([[990, 900, 10, 10, true]]);
    });

    it('compares the real previous session, retains four points and separates a changed routine session', () => {
        const first = session('first', '2026-09-01', ['ex-bench', '30', '10']);
        const second = session('second', '2026-09-08', ['ex-bench', '35', '10']);
        const changed = session('changed', '2026-09-15', ['ex-squat', '30', '10']);
        const fourth = session('fourth', '2026-09-22', ['ex-bench', '40', '10']);
        const current = session('current', '2026-09-29', ['ex-bench', '40', '11']);
        const other = { ...session('other', '2026-09-28', ['ex-bench', '200', '10']), routineId: 'other-routine' };
        const future = session('future', '2026-09-30', ['ex-bench', '250', '10']);

        expect(report(current, future, fourth, other, second, current, changed, first).routineVolume).toEqual([
            { id: 'second', date: second.date, volume: 350, previousVolume: 300, comparison: 'comparable',
                changes: { higher: 1, unchanged: 0, lower: 0 } },
            { id: 'changed', date: changed.date, volume: 500, comparison: 'different' },
            { id: 'fourth', date: fourth.date, volume: 400, comparison: 'different' },
            { id: 'current', date: current.date, volume: 440, previousVolume: 400, comparison: 'comparable',
                changes: { higher: 1, unchanged: 0, lower: 0 } },
        ]);
    });

    it('keeps an incomplete preceding workout in the timeline without comparing across it', () => {
        const before = session('before', '2026-09-01', ['ex-bench', '50', '10']);
        const incomplete = session('incomplete', '2026-09-08', ['ex-bench', '', '10']);
        const current = session('current', '2026-09-15', ['ex-bench', '60', '10']);
        expect(report(current, before, incomplete).routineVolume).toMatchObject([
            { id: 'before', volume: 500, comparison: 'first' },
            { id: 'incomplete', volume: null, comparison: 'incomplete' },
            { id: 'current', volume: 600, comparison: 'incomplete' },
        ]);
        expect(report({ ...current, routineId: undefined }, before, incomplete).routineVolume).toBeUndefined();
    });

    it('uses the same edited historical duration as the density progression input', () => {
        const workout: WorkoutSession = {
            id: 'duration-1', date: '2026-09-24', routineId: 'r-duration',
            globalStartTime: 1000, globalEndTime: 2401000,
            globalDurationStr: '00:40:00', manualDurationStr: '00:45:00',
            exercises: [],
        };
        expect(computeWorkoutReport(workout, [], libraryMap, userWeight).durationSeconds).toBe(2700);
    });


    it('does not mark overflowing totals across individually complete exercises as reliable', () => {
        const workout: WorkoutSession = {
            id: 'overflow-aggregate', date: '2026-09-08', exercises: [
                { exId: 'ex-bench', sessionNote: '', sets: [{ id: 'a', kg: '1e308', reps: '1' }] },
                { exId: 'ex-squat', sessionNote: '', sets: [{ id: 'b', kg: '1e308', reps: '1' }] },
            ],
        };
        const report = computeWorkoutReport(workout, [], libraryMap);
        expect(report.exerciseComparisons.every(item => item.progression.current.tonnageComplete)).toBe(true);
        expect(report.totalVolumeIsComplete).toBe(false);
        expect(Number.isFinite(report.totalVolume)).toBe(true);
    });

    it('keeps mixed cardio and timed work from invalidating strength tonnage', () => {
        const mixedLibrary = new Map<string, ProgressionExerciseRef>(libraryMap);
        mixedLibrary.set('ex-cardio', {
            id: 'ex-cardio', name: 'Corsa', trackingType: 'cardio',
            isBodyweight: false, equipmentWeight: 0,
        });
        mixedLibrary.set('ex-plank', {
            id: 'ex-plank', name: 'Plank', trackingType: 'time',
            isBodyweight: false, equipmentWeight: 0,
        });
        const workoutWithMixedSets = (id: string, date: string, kg: string, cardioMinutes: string): WorkoutSession => ({
            id, date, routineId: 'mixed-workout',
            exercises: [
                { exId: 'ex-bench', sessionNote: '', sets: [{ id: id + '-bench', kg, reps: '10', rir: 2 }] },
                { exId: 'ex-cardio', sessionNote: '', sets: [{ id: id + '-cardio', kg: '', reps: '', time: cardioMinutes }] },
                { exId: 'ex-plank', sessionNote: '', sets: [{ id: id + '-plank', kg: '', reps: '', time: '40' }] },
            ],
        });
        const previous = workoutWithMixedSets('prev-mixed', '2026-09-01', '80', '20');
        const current = workoutWithMixedSets('current-mixed', '2026-09-08', '90', '30');
        const report = computeWorkoutReport(current, [previous], mixedLibrary, userWeight);

        expect(report.exerciseComparisons).toHaveLength(3);
        expect(report.exerciseComparisons.find(item => item.exId === 'ex-cardio')?.progression.current.tonnageComplete).toBe(false);
        expect(report.exerciseComparisons.find(item => item.exId === 'ex-plank')?.progression.current.tonnageComplete).toBe(false);
        expect(report.totalVolume).toBe(900);
        expect(report.totalVolumeIsComplete).toBe(true);
    });

    it('still marks an invalid strength load incomplete beside valid cardio work', () => {
        const mixedLibrary = new Map<string, ProgressionExerciseRef>(libraryMap);
        mixedLibrary.set('ex-cardio', {
            id: 'ex-cardio', name: 'Corsa', trackingType: 'cardio',
            isBodyweight: false, equipmentWeight: 0,
        });
        const previous: WorkoutSession = {
            id: 'prev-unsafe-load', date: '2026-09-01', routineId: 'mixed-workout',
            exercises: [
                { exId: 'ex-bench', sessionNote: '', sets: [{ id: 'old-bench', kg: '80', reps: '10', rir: 2 }] },
                { exId: 'ex-cardio', sessionNote: '', sets: [{ id: 'old-run', kg: '', reps: '', time: '20' }] },
            ],
        };
        const current: WorkoutSession = {
            id: 'now-unsafe-load', date: '2026-09-08', routineId: 'mixed-workout',
            exercises: [
                { exId: 'ex-bench', sessionNote: '', sets: [{ id: 'invalid-bench', kg: 'invalid', reps: '10', rir: 2 }] },
                { exId: 'ex-cardio', sessionNote: '', sets: [{ id: 'new-run', kg: '', reps: '', time: '30' }] },
            ],
        };
        const report = computeWorkoutReport(current, [previous], mixedLibrary, userWeight);

        expect(report.totalVolumeIsComplete).toBe(false);
        expect(report.exerciseComparisons.find(item => item.exId === 'ex-bench')?.progression.current.tonnageComplete).toBe(false);
    });

    it('reports zero mechanical tonnage for a cardio-only session without inventing kilograms', () => {
        const cardioLibrary = new Map<string, ProgressionExerciseRef>(libraryMap);
        cardioLibrary.set('ex-cardio', {
            id: 'ex-cardio', name: 'Corsa', trackingType: 'cardio',
            isBodyweight: false, equipmentWeight: 0,
        });
        const workout: WorkoutSession = {
            id: 'cardio-only', date: '2026-09-08', routineId: 'cardio-session',
            exercises: [
                { exId: 'ex-cardio', sessionNote: '', sets: [{ id: 'run', kg: '', reps: '', time: '30' }] },
            ],
        };
        const report = computeWorkoutReport(workout, [], cardioLibrary, userWeight);

        expect(report.totalVolume).toBe(0);
        expect(report.totalVolumeIsComplete).toBe(true);
        expect(report.exerciseComparisons).toHaveLength(1);
        expect(report.exerciseComparisons[0].progression.current.tonnageComplete).toBe(false);
        expect(report.exerciseComparisons[0].progression.current.tonnageKg).toBeUndefined();
        expect(report.newPRs).toEqual([]);
    });


});
