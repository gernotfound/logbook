import { describe, expect, it } from 'vitest';
import { defaultUserDataFallback, DomainParsers, UserDataSchema } from '../../src/lib/schema';
import { createDefaultNutritionPlanning } from '../../src/lib/nutritionDefaults';

// Files, old archives and server answers can hold anything. What can be read is repaired,
// what has no identity is dropped, and the rest of the diary survives.
const junk = [null, undefined, 'testo', 42, true, NaN, []];
const withoutIdentity = [null, 'testo', 42, true, {}, { id: null, name: 'x' }, { id: '', name: 'x' }, { id: '   ', name: 'x' }];

const set = (fields = {}) => ({ weight: '', reps: '', done: false, ...fields });
const exercise = (id: string, fields = {}) => ({ id, name: '', setsCount: 0, muscles: [], secondaryMuscles: [], sets: [], ...fields });
const cases = {
    library: [
        [{ id: 123, name: 'Panca', setsCount: '5', muscles: ['chest', 1, null], sets: [{ weight: 100, reps: 10, done: 'true' }, { done: 1 }, 'x'], isBodyweight: 1, equipmentWeight: '22.5', trackingType: 'cardio', note: 'mia' },
            exercise('123', { name: 'Panca', setsCount: 5, muscles: ['chest', '1', ''], sets: [set({ weight: '100', reps: '10', done: true }), set({ done: true }), set()], isBodyweight: true, equipmentWeight: 22.5, trackingType: 'cardio', note: 'mia' })],
        [{ id: 'a', name: true, setsCount: 'x', muscles: 'x', sets: 'x', isBodyweight: 'false', equipmentWeight: 'x', trackingType: 'x' }, exercise('a', { isBodyweight: false })],
        [{ id: 'b', isBodyweight: null, equipmentWeight: NaN }, exercise('b')],
    ],
    routines: [
        [{ id: 'r', name: 'Gambe', exercises: [
            { exId: 'a', setsCount: '4', minReps: '8', maxReps: '12', defaultTechnique: 'dropset' },
            { exId: 'b', setsCount: 'x', minReps: 'x', defaultTechnique: 'x' }, { exId: 'a', setsCount: 9 }, { setsCount: 1 }, 'x',
        ] }, { id: 'r', name: 'Gambe', exercises: [{ exId: 'a', setsCount: 4, minReps: 8, maxReps: 12, defaultTechnique: 'dropset' }, { exId: 'b', setsCount: 0 }] }],
        [{ id: 's', name: true, exercises: 'x' }, { id: 's', name: '', exercises: [] }],
    ],
    customFoods: [
        [{ id: 'f', name: 'Pollo', kcal: '165', pro: '31', carbs: '', fat: '3.6', servingWeight: '100', satFat: '1.0', fiber: null, sugars: ' ', isCustom: 1, barcode: '12' },
            { id: 'f', name: 'Pollo', kcal: 165, pro: 31, carbs: 0, fat: 3.6, servingWeight: 100, satFat: 1, fiber: null, sugars: null, isCustom: true, barcode: '12' }],
    ],
    trainingCycles: [
        [{ id: 'c', name: 'Forza', durationWeeks: '8', sessionsPerWeek: '4', progressionMode: 'fixed', isActive: 'true', note: 'mia', routines: [
            { routineId: 'r1', frequencyPerWeek: '2' }, { routineId: 'r2', frequencyPerWeek: 'x' }, { routineId: 'r1', frequencyPerWeek: 3 }, null,
        ] }, { id: 'c', name: 'Forza', durationWeeks: 8, sessionsPerWeek: 4, progressionMode: 'fixed', isActive: true, note: 'mia', routines: [{ routineId: 'r1', frequencyPerWeek: 2 }, { routineId: 'r2', frequencyPerWeek: 1 }] }],
        [{ id: 'd', name: true, durationWeeks: 'x', progressionMode: 'x', routines: 'x' }, { id: 'd', name: '', durationWeeks: 4, routines: [] }],
    ],
    supplements: [
        [{ id: 's', name: 'Vitamina D3', unit: 'UI', target: '2000', portion: '1000' }, { id: 's', name: 'Vitamina D3', unit: 'UI', target: 2000, portion: 1000 }],
        [{ id: 't', name: true, unit: false, target: 'x' }, { id: 't', name: '', unit: '' }],
    ],
} as const;

const read = <K extends keyof typeof defaultUserDataFallback>(key: K, value: unknown) => UserDataSchema.parse({ [key]: value })[key as keyof ReturnType<typeof UserDataSchema.parse>];

