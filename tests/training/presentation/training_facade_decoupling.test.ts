import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Logic, normalizeStem as facadeNormalizeStem } from '../../../src/lib/logic';
import {
    formatItalianDate, formatSleepTime, generateId, getLocalDateString, parseDateInput,
} from '../../../src/lib/utils/date';
import { formatDuration, normalizeDuration } from '../../../src/lib/utils/duration';
import { generateUniqueName } from '../../../src/lib/utils/string';
import { mergeActivePains, validateWorkoutRatings } from '../../../src/lib/calc/workoutSession';
import { getMuscleName } from '../../../src/lib/calc/muscleNames';
import { normalizeStem } from '../../../src/lib/calc/searchNormalization';
import { MUSCLES } from '../../../src/lib/constants/muscles';
import {
    calculateCycleSchedule, calculateCycleTimeline, calculateCycleVolume, getNextScheduledRoutine,
} from '../../../src/lib/calc/planning';

function trainingSources(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) return trainingSources(path);
        if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.(ts|tsx)$/.test(entry.name)) return [];
        return [path];
    });
}

const facadeImport = /\b(?:from\s*|import\s*\(\s*)['"][^'"]*\/lib\/logic(?:\.[jt]s)?['"]/;

describe('training action boundaries retain owner-module functions', () => {
    it('recognizes actual facade import syntax and does not reject owner imports', () => {
        expect("import { Logic } from '../../../lib/logic';").toMatch(facadeImport);
        expect('const old = await import("../../lib/logic.ts")').toMatch(facadeImport);
        expect("import { getMuscleName } from '../../../lib/calc/muscleNames';").not.toMatch(facadeImport);
    });

    it('does not import the cross-domain facade from training production modules', () => {
        const roots = [
            fileURLToPath(new URL('../../../src/components/Training/', import.meta.url)),
            fileURLToPath(new URL('../../../src/hooks/workout/', import.meta.url)),
            fileURLToPath(new URL('../../../src/hooks/trainingExercises/', import.meta.url)),
        ];
        const paths = [
            ...roots.flatMap(trainingSources),
            ...[
                'useLocalToday.ts', 'useTrainingRoutines.ts', 'useTrainingExercises.ts',
                'useWorkoutSession.ts',
            ].map(path => fileURLToPath(new URL('../../../src/hooks/' + path, import.meta.url))),
        ];
        expect(paths.length).toBeGreaterThan(0);
        for (const path of paths) {
            const source = readFileSync(path, 'utf8');
            expect(source, path).not.toMatch(facadeImport);
        }
    });

    it('preserves the original callable identities for dates, IDs, validation and projections', () => {
        expect(Logic.getLocalDateString).toBe(getLocalDateString);
        expect(Logic.generateId).toBe(generateId);
        expect(Logic.formatItalianDate).toBe(formatItalianDate);
        expect(Logic.formatSleepTime).toBe(formatSleepTime);
        expect(Logic.parseDateInput).toBe(parseDateInput);
        expect(Logic.formatDuration).toBe(formatDuration);
        expect(Logic.normalizeDuration).toBe(normalizeDuration);
        expect(Logic.generateUniqueName).toBe(generateUniqueName);
        expect(Logic.getMuscleName).toBe(getMuscleName);
        expect(Logic.MUSCLES).toBe(MUSCLES);
        expect(facadeNormalizeStem).toBe(normalizeStem);
        expect(Logic.mergeActivePains).toBe(mergeActivePains);
        expect(Logic.validateWorkoutRatings).toBe(validateWorkoutRatings);
        expect(Logic.calculateCycleTimeline).toBe(calculateCycleTimeline);
        expect(Logic.calculateCycleSchedule).toBe(calculateCycleSchedule);
        expect(Logic.calculateCycleVolume).toBe(calculateCycleVolume);
        expect(Logic.getNextScheduledRoutine).toBe(getNextScheduledRoutine);
    });

    it('keeps canonical edge-case behavior rather than fabricating fallback values', () => {
        expect(parseDateInput('31/02/2026')).toBeNull();
        expect(formatDuration(3661)).toBe('01:01:01');
        expect(normalizeDuration('75 min')).toBe('01:15:00');
        expect(formatSleepTime('25:01')).toBe('');
        expect(getMuscleName('not-in-catalog')).toBe('not-in-catalog');
        expect(validateWorkoutRatings('6').isValid).toBe(false);
        expect(mergeActivePains(['chest', 'chest', '', ' quads_right '], ['quads_right', 'back']))
            .toEqual(['chest', 'quads_right', 'back']);
    });
});
