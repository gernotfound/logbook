import { useState, useMemo, useRef } from 'react';
import equal from 'fast-deep-equal';
import { getLatestUserWeight } from '../lib/calc/workoutVolume';
import { calculateMacrosFromKg, calculateTDEEAndMacros } from '../lib/calc/nutrition';
import type { NutritionPlanning, UserData } from '../types';
import { deriveMacroSplit, normalizeNutritionPlanningDraft, numericInput, planningEditorValues, type NutritionPlanningDraft, type PlanningDraftInput } from '../lib/nutrition/planningDraft';
import type { DomainOperation } from '../lib/sync/domainOperations';

type EditWitness = Readonly<{ owner: string; isCurrent: () => boolean }>;
type Source = Readonly<{
    owner: string | null;
    requireUnchangedBasis?: boolean;
    data?: Pick<UserData, 'nutritionPlanning' | 'nutrition' | 'profile' | 'nutritionPlanningOrigin'>;
    draft?: PlanningDraftInput;
    capture: () => EditWitness | null;
    dispatch: (operation: Extract<DomainOperation, { type: 'nutrition-planning.replace' }>, expected?: { basis: NutritionPlanning | undefined })
        => Promise<'durable' | 'local-pending'>;
}>;
type SaveStatus = 'idle' | 'saving' | 'unsaved' | 'local-pending' | 'device-draft';

