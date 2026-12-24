import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useNutritionMeals } from '../../src/hooks/useNutritionMeals';
import { useNutritionPlanning } from '../../src/hooks/useNutritionPlanning';
import * as nutritionCalc from '../../src/lib/calc/nutrition';
import * as workoutVolume from '../../src/lib/calc/workoutVolume';
import { useAppStore } from '../../src/store/useAppStore';
import type { UserData } from '../../src/types';
import { prepareUnlockedTestArchive } from '../secureVaultFixture';

// The nutrition pages stay mounted while the person trains: typing a set must not make them work.
const date = '2026-08-16';
const initial: UserData = {
    profile: { height: '180', neck: '40', waist: '82', gender: 'male', dob: '1995-05-15' },
    nutrition: { [date]: { date, kcal: 2200, carbs: 250, pro: 160, fat: 60, weight: 79.5, isDayOn: true, meals: [] } },
    nutritionPlanning: { weight: 80, onDaysCount: 4 },
};
const change = (fields: (data: UserData) => Partial<UserData>) => act(() =>
    useAppStore.setState(({ userData }) => ({ userData: { ...userData!, ...fields(userData!) } })));
const typeSets = () => {
    for (let kg = 80; kg < 90; kg++) {
        act(() => useAppStore.getState().setLocalWorkout({ id: 'live', date, exercises: [{ id: 'one', exId: 'bench', sessionNote: '', sets: [{ id: 's', kg: String(kg), reps: '8' }] }] }));
    }
};

describe('nutrition pages during a workout', () => {
    beforeEach(async () => {
        await prepareUnlockedTestArchive('guest');
        useAppStore.setState({ userData: structuredClone(initial), dataOwner: 'guest', localWorkout: null, syncing: false, saveError: null });
    });
    afterEach(() => vi.restoreAllMocks());

    it('updates the meals only when nutrition changes', () => {
        const weight = vi.spyOn(workoutVolume, 'getLatestUserWeight');
        let renders = 0;
        const { result } = renderHook(() => { renders++; return useNutritionMeals(date); });
        typeSets();
        expect(renders).toBe(1);
        const weightReads = weight.mock.calls.length;
        expect(weightReads).toBeGreaterThan(0);
        act(() => result.current.setSearchQuery('riso'));
        expect(weight).toHaveBeenCalledTimes(weightReads);
        change(({ nutrition }) => ({ nutrition: { ...nutrition, [date]: { ...nutrition![date], kcal: 2600 } } }));
        expect(result.current.todayNutrition.kcal).toBe(2600);
        expect(weight).toHaveBeenCalledTimes(weightReads + 1);
    });

    it('recalculates the energy need only when its data change', () => {
        const energy = vi.spyOn(nutritionCalc, 'calculateTDEEAndMacros');
        let renders = 0;
        const { result } = renderHook(() => { renders++; return useNutritionPlanning(); });
        typeSets();
        expect(renders).toBe(1);
        act(() => result.current.handleUpdateAvgMacros('carbsPerKg', '4,'));
        expect(energy).toHaveBeenCalledTimes(1);
        change(({ profile }) => ({ profile: { ...profile, waist: '78' } }));
        expect(energy).toHaveBeenCalledTimes(2);
    });

    it('completes a missing plan without changing the stored one', () => {
        const nutritionPlanning = Object.freeze({});
        change(() => ({ nutritionPlanning }));
        const { result } = renderHook(() => useNutritionPlanning());
        expect(result.current.planning).toMatchObject({
            weight: 79.5, onDaysCount: 4, avgMacros: { carbsPerKg: 3.5 }, onBoost: { carbsPercent: 20 }, normocalorica: { kcal: 2500 },
        });
        expect(useAppStore.getState().userData?.nutritionPlanning).toBe(nutritionPlanning);
    });

    it.each([
        [4, 4.921875, 3.9375],
        [0, 4.5, 4.5],
        [7, 4.5, 4.5],
    ])('spreads the weekly carbohydrates over %s training days', (days, on, off) => {
        const { result } = renderHook(() => useNutritionPlanning());
        act(() => {
            result.current.handleUpdateAvgMacros('carbsPerKg', '4.5');
            result.current.handleUpdateOnBoost('carbsPercent', '25');
            result.current.handleUpdate('onDaysCount', days);
        });
        expect(result.current.currentOnMacros.carbsPerKg).toBeCloseTo(on, 6);
        expect(result.current.currentOffMacros.carbsPerKg).toBeCloseTo(off, 6);
    });
});
