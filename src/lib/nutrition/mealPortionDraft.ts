import equal from 'fast-deep-equal';
import { sanitizeDocumentValues } from '../utils/object';
import type { LoggedMealItem, UserData } from '../../types';
import { getLoggedMealPortion } from './calculateLoggedMealTotals';

export type MealPortionValues = { quantity: string | number; meal: string };
export type MealPortionInput = {
    values: MealPortionValues; readOnly?: boolean;
    write: (values: MealPortionValues) => void;
};

export function mealPortionValues(item: LoggedMealItem): MealPortionValues {
    return { quantity: getLoggedMealPortion(item).quantity, meal: item.meal || 'Colazione' };
}

/** Whether leaving now would lose something typed, valid or not. */
export function mealPortionEdited(item: LoggedMealItem, { quantity, meal }: MealPortionValues): boolean {
    const original = mealPortionValues(item);
    return String(quantity) !== String(original.quantity) || meal !== original.meal;
}

export function mealPortionQuantity(value: MealPortionValues['quantity']): number | null {
    if (typeof value === 'string' && !value.trim()) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function mealPortionChanges(item: LoggedMealItem, values: MealPortionValues) {
    const quantity = mealPortionQuantity(values.quantity);
    if (quantity === null || !values.meal.trim()) return null;
    const basis = mealPortionValues(item);
    return {
        id: item.id,
        ...(quantity !== basis.quantity ? { quantity } : {}),
        ...(values.meal !== basis.meal ? { meal: values.meal } : {}),
    };
}

export function matchesMealPortionBasis(data: UserData, date: string, basis: LoggedMealItem): boolean {
    const current = data.nutrition?.[date]?.meals?.find(item => item.id === basis.id);
    return equal(basis, sanitizeDocumentValues(current));
}
