import { describe, expect, it } from 'vitest';
import { createFoodSearcher } from './foodSearch';
import type { Food } from '../../types';

describe('typed food search', () => {
    const foods: Food[] = [
        { id: 'a', name: 'Petto di pollo', kcal: 100, carbs: 0, pro: 22, fat: 2 },
        { id: 'b', name: 'Olio di oliva', kcal: 900, carbs: 0, pro: 0, fat: 100 },
    ];
    it('preserves original nutrient fields and the item type', () => {
        const matches: Food[] = createFoodSearcher(foods)('pollo');
        expect(matches).toHaveLength(1);
        expect(matches[0].pro).toBe(22);
    });
    it('reuses normalized data while preserving fuzzy ranking and independent catalog indexes', () => {
        const catalog = [
            { ...foods[0], brand: 'Marca', category: 'carne' },
            { ...foods[1], brand: 'Extra', category: 'olio' },
            { id: 'c', name: 'Pollo arrosto', kcal: 180, carbs: 0, pro: 28, fat: 7, category: 'carne' }
        ];
        const search = createFoodSearcher(catalog);
        expect(search('POLLO').map(item => item.id)).toEqual(['c', 'a']);
        expect(search('polo').map(item => item.id)).toContain('a');
        expect(createFoodSearcher(catalog, 'carne')('pollo').map(item => item.id)).toEqual(['c', 'a']);
        expect(search('pollo').map(item => item.id)).toEqual(['c', 'a']);
        const anotherOwner = createFoodSearcher([{ ...catalog[1], id: 'private' }]);
        expect(anotherOwner('pollo')).toEqual([]);
        expect(search('pollo')).toHaveLength(2);
    });

    it('treats invalid result limits consistently across empty, direct and fuzzy searches', () => {
        const catalog = [
            { id: 'a', name: 'Petto di pollo' },
            { id: 'b', name: 'Pollo arrosto' },
            { id: 'c', name: 'Pollo al forno' },
        ];
        const search = createFoodSearcher(catalog);
        for (const limit of [-1, -3, 0, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(search('', limit).map(item => item.id)).toEqual(search('').map(item => item.id));
            expect(search(' ', limit).map(item => item.id)).toEqual(search('').map(item => item.id));
            expect(search('p', limit).map(item => item.id)).toEqual(search('p').map(item => item.id));
            expect(search('pollo', limit).map(item => item.id)).toEqual(search('pollo').map(item => item.id));
            expect(search('polo', limit).map(item => item.id)).toEqual(search('polo').map(item => item.id));
        }
        expect(search('', 1).map(item => item.id)).toEqual(['a']);
        expect(search('pollo', 1).map(item => item.id)).toEqual(search('pollo').slice(0, 1).map(item => item.id));
    });

    it('preserves the category filter, case folding and empty-query contract', () => {
        const withCategory = foods.map((f, i) => ({ ...f, category: i ? 'olio' : 'carne' }));
        expect(createFoodSearcher(withCategory, 'carne')('').map(x => x.id)).toEqual(['a']);
        expect(createFoodSearcher(withCategory)('POLLO').map(x => x.id)).toEqual(['a']);
        expect(createFoodSearcher(withCategory)('pesce')).toEqual([]);
    });
    it('ranks Italian typo queries against the expected food identities', () => {
        const catalog: Food[] = [
            { id: 'f1', name: 'Petto di pollo', brand: 'Aia', category: 'Carne', kcal: 100, carbs: 0, pro: 22, fat: 2 },
            { id: 'f2', name: 'Fiocchi di avena', brand: 'Quaker', category: 'Cereali', kcal: 380, carbs: 65, pro: 13, fat: 7 },
            { id: 'f3', name: 'Olio extravergine di oliva', brand: 'Monini', category: 'Grassi', kcal: 900, carbs: 0, pro: 0, fat: 100 },
        ];
        const search = createFoodSearcher(catalog);
        expect(search('pollo').map(food => food.id)).toEqual(['f1']);
        expect(search('peto polo')[0]?.id).toBe('f1');
        expect(search('avenna')[0]?.id).toBe('f2');
    });

});
