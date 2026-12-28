import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'idb-keyval';
import { act, renderHook } from '@testing-library/react';
import { UserDataSchema } from '../../src/lib/schema';
import { calculateLoggedMealTotals } from '../../src/lib/nutrition/calculateLoggedMealTotals';
import { captureSession, invalidateSession } from '../../src/lib/sync/session';
import { initializeLocal, readLocal } from '../../src/lib/sync/localRepository';
import { prepareUnlockedTestArchive } from '../secureVaultFixture';
import { lockAllVaults } from '../../src/lib/sync/secureArchiveSession';
import { useNutritionMeals } from '../../src/hooks/useNutritionMeals';
import { useDialogStore } from '../../src/store/useDialogStore';
import { useAppStore } from '../../src/store/useAppStore';
import type { UserData } from '../../src/types';
import { evaluateGuestJournal } from '../../src/lib/sync/guestJournalStatus';
import { UNEXPECTED_FAILURE } from '../../src/lib/userMessage';

const DATE = '2026-09-14';
const parse = (value: unknown) => UserDataSchema.parse(value) as unknown as UserData;

function fixture(): UserData {
    return parse({
        profile: { name: 'Nutrition hardening' },
        nutrition: {},
        customFoods: [
            { id: 'food-chicken', name: 'Petto di Pollo', brand: 'Fixture', category: 'Carne', baseQty: 100, unit: 'g', kcal: 200, carbs: 40, pro: 10, fat: 2, isCustom: true },
            { id: 'food-rice', name: 'Riso Basmati', brand: 'Fixture', category: 'Cereali', baseQty: 100, unit: 'g', kcal: 350, carbs: 77, pro: 8, fat: 1, isCustom: true },
            { id: 'food-grilled', name: 'Pollo grigliato', brand: 'Fixture', category: 'Carne', baseQty: 100, unit: 'g', kcal: 175, carbs: 0, pro: 25, fat: 7, isCustom: true },
            { id: 'food-steamed', name: 'Pollo al vapore', brand: 'Fixture', category: 'Carne', baseQty: 100, unit: 'g', kcal: 165, carbs: 0, pro: 26, fat: 6, isCustom: true },
        ],
    });
}

function requiredFixtureFood(data: UserData, id: string) {
    const food = data.customFoods?.find(item => item.id === id);
    if (!food) throw new Error(`Missing expected fixture food: ${id}`);
    return food;
}

async function runMutation(action: () => Promise<unknown>) {
    let operation!: Promise<unknown>;
    act(() => {
        operation = action();
    });
    await act(async () => {
        await useAppStore.getState().flushPendingSyncs();
        await operation;
    });
}

beforeEach(async () => {
    useAppStore.getState().resetStore();
    vi.clearAllMocks();
    vi.mocked(evaluateGuestJournal).mockResolvedValue({ ok: true, status: 'synced' });
    useAppStore.setState({
        userData: fixture(),
        dataOwner: 'guest',
        localWorkout: null,
        syncing: false,
        saveError: null,
        syncHealth: 'synced',
        compatibilityStatus: 'ok',
        compatibilityError: null,
    });
    const owner = 'guest';
    await prepareUnlockedTestArchive(owner);
    await initializeLocal(owner, useAppStore.getState().userData!);
});
afterEach(() => lockAllVaults());

