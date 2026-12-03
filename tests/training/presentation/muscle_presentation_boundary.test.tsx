import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import MuscleModel from '../../../src/components/Training/MuscleModel';
import { ExerciseSearchOption } from '../../../src/components/Training/ExerciseSearchOption';
import { muscleList, muscleName } from '../../../src/components/Training/exercises/exerciseArchivePresentation';
import type { ExerciseLibraryItem } from '../../../src/types';
import { MUSCLES } from '../../../src/lib/constants/muscles';
import { getMuscleName as getPureMuscleName } from '../../../src/lib/calc/muscleNames';
import { getMuscleName as getSearchMuscleName } from '../../../src/lib/calc/workoutMuscleSearch';
import { getMuscleName as getCycleMuscleName } from '../../../src/lib/trainingCycleStrategy';
import { Logic } from '../../../src/lib/logic';
import { searchMuscles } from '../../../src/lib/calc/workoutMuscleSearch';
import { formatItalianDate, getLocalDateString } from '../../../src/lib/utils/date';
import { formatDuration } from '../../../src/lib/utils/duration';

const presentationModules = [
    'src/components/Training/routines/RoutineCard.tsx',
    'src/components/Training/ExerciseSearchOption.tsx',
    'src/components/Training/MuscleModel.tsx',
    'src/components/Training/report/WorkoutReportContent.tsx',
    'src/components/Training/exercises/exerciseArchivePresentation.ts',
    'src/components/Training/session/SessionPainPicker.tsx',
    'src/components/Training/session/SessionExerciseAccordion.tsx',
    'src/components/Training/report/WorkoutReportView.tsx',
];

afterEach(cleanup);

describe('training muscle presentation boundary', () => {
    it('does not import the cross-domain Logic facade into the read-only presentation modules', () => {
        for (const path of presentationModules) {
            const source = readFileSync(fileURLToPath(new URL('../../../' + path, import.meta.url)), 'utf8');
            expect(source, path).not.toMatch(/from\s*['"][^'"]*\/lib\/logic(?:\.[jt]s)?['"]/);
        }
    });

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

    it('uses one canonical lookup across existing exports without loading a search index for labels', () => {
        expect(getSearchMuscleName).toBe(getPureMuscleName);
        expect(getCycleMuscleName).toBe(getPureMuscleName);
        expect(Logic.getMuscleName).toBe(getPureMuscleName);
        expect(Logic.searchMuscles).toBe(searchMuscles);
        expect(Logic.formatItalianDate).toBe(formatItalianDate);
        expect(Logic.getLocalDateString).toBe(getLocalDateString);
        expect(Logic.formatDuration).toBe(formatDuration);
        expect(getPureMuscleName('chest')).toBe('Petto');
        expect(getPureMuscleName('quads_right')).toBe('Quadricipite destro');
        expect(getPureMuscleName('unknown_muscle')).toBe('unknown_muscle');
        expect(getPureMuscleName(null as unknown as string)).toBe('');
        expect(getPureMuscleName(4 as unknown as string)).toBe('');
        const modulePath = 'src/lib/calc/muscleNames.ts';
        const source = readFileSync(fileURLToPath(new URL('../../../' + modulePath, import.meta.url)), 'utf8');
        expect(source).not.toMatch(/fuse|workoutMuscleSearch|\/lib\/logic/i);
    });

    it('preserves unknown muscle IDs instead of losing information in archive labels', () => {
        expect(muscleName('chest')).toBe('Petto');
        expect(muscleName('unrecognized_muscle')).toBe('unrecognized_muscle');
        expect(muscleList(['chest', 'quads_right', 'unrecognized_muscle']))
            .toBe('Petto, Quadricipite destro, unrecognized_muscle');
        expect(muscleList([])).toBe('Nessuno');
    });
});
