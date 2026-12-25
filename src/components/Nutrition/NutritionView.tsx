import { lazy, Suspense, useState, type ComponentProps } from 'react';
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
const SUBTAB_LOADING = <p role="status" className="text-muted">Caricamento sottosezione in corso…</p>;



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
    selectedDate, setSelectedDate, pendingArchiveFood, onArchiveEditClosed,
}: {
    selectedDate: string;
    setSelectedDate: (date: string) => void;
    pendingArchiveFood: Food | null;
    onArchiveEditClosed: () => void;
}) {
    const mealsHook = useNutritionMeals(selectedDate);
    const [appliedArchiveFood, setAppliedArchiveFood] = useState<Food | null>(null);
    // Applicare in render così il primo disegno di Pasti mostra già l'editor
    // dell'archivio, come il ponte precedente che lo apriva prima del cambio scheda.
    if (pendingArchiveFood && appliedArchiveFood !== pendingArchiveFood) {
        setAppliedArchiveFood(pendingArchiveFood);
        mealsHook.startEditCustomFood(pendingArchiveFood);
    }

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
                cancelCustomFood: () => {
                    const wasEditing = mealsHook.editingFoodId !== null;
                    mealsHook.cancelCustomFood();
                    if (wasEditing) onArchiveEditClosed();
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
