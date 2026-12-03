import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Logic } from '../../../src/lib/logic';
import {
    calculateCycleSchedule, calculateCycleTimeline, calculateCycleVolume, getNextScheduledRoutine,
} from '../../../src/lib/calc/planning';

describe('read-only cycle presentation boundaries', () => {
    it('uses the exact canonical planning functions previously exposed by Logic', () => {
        expect(Logic.calculateCycleSchedule).toBe(calculateCycleSchedule);
        expect(Logic.calculateCycleTimeline).toBe(calculateCycleTimeline);
        expect(Logic.calculateCycleVolume).toBe(calculateCycleVolume);
        expect(Logic.getNextScheduledRoutine).toBe(getNextScheduledRoutine);
    });

    it('does not make the cycle cards depend on the cross-domain Logic facade', () => {
        for (const path of [
            'src/components/Training/planning/CycleCard.tsx',
            'src/components/Training/planning/ActiveCycleCard.tsx',
        ]) {
            const source = readFileSync(fileURLToPath(new URL('../../../' + path, import.meta.url)), 'utf8');
            expect(source, path).not.toMatch(/from\s*['"][^'"]*\/lib\/logic(?:\.[jt]s)?['"]/);
        }
    });
});
