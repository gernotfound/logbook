import { describe, expect, it } from 'vitest';
import { createFoodSearcher } from './foodSearch';

const foods = [
    { id: 'chicken', name: 'Petto di pollo', brand: 'Generico', category: 'Carne', unit: 'g' },
    { id: 'octopus', name: 'Polpo', category: 'Pesce', unit: 'g' },
    { id: 'roast', name: 'Pollo arrosto', category: 'Carne', unit: 'g' },
    { id: 'rice', name: 'Riso basmati', brand: 'Àncora', category: 'Cereali', unit: 'g', servingUnit: 'porzione' },
    { id: 'chocolate', name: 'Cioccolato al latte', category: 'Dolci', unit: 'g' },
    { id: 'lettuce', name: 'Lattuga', category: 'Verdura', unit: 'g' },
    { id: 'yogurt', name: 'Yogurt di latte', category: 'Latticini', unit: 'g' },
    { id: 'eggs', name: 'Uova', category: 'Uova', servingUnit: 'pezzo' },
];
const search = (query: string, limit?: number) => createFoodSearcher(foods)(query, limit).map(food => food.id);

describe('food search', () => {
    it.each([
        ['names starting with the text first', 'pollo', ['roast', 'chicken', 'octopus']],
        ['names containing the text before similar ones', 'latte', ['chocolate', 'yogurt', 'lettuce']],
        ['any case, accents and spaces', '  ANCORÀ ', ['rice']],
        ['category', 'verdura', ['lettuce']],
        ['serving', 'pezzo', ['eggs']],
        ['a typing mistake', 'basmatti', ['rice']],
        ['words in another order', 'pollo petto', ['chicken', 'roast']],
        ['two typing mistakes', 'peto polo', ['chicken']],
        ['one letter', 'y', ['yogurt']],
        ['nothing similar', 'xyzxyz', []],
    ])('finds %s', (_case, query, expected) => {
        expect(search(query)).toEqual(expected);
    });

    it('shortens the list without losing the best matches', () => {
        for (const query of ['pollo', 'latte', 'o']) {
            for (const limit of [1, 2]) expect(search(query, limit)).toEqual(search(query).slice(0, limit));
        }
        for (const wrong of [0, -1, 1.5, NaN]) expect(search('pollo', wrong)).toHaveLength(3);
    });

    it('shows every food, in order, when there is no text', () => {
        expect(search('')).toEqual(foods.map(food => food.id));
        expect(search('   ', 2)).toEqual(['chicken', 'octopus']);
    });

    it('searches only the chosen category', () => {
        expect(createFoodSearcher(foods, 'Pesce')('pol').map(food => food.id)).toEqual(['octopus']);
        expect(createFoodSearcher(foods, 'all')('')).toHaveLength(foods.length);
    });

    it('accepts missing lists and damaged foods', () => {
        expect(createFoodSearcher(null as never)('riso')).toEqual([]);
        expect(createFoodSearcher([null, { id: 1 }, { id: 2, name: 'Riso' }] as never)('riso')).toEqual([{ id: 2, name: 'Riso' }]);
    });
});
