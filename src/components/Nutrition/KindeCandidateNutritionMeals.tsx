import { useMemo, useState } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useLocalToday } from '../../hooks/useLocalToday';
import { useNutritionFoodArchive } from '../../hooks/useNutritionFoodArchive';
import { useNutritionMealEditor } from '../../hooks/useNutritionMealEditor';
import { useNutritionSupplementEditor } from '../../hooks/useNutritionSupplementEditor';
import { selectNutritionHistory } from '../../lib/nutrition/nutritionHistory';
import { createSupplementActions, EMPTY_INTAKES, EMPTY_SUPPLEMENTS } from '../../lib/nutrition/supplementActions';
import type { DomainOperation } from '../../lib/sync/domainOperations';
import { useDialogStore } from '../../store/useDialogStore';
import type { NutritionSubTab } from '../../types';
import { NutritionFoodArchiveForm } from './NutritionFoodArchiveForm';
import NutritionHistory, { NUTRITION_HISTORY_PAGE_SIZE } from './NutritionHistory';
import { NutritionMealsForm } from './NutritionMealsForm';
import { NutritionSupplementsForm } from './NutritionSupplementsForm';
import './TrackingViews.css';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;

export function KindeCandidateNutritionMeals({ realm, tab, diaryId, onSelectMeals, onSelectArchive }: {
    realm: Realm;
    tab: Exclude<NutritionSubTab, 'planning'>;
    diaryId: string;
    onSelectMeals: () => void;
    onSelectArchive: () => void;
}) {
    const today = useLocalToday();
    const [chosenDate, setChosenDate] = useState<string | null>(null);
    const [historyVisibleCount, setHistoryVisibleCount] = useState(NUTRITION_HISTORY_PAGE_SIZE);
    const date = chosenDate ?? today;
    const selectDate = (selected: string) => setChosenDate(selected === today ? null : selected);
    const showAlert = useDialogStore(state => state.showAlert);
    const snapshot = realm.state.phase === 'ready' ? realm.state.snapshot : null;
    const data = snapshot?.data;
    const day = data?.nutrition?.[date];
    const supplements = data?.supplements ?? EMPTY_SUPPLEMENTS;
    const historySource = tab === 'history' ? data?.nutrition : undefined;
    const history = useMemo(() => selectNutritionHistory(historySource), [historySource]);
    // The panel reports pending and receipt status for every editor.
    const dispatch = async (operation: DomainOperation) => { await realm.submit(operation); };
    const editor = useNutritionMealEditor(date, {
        day,
        customFoods: data?.customFoods,
        planning: data?.nutritionPlanning,
        nutrition: data?.nutrition,
        capture: realm.captureEditWitness,
        dispatch,
    }, showAlert);
    const supplementActions = createSupplementActions(date, { capture: realm.captureEditWitness, dispatch, showAlert });
    const supplementEditor = useNutritionSupplementEditor({
        library: supplements,
        intakes: day?.supplementsIntake ?? EMPTY_INTAKES,
        actions: supplementActions,
        capture: realm.captureEditWitness,
    });
    const foodArchive = useNutritionFoodArchive({
        foods: data?.customFoods, capture: realm.captureEditWitness, dispatch,
        onEditFood: food => {
            if (!realm.captureEditWitness()?.isCurrent()) return;
            editor.startEditCustomFood(food);
            onSelectMeals();
        },
    });

    if (!snapshot) return null;
    return (
        <div key={tab} className="nutrition-sub-view active">
                {tab === 'meals' && <NutritionMealsForm hook={{
                    ...editor,
                    saveCustomFood: async () => {
                        const wasEditing = editor.editingFoodId !== null;
                        const saved = await editor.saveCustomFood();
                        if (wasEditing && saved) onSelectArchive();
                        return saved;
                    },
                    cancelCustomFood: () => {
                        const wasEditing = editor.editingFoodId !== null;
                        editor.cancelCustomFood();
                        if (wasEditing) onSelectArchive();
                    },
                }} dataOwner={snapshot.owner}
                    capture={realm.captureEditWitness} supplementsLibrary={supplements}
                    removeIntake={supplementActions.removeIntake} setSelectedDate={selectDate} />}
                {tab === 'history' && <NutritionHistory nutritionHistory={history}
                        visibleCount={historyVisibleCount}
                        onShowMore={() => setHistoryVisibleCount(count => count + NUTRITION_HISTORY_PAGE_SIZE)}
                        onDayClick={selected => {
                            selectDate(selected);
                            onSelectMeals();
                            document.getElementById(`${diaryId}-tab-meals`)?.focus();
                        }} />}
                {tab === 'supplements' && <NutritionSupplementsForm editor={supplementEditor}
                    date={date} setSelectedDate={selectDate} />}
                {tab === 'archive' && <NutritionFoodArchiveForm editor={foodArchive} />}
        </div>
    );
}
