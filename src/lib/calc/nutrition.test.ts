import { describe, expect, it } from 'vitest';
import type { Food, UserData } from '../../types';
import { calculateLoggedMealTotals } from '../nutrition/calculateLoggedMealTotals';
import { createLoggedMealItem } from '../nutrition/createLoggedMealItem';
import { calculateMacrosFromKg, calculateTDEE, calculateTDEEAndMacros, validateCustomFood } from './nutrition';

type Day = Parameters<typeof calculateTDEE>[0][number];
const date = (day: number, month = '08') => `2026-${month}-${String(day).padStart(2, '0')}`;
/** One reading per day from the first of the month. */
const days = (count: number, reading: (index: number) => Partial<Day> = () => ({}), month?: string): Day[] =>
    Array.from({ length: count }, (_, index) => ({ date: date(index + 1, month), weight: 80, kcal: 2500, ...reading(index) }));
const collecting = (found: number) => ({ error: true, message: `Raccolta dati in corso... (${found}/7 giorni richiesti)` });

describe('estimated daily expenditure', () => {
    it('is the energy eaten, corrected by the weight gained or lost', () => {
        expect(calculateTDEE(days(14))).toEqual({
            error: false, tdee: 2500, avgKcal: 2500, weightDiff: '0.00', daysTracked: 14, timeSpanDays: 13, dailyDeficit: 0,
        });
        // 1 kg more in 13 days is 592 kcal a day that were not spent; 3 kg less in 6 days is 3850 more.
        expect(calculateTDEE(days(14, index => ({ weight: 80 + index / 13, kcal: 3000 })))).toMatchObject({ tdee: 2408, weightDiff: '1.00', dailyDeficit: 592 });
        expect(calculateTDEE(days(7, index => ({ weight: 93 - index / 2, kcal: 2000 })))).toMatchObject({ tdee: 5850, weightDiff: '-3.00', dailyDeficit: -3850 });
    });

    it('does not depend on the order of the days', () => {
        const readings = days(14, index => ({ weight: 80 + (index % 3) / 10 + index / 20, kcal: 2400 + index * 30 }));
        const expected = calculateTDEE(readings);
        expect(expected.error).toBe(false);
        expect(calculateTDEE([...readings].reverse())).toEqual(expected);
        expect(calculateTDEE([...readings.filter((_, index) => index % 2), ...readings.filter((_, index) => index % 2 === 0)])).toEqual(expected);
    });

    it('uses only the last 14 calendar days', () => {
        const outliers = days(6, () => ({ weight: 500, kcal: 9000 }));
        expect(calculateTDEE([...outliers, ...days(20).slice(6)])).toMatchObject({ tdee: 2500, daysTracked: 14, timeSpanDays: 13 });
        expect(calculateTDEE([...days(7, () => ({ kcal: 4000 }), '01'), ...days(7, () => ({ kcal: 2100 }), '04')])).toMatchObject({ tdee: 2100, daysTracked: 7 });
        // Exactly 14 days, then one more: the first reading leaves the window.
        expect(calculateTDEE([1, 3, 5, 7, 9, 11, 14].map(day => days(31)[day - 1]))).toMatchObject({ daysTracked: 7, timeSpanDays: 13 });
        expect(calculateTDEE([1, 3, 5, 7, 9, 11, 15].map(day => days(31)[day - 1]))).toEqual({
            error: true, message: 'Dati insufficienti: 6/7 giornate valide negli ultimi 14 giorni.',
        });
    });

    it('counts 29 February', () => {
        const leap = ['02-25', '02-26', '02-27', '02-28', '02-29', '03-01', '03-02'].map(day => ({ date: '2024-' + day, weight: 80, kcal: 2500 }));
        expect(calculateTDEE(leap)).toMatchObject({ daysTracked: 7, timeSpanDays: 6, tdee: 2500 });
    });

    it.each([0, 1, 6])('asks for more days with %i', count => {
        expect(calculateTDEE(days(count))).toEqual(collecting(count));
    });

    it('counts a repeated day once, and refuses to choose between two readings', () => {
        expect(calculateTDEE(Array.from({ length: 7 }, () => days(1)[0]))).toEqual(collecting(1));
        const repeated = { ...days(1)[0], weight: 100, kcal: 9000 };
        expect(calculateTDEE([...days(6), repeated])).toEqual(collecting(6));
        expect(calculateTDEE([...days(7), repeated])).toEqual({
            error: true, message: 'Campione non valido: registrazioni duplicate per la stessa giornata.',
        });
        const longAgo = { ...repeated, date: '2026-01-01' };
        expect(calculateTDEE([...days(7), longAgo, longAgo])).toMatchObject({ error: false, tdee: 2500 });
    });

    it('reads commas and spaces', () => {
        expect(calculateTDEE(days(7, index => ({ weight: index ? ' 80,5 ' : '80', kcal: ' 2500,5 ' }))))
            .toMatchObject({ error: false, avgKcal: 2501, weightDiff: '0.50' });
    });

    it.each<[string, unknown]>([
        ['no reading', null], ['no date', { date: '' }], ['a date that is not text', { date: 20260807 }],
        ...['INVALID', '7/8/2026', '2026-8-7', ' 2026-08-07 ', '2026-08-07T12:00:00', '2026-02-31'].map(day => [`the date "${day}"`, { date: day }] as [string, unknown]),
        ...[0, -75, 'NaN', '80kg', '0x50', undefined].map(weight => [`the weight ${weight}`, { weight }] as [string, unknown]),
        ...[0, -2000, '2500 kcal', '1e309', null].map(kcal => [`the calories ${kcal}`, { kcal }] as [string, unknown]),
    ])('leaves out a day with %s', (_case, damage) => {
        const input = [...days(6), damage && { ...days(7)[6], ...damage as object }] as Day[];
        const before = structuredClone(input);
        expect(calculateTDEE(input)).toEqual(collecting(6));
        expect(input).toEqual(before);
    });

    it('is not invented from impossible values', () => {
        const unlikely = days(7, index => ({ weight: 80 + index / 3, kcal: 2000 }));
        expect(calculateTDEE(unlikely)).toEqual({ error: true, message: 'Stima non attendibile: verifica peso e calorie registrate.' });
        expect(calculateTDEE(days(7, () => ({ kcal: Number.MAX_VALUE })))).toEqual({ error: true, message: 'Dati non validi' });
        for (const input of [null, undefined, 'testo']) {
            expect(calculateTDEE(input as unknown as Day[])).toEqual({ error: true, message: 'Dati non validi' });
        }
    });
});

