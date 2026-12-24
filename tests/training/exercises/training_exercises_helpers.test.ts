import { describe, expect, it } from 'vitest';
import {
    getExpandedMuscleIds,
    toggleSmartMuscleSelection
} from '../../../src/hooks/trainingExercises/muscleSelection';
import { normalizeStem } from '../../../src/lib/calc/searchNormalization';
import { searchMuscles } from '../../../src/lib/calc/workoutMuscleSearch';

describe('Training exercise muscle helpers', () => {
    it('preserves Italian muscle stem normalization used by search', () => {
        expect(normalizeStem('deltoidi laterali e pettorali')).toBe('deltoid lateral e petto');
        expect(normalizeStem('bicipiti tricipiti quadricipiti')).toBe('bicipit tricipit quadricipit');
        expect(normalizeStem('DELTOIDI e PETTORALI')).toBe('deltoid e petto');
    });

    it('keeps exact/base matches first and caps fuzzy results at ten', () => {
        const results = searchMuscles('bicipiti');
        expect(results.length).toBeGreaterThan(0);
        expect(results.length).toBeLessThanOrEqual(10);
        expect(results[0].id).toBe('biceps');
    });

    it('uses fuzzy search for a misspelling that has no literal or stem match', () => {
        const results = searchMuscles('biciptii');
        expect(results.map(muscle => muscle.id)).toContain('biceps');
        expect(results.map(muscle => muscle.id).filter(id => id === 'biceps')).toHaveLength(1);
        expect(results.length).toBeLessThanOrEqual(10);
    });

    it('expands a bilateral base muscle to its left and right ids', () => {
        expect(Array.from(getExpandedMuscleIds([{ id: 'biceps' }])).sort()).toEqual([
            'biceps_left',
            'biceps_right'
        ]);
    });

    it('collapses matching left and right selections back to the base muscle', () => {
        const selected = toggleSmartMuscleSelection(
            [{ id: 'biceps_left' }],
            { id: 'biceps_right' }
        );
        expect(selected.map((muscle) => muscle.id)).toEqual(['biceps']);
    });

    it('toggling an already-selected bilateral base muscle clears it', () => {
        const selected = toggleSmartMuscleSelection(
            [{ id: 'biceps' }],
            { id: 'biceps' }
        );
        expect(selected).toEqual([]);
    });
});
