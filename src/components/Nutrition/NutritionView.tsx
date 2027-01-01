import { lazy, Suspense, useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { useNutritionMeals } from '../../hooks/useNutritionMeals';
import NutritionMeals from './NutritionMeals';
import NutritionHistory, { NUTRITION_HISTORY_PAGE_SIZE } from './NutritionHistory';
import { useNutritionHistory } from '../../hooks/useNutritionHistory';
import { useLocalToday } from '../../hooks/useLocalToday';
import type { Food, NutritionSubTab } from '../../types';
import './TrackingViews.css';
import SubNav from '../UI/SubNav';
import { NUTRITION_TABS } from './nutritionTabs';

const NutritionPlanning = lazy(() => import('./NutritionPlanning'));
const NutritionFoodArchive = lazy(() => import('./NutritionFoodArchive'));
const NutritionSupplements = lazy(() => import('./NutritionSupplements'));
const SUBTAB_LOADING = <p role="status" className="text-muted">Caricamento…</p>;



interface NutritionViewProps {
    subTab?: NutritionSubTab;
    setSubTab?: (tab: NutritionSubTab) => void;
}

const NutritionView = ({ subTab = 'meals', setSubTab }: NutritionViewProps) => {
    const activeSubTab = (subTab === 'planning' || subTab === 'archive' || subTab === 'history' || subTab === 'supplements') ? subTab : 'meals';

    const today = useLocalToday();
    const [chosenDate, setChosenDate] = useState<string | null>(null);
    const selectedDate = chosenDate ?? today;
    const setSelectedDate = (date: string) => setChosenDate(date === today ? null : date);
    const [historyVisibleCount, setHistoryVisibleCount] = useState(NUTRITION_HISTORY_PAGE_SIZE);
    // L'editor pasti costruisce il cercatore alimenti e scorre tutti i giorni.
    // Resta acceso solo su Pasti: da Alimenti si annota quale alimento aprire,
    // poi il pannello pasti avvia l'hook e applica la modifica.
    const [pendingArchiveFood, setPendingArchiveFood] = useState<Food | null>(null);
    const handleEditFoodFromArchive = (food: Food) => {
        setPendingArchiveFood(food);
        if (setSubTab) {
            setSubTab('meals');
        }
    };

    const handleHistoryDayClick = (dateStr: string) => {
        setSelectedDate(dateStr);
        if (setSubTab) {
            setSubTab('meals');
        }
    };

    const closeArchiveFoodEdit = () => {
        setPendingArchiveFood(null);
        if (setSubTab) setSubTab('archive');
    };

    return (
        <div id="view-nutrition" className="view-section active tracking-view">
            <SubNav
                id="nutrition"
                label="Sotto-menu Nutrizione"
                items={NUTRITION_TABS}
                value={activeSubTab}
                onChange={tab => setSubTab?.(tab)}
            />

            {activeSubTab === 'meals' && (
                <div id="nutrition-panel-meals" role="tabpanel" aria-labelledby="nutrition-tab-meals" className="nutrition-sub-view active">
                    <NutritionMealsPanel
                        selectedDate={selectedDate}
                        setSelectedDate={setSelectedDate}
                        pendingArchiveFood={pendingArchiveFood}
                        onPendingArchiveFoodApplied={() => setPendingArchiveFood(null)}
                        onArchiveEditClosed={closeArchiveFoodEdit}
                    />
                </div>
            )}

            {activeSubTab === 'planning' && (
                <div id="nutrition-panel-planning" role="tabpanel" aria-labelledby="nutrition-tab-planning" className="nutrition-sub-view active">
                    <Suspense fallback={SUBTAB_LOADING}><NutritionPlanning /></Suspense>
                </div>
            )}

            {activeSubTab === 'archive' && (
                <div id="nutrition-panel-archive" role="tabpanel" aria-labelledby="nutrition-tab-archive" className="nutrition-sub-view active">
                    <Suspense fallback={SUBTAB_LOADING}><NutritionFoodArchive onEditFood={handleEditFoodFromArchive} /></Suspense>
                </div>
            )}

            {activeSubTab === 'history' && (
                <div id="nutrition-panel-history" role="tabpanel" aria-labelledby="nutrition-tab-history" className="nutrition-sub-view active">
                    <NutritionHistoryPanel
                        visibleCount={historyVisibleCount}
                        onShowMore={() => setHistoryVisibleCount(count => count + NUTRITION_HISTORY_PAGE_SIZE)}
                        onDayClick={handleHistoryDayClick}
                    />
                </div>
            )}

            {activeSubTab === 'supplements' && (
                <div id="nutrition-panel-supplements" role="tabpanel" aria-labelledby="nutrition-tab-supplements" className="nutrition-sub-view active">
                    <Suspense fallback={SUBTAB_LOADING}>
                        <NutritionSupplements selectedDate={selectedDate} setSelectedDate={setSelectedDate} />
                    </Suspense>
                </div>
            )}
        </div>
    );
};

function NutritionMealsPanel({
    selectedDate, setSelectedDate, pendingArchiveFood, onPendingArchiveFoodApplied, onArchiveEditClosed,
}: {
    selectedDate: string;
    setSelectedDate: (date: string) => void;
    pendingArchiveFood: Food | null;
    onPendingArchiveFoodApplied: () => void;
    onArchiveEditClosed: () => void;
}) {
    const mealsHook = useNutritionMeals(selectedDate);
    const startEditCustomFood = useRef(mealsHook.startEditCustomFood);
    const onApplied = useRef(onPendingArchiveFoodApplied);
    const onClosed = useRef(onArchiveEditClosed);
    useLayoutEffect(() => {
        startEditCustomFood.current = mealsHook.startEditCustomFood;
        onApplied.current = onPendingArchiveFoodApplied;
        onClosed.current = onArchiveEditClosed;
    });

    // startEditCustomFood è asincrono: si applica dopo il montaggio di Pasti,
    // così il primo disegno può già mostrare l'editor dell'archivio se non serve conferma.
    useLayoutEffect(() => {
        if (!pendingArchiveFood) return;
        let cancelled = false;
        void startEditCustomFood.current(pendingArchiveFood).then(started => {
            if (cancelled) return;
            if (started) onApplied.current();
            else onClosed.current();
        });
        return () => { cancelled = true; };
    }, [pendingArchiveFood]);

    return (
        <NutritionMeals
            mealsHook={{
                ...mealsHook,
                saveCustomFood: async () => {
                    const wasEditing = mealsHook.editingFoodId !== null;
                    const saved = await mealsHook.saveCustomFood();
                    if (wasEditing && saved) onArchiveEditClosed();
                    return saved;
                },
                cancelCustomFood: async () => {
                    const wasEditing = mealsHook.editingFoodId !== null;
                    const left = await mealsHook.cancelCustomFood();
                    if (left && wasEditing) onArchiveEditClosed();
                    return left;
                }
            }}
            selectedDate={selectedDate}
            setSelectedDate={setSelectedDate}
        />
    );
}

function NutritionHistoryPanel(props: Omit<ComponentProps<typeof NutritionHistory>, 'nutritionHistory'>) {
    const { nutritionHistory } = useNutritionHistory();
    return <NutritionHistory {...props} nutritionHistory={nutritionHistory} />;
}

export default NutritionView;
