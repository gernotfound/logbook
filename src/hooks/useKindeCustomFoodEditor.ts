import { useState, type SetStateAction } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../contexts/auth/useKindeCandidateFitnessLifecycle';
import type { ActiveCustomFoodDraft, CustomFoodLocation, KindeCustomFoodDraft, CustomFoodRecoveryReview } from '../lib/auth/kindeCandidateCustomFoodDraft';
import { validateCustomFood } from '../lib/calc/nutrition';
import { customFoodValidationInput, emptyCustomFoodDraft, type CustomFoodDraft } from '../lib/nutrition/customFoodDraft';
import { useDialogStore } from '../store/useDialogStore';
import { useKindeOnlineEditor } from './useKindeOnlineEditor';
import type { Food } from '../types';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Snapshot = Extract<Realm['state'], { phase: 'ready' }>['snapshot'];

export function useKindeCustomFoodEditor(realm: Realm, snapshot: Snapshot | null, select: (location: CustomFoodLocation) => void) {
    const showAlert = useDialogStore(state => state.showAlert);
    const lease = useKindeOnlineEditor({
        realm, snapshot, open: active => active.openCustomFoodDraft(), saveDraft: (active, draft) => active.saveCustomFoodDraft(draft),
    });
    const handle = lease.entry?.draft;
    const [state, setState] = useState<{ handle: KindeCustomFoodDraft; active: ActiveCustomFoodDraft; visible: boolean } | null>(null);
    const visibleState = state?.handle === handle ? state : null;
    const active = handle ? visibleState?.active ?? handle.initial.active : null;
    const submitted = !!handle?.initial.submitted;
    const visible = !!active && !submitted && (visibleState?.visible ?? true);
    const current = () => !!lease.entry?.isCurrent() && !!realm.captureEditWitness()?.isCurrent();
    const start = (location: CustomFoodLocation, food?: Food) => {
        if (!handle || !current() || submitted) {
            void showAlert(submitted ? 'Salvataggio da verificare. La bozza è conservata.' : 'Editor alimento non ancora disponibile. Riprova.');
            return;
        }
        try {
            if (food && food.id == null) throw new Error('Alimento senza identificativo valido.');
            const next = handle.start(location, food?.id ?? undefined);
            setState({ handle, active: next, visible: true });
            select(next.location);
        } catch (error) { if (current()) void showAlert(error instanceof Error ? error.message : 'Impossibile aprire la bozza.'); }
    };
    const close = () => {
        if (!handle || !active || !current()) return;
        try {
            // Closing a modified form preserves evidence. A pristine form
            // has no unsaved user input and must not reserve the editor slot.
            if (!submitted && handle.discardPristine()) lease.reopen();
            else setState({ handle, active, visible: false });
            if (active.basis !== null && active.location === 'meals') select('archive');
        } catch { if (current()) void showAlert('Impossibile chiudere la bozza. Copia conservata.'); }
    };
    const setValues = (value: SetStateAction<CustomFoodDraft>) => {
        if (!handle || !active || !current() || submitted) return;
        try {
            const next = handle.write(typeof value === 'function' ? value(active.values) : value);
            setState({ handle, active: next, visible: true });
        } catch { if (current()) void showAlert('Impossibile conservare la modifica. La bozza precedente è conservata.'); }
    };
    const save = async (): Promise<boolean> => {
        const session = realm.captureEditWitness();
        if (!handle || !active || !current() || !session?.isCurrent() || submitted) return false;
        const validation = validateCustomFood(customFoodValidationInput(active.values));
        if (!validation.isValid || !validation.cleanData) {
            await showAlert('Attenzione: errori nei dati dell’alimento:\n' + Object.values(validation.errors).join('\n'));
            return false;
        }
        try {
            if (!handle.matchesBasis(snapshot?.data.customFoods)) {
                await showAlert('L’alimento è cambiato sul server. La bozza cifrata è conservata.');
                return false;
            }
            const result = await lease.save();
            if ((result.outcome.kind !== 'cloud-acknowledged' && result.outcome.kind !== 'local-only') || !result.draftCleared) return false;
            if (active.basis !== null && active.location === 'meals' && session.isCurrent()) select('archive');
            return true;
        } catch { if (current()) await showAlert('Errore durante il salvataggio dell’alimento.'); return false; }
    };
    const stale = !!active && !!snapshot && !!handle && !handle.matchesBasis(snapshot.data.customFoods);
    const recovery = handle && stale && !submitted ? {
        scope: handle, inspect: handle.reviewRecovery, current,
        apply: (review: CustomFoodRecoveryReview) => lease.save((realm, draft) => realm.saveCustomFoodDraft(draft, review)),
    } : null;
    return {
        recovery, stale, active, submitted, ready: !!handle, failed: lease.failed, reopen: lease.reopen, discard: lease.discard,
        start, close, save, setValues,
        values: active?.values ?? emptyCustomFoodDraft(),
        editingId: active && active.basis !== null ? active.id : null,
        visibleIn: (location: CustomFoodLocation) => visible && !stale && active?.location === location,
    };
}