/** The editor builds one domain intent. Its adapter owns the session and the writer. */
export function useNutritionPlanningEditor(source: Source, showAlert: (message: string) => Promise<unknown>) {
    const { nutritionPlanning: storePlanning, nutrition: nutritionMap, profile } = source.data ?? {};
    const [localPlanning, setLocalPlanning] = useState<{ witness: EditWitness; values: NutritionPlanningDraft; basis: NutritionPlanning | undefined } | null>(null);
    const [save, setSave] = useState<{ witness: EditWitness; status: SaveStatus } | null>(null);
    const draftRevision = useRef(0);
    const isCurrent = (witness: EditWitness) => source.owner === witness.owner && witness.isCurrent();
    const savingWitness = useRef<EditWitness | null>(null);
    const durableValues = useRef(source.draft?.initial.values);

    // Use the shared parser to handle decimal commas and invalid measurements.
    const latestWeight = useMemo(() => getLatestUserWeight(nutritionMap), [nutritionMap]);

    const activeDraft = localPlanning && isCurrent(localPlanning.witness) ? localPlanning.values : source.draft?.initial.values ?? null;
    const planning = planningEditorValues(activeDraft ?? storePlanning, latestWeight, activeDraft !== null);

    const avgC = numericInput(planning.avgMacros!.carbsPerKg);
    const avgP = numericInput(planning.avgMacros!.proPerKg);
    const avgF = numericInput(planning.avgMacros!.fatPerKg);
    const carbsSplit = deriveMacroSplit(avgC, planning.onBoost!.carbsPercent, planning.onDaysCount);
    const proteinSplit = deriveMacroSplit(avgP, planning.onBoost!.proPercent, planning.onDaysCount);
    const fatSplit = deriveMacroSplit(avgF, planning.onBoost!.fatPercent, planning.onDaysCount);

    const currentOnMacros = {
        carbsPerKg: carbsSplit.on,
        proPerKg: proteinSplit.on,
        fatPerKg: fatSplit.on,
    };
    const currentOffMacros = {
        carbsPerKg: carbsSplit.off,
        proPerKg: proteinSplit.off,
        fatPerKg: fatSplit.off,
    };

    const w = numericInput(planning.weight, latestWeight);
    const onMacrosCalc = calculateMacrosFromKg(w, currentOnMacros.carbsPerKg, currentOnMacros.proPerKg, currentOnMacros.fatPerKg);
    const offMacrosCalc = calculateMacrosFromKg(w, currentOffMacros.carbsPerKg, currentOffMacros.proPerKg, currentOffMacros.fatPerKg);
    const avgMacrosCalc = calculateMacrosFromKg(w, avgC, avgP, avgF);

    const tdeeUserData = useMemo(() => ({
        nutritionPlanning: storePlanning,
        nutrition: nutritionMap,
        profile: profile
    }), [storePlanning, nutritionMap, profile]);
    const tdeeCalc = useMemo(() => calculateTDEEAndMacros(tdeeUserData), [tdeeUserData]);

    const updateDraft = (update: (value: NutritionPlanningDraft) => NutritionPlanningDraft) => {
        const witness = source.capture();
        if (!witness || !isCurrent(witness)) return;
        if (source.draft) {
            if (source.draft.initial.submitted || savingWitness.current) return;
            try {
                const values = update(durableValues.current ?? planning);
                // No React updater side effects: seal and read back before showing a new value.
                source.draft.write(values);
                durableValues.current = values;
                draftRevision.current++;
                setLocalPlanning({ witness, basis: undefined, values });
                setSave({ witness, status: 'device-draft' });
            } catch {
                void showAlert('Impossibile conservare la modifica sul dispositivo. La bozza precedente è conservata.');
            }
            return;
        }
        draftRevision.current++;
        setSave({ witness, status: 'unsaved' });
        // Functional updates compose edits without reviving a previous realm.
        setLocalPlanning(previous => ({
            witness,
            basis: previous && isCurrent(previous.witness) ? previous.basis : structuredClone(storePlanning),
            values: update(previous && isCurrent(previous.witness) ? previous.values : planning),
        }));
    };
    const handleUpdate = (field: keyof NutritionPlanningDraft, value: NutritionPlanningDraft[keyof NutritionPlanningDraft]) => {
        updateDraft(previous => ({ ...previous, [field]: value }));
    };

    const handleUpdateAvgMacros = (field: keyof NonNullable<NutritionPlanningDraft['avgMacros']>, value: string) => {
        updateDraft(previous => ({
            ...previous,
            avgMacros: { ...previous.avgMacros!, [field]: value },
        }));
    };

    const handleUpdateOnBoost = (field: keyof NonNullable<NutritionPlanningDraft['onBoost']>, value: string) => {
        updateDraft(previous => ({
            ...previous,
            onBoost: { ...previous.onBoost!, [field]: value },
        }));
    };

    const handleSave = async (e?: { preventDefault(): void }) => {
        if (e) e.preventDefault();
        if (savingWitness.current && isCurrent(savingWitness.current)) return;
        if (source.draft?.initial.submitted) return;
        if (source.draft && !source.draft.matchesBasis(source.data ?? {})) {
            await showAlert('La pianificazione attuale è cambiata. La bozza cifrata è conservata; nessun dato del server è stato sovrascritto.');
            return;
        }
        if (source.requireUnchangedBasis && activeDraft && localPlanning && !equal(localPlanning.basis, storePlanning)) {
            await showAlert('La pianificazione attuale è cambiata. Le modifiche non salvate restano nel modulo; confrontale prima di chiuderlo. Nessun dato del server è stato sovrascritto.');
            return;
        }

        const updatedPlanning = normalizeNutritionPlanningDraft(planning, latestWeight);
        if (!updatedPlanning) {
            await showAlert('Controlla i valori della pianificazione: giorni ON da 0 a 7, numeri validi, macro non negativi e variazioni ON non inferiori a -100%.');
            return;
        }

        const witness = source.capture();
        if (!witness || !isCurrent(witness)) {
            await showAlert('Pianificazione non disponibile per la sessione corrente.');
            return;
        }
        const revisionAtSubmit = draftRevision.current;
        savingWitness.current = witness;
        setSave({ witness, status: 'saving' });
        try {
            const operation = { type: 'nutrition-planning.replace', value: updatedPlanning, origin: 'user-edited' } as const;
            // Carry the editor's original basis to the transactional writer;
            // a fresh realm snapshot is not permission to overwrite that basis.
            const result = source.requireUnchangedBasis
                ? await source.dispatch(operation, { basis: structuredClone(activeDraft && localPlanning ? localPlanning.basis : storePlanning) })
                : await source.dispatch(operation);
            // A superseded Auth epoch must not clear the next session's edits or status.
            if (!isCurrent(witness)) return;
            if (draftRevision.current === revisionAtSubmit) {
                setLocalPlanning(null);
                setSave({ witness, status: result === 'local-pending' ? result : 'idle' });
            } else {
                setSave({ witness, status: 'unsaved' });
            }
        } catch {
            if (!isCurrent(witness)) return;
            setSave({ witness, status: source.draft ? 'device-draft' : 'unsaved' });
            // The draft remains editable, but must not be confused with a saved plan.
            await showAlert("Errore durante il salvataggio della pianificazione.");
        } finally {
            if (savingWitness.current === witness) savingWitness.current = null;
        }
    };

    return {
        planning, saveStatus: save && isCurrent(save.witness) ? save.status : source.draft?.initial.dirty ? 'device-draft' : 'idle',
        onMacrosCalc, offMacrosCalc, avgMacrosCalc, tdeeCalc,
        currentOnMacros, currentOffMacros,
        handleUpdate, handleUpdateAvgMacros, handleUpdateOnBoost, handleSave
    };
}
