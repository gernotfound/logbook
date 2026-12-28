import { useState } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../contexts/auth/useKindeCandidateFitnessLifecycle';
import { supplementFormMatches, supplementIntakeMatches, type KindeSupplementDraft, type SupplementDraftRecord } from '../lib/auth/kindeCandidateSupplementDraft';
import { EMPTY_SUPPLEMENT_FORM, validateSupplementForm, parseOptionalDose, type SupplementEditorFormValues } from '../lib/nutrition/supplementDraft';
import { useDialogStore } from '../store/useDialogStore';
import { useKindeOnlineEditor } from './useKindeOnlineEditor';
import type { Supplement } from '../types';
import { userMessage, DRAFT_CHANGE_FAILED, saveUnconfirmed } from '../lib/userMessage';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Snapshot = Extract<Realm['state'], { phase: 'ready' }>['snapshot'];

export function useKindeSupplementEditor(realm: Realm, snapshot: Snapshot | null, date: string) {
    const showAlert = useDialogStore(state => state.showAlert);
    const showConfirm = useDialogStore(state => state.showConfirm);
    const lease = useKindeOnlineEditor({
        realm, snapshot, open: active => active.openSupplementDraft(), saveDraft: (active, draft) => active.saveSupplementDraft(draft),
    });
    const handle = lease.entry?.draft;
    const [state, setState] = useState<{ handle: KindeSupplementDraft; record: SupplementDraftRecord; formVisible: boolean } | null>(null);
    const local = state?.handle === handle ? state : null;
    const record = handle ? local?.record ?? handle.initial : null;
    const form = record?.form;
    const staleForm = !!form && !!snapshot && !supplementFormMatches(form, snapshot.data);
    const formVisible = !!form && !staleForm && (local?.formVisible ?? true);
    const current = () => !!lease.entry?.isCurrent() && !!realm.captureEditWitness()?.isCurrent();
    const update = (operation: (draft: KindeSupplementDraft) => SupplementDraftRecord, visible = formVisible) => {
        if (!handle || !current()) return false;
        try { setState({ handle, record: operation(handle), formVisible: visible }); return true; }
        catch (error) { if (current()) void showAlert(userMessage(error, DRAFT_CHANGE_FAILED)); return false; }
    };
    const openForm = (supplement?: Supplement) => {
        if (!handle || !current()) { void showAlert('Il diario si sta ancora aprendo. Attendi qualche secondo e riprova.'); return; }
        update(draft => draft.startForm(supplement?.id), true);
    };
    const closeForm = () => {
        update(draft => draft.closePristineForm(), false);
    };
    const changeForm = (field: keyof SupplementEditorFormValues, value: string) => { update(draft => draft.writeForm(field, value), true); };
    const save = async () => {
        if (!form || !current() || staleForm) return;
        const validation = validateSupplementForm(form.values);
        if (!validation.ok) { await showAlert(validation.message); return; }
        try { await lease.save(); }
        catch { if (current()) await showAlert(saveUnconfirmed('dell’integratore')); }
    };
    const changeQuickInput = (id: string, amount: string) => { update(draft => draft.writeIntake(date, id, amount)); };
    const recordIntake = async (supplement: Supplement) => {
        if (!handle || !snapshot || !current()) return;
        const entry = record?.intakes.find(item => item.date === date && item.basis.id === supplement.id);
        if (entry && !supplementIntakeMatches(entry, snapshot.data)) return;
        const amount = parseOptionalDose(entry?.amount ?? supplement.portion?.toString() ?? '');
        if (amount == null) { await showAlert('Inserisci una quantità valida da assumere.'); return; }
        if (!update(draft => draft.ensureIntake(date, supplement.id))) return;
        try { await lease.save((active, draft) => active.saveSupplementIntakeDraft(draft, {
            kind: 'supplement-intake', date, supplementId: supplement.id,
        })); }
        catch { if (current()) await showAlert(saveUnconfirmed('dell’assunzione')); }
    };
    const confirmDiscard = async (action: (draft: KindeSupplementDraft) => SupplementDraftRecord) => {
        if (!handle || !current()) return;
        if (await showConfirm('Eliminare questa bozza da questo dispositivo?') && current()) update(action);
    };
    const quickInputs: Record<string, string> = Object.create(null);
    const entries = (record?.intakes ?? []).map(entry => ({
        ...entry, stale: !!snapshot && !supplementIntakeMatches(entry, snapshot.data),
    }));
    for (const entry of entries) if (entry.date === date && !entry.stale) quickInputs[entry.basis.id] = entry.amount;
    return {
        ready: !!handle, failed: lease.failed, reopen: lease.reopen,
        form, formVisible, staleForm, entries,
        editor: {
            showForm: formVisible, editing: !!form?.basis, form: form?.values ?? EMPTY_SUPPLEMENT_FORM,
            saving: !handle || staleForm, quickInputs,
            openForm, closeForm, save, changeForm, changeQuickInput, recordIntake,
        },
        intakeInputDisabled: !handle,
        intakeDisabled: (id: string) => !handle || entries.some(entry => entry.date === date && entry.basis.id === id && entry.stale),
        discardForm: async () => { if (form) await confirmDiscard(draft => draft.discardForm(form)); },
        discardIntake: async (id: string) => {
            const expected = record?.intakes.find(item => item.id === id);
            if (expected) await confirmDiscard(draft => draft.discardIntake(expected));
        },
    };
}
