import { useMemo, useState } from 'react';
import { createFoodSearcher } from '../lib/calc/foodSearch';
import { validateCustomFood } from '../lib/calc/nutrition';
import { createLoggedMealItem } from '../lib/nutrition/createLoggedMealItem';
import { customFoodDraftChanged, customFoodDraftFrom, customFoodValidationInput, emptyCustomFoodDraft } from '../lib/nutrition/customFoodDraft';
import type { DomainOperation } from '../lib/sync/domainOperations';
import { generateId, getLocalDateString } from '../lib/utils/date';
import { generateUniqueName } from '../lib/utils/string';
import { useDialogStore } from '../store/useDialogStore';
import type { Food } from '../types';
import type { CaptureNutritionSession } from './useNutritionMealEditor';
import { confirmLeaving } from './useConfirmedClose';
import { saveUnconfirmed } from '../lib/userMessage';

const PAGE_SIZE = 50;
const EMPTY_FOODS: Food[] = [];

function editableFoodId(id: Food['id']) {
    if (typeof id === 'number') return Number.isFinite(id) ? id : null;
    return typeof id === 'string' && id.trim() ? id : null;
}

export function useNutritionFoodArchive({
    foods, capture, dispatch, onEditFood,
}: {
    foods?: Food[];
    capture: CaptureNutritionSession;
    dispatch: (operation: DomainOperation) => Promise<void>;
    onEditFood?: (food: Food) => void;
}) {
    const customFoods = foods ?? EMPTY_FOODS;
    const showAlert = useDialogStore(state => state.showAlert);
    const showConfirm = useDialogStore(state => state.showConfirm);
    const [searchQuery, setSearchQuery] = useState('');
    const [page, setPage] = useState({ query: '', count: PAGE_SIZE });
    const [showModal, setShowModal] = useState(false);
    const [editingFoodId, setEditingFoodId] = useState<string | number | null>(null);
    const [cfData, setCfData] = useState(emptyCustomFoodDraft);
    const searchFoods = useMemo(() => createFoodSearcher(customFoods), [customFoods]);
    const filteredFoods = useMemo(() => searchFoods(searchQuery), [searchFoods, searchQuery]);
    const visibleCount = page.query === searchQuery ? page.count : PAGE_SIZE;
    const visibleFoods = filteredFoods.slice(0, visibleCount);

    const openCreateModal = () => {
        setEditingFoodId(null);
        setCfData(emptyCustomFoodDraft());
        setShowModal(true);
    };
    // A closed form keeps its last values: only an open one has something to lose.
    const losesInput = () => showModal && customFoodDraftChanged(cfData,
        editingFoodId === null ? undefined : customFoods.find(food => food.id === editingFoodId));
    const openEditModal = async (food: Food) => {
        const id = editableFoodId(food.id);
        if (id === null) {
            void showAlert('Questo alimento non si può modificare. Riapri TheLogBook e riprova.');
            return;
        }
        const session = capture();
        if (losesInput() && (!(await confirmLeaving()) || !session?.isCurrent())) return;
        if (onEditFood) {
            onEditFood(food);
            return;
        }
        setEditingFoodId(id);
        setCfData(customFoodDraftFrom(food));
        setShowModal(true);
    };
    const closeModal = () => {
        setShowModal(false);
        setEditingFoodId(null);
    };
    const cancelModal = async () => {
        if (losesInput() && !(await confirmLeaving())) return false;
        closeModal();
        return true;
    };
    const handleSaveFood = async () => {
        const session = capture();
        if (!session?.isCurrent()) return;
        const validation = validateCustomFood(customFoodValidationInput(cfData));
        if (!validation.isValid) {
            await showAlert("Attenzione: errori nei dati dell'alimento:\n" + Object.values(validation.errors).join('\n'));
            return;
        }
        if (!validation.cleanData) return;
        try {
            const id = editingFoodId ?? generateId('food');
            await dispatch({ type: editingFoodId === null ? 'food.upsert' : 'food.edit', food: { ...validation.cleanData, id } });
            if (session.isCurrent()) closeModal();
        } catch {
            if (session.isCurrent()) await showAlert(saveUnconfirmed('dell’alimento'));
        }
    };
    const handleDuplicateFood = async (food: Food) => {
        const session = capture();
        if (!session?.isCurrent()) return;
        const name = generateUniqueName(food.name, customFoods.map(item => item.name));
        try {
            await dispatch({ type: 'food.upsert', food: { ...food, id: generateId('cf'), name } });
        } catch {
            if (session.isCurrent()) await showAlert('Non è certo che l’alimento sia stato duplicato. Controlla prima di riprovare.');
        }
    };
    const handleDeleteFood = async (food: Food) => {
        const session = capture();
        if (!session?.isCurrent()) return;
        const id = editableFoodId(food.id);
        if (id === null) {
            await showAlert('Questo alimento non si può eliminare. Riapri TheLogBook e riprova.');
            return;
        }
        // The global dialog can outlive the owner that opened it.
        const confirmed = await showConfirm("Eliminare questo alimento dall'archivio?");
        if (!confirmed || !session.isCurrent()) return;
        try {
            await dispatch({ type: 'food.delete', id });
        } catch {
            if (session.isCurrent()) await showAlert('L’eliminazione dell’alimento non è confermata. Controlla prima di riprovare.');
        }
    };
    const handleQuickAddToMeal = async (food: Food, mealType: string) => {
        const session = capture();
        if (!session?.isCurrent()) return;
        const date = getLocalDateString();
        try {
            const meal = createLoggedMealItem(food, mealType, generateId('meal'), Date.now());
            await dispatch({ type: 'nutrition-meal.upsert', date, meal });
        } catch {
            if (session.isCurrent()) await showAlert(saveUnconfirmed('dell’alimento'));
        }
    };
    return {
        customFoods, filteredFoods, visibleFoods, searchQuery, showModal, editingFoodId, cfData, setCfData, setShowModal,
        openCreateModal, openEditModal, cancelModal, handleSaveFood, handleDuplicateFood, handleDeleteFood, handleQuickAddToMeal,
        updateSearchQuery(value: string) {
            setSearchQuery(value);
            setPage({ query: value, count: PAGE_SIZE });
        },
        showMore() {
            setPage({ query: searchQuery, count: visibleCount + PAGE_SIZE });
        },
    };
}
