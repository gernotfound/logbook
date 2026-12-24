import { describe, expect, it } from 'vitest';
import { mergeActivePains } from '../../../src/lib/calc/workoutSession';

// Training never implies that a pain is over: only the person removes it.
describe('active pains after a session', () => {
    it.each<[string, unknown, unknown, string[]]>([
        ['a pain not reported again stays', ['petto', 'gambe'], [], ['petto', 'gambe']],
        ['a pain reported again is not doubled', ['petto', 'gambe'], ['petto'], ['petto', 'gambe']],
        ['new pains follow the old ones, once', ['petto'], ['tricipiti', 'tricipiti', 'spalle'], ['petto', 'tricipiti', 'spalle']],
        ['one side does not become both', ['petto_sx'], ['petto_dx'], ['petto_sx', 'petto_dx']],
        ['spaces and blanks are ignored', ['petto', ''], [' petto ', '  '], ['petto']],
        ['damaged entries do not hide valid ones', ['petto', null, 3], null, ['petto']],
        ['missing lists count as empty', undefined, undefined, []],
    ])('%s', (_case, active, reported, expected) => {
        const before = structuredClone([active, reported]);
        expect(mergeActivePains(active as string[], reported as string[])).toEqual(expected);
        expect([active, reported]).toEqual(before);
    });
});
