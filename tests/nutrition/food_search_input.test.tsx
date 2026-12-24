import React from 'react';
import { describe, test, expect } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithReadyGuest, emptyUserData } from '../setup';
import { prepareUnlockedTestArchive } from '../secureVaultFixture';
import { FoodSchema } from '../../src/lib/schema';
import type { Food } from '../../src/types';
import NutritionMeals from '../../src/components/Nutrition/NutritionMeals';
import { useNutritionMeals } from '../../src/hooks/useNutritionMeals';

describe('food search and stored foods', () => {

    test('FoodSchema keeps validated nutrient labels without silently recalculating them', () => {
      const oats = FoodSchema.parse({
        name: 'Avena integrale', carbs: 66, pro: 14, fat: 7, kcal: 383, isCustom: true,
      });
      expect(oats).toMatchObject({ kcal: 383, carbs: 66, pro: 14, fat: 7 });
      const peanutButter = FoodSchema.parse({
        name: 'Burro di arachidi', carbs: 20, pro: 25, fat: 50, kcal: 630, isCustom: true,
      });
      expect(peanutButter).toMatchObject({ kcal: 630, fat: 50 });
    });

    test('NutritionMeals preserves search identities and ordering after hostile literal queries', async () => {
      await prepareUnlockedTestArchive();
      const foods: Food[] = [
        { id: 'pollo-z', name: 'Pollo zuppa', kcal: 105, pro: 23, carbs: 0, fat: 1 },
        { id: 0, name: 'Pollo arrosto', kcal: 115, pro: 24, carbs: 0, fat: 2 },
        { id: 'riso-1', name: 'Riso integrale', kcal: 125, pro: 3, carbs: 25, fat: 1 },
      ];

      function SearchHarness() {
        const meals = useNutritionMeals('2026-10-20');
        return (
          <>
            <span data-testid="search-identities">
              {meals.searchResults.map(food => `${typeof food.id}:${food.id}`).join('|')}
            </span>
            <NutritionMeals mealsHook={meals} selectedDate="2026-10-20" />
          </>
        );
      }

      renderWithReadyGuest(<SearchHarness />, { userData: { ...emptyUserData, customFoods: foods } });
      const searchInput = screen.getByPlaceholderText(/Cerca alimento/i) as HTMLInputElement;
      const identities = screen.getByTestId('search-identities');
      const metacharacters = '[.*+?^$()|[\\]\\\\]';

      fireEvent.change(searchInput, { target: { value: metacharacters } });
      expect(searchInput.value).toBe(metacharacters);
      expect(identities.textContent).toBe('');
      expect(screen.getByRole('status').textContent).toContain('Nessun alimento trovato');

      fireEvent.change(searchInput, { target: { value: 'Pollo' } });
      expect(searchInput.value).toBe('Pollo');
      expect(identities.textContent).toBe('number:0|string:pollo-z');
      expect(screen.getByText('Pollo arrosto')).toBeDefined();
      expect(screen.getByText('Pollo zuppa')).toBeDefined();
      expect(screen.queryByRole('status')).toBeNull();

      fireEvent.change(searchInput, { target: { value: 'Riso' } });
      expect(identities.textContent).toBe('string:riso-1');
      expect(screen.getByText('Riso integrale')).toBeDefined();
      expect(screen.queryByText('Pollo arrosto')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Cancella ricerca' }));
      expect(searchInput.value).toBe('');
      expect(identities.textContent).toBe('');
      expect(screen.queryByText('Riso integrale')).toBeNull();
    });
});
