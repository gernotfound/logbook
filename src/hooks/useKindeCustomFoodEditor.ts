import { useState, type SetStateAction } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../contexts/auth/useKindeCandidateFitnessLifecycle';
import { customFoodMatches, type ActiveCustomFoodDraft, type CustomFoodLocation, type KindeCustomFoodDraft } from '../lib/auth/kindeCandidateCustomFoodDraft';
import { validateCustomFood } from '../lib/calc/nutrition';
import { customFoodValidationInput, emptyCustomFoodDraft, type CustomFoodDraft } from '../lib/nutrition/customFoodDraft';
import { useDialogStore } from '../store/useDialogStore';
import { useKindeOnlineEditor } from './useKindeOnlineEditor';
import type { Food } from '../types';
import { userMessage, DRAFT_CHANGE_FAILED, saveUnconfirmed } from '../lib/userMessage';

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
    const visible = !!active && (visibleState?.visible ?? true);
    const stale = !!active && !!snapshot && !customFoodMatches(active, snapshot.data.customFoods);
    const current = () => !!lease.entry?.isCurrent() && !!realm.captureEditWitness()?.isCurrent();
    const start = (location: CustomFoodLocation, food?: Food) => {
        if (!handle || !current()) {
            void showAlert('Il diario si sta ancora aprendo. Attendi qualche secondo e riprova.');
            return;
        }
        try {
            if (food && food.id == null) throw new Error('Alimento senza identificativo valido.');
            const next = handle.start(location, food?.id ?? undefined);
            setState({ handle, active: next, visible: true });
            select(next.location);
        } catch (error) { if (current()) void showAlert(userMessage(error, 'Non è stato possibile aprire l’alimento. Riprova.')); }
    };
    const close = () => {
        if (!handle || !active || !current()) return;
        try {
            // Closing a modified form preserves evidence. A pristine form
            // has no unsaved user input and must not reserve the editor slot.
            if (handle.discardPristine()) lease.reopen();
            else setState({ handle, active, visible: false });
            if (active.basis !== null && active.location === 'meals') select('archive');
        } catch { if (current()) void showAlert('Non è stato possibile chiudere la bozza: è ancora su questo dispositivo. Riprova.'); }
    };
    const setValues = (value: SetStateAction<CustomFoodDraft>) => {
        if (!handle || !active || !current()) return;
        try {
            const next = handle.write(typeof value === 'function' ? value(active.values) : value);
            setState({ handle, active: next, visible: true });
        } catch { if (current()) void showAlert(DRAFT_CHANGE_FAILED); }
    };
    const save = async (): Promise<boolean> => {
        const session = realm.captureEditWitness();
        if (!handle || !active || !current() || !session?.isCurrent() || stale) return false;
        const validation = validateCustomFood(customFoodValidationInput(active.values));
        if (!validation.isValid || !validation.cleanData) {
            await showAlert('Attenzione: errori nei dati dell’alimento:\n' + Object.values(validation.errors).join('\n'));
            return false;
        }
        try {
            const result = await lease.save();
            if ((result.outcome.kind !== 'cloud-acknowledged' && result.outcome.kind !== 'local-only') || !result.draftCleared) return false;
            if (active.basis !== null && active.location === 'meals' && session.isCurrent()) select('archive');
            return true;
        } catch { if (current()) await showAlert(saveUnconfirmed('dell’alimento')); return false; }
    };
    return {
        stale, active, ready: !!handle, failed: lease.failed, reopen: lease.reopen, discard: lease.discard,
        start, close, save, setValues,
        values: active?.values ?? emptyCustomFoodDraft(),
        editingId: active && active.basis !== null ? active.id : null,
        visibleIn: (location: CustomFoodLocation) => visible && !stale && active?.location === location,
    };
}
