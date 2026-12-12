import type { NutritionSubTab } from '../../types';

export const NUTRITION_TABS: ReadonlyArray<{ id: NutritionSubTab; label: string }> = [
    { id: 'meals', label: 'Pasti' },
    { id: 'planning', label: 'Pianificazione' },
    { id: 'supplements', label: 'Integratori' },
    { id: 'archive', label: 'Alimenti' },
    { id: 'history', label: 'Storico' }
];
