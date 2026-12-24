import { getInMemoryCatalog } from './catalog/catalogService';
import type { UserData, Exercise, Food } from '../types';

/**
 * Filters out static seed/global catalog exercises, keeping only genuine user custom exercises.
 */
export function filterCustomExercises(exercises?: Exercise[] | null): Exercise[] {
    if (!Array.isArray(exercises) || exercises.length === 0) return [];
    const catalog = getInMemoryCatalog(true);
    const catalogIds = new Set((catalog?.exercises || []).map(e => e.id));
    return exercises.filter(item => {
        if (!item || !item.id) return false;
        if (item.isDefault === false) return true;
        if (item.isDefault === true) return false;
        return !catalogIds.has(item.id);
    });
}

/**
 * Filters out static seed/global catalog foods, keeping only genuine user custom foods.
 */
export function filterCustomFoods(foods?: Food[] | null): Food[] {
    if (!Array.isArray(foods) || foods.length === 0) return [];
    const catalog = getInMemoryCatalog(true);
    const catalogIds = new Set((catalog?.foods || []).map(f => String(f.id)));
    return foods.filter(item => {
        if (!item || item.id === undefined || item.id === null || item.id === '') return false;
        if (item.isCustom === true) return true;
        if (item.isCustom === false) return false;
        return !catalogIds.has(String(item.id));
    });
}

/**
 * Checks whether a `UserData` object contains any user-created data.
 * Returns false if data is null/undefined, empty, or contains ONLY default/static seed catalog items.
 */
export function hasUserData(data?: UserData | null): boolean {
    if (!data || typeof data !== 'object') return false;
    
    if (Array.isArray(data.history) && data.history.length > 0) return true;
    if (Array.isArray(data.routines) && data.routines.length > 0) return true;
    if (Array.isArray(data.trainingCycles) && data.trainingCycles.length > 0) return true;
    if (Array.isArray(data.supplements) && data.supplements.length > 0) return true;
    if (Array.isArray(data.activePains) && data.activePains.length > 0) return true;
    
    if (data.nutrition && typeof data.nutrition === 'object' && Object.keys(data.nutrition).length > 0) return true;
    
    if (data.activeWorkout && typeof data.activeWorkout === 'object') {
        const w = data.activeWorkout;
        if (w.id || (Array.isArray(w.exercises) && w.exercises.length > 0) || w.routineId || w.routineName) {
            return true;
        }
    }
    
    if (data.profile && typeof data.profile === 'object') {
        if (Object.values(data.profile).some(v => v !== undefined && v !== null && v !== '')) {
            return true;
        }
    }

    if (data.nutritionPlanningOrigin === 'user-edited') return true;
    // An omitted origin is not a licence to infer that a populated plan is a
    // disposable default. A fresh generated plan always carries its origin.
    if (data.nutritionPlanningOrigin === undefined && data.nutritionPlanning
        && Object.values(data.nutritionPlanning).some(value => value !== undefined && value !== null && value !== '')) {
        return true;
    }

    if (typeof data.activeCycleId === 'string' && data.activeCycleId.trim() !== '') {
        return true;
    }

    if (data.catalogOverrides && typeof data.catalogOverrides === 'object') {
        const { exercises, foods, hiddenExerciseIds, hiddenFoodIds } = data.catalogOverrides;
        if (exercises && Object.keys(exercises).length > 0) return true;
        if (foods && Object.keys(foods).length > 0) return true;
        if (Array.isArray(hiddenExerciseIds) && hiddenExerciseIds.length > 0) return true;
        if (Array.isArray(hiddenFoodIds) && hiddenFoodIds.length > 0) return true;
    }

    if (Array.isArray(data.library) && data.library.length > 0) {
        if (filterCustomExercises(data.library).length > 0) return true;
    }

    if (Array.isArray(data.customFoods) && data.customFoods.length > 0) {
        if (filterCustomFoods(data.customFoods).length > 0) return true;
    }

    return false;
}
