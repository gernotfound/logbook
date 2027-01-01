import { StrictMode, useState } from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NutritionView from '../../src/components/Nutrition/NutritionView';
import * as nutritionMeals from '../../src/hooks/useNutritionMeals';
import { formatItalianDate } from '../../src/lib/utils/date';
import { useAppStore } from '../../src/store/useAppStore';
import type { NutritionSubTab } from '../../src/types';
import { emptyUserData, renderWithReadyGuest } from '../setup';

const customFood = {
    id: 'archive-edit-food',
    name: 'Pollo test',
    brand: 'Produttore',
    unit: 'g' as const,
    baseQty: 100,
    kcal: 200,
    carbs: 10,
    pro: 40,
    fat: 1,
    isCustom: true,
};

const historyDay = {
    date: '2026-10-18',
    kcal: 1800,
    carbs: 200,
    pro: 140,
    fat: 50,
    meals: [{
        id: 'history-meal',
        name: 'Avena',
        quantity: 80,
        baseQty: 100,
        unit: 'g',
        kcal: 300,
        pro: 10,
        carbs: 50,
        fat: 5,
        meal: 'Colazione',
    }],
};

function NutritionHarness({ initialTab }: { initialTab: NutritionSubTab }) {
    const [subTab, setSubTab] = useState<NutritionSubTab>(initialTab);
    return <StrictMode>
        <output data-testid="nutrition-tab">{subTab}</output>
        <NutritionView subTab={subTab} setSubTab={setSubTab} />
    </StrictMode>;
}

describe('guest NutritionView meals hook lifecycle', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it.each(['planning', 'archive', 'history', 'supplements'] as const)(
        'does not start the meals editor while %s is the active subsection',
        async tab => {
            const mealsHook = vi.spyOn(nutritionMeals, 'useNutritionMeals');
            renderWithReadyGuest(<NutritionHarness initialTab={tab} />, {
                userData: { ...emptyUserData, nutrition: {}, customFoods: [customFood] },
            });
            if (tab === 'planning') await screen.findByRole('heading', { name: /Pianificazione macro/i });
            if (tab === 'archive') await screen.findByRole('heading', { name: /Alimenti/i });
            if (tab === 'history') await screen.findByRole('heading', { name: /Storico pasti/i });
            if (tab === 'supplements') await screen.findByRole('button', { name: /Nuovo integratore/i });
            expect(mealsHook).not.toHaveBeenCalled();
        },
    );

    it('starts the meals editor on Pasti and stops it after leaving that subsection', async () => {
        const mealsHook = vi.spyOn(nutritionMeals, 'useNutritionMeals');
        renderWithReadyGuest(<NutritionHarness initialTab="meals" />, {
            userData: { ...emptyUserData, nutrition: {}, customFoods: [customFood] },
        });
        expect(mealsHook).toHaveBeenCalled();
        const callsOnMeals = mealsHook.mock.calls.length;

        fireEvent.click(screen.getByRole('tab', { name: 'Alimenti' }));
        await screen.findByRole('heading', { name: /Alimenti/i });
        expect(screen.queryByRole('tabpanel', { name: 'Pasti' })).toBeNull();
        expect(mealsHook.mock.calls.length).toBe(callsOnMeals);
    });

    it('opens archive food editing in Pasti and returns to Alimenti after cancel', async () => {
        renderWithReadyGuest(<NutritionHarness initialTab="archive" />, {
            userData: { ...emptyUserData, nutrition: {}, customFoods: [customFood] },
        });
        fireEvent.click(await screen.findByRole('button', { name: 'Opzioni' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Modifica' }));
        expect(screen.getByTestId('nutrition-tab').textContent).toBe('meals');
        await screen.findByRole('heading', { name: 'Modifica alimento' });
        expect((screen.getByLabelText('Nome alimento *') as HTMLInputElement).value).toBe('Pollo test');

        fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
        await waitFor(() => expect(screen.getByTestId('nutrition-tab').textContent).toBe('archive'));
        await screen.findByRole('heading', { name: /Alimenti/i });
        expect(screen.queryByRole('heading', { name: 'Modifica alimento' })).toBeNull();
    });

    it('returns to Alimenti after saving an archive food edit', async () => {
        const originalDispatch = useAppStore.getState().dispatchDomainOperation;
        const dispatch = vi.fn().mockResolvedValue({ ok: true, status: 'synced' });
        useAppStore.setState({ dispatchDomainOperation: dispatch });
        try {
            renderWithReadyGuest(<NutritionHarness initialTab="archive" />, {
                userData: { ...emptyUserData, nutrition: {}, customFoods: [customFood] },
            });
            fireEvent.click(await screen.findByRole('button', { name: 'Opzioni' }));
            fireEvent.click(screen.getByRole('menuitem', { name: 'Modifica' }));
            await screen.findByRole('heading', { name: 'Modifica alimento' });
            fireEvent.change(screen.getByLabelText('Nome alimento *'), { target: { value: 'Pollo salvato' } });
            fireEvent.click(screen.getByRole('button', { name: 'Salva modifiche' }));
            await waitFor(() => expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
                type: 'food.edit',
                food: expect.objectContaining({ id: customFood.id, name: 'Pollo salvato' }),
            })));
            await waitFor(() => expect(screen.getByTestId('nutrition-tab').textContent).toBe('archive'));
            await screen.findByRole('heading', { name: /Alimenti/i });
        } finally {
            useAppStore.setState({ dispatchDomainOperation: originalDispatch });
        }
    });

    it('opens the chosen history day in Pasti', async () => {
        renderWithReadyGuest(<NutritionHarness initialTab="history" />, {
            userData: {
                ...emptyUserData,
                nutrition: { [historyDay.date]: historyDay },
                customFoods: [],
            },
        });
        fireEvent.click(await screen.findByRole('button', {
            name: `Apri il diario del ${formatItalianDate(historyDay.date)}`,
        }));
        expect(screen.getByTestId('nutrition-tab').textContent).toBe('meals');
        screen.getByRole('tabpanel', { name: 'Pasti' });
        expect(screen.getByRole('button', {
            name: `${formatItalianDate(historyDay.date)}. Torna a oggi`,
        })).toBeDefined();
        screen.getByText('Avena');
    });
});
