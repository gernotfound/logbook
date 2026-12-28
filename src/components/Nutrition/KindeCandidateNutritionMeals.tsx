import { useMemo, useState } from 'react';
import { useKindeSupplementEditor } from '../../hooks/useKindeSupplementEditor';
import { useKindeMealPortionEditor } from '../../hooks/useKindeMealPortionEditor';
import { useKindeCustomFoodEditor } from '../../hooks/useKindeCustomFoodEditor';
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
import { EditorOpenFailure, type OpenFailure } from '../UI/EditorOpenFailure';
import { UnfinishedInput } from '../UI/UnfinishedInput';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;

export function KindeCandidateNutritionMeals({ realm, tab, diaryId, onSelectMeals, onSelectArchive, isActive = true }: {
    realm: Realm;
    tab: Exclude<NutritionSubTab, 'planning'>;
    diaryId: string;
    isActive?: boolean;
    onSelectMeals: () => void;
    onSelectArchive: () => void;
}) {
    const today = useLocalToday();
    const [chosenDate, setChosenDate] = useState<string | null>(null);
    const [historyVisibleCount, setHistoryVisibleCount] = useState(NUTRITION_HISTORY_PAGE_SIZE);
    const date = chosenDate ?? today;
    const selectDate = (selected: string) => setChosenDate(selected === today ? null : selected);
    const showAlert = useDialogStore(state => state.showAlert);
    const showConfirm = useDialogStore(state => state.showConfirm);
    const snapshot = realm.state.phase === 'ready' ? realm.state.snapshot : null;
    const data = snapshot?.data;
    const customFood = useKindeCustomFoodEditor(realm, isActive && (tab === 'meals' || tab === 'archive') ? snapshot : null,
        location => location === 'meals' ? onSelectMeals() : onSelectArchive());
    // The realm serializes asynchronous capability opens. Both slots can
    // retain evidence, but opening the second waits for the first to settle.
    const portion = useKindeMealPortionEditor(realm, isActive && tab === 'meals' && (customFood.ready || customFood.failure)
        ? snapshot : null, date, selectDate);
    const supplementDraft = useKindeSupplementEditor(realm, isActive && tab === 'supplements' ? snapshot : null, date);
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
    const supplementActions = createSupplementActions(date, { capture: realm.captureEditWitness, dispatch, showAlert, showConfirm });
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

    const pending = (draft: { ready: boolean; failure: OpenFailure }) => !draft.ready && !draft.failure;
    const opening = !!snapshot && isActive && (((tab === 'meals' || tab === 'archive') && pending(customFood))
        || (tab === 'meals' && pending(portion)) || (tab === 'supplements' && pending(supplementDraft)));
    // Every save opens the drafts again: a page already shown stays there, not editable, until they are ready.
    const [shownTab, setShownTab] = useState<typeof tab | null>(null);
    if (snapshot && isActive && !opening && shownTab !== tab) setShownTab(tab);

    if (!snapshot) return null;
    if (opening && shownTab !== tab) return <p role="status">Apertura in corso…</p>;
    const portionStatus = tab === 'meals' && <>
        <EditorOpenFailure failure={portion.failure} label="la modifica dei pasti" />
        {portion.active && !portion.stale && !portion.item
            && <UnfinishedInput onResume={portion.resume}>Hai lasciato a metà la modifica di un pasto: non è ancora salvata.</UnfinishedInput>}
    </>;
    const foodStatus = (tab === 'meals' || tab === 'archive') && <>
        <EditorOpenFailure failure={customFood.failure} label="la modifica degli alimenti" />
        {customFood.active && !customFood.stale && !customFood.visibleIn(tab)
            && <UnfinishedInput onResume={() => customFood.start(tab)}>Hai lasciato a metà un alimento: non è ancora salvato.</UnfinishedInput>}
    </>;
    return (
        <div key={tab} className="nutrition-sub-view active" inert={opening} aria-busy={opening}>
                {foodStatus}
                {portionStatus}
                {tab === 'meals' && <NutritionMealsForm hook={{
                    ...editor, showCustomModal: customFood.visibleIn('meals'), editingFoodId: customFood.editingId,
                    cfData: customFood.values, setCfData: customFood.setValues,
                    setShowCustomModal: show => { if (show) customFood.start('meals'); else void customFood.close(); },
                    startEditCustomFood: food => customFood.start('meals', food), cancelCustomFood: customFood.close,
                    saveCustomFood: customFood.save,
                }} dataOwner={snapshot.owner}
                    capture={realm.captureEditWitness} supplementsLibrary={supplements}
                    removeIntake={supplementActions.removeIntake} setSelectedDate={selectDate} portionEditor={portion} />}
                {tab === 'history' && <NutritionHistory nutritionHistory={history}
                        visibleCount={historyVisibleCount}
                        onShowMore={() => setHistoryVisibleCount(count => count + NUTRITION_HISTORY_PAGE_SIZE)}
                        onDayClick={selected => {
                            selectDate(selected);
                            onSelectMeals();
                            document.getElementById(`${diaryId}-tab-meals`)?.focus();
                        }} />}
                {tab === 'supplements' && <>
                    <EditorOpenFailure failure={supplementDraft.failure} label="la modifica degli integratori" />
                    {supplementDraft.entries.filter(entry => !entry.stale).map(entry => (
                        <div key={entry.id}>
                            <p role="status">{entry.basis.name} · {entry.date}: {entry.amount || 'quantità incompleta'} {entry.basis.unit} — quantità non registrata</p>
                            {entry.date !== date && <button type="button" className="btn" onClick={() => selectDate(entry.date)}>Apri giornata</button>}
                            <button type="button" className="btn" onClick={() => { void supplementDraft.discardIntake(entry.id); }}>Annulla</button>
                        </div>
                    ))}
                    <NutritionSupplementsForm editor={{ ...supplementEditor, ...supplementDraft.editor }}
                        date={date} setSelectedDate={selectDate}
                        closeDisabled={false}
                        intakeDisabled={supplementDraft.intakeDisabled}
                        intakeInputDisabled={supplementDraft.intakeInputDisabled} />
                </>}
                {tab === 'archive' && <NutritionFoodArchiveForm editor={{
                    ...foodArchive, showModal: customFood.visibleIn('archive'), editingFoodId: customFood.editingId,
                    cfData: customFood.values, setCfData: customFood.setValues,
                    setShowModal: show => { if (show) customFood.start('archive'); else void customFood.close(); },
                    openCreateModal: () => customFood.start('archive'),
                    openEditModal: food => customFood.start('meals', food), cancelModal: customFood.close,
                    handleSaveFood: async () => { await customFood.save(); },
                }} />}
        </div>
    );
}
