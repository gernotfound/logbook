import { useMemo, useState } from 'react';
import { ACCOUNT_FITNESS_PROTOCOL } from '../../lib/auth/accountFitnessProtocol';
import { useKindeSupplementEditor } from '../../hooks/useKindeSupplementEditor';
import { useKindeMealPortionEditor } from '../../hooks/useKindeMealPortionEditor';
import { KindeDeviceDraftRecovery } from '../UI/KindeDeviceDraftRecovery';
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
    const snapshot = realm.state.phase === 'ready' ? realm.state.snapshot : null;
    const data = snapshot?.data;
    const online = ACCOUNT_FITNESS_PROTOCOL === 4;
    const customFood = useKindeCustomFoodEditor(realm, online && isActive && (tab === 'meals' || tab === 'archive') ? snapshot : null,
        location => location === 'meals' ? onSelectMeals() : onSelectArchive());
    // The realm serializes asynchronous capability opens. Both slots can
    // retain evidence, but opening the second waits for the first to settle.
    const portion = useKindeMealPortionEditor(realm, online && isActive && tab === 'meals' && (customFood.ready || customFood.failed)
        ? snapshot : null, date, selectDate);
    const supplementDraft = useKindeSupplementEditor(realm, online && isActive && tab === 'supplements' ? snapshot : null, date);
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
    if (online && isActive && (tab === 'meals' || tab === 'archive') && !customFood.ready && !customFood.failed) return <p role="status">Apertura in corso…</p>;
    if (online && isActive && tab === 'meals' && !portion.ready && !portion.failed) return <p role="status">Apertura in corso…</p>;
    if (online && isActive && tab === 'supplements' && !supplementDraft.ready && !supplementDraft.failed) return <p role="status">Apertura in corso…</p>;
    const portionStatus = online && tab === 'meals' && <>
        {portion.failed && <p role="alert">Impossibile aprire la bozza porzione. <button type="button" className="btn" onClick={portion.reopen}>Riprova</button></p>}
        {portion.active && <div>
            <p role="status">{portion.submitted ? 'Salvataggio porzione da verificare. Bozza conservata.' : portion.stale ? 'Bozza porzione divergente conservata su questo dispositivo.' : 'Bozza porzione cifrata conservata su questo dispositivo.'}</p>
            {portion.recovery && <KindeDeviceDraftRecovery label="porzione" {...portion.recovery} />}
            {!portion.item && <button type="button" className="btn" onClick={portion.resume}>Riprendi bozza porzione</button>}
            {!portion.submitted && <button type="button" className="btn" onClick={() => { void portion.discard(); }}>Elimina bozza porzione</button>}
        </div>}
    </>;
    const foodStatus = online && (tab === 'meals' || tab === 'archive') && <>
        {customFood.failed && <p role="alert">Impossibile aprire la bozza alimento. <button type="button" className="btn" onClick={customFood.reopen}>Riprova</button></p>}
        {customFood.active && <div>
            <p role="status">{customFood.submitted ? 'Salvataggio alimento da verificare. Bozza conservata.' : customFood.stale ? 'Bozza alimento divergente conservata.' : 'Bozza alimento cifrata conservata su questo dispositivo.'}</p>
            {customFood.recovery && <KindeDeviceDraftRecovery label="alimento" {...customFood.recovery} />}
            {!customFood.submitted && <>
                {!customFood.stale && !customFood.visibleIn(tab) && <button type="button" className="btn" onClick={() => customFood.start(tab)}>Riprendi bozza alimento</button>}
                <button type="button" className="btn" onClick={() => { void customFood.discard(); }}>Elimina bozza locale</button>
            </>}
        </div>}
    </>;
    return (
        <div key={tab} className="nutrition-sub-view active">
                {foodStatus}
                {portionStatus}
                {tab === 'meals' && <NutritionMealsForm hook={online ? {
                    ...editor, showCustomModal: customFood.visibleIn('meals'), editingFoodId: customFood.editingId,
                    cfData: customFood.values, setCfData: customFood.setValues,
                    setShowCustomModal: show => { if (show) customFood.start('meals'); else customFood.close(); },
                    startEditCustomFood: food => customFood.start('meals', food), cancelCustomFood: customFood.close,
                    saveCustomFood: customFood.save,
                } : {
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
                    removeIntake={supplementActions.removeIntake} setSelectedDate={selectDate} portionEditor={online ? portion : undefined} />}
                {tab === 'history' && <NutritionHistory nutritionHistory={history}
                        visibleCount={historyVisibleCount}
                        onShowMore={() => setHistoryVisibleCount(count => count + NUTRITION_HISTORY_PAGE_SIZE)}
                        onDayClick={selected => {
                            selectDate(selected);
                            onSelectMeals();
                            document.getElementById(`${diaryId}-tab-meals`)?.focus();
                        }} />}
                {tab === 'supplements' && <>
                    {online && supplementDraft.failed && <p role="alert">Impossibile aprire le bozze integratori. <button type="button" className="btn" onClick={supplementDraft.reopen}>Riprova</button></p>}
                    {online && supplementDraft.submitted && <p role="status">Salvataggio integratore da verificare. Bozze conservate.</p>}
                    {online && supplementDraft.form && <div>
                        <p role="status">{supplementDraft.staleForm ? 'Scheda integratore divergente conservata.' : 'Bozza integratore cifrata conservata su questo dispositivo.'}</p>
                        {supplementDraft.formRecovery && <KindeDeviceDraftRecovery label="scheda integratore" {...supplementDraft.formRecovery} />}
                        {!supplementDraft.staleForm && !supplementDraft.formVisible && <button type="button" className="btn" onClick={() => supplementDraft.editor.openForm()}>Riprendi scheda</button>}
                        {!supplementDraft.submitted && <button type="button" className="btn" onClick={() => { void supplementDraft.discardForm(); }}>Elimina bozza scheda</button>}
                    </div>}
                    {online && supplementDraft.entries.map(entry => {
                        const recovery = supplementDraft.intakeRecovery(entry.id);
                        return <div key={entry.id}>
                            <p role="status">{entry.basis.name} · {entry.date}: {entry.amount || 'quantità incompleta'} {entry.basis.unit}
                                {entry.stale ? ' — integratore cambiato, copia locale conservata' : ' — quantità non registrata'}</p>
                            {recovery && <KindeDeviceDraftRecovery label="quantità integratore" {...recovery} />}
                            {entry.date !== date && <button type="button" className="btn" onClick={() => selectDate(entry.date)}>Apri giornata</button>}
                            {!supplementDraft.submitted && <button type="button" className="btn" onClick={() => { void supplementDraft.discardIntake(entry.id); }}>Elimina bozza quantità</button>}
                        </div>;
                    })}
                    <NutritionSupplementsForm editor={online ? { ...supplementEditor, ...supplementDraft.editor } : supplementEditor}
                        date={date} setSelectedDate={selectDate}
                        closeDisabled={online ? false : undefined}
                        intakeDisabled={online ? supplementDraft.intakeDisabled : undefined}
                        intakeInputDisabled={online ? supplementDraft.intakeInputDisabled : undefined} />
                </>}
                {tab === 'archive' && <NutritionFoodArchiveForm editor={online ? {
                    ...foodArchive, showModal: customFood.visibleIn('archive'), editingFoodId: customFood.editingId,
                    cfData: customFood.values, setCfData: customFood.setValues,
                    setShowModal: show => { if (show) customFood.start('archive'); else customFood.close(); },
                    openCreateModal: () => customFood.start('archive'),
                    openEditModal: food => customFood.start('meals', food), closeModal: customFood.close,
                    handleSaveFood: async () => { await customFood.save(); },
                } : foodArchive} />}
        </div>
    );
}
