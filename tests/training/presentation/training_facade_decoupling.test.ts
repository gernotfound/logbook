import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Logic } from '../../../src/lib/logic';
import {
    formatItalianDate, formatSleepTime, generateId, getLocalDateString, parseDateInput,
} from '../../../src/lib/utils/date';
import { formatDuration } from '../../../src/lib/utils/duration';
import { generateUniqueName } from '../../../src/lib/utils/string';
import { mergeActivePains } from '../../../src/lib/calc/workoutSession';
import { getMuscleName } from '../../../src/lib/calc/muscleNames';
import {
    calculateCycleSchedule, calculateCycleTimeline, calculateCycleVolume,
} from '../../../src/lib/calc/planning';

const consumers = [
    'src/hooks/workout/useWorkoutStart.ts',
    'src/hooks/workout/useWorkoutFinalization.ts',
    'src/hooks/workout/useWorkoutSetMutations.ts',
    'src/components/Training/PreSessionCheckIn.tsx',
    'src/components/Training/session/GlobalTimer.tsx',
    'src/components/Training/planning/useCycleForm.ts',
    'src/components/Training/planning/TrainingPlanning.tsx',
    'src/components/Training/planning/CycleEditor.tsx',
];

describe('training action boundaries retain owner-module functions', () => {
    it('does not import the cross-domain facade from the eight action or editor modules', () => {
        for (const path of consumers) {
            const source = readFileSync(fileURLToPath(new URL('../../../' + path, import.meta.url)), 'utf8');
            expect(source, path).not.toMatch(/from\\s*['"][^'"]*\\/lib\\/logic(?:\\.[jt]s)?['"]/);
        }
    });

    it('preserves the original callable identities for dates, validation, IDs and projections', () => {
        expect(Logic.getLocalDateString).toBe(getLocalDateString);
        expect(Logic.generateId).toBe(generateId);
        expect(Logic.formatItalianDate).toBe(formatItalianDate);
        expect(Logic.formatSleepTime).toBe(formatSleepTime);
        expect(Logic.parseDateInput).toBe(parseDateInput);
        expect(Logic.formatDuration).toBe(formatDuration);
        expect(Logic.generateUniqueName).toBe(generateUniqueName);
        expect(Logic.getMuscleName).toBe(getMuscleName);
        expect(Logic.mergeActivePains).toBe(mergeActivePains);
        expect(Logic.calculateCycleTimeline).toBe(calculateCycleTimeline);
        expect(Logic.calculateCycleSchedule).toBe(calculateCycleSchedule);
        expect(Logic.calculateCycleVolume).toBe(calculateCycleVolume);
    });

    it('keeps canonical edge-case behavior rather than fabricating fallback values', () => {
        expect(parseDateInput('31/02/2026')).toBeNull();
        expect(formatDuration(3661)).toBe('01:01:01');
        expect(formatSleepTime('25:01')).toBe('');
        expect(getMuscleName('not-in-catalog')).toBe('not-in-catalog');
        expect(mergeActivePains(['chest', 'chest', '', ' quads_right '], ['quads_right', 'back']))
            .toEqual(['chest', 'quads_right', 'back']);
    });
});