describe('M5 nutrition guest flow through useNutritionMeals', () => {
    it('writes current nutrition only to the active guest archive, never to another owner on the device', async () => {
        const other = 'user:nutrition-hardening-user';
        await prepareUnlockedTestArchive(other);
        await initializeLocal(other, fixture());
        const otherBytes = await get(`logbook:v2:${other}`);
        expect(otherBytes).toMatch(/^tlb-sealed:v1:/);
        await prepareUnlockedTestArchive('guest');

        const { result } = renderHook(() => useNutritionMeals(DATE));
        await runMutation(() => result.current.addFood(requiredFixtureFood(fixture(), 'food-rice'), 'Pranzo'));
        expect((await readLocal('guest'))?.data.nutrition?.[DATE]?.meals?.[0]).toMatchObject({
            name: 'Riso Basmati', foodId: 'food-rice', meal: 'Pranzo',
        });
        // Compare authenticated storage bytes: a guest never opens an account archive.
        expect(await get(`logbook:v2:${other}`)).toBe(otherBytes);
    });

    it('keeps meal identities distinct across same-timestamp edits, deletes and durable readback', async () => {
        const owner = captureSession().owner;
        await prepareUnlockedTestArchive(owner);
        await initializeLocal(owner, useAppStore.getState().userData!);
        const a = { id: 'meal-a', meal: 'pranzo', name: 'Avena', quantity: 100, baseQty: 100, kcal: 100, carbs: 10, pro: 5, fat: 4, time: 123 };
        const b = { ...a, id: 'meal-b', name: 'Riso' };
        await runMutation(() => useAppStore.getState().dispatchDomainOperation([
            { type: 'nutrition-meal.upsert', date: DATE, meal: a },
            { type: 'nutrition-meal.upsert', date: DATE, meal: b },
        ]));
        const { result } = renderHook(() => useNutritionMeals(DATE));
        let changed = false;
        await runMutation(async () => {
            changed = await result.current.updateMealItem({ ...b, quantity: 50 });
        });
        expect(changed).toBe(true);
        const edited = useAppStore.getState().userData?.nutrition?.[DATE]?.meals ?? [];
        expect(edited.find(meal => meal.id === 'meal-a')?.quantity).toBe(100);
        expect(edited.find(meal => meal.id === 'meal-b')?.quantity).toBe(50);
        vi.mocked(useDialogStore.getState().showConfirm).mockResolvedValueOnce(false);
        await act(async () => { expect(await result.current.removeFood('meal-b')).toBe(false); });
        vi.mocked(useDialogStore.getState().showConfirm).mockImplementationOnce(async () => { invalidateSession(); return true; });
        await act(async () => { expect(await result.current.removeFood('meal-b')).toBe(false); });
        expect(useAppStore.getState().userData?.nutrition?.[DATE]?.meals).toHaveLength(2);
        await runMutation(() => result.current.removeFood('meal-b'));
        const after = useAppStore.getState().userData?.nutrition?.[DATE]?.meals ?? [];
        expect(after.map(meal => meal.id)).toEqual(['meal-a']);
        const disk = await readLocal(owner);
        expect(disk?.data.nutrition?.[DATE]?.meals?.map(meal => meal.id)).toEqual(['meal-a']);
    });

    it('returns independently expected food IDs through the prepared hook index across queries', () => {
        const { result } = renderHook(() => useNutritionMeals(DATE));

        act(() => { result.current.handleSearch('pollo'); });
        expect(result.current.searchQuery).toBe('pollo');
        expect(result.current.searchResults.map(food => food.id)).toEqual(['food-steamed', 'food-grilled', 'food-chicken']);

        act(() => { result.current.handleSearch('basmati'); });
        expect(result.current.searchQuery).toBe('basmati');
        expect(result.current.searchResults.map(food => food.id)).toEqual(['food-rice']);

        act(() => { result.current.handleSearch('zzzzzzzzzz'); });
        expect(result.current.searchResults).toEqual([]);
    });

    it('adds, rescales and removes a meal through the real store mutation path', async () => {
        const { result } = renderHook(() => useNutritionMeals(DATE));
        const chicken = useAppStore.getState().userData?.customFoods?.find(food => food.id === 'food-chicken');
        expect(chicken).toBeDefined();

        await runMutation(() => result.current.addFood(chicken!, 'pranzo'));

        let day = useAppStore.getState().userData?.nutrition?.[DATE];
        expect(day?.meals).toHaveLength(1);
        expect(day?.kcal).toBe(200);
        expect(day?.carbs).toBe(40);
        expect(day?.pro).toBe(10);
        expect(day?.fat).toBe(2);
        expect(day?.isDayOn).toBeUndefined();
        expect({ kcal: day?.kcal, carbs: day?.carbs, pro: day?.pro, fat: day?.fat }).toEqual(calculateLoggedMealTotals(day?.meals ?? []));

        const added = day?.meals?.[0];
        if (!added) throw new Error('Expected an added meal before editing');
        await runMutation(() => result.current.updateMealItem({ ...added, quantity: 50 }));

        day = useAppStore.getState().userData?.nutrition?.[DATE];
        expect(day?.kcal).toBe(100);
        expect(day?.carbs).toBe(20);
        expect(day?.pro).toBe(5);
        expect(day?.fat).toBe(1);
        expect({ kcal: day?.kcal, carbs: day?.carbs, pro: day?.pro, fat: day?.fat }).toEqual(calculateLoggedMealTotals(day?.meals ?? []));

        const updated = day?.meals?.[0];
        if (!updated) throw new Error('Expected an updated meal before removal');
        await runMutation(() => result.current.removeFood(updated.id));

        day = useAppStore.getState().userData?.nutrition?.[DATE];
        expect(day?.meals).toEqual([]);
        expect({ kcal: day?.kcal, carbs: day?.carbs, pro: day?.pro, fat: day?.fat }).toEqual({ kcal: 0, carbs: 0, pro: 0, fat: 0 });
        expect(calculateLoggedMealTotals(day?.meals ?? [])).toEqual({ kcal: 0, carbs: 0, pro: 0, fat: 0 });
        expect(evaluateGuestJournal).toHaveBeenCalledTimes(3);
    });

    it('keeps an unspecified day type missing until the user explicitly selects ON or OFF', async () => {
        const { result } = renderHook(() => useNutritionMeals(DATE));
        expect(result.current.isDayOn).toBeUndefined();

        await runMutation(() => result.current.setDayType(false));

        let day = useAppStore.getState().userData?.nutrition?.[DATE];
        expect(day?.isDayOn).toBe(false);

        await runMutation(() => result.current.setDayType(undefined));
        day = useAppStore.getState().userData?.nutrition?.[DATE];
        expect(day?.isDayOn).toBeUndefined();
    });

    it('persists a food-by-piece meal with one-piece quantity and proportional nutrients', async () => {
        const { result } = renderHook(() => useNutritionMeals(DATE));
        const food = {
            id: 'piece-50g', name: 'Biscotto a pezzo', unit: 'pezzo',
            baseQty: 100, servingWeight: 50, kcal: 420, carbs: 55, pro: 30, fat: 9,
        };

        await runMutation(() => result.current.addFood(food, 'Spuntini'));

        const day = useAppStore.getState().userData?.nutrition?.[DATE];
        expect(day?.meals).toHaveLength(1);
        expect(day?.meals?.[0]).toMatchObject({
            foodId: 'piece-50g', meal: 'Spuntini',
            quantity: 1, baseQty: 1, unit: 'pezzo',
            kcal: 210, carbs: 27.5, pro: 15, fat: 4.5,
        });
        expect({ kcal: day?.kcal, carbs: day?.carbs, pro: day?.pro, fat: day?.fat }).toEqual({
            kcal: 210, carbs: 27.5, pro: 15, fat: 4.5,
        });
        expect({ kcal: day?.kcal, carbs: day?.carbs, pro: day?.pro, fat: day?.fat }).toEqual(calculateLoggedMealTotals(day?.meals ?? []));
    });

    it('does not report success when the dispatcher returns a failed result without throwing', async () => {
        const showAlert = vi.mocked(useDialogStore.getState().showAlert);
        const originalDispatch = useAppStore.getState().dispatchDomainOperation;
        const dispatchDomainOperation = vi.fn().mockResolvedValue({ ok: false, status: 'failed', error: new Error('Aggiornamento richiesto') });
        useAppStore.setState({ dispatchDomainOperation });
        try {
            const { result } = renderHook(() => useNutritionMeals(DATE));
            await act(async () => {
                await result.current.addFood(requiredFixtureFood(fixture(), 'food-chicken'), 'Pranzo');
            });
            expect(showAlert).toHaveBeenCalledWith("Il salvataggio dell’alimento non è confermato. Controlla il dato prima di riprovare.");
            expect(dispatchDomainOperation).toHaveBeenCalledTimes(1);
        } finally {
            useAppStore.setState({ dispatchDomainOperation: originalDispatch });
        }
    });

    it('reports persistence failure through the dialog boundary instead of resolving it as a silent success', async () => {
        vi.mocked(evaluateGuestJournal).mockRejectedValueOnce(new Error('persist failure'));
        const showAlert = vi.mocked(useDialogStore.getState().showAlert);
        const { result } = renderHook(() => useNutritionMeals(DATE));

        await runMutation(() => result.current.addFood(requiredFixtureFood(fixture(), 'food-chicken'), 'Pranzo'));

        expect(showAlert).toHaveBeenCalledWith("Il salvataggio dell’alimento non è confermato. Controlla il dato prima di riprovare.");
        expect(useAppStore.getState().syncHealth).toBe('failed');
        expect(useAppStore.getState().saveError).toBe(UNEXPECTED_FAILURE);
    });
    it('reflects a newer durable day-type value after an earlier user selection', async () => {
        const { result } = renderHook(() => useNutritionMeals(DATE));
        await runMutation(() => result.current.setDayType(false));
        expect(result.current.isDayOn).toBe(false);
        const current = useAppStore.getState().userData!;
        const day = current.nutrition?.[DATE]!;
        act(() => useAppStore.setState({
            userData: { ...current, nutrition: { ...current.nutrition,
                [DATE]: { ...day, isDayOn: true },
            } },
        }));
        expect(result.current.isDayOn).toBe(true);
        const replaced = useAppStore.getState().userData!;
        act(() => useAppStore.setState({
            userData: { ...replaced, nutrition: { ...replaced.nutrition,
                [DATE]: { ...replaced.nutrition![DATE], isDayOn: undefined },
            } },
        }));
        expect(result.current.isDayOn).toBeUndefined();
    });

    it('blocks custom food by piece without its weight before dispatching a durable write', async () => {
        const originalDispatch = useAppStore.getState().dispatchDomainOperation;
        const dispatch = vi.fn().mockResolvedValue({ ok: true, status: 'synced' });
        useAppStore.setState({ dispatchDomainOperation: dispatch });
        try {
            const { result } = renderHook(() => useNutritionMeals(DATE));
            act(() => {
                result.current.setShowCustomModal(true);
                result.current.setCfData({
                    name: 'Biscotto', brand: 'Test', unit: 'pezzo', pieceWeight: '',
                    kcal: '120', carbs: '15', pro: '5', fat: '4',
                });
            });
            let saved = false;
            await act(async () => { saved = await result.current.saveCustomFood(); });
            expect(saved).toBe(false);
            expect(dispatch).not.toHaveBeenCalled();
            expect(result.current.showCustomModal).toBe(true);
            expect(result.current.cfData.name).toBe('Biscotto');

            act(() => result.current.setCfData({ ...result.current.cfData, pieceWeight: '60' }));
            await act(async () => { saved = await result.current.saveCustomFood(); });
            expect(saved).toBe(true);
            expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
                type: 'food.upsert', food: expect.objectContaining({ servingWeight: 60, unit: 'pezzo' }),
            }));
        } finally {
            useAppStore.setState({ dispatchDomainOperation: originalDispatch });
        }
    });

    it('asks before another food replaces the one being written', async () => {
        const { result } = renderHook(() => useNutritionMeals(DATE));
        const chicken = useAppStore.getState().userData!.customFoods!.find(food => food.id === 'food-chicken')!;
        const confirm = vi.mocked(useDialogStore.getState().showConfirm);
        confirm.mockClear();
        await act(async () => { await result.current.startEditCustomFood(chicken); });
        expect(confirm).not.toHaveBeenCalled();
        act(() => result.current.setCfData({ ...result.current.cfData, name: 'Scritto a metà' }));
        const other = { ...chicken, id: 'food-other', name: 'Altro' };
        confirm.mockResolvedValueOnce(false);
        await act(async () => { expect(await result.current.startEditCustomFood(other)).toBe(false); });
        expect(result.current.cfData.name).toBe('Scritto a metà');
        await act(async () => { expect(await result.current.startEditCustomFood(other)).toBe(true); });
        expect(result.current.cfData.name).toBe('Altro');
    });

    it('keeps the custom-food edit draft after both validation and durable dispatch failure', async () => {
        const originalDispatch = useAppStore.getState().dispatchDomainOperation;
        const dispatch = vi.fn().mockResolvedValueOnce({
            ok: false, status: 'failed', error: new Error('IDB write rejected'),
        }).mockResolvedValueOnce({ ok: true, status: 'synced' });
        useAppStore.setState({ dispatchDomainOperation: dispatch });
        try {
            const { result } = renderHook(() => useNutritionMeals(DATE));
            act(() => {
                void result.current.startEditCustomFood(useAppStore.getState().userData!.customFoods!.find(food => food.id === 'food-chicken')!);
                result.current.setCfData({
                    name: 'Petto di pollo modificato', brand: 'Fixture', unit: 'g', pieceWeight: '',
                    kcal: '107', carbs: '10', pro: '10', fat: '3',
                });
            });
            let saved = false;
            await act(async () => { saved = await result.current.saveCustomFood(); });
            expect(saved).toBe(false);
            expect(result.current.showCustomModal).toBe(true);
            expect(result.current.editingFoodId).toBe('food-chicken');
            expect(result.current.cfData.name).toBe('Petto di pollo modificato');
            expect(dispatch).toHaveBeenCalledTimes(1);
            await act(async () => { saved = await result.current.saveCustomFood(); });
            expect(saved).toBe(true);
            expect(result.current.showCustomModal).toBe(false);
            expect(dispatch).toHaveBeenCalledTimes(2);
            expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({
                type: 'food.edit', food: expect.objectContaining({ id: 'food-chicken' }),
            }));
        } finally {
            useAppStore.setState({ dispatchDomainOperation: originalDispatch });
        }
    });

    it('preserves freshly updated nutrients when a stale meal editor changes only portion and group', async () => {
        const owner = captureSession().owner;
        await prepareUnlockedTestArchive(owner);
        await initializeLocal(owner, useAppStore.getState().userData!);
        const original = {
            id: 'shared-meal', name: 'Riso originale', meal: 'Colazione',
            quantity: 100, baseQty: 100, unit: 'g', kcal: 100, carbs: 10, pro: 5, fat: 2,
        };
        await runMutation(() => useAppStore.getState().dispatchDomainOperation({
            type: 'nutrition-meal.upsert', date: DATE, meal: original,
        }));
        const { result } = renderHook(() => useNutritionMeals(DATE));
        const updateFromOldView = result.current.updateMealItem;
        await runMutation(() => useAppStore.getState().dispatchDomainOperation({
            type: 'nutrition-meal.upsert', date: DATE,
            meal: { ...original, name: 'Riso aggiornato', kcal: 300, pro: 14 },
        }));
        let acknowledged = false;
        await runMutation(async () => {
            acknowledged = await updateFromOldView({
                id: original.id, quantity: 60, meal: 'Pranzo',
            });
        });
        expect(acknowledged).toBe(true);
        const meal = useAppStore.getState().userData?.nutrition?.[DATE]?.meals?.[0];
        expect(meal).toMatchObject({
            id: original.id, name: 'Riso aggiornato', kcal: 300, pro: 14,
            quantity: 60, meal: 'Pranzo',
        });
        const disk = await readLocal(owner);
        expect(disk?.data.nutrition?.[DATE]?.meals?.[0]).toMatchObject({
            name: 'Riso aggiornato', kcal: 300, pro: 14, quantity: 60, meal: 'Pranzo',
        });
    });

    it('does not recreate a meal deleted after the editor captured its snapshot', async () => {
        const owner = captureSession().owner;
        await prepareUnlockedTestArchive(owner);
        await initializeLocal(owner, useAppStore.getState().userData!);
        const meal = { id: 'removed-meal', name: 'Riso', meal: 'Pranzo', quantity: 100,
            kcal: 100, carbs: 10, pro: 5, fat: 2 };
        await runMutation(() => useAppStore.getState().dispatchDomainOperation({
            type: 'nutrition-meal.upsert', date: DATE, meal,
        }));
        const { result } = renderHook(() => useNutritionMeals(DATE));
        const staleUpdate = result.current.updateMealItem;
        await runMutation(() => useAppStore.getState().dispatchDomainOperation({
            type: 'nutrition-meal.delete', date: DATE, mealId: meal.id,
        }));
        const beforeEdit = await readLocal(owner);

        let acknowledged = true;
        await runMutation(async () => {
            acknowledged = await staleUpdate({ id: meal.id, quantity: 60, meal: 'Pranzo' });
        });

        expect(acknowledged).toBe(false);
        expect((await readLocal(owner))?.data.nutrition?.[DATE]?.meals).toEqual([]);
        expect((await readLocal(owner))?.pending).toEqual(beforeEdit?.pending);
    });

});
