import { describe, expect, it } from 'vitest';
import {
    calculateEffectiveSetWeight, calculateSetVolume, calculateWorkoutVolume, getLatestUserWeight, parsePositiveWeight,
} from './workoutVolume';
import { ExerciseSchema } from '../schema';

const bodyweight = { isBodyweight: true };
const barbell = { isBodyweight: false, equipmentWeight: 20 };
const belt = { isBodyweight: true, equipmentWeight: 5 };
const dropset = (kg: string, reps: string) => ({ technique: 'dropset' as const, id: `${kg}x${reps}`, kg, reps });

describe('weight actually lifted', () => {
    it.each<[string, Parameters<typeof calculateEffectiveSetWeight>, number]>([
        ['a plain exercise counts only the plates', ['100', null, 80], 100],
        ['bodyweight adds the person', ['0', bodyweight, 75], 75],
        ['ballast adds to bodyweight', ['15,75', bodyweight, 80], 95.75],
        ['an assisted machine subtracts', ['-20', bodyweight, 80], 60],
        ['no weight entered counts as zero', ['', bodyweight, 75], 75],
        ['missing weight counts as zero', [null, bodyweight, 75], 75],
        ['the bar adds to the plates', ['60', barbell, 80], 80],
        ['an empty bar still weighs', ['', barbell, 80], 20],
        ['body and equipment both add', ['15', belt, 80], 100],
        ['spaces and decimals are read', ['  12.5 ', belt, 75], 92.5],
        ['an unknown bodyweight adds nothing', ['10', bodyweight, 0], 10],
        ['an impossible bodyweight adds nothing', [10, bodyweight, Infinity], 10],
        ['a negative bodyweight adds nothing', [10, bodyweight, -5], 10],
        ['impossible equipment adds nothing', [10, { equipmentWeight: Infinity }], 10],
        ['negative equipment adds nothing', [10, { equipmentWeight: -5 }], 10],
        ['a person weighs 80 kg unless told otherwise', [0, bodyweight], 80],
        ['a load beyond numbers counts as zero', [Number.MAX_VALUE, bodyweight, Number.MAX_VALUE], 0],
        ...[['+5', 5], ['.5', 0.5], ['5,', 5], ['1e2', 100], ['1.5E+1', 15], ['12.75', 12.75], ['100e-1', 10],
            ['40kg', 0], ['kg40', 0], ['8oops', 0], ['1,2,3', 0], ['.', 0], ['Infinity', 0], ['1e309', 0], [Infinity, 0]]
            .map(([typed, kg]) => [`"${typed}" is read as ${kg}`, [typed], kg] as [string, [string], number]),
    ])('%s', (_case, args, expected) => {
        expect(calculateEffectiveSetWeight(...args)).toBe(expected);
    });
});

describe('set volume', () => {
    it.each<[string, Parameters<typeof calculateSetVolume>, number]>([
        ['weight times repetitions', [{ kg: '100', reps: '5' }, null, 80], 500],
        ['no repetitions, no volume', [{ kg: '50', reps: '0' }, belt, 80], 0],
        ['numbers and text give the same result', [{ kg: 100, reps: 5 }, null, 80], 500],
        ['every drop adds its own volume', [{ kg: '100', reps: '8', segments: [dropset('80', '8'), dropset('60', '10')] }, null, 80], 800 + 640 + 600],
        ['drops include the person', [{ kg: '20', reps: '6', segments: [dropset('10', '6'), dropset('0', '6')] }, bodyweight, 75], 570 + 510 + 450],
        ['drops include the equipment', [{ kg: '100', reps: '5', segments: [dropset('60', '8')] }, barbell, 80], 600 + 640],
        ['a negative count is kept as typed', [{ kg: '50', reps: '-2' }], -100],
        ...['8reps', 'x8', '8.5', '', null, '99999999999999999999'].map(reps =>
            [`"${reps}" repetitions count as zero`, [{ kg: '50', reps: reps as string }], 0] as [string, [{ kg: string; reps: string }], number]),
        ['unreadable drops count as zero', [{ kg: '100', reps: '10', segments: [dropset('50,5', '8'), dropset('x', 'x'), dropset('', '')] }, null, 80], 1404],
    ])('%s', (_case, args, expected) => {
        expect(calculateSetVolume(...args)).toBe(expected);
    });
});

