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

describe('workout report', () => {
    it('adds bodyweight, equipment and drops to the total and to the average load', () => {
        const drop = (id: string, kg: string, reps: string) => ({ technique: 'dropset' as const, id, kg, reps });
        const current = session('now', '2026-09-02', ['ex-squat', '60', '10'], ['ex-pullup', '20', '5'], ['ex-bench', '20', '10']);
        current.exercises[1].sets[0].segments = [drop('p1', '10', '5'), drop('p2', '0', '5')];
        current.exercises[2].sets[0].segments = [drop('b1', '15', '8'), drop('b2', '10', '8')];
        const { totalVolume, totalVolumeIsComplete, exerciseComparisons } = report(current);
        expect(exerciseComparisons.map(item => [item.exName, item.currentVolume, item.currentReps, item.currentAvgWeight])).toEqual([
            ['Squat con bilanciere', 800, 10, 80], ['Trazioni', 1350, 15, 90], ['Panca piana', 400, 26, 15],
        ]);
        expect([totalVolume, totalVolumeIsComplete]).toEqual([2550, true]);
    });

    it('the first time is a starting point, never a record', () => {
        const first = report(session('now', '2026-09-01', ['ex-bench', '200', '10', 2]));
        expect(first).toMatchObject({ isFirstSession: true, newPRs: [] });
        expect(first).not.toHaveProperty('previousTotalVolume');
        // The same holds for an exercise added to a known routine.
        const added = report(session('now', '2026-09-01', ['ex-bench', '80', '12', 2], ['ex-pullup', '50', '12', 2]), session('past', '2026-08-25', ['ex-bench', '80', '10', 2]));
        expect(added.isFirstSession).toBe(false);
        expect(added.newPRs.map(item => [item.exId, item.volumeDelta])).toEqual([['ex-bench', 160]]);
        expect(added.exerciseComparisons[1]).toMatchObject({ exId: 'ex-pullup', isPR: false, previousVolume: 0 });
    });

    it('a record needs more work at the same declared effort', () => {
        const past = session('past', '2026-08-25', ['ex-bench', '100', '10', 2], ['ex-pullup', '10', '10', 2], ['ex-squat', '30', '10', 2]);
        const result = (...entries: Entry[]) => report(session('now', '2026-09-01', ...entries), past)
            .exerciseComparisons.map(item => [item.volumeDelta, item.weightDelta, item.repsDelta, item.isPR]);
        expect(result(['ex-bench', '100', '11', 2], ['ex-pullup', '15', '10', 2], ['ex-squat', '30', '10', 2]))
            .toEqual([[100, 0, 1, true], [50, 5, 0, true], [0, 0, 0, false]]);
        expect(result(['ex-bench', '90', '8', 2], ['ex-pullup', '10', '8', 2], ['ex-squat', '28', '9', 2]))
            .toEqual([[-280, -10, -2, false], [-180, 0, -2, false], [-68, -2, -1, false]]);
    });

    it('compares with the latest earlier session, not with later ones', () => {
        const past = (id: string, date: string, kg: string) => session(id, date, ['ex-bench', kg, '10', 2]);
        const { exerciseComparisons, previousTotalVolume, volumeDeltaPercent } = report(past('now', '2026-08-25', '99'),
            past('later', '2026-09-05', '150'), past('before', '2026-08-15', '90'), past('first', '2026-08-01', '80'));
        expect(exerciseComparisons[0]).toMatchObject({ previousVolume: 900, currentVolume: 990, volumeDeltaPercent: 10, isPR: true });
        expect([previousTotalVolume, volumeDeltaPercent]).toEqual([900, 10]);
    });

    it('computes overall volume delta only across exercises that have a comparable previous exposure', () => {
        const previous: WorkoutSession = {
            id: 'delta-prev', date: '2026-09-01', exercises: [
                { exId: 'ex-bench', sessionNote: '', sets: [{ id: 'b1', kg: '80', reps: '10', rir: 2 }] },
            ],
        };
        const current: WorkoutSession = {
            id: 'delta-current', date: '2026-09-08', exercises: [
                { exId: 'ex-bench', sessionNote: '', sets: [{ id: 'b2', kg: '80', reps: '10', rir: 2 }] },
                { exId: 'ex-pullup', sessionNote: '', sets: [{ id: 'p1', kg: '0', reps: '10', rir: 2 }] },
            ],
        };
        const report = computeWorkoutReport(current, [previous], libraryMap, userWeight);
        expect(report.totalVolume).toBe(1600);
        expect(report.previousTotalVolume).toBe(800);
        expect(report.volumeDeltaPercent).toBe(0);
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
        expect(report.volumeDeltaPercent).toBeUndefined();
    });

    it('keeps the mean observed load finite even when adding valid loads would overflow', () => {
        const workout: WorkoutSession = {
            id: 'overflow-mean', date: '2026-09-08', exercises: [{
                exId: 'ex-bench', sessionNote: '', sets: [
                    { id: 'a', kg: '1e308', reps: '1' },
                    { id: 'b', kg: '1e308', reps: '1' },
                ],
            }],
        };
        const report = computeWorkoutReport(workout, [], libraryMap);
        expect(report.exerciseComparisons[0].currentAvgWeight).toBe(1e308);
        expect(report.exerciseComparisons[0].weightDelta).toBe(1e308);
        expect(report.totalVolumeIsComplete).toBe(false);
        expect(Number.isFinite(report.exerciseComparisons[0].currentAvgWeight)).toBe(true);
    });

    it('omits unrepresentable percentage changes rather than reporting Infinity', () => {
        const previous: WorkoutSession = {
            id: 'percent-prev', date: '2026-09-01', exercises: [
                { exId: 'ex-bench', sessionNote: '', sets: [{ id: 'a', kg: '1', reps: '1', rir: 2 }] },
            ],
        };
        const workout: WorkoutSession = {
            id: 'percent-now', date: '2026-09-08', exercises: [
                { exId: 'ex-bench', sessionNote: '', sets: [{ id: 'b', kg: '1e308', reps: '1', rir: 2 }] },
            ],
        };
        const report = computeWorkoutReport(workout, [previous], libraryMap);
        expect(report.totalVolumeIsComplete).toBe(true);
        expect(report.previousVolumeIsComplete).toBe(true);
        expect(report.exerciseComparisons[0].volumeDeltaPercent).toBeNull();
        expect(report.volumeDeltaPercent).toBeUndefined();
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
        expect(report.previousTotalVolume).toBe(800);
        expect(report.previousVolumeIsComplete).toBe(true);
        expect(report.volumeDeltaPercent).toBe(12.5);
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
        expect(report.previousTotalVolume).toBe(800);
        expect(report.previousVolumeIsComplete).toBe(true);
        expect(report.volumeDeltaPercent).toBeUndefined();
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
