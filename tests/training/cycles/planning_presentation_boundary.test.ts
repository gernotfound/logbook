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


});