describe('macros from grams per kilo', () => {
    const nothing = { carbsGrams: 0, proGrams: 0, fatGrams: 0, carbsKcal: 0, proKcal: 0, fatKcal: 0, totalKcal: 0 };

    it('gives grams and calories, whatever the number format', () => {
        const expected = { carbsGrams: 280, proGrams: 160, fatGrams: 80, carbsKcal: 1120, proKcal: 640, fatKcal: 720, totalKcal: 2480 };
        expect(calculateMacrosFromKg(80, 3.5, 2, 1)).toEqual(expected);
        expect(calculateMacrosFromKg('80', '3,5', '2', '1')).toEqual(expected);
        expect(calculateMacrosFromKg('80,5', '3,5', 2, 1)).toMatchObject({ carbsGrams: 281.8, proGrams: 161, fatGrams: 80.5, totalKcal: 2496 });
    });

    it('a missing ratio counts as zero', () => {
        expect(calculateMacrosFromKg(80, null, 2, ' ')).toEqual({ ...nothing, proGrams: 160, proKcal: 640, totalKcal: 640 });
        expect(calculateMacrosFromKg(80)).toEqual(nothing);
    });

    it.each<[unknown, unknown, unknown, unknown]>([
        ...[0, -80, '80kg', '1e309', '', null, Infinity, { weight: 80 }].map(weight => [weight, 3.5, 2, 1] as [unknown, unknown, unknown, unknown]),
        ...['3,5g', '1e309', 'abc', -1].flatMap(bad => [[80, bad, 2, 1], [80, 3.5, bad, 1], [80, 3.5, 2, bad]] as [unknown, unknown, unknown, unknown][]),
        [1e308, 1e308, 1, 1],
    ])('%j kg with %j, %j and %j per kilo gives nothing', (...input) => {
        expect(calculateMacrosFromKg(...input as Parameters<typeof calculateMacrosFromKg>)).toEqual(nothing);
    });
});

