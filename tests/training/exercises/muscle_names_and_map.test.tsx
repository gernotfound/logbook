import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import MuscleModel from '../../../src/components/Training/MuscleModel';
import { ExerciseSearchOption } from '../../../src/components/Training/ExerciseSearchOption';
import { muscleList, muscleName } from '../../../src/components/Training/exercises/exerciseArchivePresentation';
import type { ExerciseLibraryItem } from '../../../src/types';
import { MUSCLES } from '../../../src/lib/constants/muscles';
import { getMuscleName } from '../../../src/lib/calc/muscleNames';

afterEach(cleanup);

describe('training muscle presentation boundary', () => {
    it('retains the muscle labels, selected IDs, and text-selection action on the real map', () => {
        const onToggleMuscle = vi.fn();
        const { container } = render(<MuscleModel
            selectedMuscles={['chest']}
            secondaryMuscles={['quads_right']}
            interactive
            onToggleMuscle={onToggleMuscle}
        />);
        const legend = container.querySelector('.muscle-legend');
        expect(legend?.textContent).toContain('Primari: Petto.');
        expect(legend?.textContent).toContain('Secondari: Quadricipite destro.');
        const button = Array.from(container.querySelectorAll<HTMLButtonElement>('.muscle-text-options button'))
            .find(item => item.textContent?.startsWith('Petto'));
        expect(button).toBeDefined();
        expect(button?.getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(button!);
        expect(onToggleMuscle).toHaveBeenCalledExactlyOnceWith('chest');
    });

    it('keeps canonical categories and option event identities', () => {
        const onSelect = vi.fn();
        const onHover = vi.fn();
        const exercise: ExerciseLibraryItem = {
            id: 'ex-chest', name: 'Panca', setsCount: 3, sets: [],
            muscles: ['chest'], trackingType: 'weight_reps',
        };
        render(<ExerciseSearchOption exercise={exercise} index={2} listboxId="exercise-list"
            resultCount={5} highlighted onSelect={onSelect} onHover={onHover} />);
        const option = screen.getByRole('option');
        expect(option.id).toBe('exercise-list-option-2');
        expect(option.getAttribute('aria-posinset')).toBe('3');
        expect(option.getAttribute('aria-setsize')).toBe('5');
        expect(option.getAttribute('aria-selected')).toBe('true');
        expect(option.textContent).toContain('Petto');
        fireEvent.mouseEnter(option);
        fireEvent.click(option);
        expect(onHover).toHaveBeenCalledTimes(1);
        expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it('requires unique muscle IDs for the canonical lookup map', () => {
        expect(MUSCLES.length).toBeGreaterThan(0);
        expect(new Set(MUSCLES.map(muscle => muscle.id)).size).toBe(MUSCLES.length);
    });

    it('names known muscles, keeps unknown IDs and never shows a wrong type', () => {
        expect(getMuscleName('chest')).toBe('Petto');
        expect(getMuscleName('quads_right')).toBe('Quadricipite destro');
        expect(getMuscleName('unknown_muscle')).toBe('unknown_muscle');
        expect(getMuscleName(null as unknown as string)).toBe('');
        expect(getMuscleName(4 as unknown as string)).toBe('');
    });

    it('preserves unknown muscle IDs instead of losing information in archive labels', () => {
        expect(muscleName('chest')).toBe('Petto');
        expect(muscleName('unrecognized_muscle')).toBe('unrecognized_muscle');
        expect(muscleList(['chest', 'quads_right', 'unrecognized_muscle']))
            .toBe('Petto, Quadricipite destro, unrecognized_muscle');
        expect(muscleList([])).toBe('Nessuno');
    });
});
