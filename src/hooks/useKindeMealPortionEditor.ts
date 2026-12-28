import { useState } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../contexts/auth/useKindeCandidateFitnessLifecycle';
import type { ActiveMealPortionDraft, KindeMealPortionDraft } from '../lib/auth/kindeCandidateMealPortionDraft';
import { matchesMealPortionBasis, mealPortionChanges, type MealPortionValues } from '../lib/nutrition/mealPortionDraft';
import { useDialogStore } from '../store/useDialogStore';
import { useKindeOnlineEditor } from './useKindeOnlineEditor';
import { confirmMealRemoval } from './confirmMealRemoval';
import type { LoggedMealItem } from '../types';
import { userMessage, DRAFT_CHANGE_FAILED, saveUnconfirmed } from '../lib/userMessage';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Snapshot = Extract<Realm['state'], { phase: 'ready' }>['snapshot'];

export function useKindeMealPortionEditor(realm: Realm, snapshot: Snapshot | null, date: string, selectDate: (date: string) => void) {
    const showAlert = useDialogStore(state => state.showAlert);
    const lease = useKindeOnlineEditor({
        realm, snapshot, open: active => active.openMealPortionDraft(), saveDraft: (active, draft) => active.saveMealPortionDraft(draft),
    });
    const handle = lease.entry?.draft;
    const [state, setState] = useState<{ handle: KindeMealPortionDraft; active: ActiveMealPortionDraft } | null>(null);
    const active = handle ? (state?.handle === handle ? state.active : handle.initial.active) : null;
    const stale = !!active && !!snapshot && !matchesMealPortionBasis(snapshot.data, active.date, active.basis);
    const current = () => !!lease.entry?.isCurrent() && !!realm.captureEditWitness()?.isCurrent();
    const visible = !!active && active.date === date;
    const start = (item: LoggedMealItem | null) => {
        if (!handle || !current()) {
            if (item) void showAlert('Il diario si sta ancora aprendo. Attendi qualche secondo e riprova.');
            return;
        }
        if (!item) {
            if (active) lease.discard();
            return;
        }
        try {
            const next = handle.start(date, item.id);
            setState({ handle, active: next });
        } catch (error) { if (current()) void showAlert(userMessage(error, 'Non è stato possibile aprire l’alimento. Riprova.')); }
    };
    const resume = () => {
        if (active && current()) selectDate(active.date);
    };
    const write = (values: MealPortionValues) => {
        if (!handle || !active || !current() || active.date !== date) return;
        try {
            const next = handle.write(values);
            setState({ handle, active: next });
        } catch { if (current()) void showAlert(DRAFT_CHANGE_FAILED); }
    };
    const save = async (removing = false) => {
        if (!handle || !active || !snapshot || !current() || stale || active.date !== date) return false;
        if (!removing && !mealPortionChanges(active.basis, active.values)) return false;
        if (removing && (!(await confirmMealRemoval(active.basis)) || !current())) return false;
        try {
            const result = await lease.save(removing ? (currentRealm, draft) => currentRealm.removeMealPortionDraft(draft) : undefined);
            return result.outcome.kind === 'cloud-acknowledged' && result.draftCleared;
        } catch { if (current()) await showAlert(saveUnconfirmed('del pasto')); return false; }
    };
    return {
        active, stale, ready: !!handle, failure: lease.failure,
        resume, start, save,
        item: visible ? active.basis : null,
        input: visible ? { values: active.values, readOnly: stale, write } : undefined,
    };
}
