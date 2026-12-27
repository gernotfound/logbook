import { describe, it, expect } from 'vitest';
import { calculateCycleVolume, getDetailedMuscleCategory } from '../../../src/lib/calc/planning';
import { calculateCycleMacroVolume } from '../../../src/components/Training/planning/cycleMacroVolume';
import type { TrainingCycle, WorkoutRoutine, Exercise } from '../../../src/types';
import { createTrainingPlanningFixtures } from './trainingPlanningFixtures';

describe('Training Planning & Volume Calculations', () => {
    const { mockLibrary, mockRoutines } = createTrainingPlanningFixtures();

    it('getDetailedMuscleCategory correctly classifies muscles', () => {
        expect(getDetailedMuscleCategory('chest').label).toBe('Petto');
        expect(getDetailedMuscleCategory('lats').label).toBe('Dorso');
        expect(getDetailedMuscleCategory('traps').label).toBe('Trapezi');
        expect(getDetailedMuscleCategory('delts_side').label).toBe('Spalle');
        expect(getDetailedMuscleCategory('quads').label).toBe('Quadricipiti');
        expect(getDetailedMuscleCategory('biceps').label).toBe('Bicipiti');
        expect(getDetailedMuscleCategory('triceps_lateral').label).toBe('Tricipiti');
        expect(getDetailedMuscleCategory('lats_upper_right').label).toBe('Dorso');
        expect(getDetailedMuscleCategory('lower_back').label).toBe('Addome e Core');
        expect(getDetailedMuscleCategory('hand_flexors_right').label).toBe('Avambracci');
        expect(getDetailedMuscleCategory('unknown_xyz').label).toBe('Altro');
    });

    it('calculateCycleVolume returns 0 for empty or invalid cycle', () => {
        const result = calculateCycleVolume(null, mockRoutines, mockLibrary);
        expect(result.totalWorkoutsPerWeek).toBe(0);
        expect(result.totalSetsPerWeek).toBe(0);
        expect(result.highlightedMuscles).toEqual([]);
    });

    it('counts and highlights a repeated primary muscle ID once', () => {
        const cycle: TrainingCycle = {
            id: 'dup-muscle-cycle',
            name: 'Volume e mappa coerenti',
            durationWeeks: 4,
            sessionsPerWeek: 1,
            routines: [{ routineId: 'dup-muscle-routine', frequencyPerWeek: 1 }],
        };
        const routines: WorkoutRoutine[] = [{
            id: 'dup-muscle-routine',
            name: 'Volume',
            exercises: [{ exId: 'bench', setsCount: 2 }, { exId: 'row', setsCount: 5 }],
        }];
        const canonical: Exercise[] = [
            { id: 'bench', name: 'Panca', setsCount: 2, sets: [], muscles: ['chest'] },
            { id: 'row', name: 'Rematore', setsCount: 5, sets: [], muscles: ['lats'] },
        ];
        const withDuplicate = canonical.map(item => item.id === 'bench'
            ? { ...item, muscles: ['chest', 'chest'] } : item);

        const expected = calculateCycleVolume(cycle, routines, canonical);
        const repeated = calculateCycleVolume(cycle, routines, withDuplicate);
        expect(expected).toEqual({ totalWorkoutsPerWeek: 1, totalSetsPerWeek: 7, highlightedMuscles: ['chest', 'lats'] });
        expect(repeated).toEqual(expected);
        expect(calculateCycleMacroVolume(cycle, routines, withDuplicate).find(item => item.key === 'chest')?.sets).toBe(2);
    });

    it('calculateCycleVolume gracefully handles deleted routines and exercises', () => {
        const cycleWithMissingRefs: TrainingCycle = {
            id: 'cycle_missing',
            name: 'Ciclo Test',
            durationWeeks: 4,
            routines: [
                { routineId: 'non_existent_routine', frequencyPerWeek: 3 },
                { routineId: 'r_push', frequencyPerWeek: 1 }
            ]
        };

        const result = calculateCycleVolume(cycleWithMissingRefs, mockRoutines, mockLibrary);
        // The missing routine still belongs to the planned four-session target,
        // but its lost sets are not reassigned to the remaining routine.
        expect(result.totalWorkoutsPerWeek).toBe(4);
        expect(result.totalSetsPerWeek).toBe(7); // 4 bench + 3 ohp

        // A deleted exercise must not contribute phantom sets to an existing routine.
        const withoutOhp = calculateCycleVolume(
            cycleWithMissingRefs,
            mockRoutines,
            mockLibrary.filter(exercise => exercise.id !== 'ex_ohp'),
        );
        expect(withoutOhp.totalWorkoutsPerWeek).toBe(4);
        expect(withoutOhp.totalSetsPerWeek).toBe(4);
        expect(withoutOhp.highlightedMuscles).toContain('chest');
        expect(withoutOhp.highlightedMuscles.some(muscle => muscle.startsWith('delts'))).toBe(false);
    });

    it('calculateCycleVolume correctly calculates weekly sets for multiple routines with frequencies', () => {
        const cycle: TrainingCycle = {
            id: 'cycle_1',
            name: 'Mesociclo 4x',
            durationWeeks: 6,
            routines: [
                { routineId: 'r_push', frequencyPerWeek: 2 }, // Push 2x/week: bench 4x2=8, ohp 3x2=6
                { routineId: 'r_pull', frequencyPerWeek: 1 }, // Pull 1x/week: lat 4x1=4, curl 3x1=3
                { routineId: 'r_legs', frequencyPerWeek: 1 }  // Legs 1x/week: squat 5x1=5
            ]
        };

        const result = calculateCycleVolume(cycle, mockRoutines, mockLibrary);

        // Total workouts: 2 + 1 + 1 = 4
        expect(result.totalWorkoutsPerWeek).toBe(4);
        // Total sets: (4+3)*2 + (4+3)*1 + 5*1 = 14 + 7 + 5 = 26
        expect(result.totalSetsPerWeek).toBe(26);

        // Breakdown by area (primary muscles only)
        const sets = Object.fromEntries(calculateCycleMacroVolume(cycle, mockRoutines, mockLibrary).map(area => [area.label, area.sets]));
        expect(sets).toEqual({ Petto: 8, Spalle: 6, Dorso: 4, Quadricipiti: 5, 'Gambe (generale)': 5, Braccia: 3 });

        // Highlighted muscles contain primary muscle keys
        expect(result.highlightedMuscles).toContain('chest');
        expect(result.highlightedMuscles).toContain('lats');
        expect(result.highlightedMuscles).toContain('quads');
    });

});