describe('summary of expenditure and targets', () => {
    const summary = (state: unknown) => calculateTDEEAndMacros(state as Partial<UserData>);
    const nutrition = Object.fromEntries(days(7, () => ({ kcal: 2200 })).map(day => [day.date, day]));

    it('uses the estimate, then the chosen calories, then 2500', () => {
        const chosen = { weight: 80, normocalorica: { kcal: 2400 } };
        expect(summary({ nutrition: { ...nutrition, '2026-8-9': { weight: 100, kcal: 9000 } }, nutritionPlanning: chosen }).tdee).toBe(2200);
        expect(summary({ nutrition: { [date(1)]: { weight: 80, kcal: 2200 } }, nutritionPlanning: chosen }).tdee).toBe(2400);
        for (const kcal of [0, -1, NaN, '2400', undefined]) expect(summary({ nutritionPlanning: { normocalorica: { kcal } } }).tdee).toBe(2500);
        expect(summary(null)).toEqual({ tdee: 2500, bf: null, carbs: 300, pro: 160, fat: 70, totalKcal: 2500 });
    });

    it('takes targets from the plan, with defaults for what is missing or unreadable', () => {
        expect(summary({ nutritionPlanning: { weight: 80, avgMacros: { carbsPerKg: 4, proPerKg: 1, fatPerKg: 0.8 } } }))
            .toMatchObject({ carbs: 320, pro: 80, fat: 64, totalKcal: 2176 });
        const defaults = { tdee: 2500, bf: null, carbs: 280, pro: 160, fat: 80, totalKcal: 2480 };
        for (const weight of [80, undefined, -70, 0, '0x64', Infinity]) expect(summary({ nutritionPlanning: { weight } })).toEqual(defaults);
    });

    it('includes the body fat of a complete profile', () => {
        const profile = { gender: 'M', height: 180, neck: 38, waist: 85 };
        expect(summary({ profile }).bf).toBe(16.1);
        expect(summary({ profile: { ...profile, waist: undefined } }).bf).toBeNull();
    });
});

describe('custom foods', () => {
    const food = { name: ' Pane ', baseQty: 100, unit: 'g', kcal: '120,4', carbs: '15', pro: '1,55', fat: '.5' };

    it('are stored rounded, with empty optional values', () => {
        const before = structuredClone(food);
        expect(validateCustomFood(food)).toEqual({ isValid: true, errors: {}, cleanData: {
            name: 'Pane', brand: '', category: 'Altro', baseQty: 100, unit: 'g', servingUnit: '', servingWeight: null,
            kcal: 120, carbs: 15, pro: 1.6, fat: 0.5,
            satFat: null, unSatFat: null, sugars: null, fiber: null, salt: null, sodium: null, vitA: null, vitC: null, calcium: null, iron: null,
        } });
        expect(food).toEqual(before);
        expect(validateCustomFood({ ...food, brand: ' Forno ', category: ' Cereali ', satFat: '1,256', fiber: '0' }).cleanData)
            .toMatchObject({ brand: 'Forno', category: 'Cereali', satFat: 1.26, fiber: 0 });
    });

    it('list every missing or unreadable required value', () => {
        expect(validateCustomFood({ name: ' ', kcal: '', carbs: '15abc', pro: '1e309', fat: -0.01, baseQty: 0 })).toEqual({
            isValid: false, cleanData: null, errors: {
                name: 'Nome alimento obbligatorio', kcal: 'Calorie obbligatorio e >= 0', carbs: 'Carboidrati obbligatorio e >= 0',
                pro: 'Proteine obbligatorio e >= 0', fat: 'Grassi obbligatorio e >= 0', baseQty: 'Porzione base deve essere > 0',
            },
        });
        expect(validateCustomFood({ ...food, kcal: 0, carbs: 0, pro: 0, fat: 0 }).isValid).toBe(true);
        for (const baseQty of ['', 'Infinity', -1]) expect(validateCustomFood({ ...food, baseQty }).errors).toHaveProperty('baseQty');
        for (const input of [null, 'pane']) expect(validateCustomFood(input)).toEqual({ isValid: false, errors: { general: 'Dati alimento non validi' }, cleanData: null });
    });

    it.each([
        ['satFat', 'Grassi saturi'], ['unSatFat', 'Grassi insaturi'], ['sugars', 'Zuccheri'], ['fiber', 'Fibre'], ['salt', 'Sale'], ['sodium', 'Sodio'],
        ['vitA', 'Vitamina A'], ['vitC', 'Vitamina C'], ['calcium', 'Calcio'], ['iron', 'Ferro'], ['servingWeight', 'Peso porzione'],
    ])('refuse an unreadable %s instead of dropping it', (field, label) => {
        for (const value of ['1g', '-0.01', '1e309', '1,2,3']) {
            expect(validateCustomFood({ ...food, [field]: value })).toEqual({
                isValid: false, cleanData: null, errors: { [field]: `${label} deve essere un numero finito >= 0` },
            });
        }
    });

    it('need the weight of a piece when counted in pieces', () => {
        for (const unit of ['pezzo', 'pcs']) for (const servingWeight of [undefined, 0]) {
            expect(validateCustomFood({ ...food, unit, servingWeight }).errors).toEqual({ servingWeight: 'Il peso di un pezzo deve essere maggiore di 0 g' });
        }
        const piece = validateCustomFood({ ...food, kcal: 120, unit: 'pezzo', servingWeight: '60,5' }).cleanData;
        const meal = createLoggedMealItem(piece as Food, 'Pranzo', 'meal-1', 0);
        expect(calculateLoggedMealTotals([{ ...meal, quantity: 2 }]).kcal).toBe(145);
    });
});
