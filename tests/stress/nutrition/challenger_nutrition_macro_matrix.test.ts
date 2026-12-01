import { describe, it, expect } from 'vitest';
import { FoodSchema } from '../../../src/lib/schema';
import { calculateCustomFoodKcal } from '../../../src/lib/nutrition/calculateCustomFoodKcal';

describe('Nutrition schema and energy combination matrix', () => {
    describe('R2 Stress: Macro Combinations & Schema Boundary Testing', () => {

        it('FoodSchema validates and parses 100 deterministic macro combinations', () => {
            for (let i = 0; i < 100; i++) {
                const carbs = (i * 1.5) % 100;
                const pro = (i * 0.8) % 50;
                const fat = (i * 0.5) % 40;
                // The expected energy is independent of calculateCustomFoodKcal.
                const kcal = Math.round(carbs * 4 + pro * 4 + fat * 9);
                const food = {
                    id: `food_${i}`,
                    name: `Food Item ${i}`,
                    carbs, pro, fat, kcal,
                    isCustom: i % 2 === 0,
                };

                expect(calculateCustomFoodKcal(carbs, pro, fat)).toBe(kcal);
                expect(FoodSchema.parse(food)).toMatchObject(food);
            }
        });
    });
});