describe('workout volume', () => {
    const library = [{ id: 'body', ...bodyweight }, { id: 'bar', ...barbell }, { id: 'plain' }];

    it('uses each exercise rule from the library', () => {
        expect(calculateWorkoutVolume({ exercises: [
            { exId: 'body', sets: [{ kg: '10', reps: '10' }, { kg: '0', reps: '10' }] },
            { exId: 'bar', sets: [{ kg: '60', reps: '10' }] },
            { exId: 'plain', sets: [{ kg: '30', reps: '10' }] },
        ] }, library, 70)).toBe(1500 + 800 + 300);
    });

    it('accepts a ready-made index, and the last of two exercises with the same ID', () => {
        const session = { exercises: [{ exId: 'bar', sets: [{ kg: '60', reps: '10' }] }] };
        expect(calculateWorkoutVolume(session, new Map([['bar', barbell]]))).toBe(800);
        expect(calculateWorkoutVolume(session, [null as never, { id: 'bar' }, { id: 'bar', ...barbell }])).toBe(800);
    });

    it.each(['time', 'cardio'] as const)('does not count %s exercises', trackingType => {
        const exercises = ['timed', 'plain'].map(exId => ({ exId, sets: [{ kg: '30', reps: '10' }] }));
        expect(calculateWorkoutVolume({ exercises }, [...library, { id: 'timed', trackingType }])).toBe(300);
    });

    it('skips damaged entries and treats an unknown exercise as plain', () => {
        const damaged = { exercises: [null, { exId: 'bar', sets: {} }, { exId: 'bar', sets: [null] }, { sets: [{ kg: '1', reps: '1' }] }, { exId: 'unknown', sets: [{ kg: '50', reps: 10 }] }] };
        expect(calculateWorkoutVolume(damaged as unknown as Parameters<typeof calculateWorkoutVolume>[0], library, 80)).toBe(501);
        expect(calculateWorkoutVolume({ exercises: [] }, library, 80)).toBe(0);
        // Without a library every exercise is plain. Analytics filters the overflow at its own boundary.
        expect(calculateWorkoutVolume({ exercises: [{ exId: 'body', sets: [{ kg: '1e308', reps: '10' }] }] })).toBe(Infinity);
        expect(calculateWorkoutVolume(null as unknown as Parameters<typeof calculateWorkoutVolume>[0], library, 80)).toBe(0);
    });
});

describe('bodyweight used for the calculation', () => {
    it.each<[string, unknown, unknown, number]>([
        ['the latest day, whatever the order', { '2026-08-10': { weight: 75 }, '2028-02-29': { weight: '78,5' }, '2026-08-01': { weight: 74 } }, { weight: 85 }, 78.5],
        ['the latest valid day', { '2026-08-01': { weight: 70 }, '2026-08-05': { weight: 0 }, '2026-08-10': { weight: -5 }, '2026-08-15': { weight: 'x' }, '2026-08-20': { weight: null } }, { weight: 90 }, 70],
        ['the planned weight without valid days', { '2026-08-01': { weight: 0 } }, { weight: '73,4' }, 73.4],
        ['80 kg without any weight', null, null, 80],
        ['a valid day key only', { '2026-08-01': { weight: 70 }, '2026-9-1': { weight: 99 }, '02/09/2026': { weight: 99 }, '2026-09-03': undefined }, null, 70],
        ['80 kg with an invalid planned weight', {}, { weight: -10 }, 80],
    ])('%s', (_case, nutrition, planning, expected) => {
        type Args = Parameters<typeof getLatestUserWeight>;
        expect(getLatestUserWeight(nutrition as Args[0], planning as Args[1])).toBe(expected);
    });
});

it.each<[unknown, number | null]>([
    [80, 80], ['80', 80], [' 79,5 ', 79.5], ['79.55', 79.55],
    ...[0, -1, NaN, Infinity, '', '0', '-80', '80kg', 'kg80', '0x50', '1e2', '80,', true, null, undefined, [80]].map(input => [input, null] as [unknown, null]),
])('the weight %j is read as %j', (input, expected) => {
    expect(parsePositiveWeight(input)).toBe(expected);
});

it('stores the bodyweight and equipment settings, dropping an unreadable weight', () => {
    const exercise = { id: 'dip', name: 'Dip', setsCount: 3, sets: [] };
    expect(ExerciseSchema.parse({ ...exercise, isBodyweight: true, equipmentWeight: 2.5 })).toMatchObject({ isBodyweight: true, equipmentWeight: 2.5 });
    const repaired = ExerciseSchema.parse({ ...exercise, isBodyweight: 'true', equipmentWeight: 'x' });
    expect(repaired.isBodyweight).toBe(true);
    expect(repaired.equipmentWeight).toBeUndefined();
});
