import { expect, it } from 'vitest';
import { validateSeed } from '../../../scripts/catalog-seed-validation.mjs';

it('rejects empty documents and invalid identities before static catalog preparation', () => {
    expect(() => validateSeed([], 'exercises')).toThrow('seed vuoto');
    expect(() => validateSeed([{ id: '', name: 'X' }], 'exercises')).toThrow('ID');
    expect(() => validateSeed([{ id: 0, name: 'X' }, { id: '0', name: 'Y' }], 'exercises')).toThrow('duplicato');
    expect(() => validateSeed([{ id: 'x', name: '' }], 'foods')).toThrow('nome');
});

it('rejects nonfinite, missing or negative food macros and oversized documents', () => {
    expect(() => validateSeed([{ id: 'x', name: 'X', kcal: Infinity }], 'foods')).toThrow('macronutrienti');
    expect(() => validateSeed([{ id: 'x', name: 'X', kcal: 1, pro: 2, carbs: 3 }], 'foods')).toThrow('macronutrienti');
    expect(() => validateSeed([{ id: 'x', name: 'X', kcal: -1, pro: 2, carbs: 3, fat: 4 }], 'foods')).toThrow('macronutrienti');
    expect(() => validateSeed([{ id: 'x', name: 'X', notes: 'x'.repeat(800_000) }], 'exercises')).toThrow('troppo grande');
});

it('accepts a bounded, unique synthetic catalog seed without provider access', () => {
    const exercises = [{ id: 'exercise-1', name: 'Squat' }];
    const foods = [{ id: 'food-1', name: 'Riso', kcal: 100, pro: 2, carbs: 20, fat: 1 }];
    expect(validateSeed(exercises, 'exercises')).toBe(exercises);
    expect(validateSeed(foods, 'foods')).toBe(foods);
});