describe('damaged data', () => {
    it.each(junk.map(value => [value]))('opens an empty diary instead of %j', value => {
        const planning = { nutritionPlanning: createDefaultNutritionPlanning(), nutritionPlanningOrigin: 'generated-default' };
        const empty = {
            profile: {}, library: [], routines: [], history: [], nutrition: {}, customFoods: [], activeWorkout: null,
            trainingCycles: [], activeCycleId: null, supplements: [], activePains: [],
            catalogOverrides: { exercises: {}, foods: {}, hiddenExerciseIds: [], hiddenFoodIds: [] },
        };
        expect(defaultUserDataFallback).toEqual({ ...empty, ...planning });
        expect(UserDataSchema.parse(value)).toEqual(defaultUserDataFallback);
        const everyPart = Object.fromEntries(Object.keys(empty).map(key => [key, value]));
        const activeCycleId = typeof value === 'string' ? value : null;
        expect(UserDataSchema.parse(everyPart)).toEqual({ ...empty, activeCycleId, nutritionPlanning: {} });
    });

    it.each(Object.entries(cases))('repairs the %s that have an ID and drops the others', (key, items) => {
        const damaged = [...withoutIdentity, ...items.map(([item]) => item)];
        const repaired = items.map(([, item]) => item);
        expect(read(key as keyof typeof cases, damaged)).toEqual(repaired);
    });

    it('repairs a past workout without losing its sets', () => {
        const history = [...withoutIdentity, {
            id: 9, globalStartTime: '1690000000', moodRating: '4', pumpRating: 'x', fatigueRating: ' ', waterLiters: '2.5', routineName: null, pains: 'x',
            exercises: [{ exId: 1, sessionNote: null, sets: [
                { id: 's', kg: 80, reps: 8, time: '60', distance: 1000, done: 1, technique: 'x', segments: [
                    { id: 'd', kg: 60, reps: 6, technique: 'dropset' }, { id: 'd', kg: 1 }, { id: '$order', kg: '6' }, 'x', null,
                    { id: 'i', kg: 40, time: 10, technique: 'isometry' },
                ] },
                'x', null,
            ] }, 'x', { exId: 'b', sets: 'x' }, { exId: 'c', sets: [{ id: 't', segments: 'x' }] }],
        }, { id: '9', routineName: 'copia' }, { id: 'w', exercises: 'x' }];
        const repaired = [{
            id: '9', globalStartTime: 1690000000, moodRating: 4, pumpRating: null, fatigueRating: null, waterLiters: 2.5, pains: [],
            exercises: [{ exId: '1', sessionNote: '', sets: [
                { id: 's', kg: '80', reps: '8', time: '60', distance: '1000', done: true, segments: [
                    { id: 'd', kg: '60', reps: '6', technique: 'dropset' }, { id: 'i', kg: '40', reps: '', time: '10', technique: 'isometry' },
                ] },
                { id: '', kg: '', reps: '' }, { id: '', kg: '', reps: '' },
            ] }, { exId: '', sessionNote: '', sets: [] }, { exId: 'b', sessionNote: '', sets: [] }, { exId: 'c', sessionNote: '', sets: [{ id: 't', kg: '', reps: '', segments: [] }] }],
        }, { id: 'w', exercises: [], pains: [] }];
        expect(read('history', history)).toEqual(repaired);
        expect(DomainParsers.parseActiveWorkout(history.at(-1))).toEqual(repaired[1]);
        for (const value of withoutIdentity) expect(DomainParsers.parseActiveWorkout(value)).toBeNull();
    });

    it('repairs a nutrition day', () => {
        const date = '2026-08-14';
        const nutrition = { [date]: {
            date, kcal: '2500', carbs: NaN, pro: '180.5', fat: null, weight: '78.5', bf: null, neck: '', waist: 'x', isDayOn: 'true',
            meals: [{ id: 'm', name: 'Pasta', meal: 'pranzo', quantity: '150', kcal: '500', carbs: 'x' }, { name: 'x' }, null, 'x'],
            supplementsIntake: [{ id: 'i', supplementId: 's', amount: '5', time: '12' }, { id: 'x' }, null],
        } };
        const repaired = { [date]: expect.objectContaining({
            date, kcal: 2500, carbs: 0, pro: 180.5, fat: 0, weight: 78.5, isDayOn: true,
            meals: [{ id: 'm', name: 'Pasta', meal: 'pranzo', quantity: 150, kcal: 500, carbs: 0, pro: 0, fat: 0 }],
            supplementsIntake: [{ id: 'i', supplementId: 's', amount: 5, time: 12 }], cardioSessions: [],
        }) };
        expect(read('nutrition', nutrition)).toEqual(repaired);
        const broken = { date, meals: 'x', supplementsIntake: 1, cardioSessions: null };
        const empty = { kcal: 0, carbs: 0, pro: 0, fat: 0, meals: [], supplementsIntake: [], cardioSessions: [] };
        expect(read('nutrition', { [date]: broken, x: 'x' })).toMatchObject({ [date]: { date, ...empty }, x: { date: '', ...empty } });
    });

    it('repairs the nutrition plan and refuses impossible amounts', () => {
        const parse = (value: unknown) => read('nutritionPlanning', value);
        expect(parse({
            weight: '82.5', onDaysCount: '4', avgMacros: { carbsPerKg: '3.5', proPerKg: null, fatPerKg: -1 },
            onBoost: { carbsPercent: '20', proPercent: -101, fatPercent: '-100' }, normocalorica: { kcal: '2600', carbs: -1, pro: 'x' }, note: 'mia',
        })).toEqual({
            weight: 82.5, onDaysCount: 4, avgMacros: { carbsPerKg: 3.5, proPerKg: 0, fatPerKg: 0 },
            onBoost: { carbsPercent: 20, proPercent: 0, fatPercent: -100 }, normocalorica: { kcal: 2600 }, note: 'mia',
        });
        expect(parse({ weight: 0, normocalorica: null })).toEqual({});
        expect([parse(undefined), parse(null), parse('x')]).toEqual([{}, {}, {}]);
    });

    it('repairs the profile', () => {
        const long = 'x'.repeat(129);
        expect(read('profile', { dob: 19900101, height: 180, hip: '', calves: '', waist: { cm: 80 }, neck: long, note: long }))
            .toEqual({ dob: '19900101', height: '180', calves: '', note: long });
        expect(read('profile', { hip: 95 })).toEqual({ hip: '95' });
    });

    it('does not let data change how objects work', () => {
        const parsed = UserDataSchema.parse(JSON.parse('{"__proto__":{"isAdmin":true},"extra":1,"activeCycleId":5}'));
        expect(parsed).not.toHaveProperty('isAdmin');
        expect(parsed).not.toHaveProperty('extra');
        expect(parsed.activeCycleId).toBeNull();
    });
});
