import { useState } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../contexts/auth/useKindeCandidateFitnessLifecycle';
import type { ActiveMealPortionDraft, KindeMealPortionDraft, MealPortionRecoveryReview } from '../lib/auth/kindeCandidateMealPortionDraft';
import { matchesMealPortionBasis, mealPortionChanges, type MealPortionValues } from '../lib/nutrition/mealPortionDraft';
import { useDialogStore } from '../store/useDialogStore';
import { useKindeOnlineEditor } from './useKindeOnlineEditor';
import type { LoggedMealItem } from '../types';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Snapshot = Extract<Realm['state'], { phase: 'ready' }>['snapshot'];

export function useKindeMealPortionEditor(realm: Realm, snapshot: Snapshot | null, date: string, selectDate: (date: string) => void) {
    const showAlert = useDialogStore(state => state.showAlert);
    const lease = useKindeOnlineEditor({
        realm, snapshot, open: active => active.openMealPortionDraft(), saveDraft: (active, draft) => active.saveMealPortionDraft(draft),
    });
    const handle = lease.entry?.draft;
    const [state, setState] = useState<{ handle: KindeMealPortionDraft; active: ActiveMealPortionDraft; visible: boolean } | null>(null);
    const local = state?.handle === handle ? state : null;
    const active = handle ? local?.active ?? handle.initial.active : null;
    const submitted = !!handle?.initial.submitted;
    const stale = !!active && !!snapshot && !matchesMealPortionBasis(snapshot.data, active.date, active.basis);
    const current = () => !!lease.entry?.isCurrent() && !!realm.captureEditWitness()?.isCurrent();
    const visible = !!active && active.date === date && (local?.visible ?? true);
    const start = (item: LoggedMealItem | null) => {
        if (!handle || !current()) {
            if (item) void showAlert('Editor porzione non ancora disponibile. Riprova.');
            return;
        }
        if (!item) {
            if (!active) return;
            try {
                if (!submitted && handle.discardPristine()) { lease.reopen(); return; }
                setState({ handle, active, visible: false });
            } catch { if (current()) void showAlert('Impossibile chiudere la bozza. Copia conservata.'); }
            return;
        }
        if (submitted) {
            void showAlert('Salvataggio da verificare. La bozza è conservata.');
            return;
        }
        try {
            const next = handle.start(date, item.id);
            setState({ handle, active: next, visible: true });
        } catch (error) { if (current()) void showAlert(error instanceof Error ? error.message : 'Impossibile aprire la bozza.'); }
    };
    const resume = () => {
        if (!handle || !active || !current()) return;
        setState({ handle, active, visible: true });
        selectDate(active.date);
    };
    const write = (values: MealPortionValues) => {
        if (!handle || !active || !current() || submitted || active.date !== date) return;
        try {
            const next = handle.write(values);
            setState({ handle, active: next, visible: true });
        } catch { if (current()) void showAlert('Impossibile conservare la modifica. La bozza precedente è conservata.'); }
    };
    const save = async (removing = false) => {
        if (!handle || !active || !snapshot || !current() || submitted || active.date !== date) return false;
        if (!removing && !mealPortionChanges(active.basis, active.values)) return false;
        try {
            if (!handle.matchesBasis(snapshot.data)) {
                await showAlert('Il pasto è cambiato sul server. La bozza cifrata è conservata.');
                return false;
            }
            const result = await lease.save(removing ? (currentRealm, draft) => currentRealm.removeMealPortionDraft(draft) : undefined);
            return result.outcome.kind === 'cloud-acknowledged' && result.draftCleared;
        } catch { if (current()) await showAlert('Errore durante il salvataggio del pasto.'); return false; }
    };
    const recovery = handle && stale && !submitted ? {
        scope: handle, inspect: handle.reviewRecovery, current,
        apply: (review: MealPortionRecoveryReview) => lease.save((activeRealm, draft) => activeRealm.saveMealPortionDraft(draft, review)),
    } : null;
    return {
        recovery, active, submitted, stale, ready: !!handle, failed: lease.failed, reopen: lease.reopen, discard: lease.discard,
        resume, start, save,
        item: visible ? active.basis : null,
        input: visible ? { values: active.values, submitted, readOnly: stale, write } : undefined,
    };
}
