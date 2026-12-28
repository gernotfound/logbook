import { useRef, useState } from 'react';
import { KindeDraftDiscarded } from '../../lib/auth/kindeCandidateCatalogDraft';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useKindeSnapshotEditor } from '../../hooks/useKindeSnapshotEditor';
import { ActivityCardioSection, type ActivityCardioProps } from './activity/ActivityCardioSection';
import type { ActivityEditorAccess } from './KindeCandidateActivity';
import { EMPTY_CARDIO_DRAFT, prepareCardioSessionFields } from '../../lib/activityCardioForm';
import type { KindeCardioDraft } from '../../lib/auth/kindeCandidateCardioDraft';
import { useDialogStore } from '../../store/useDialogStore';
import type { CardioSession } from '../../types';
import { leaveAccountEditor } from '../UI/leaveAccountEditor';
import { DRAFT_NOT_ONLINE, INPUT_NOT_STORED } from '../../lib/userMessage';
import { removeUnreadableInput } from '../../hooks/removeUnreadableInput';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Editor = { draft: KindeCardioDraft; isCurrent: () => boolean };

export function KindeCandidateCardio({ realm, date, sessions, access }: {
    realm: Realm;
    date: string;
    sessions?: CardioSession[];
    access: ActivityEditorAccess;
}) {
    const [editor, setEditor] = useKindeSnapshotEditor<Editor>(realm.state);
    const [values, setValues] = useState(EMPTY_CARDIO_DRAFT);
    const currentValues = useRef(values);
    const [opening, setOpening] = useState(false);
    const [blocked, setBlocked] = useState(false);
    const showAlert = useDialogStore(state => state.showAlert);
    const showConfirm = useDialogStore(state => state.showConfirm);
    const displayed = [...(sessions ?? [])].sort((a, b) =>
        (a.startedAt ?? Number.MAX_SAFE_INTEGER) - (b.startedAt ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id));

    const status = blocked ? INPUT_NOT_STORED : null;

    const open = async (id: string | null) => {
        const witness = realm.captureEditWitness();
        if (!witness?.isCurrent() || !access.claim()) return;
        setOpening(true);
        let opened = false;
        try {
            const draft = await realm.openCardioDraft(date, id);
            if (!witness.isCurrent()) { draft.close(); return; }
            setEditor({ draft, isCurrent: witness.isCurrent });
            currentValues.current = draft.initial.values;
            setValues(draft.initial.values);
            setBlocked(false);
            opened = true;
        } catch (reason) {
            if (await removeUnreadableInput(realm, reason, witness.isCurrent)) return;
            if (!(reason instanceof KindeDraftDiscarded) && witness.isCurrent()) await showAlert('Non è stato possibile aprire la sessione. Potresti averne già una lasciata a metà per quel giorno: premi «Aggiungi cardio» per ritrovarla.');
        } finally {
            setOpening(false);
            if (!opened) access.release();
        }
    };
    const setCardioField: ActivityCardioProps['setCardioField'] = (field, value) => {
        if (!editor?.isCurrent() || status) return;
        const next = { ...currentValues.current, [field]: value };
        try {
            editor.draft.write(next);
            currentValues.current = next;
            setValues(next);
        } catch { setBlocked(true); }
    };
    const close = () => {
        setEditor(null);
        access.release();
        return true;
    };
    const cancel = () => {
        if (editor) leaveAccountEditor(editor, blocked);
        return close();
    };
    const save = async () => {
        if (!editor?.isCurrent() || status) return false;
        const prepared = prepareCardioSessionFields(currentValues.current, date);
        if (!prepared.ok) { await showAlert(prepared.message); return false; }
        try {
            await realm.saveCardioDraft(editor.draft);
            editor.draft.close();
            return close();
        } catch {
            if (editor.isCurrent()) await showAlert(DRAFT_NOT_ONLINE);
            return false;
        }
    };
    const remove = async (id: string) => {
        const witness = realm.captureEditWitness();
        const expected = displayed.find(item => item.id === id);
        if (!expected || !witness?.isCurrent() || !access.claim()) return false;
        try {
            if (!(await showConfirm('Eliminare questa sessione cardio?')) || !witness.isCurrent()) return false;
            await realm.submit({ type: 'cardio-session.delete', date, sessionId: id, expected });
            return true;
        } catch {
            if (witness.isCurrent()) await showAlert('Non è certo che la sessione cardio sia stata rimossa. Controlla e riprova.');
            return false;
        } finally { access.release(); }
    };

    return <ActivityCardioSection disabled={access.disabled || opening} accountDraft={{ status }} activity={{
        cardioForm: values,
        cardioSessions: displayed,
        editingCardioId: editor ? editor.draft.initial.sessionId ?? '/new' : null,
        isCreatingCardio: editor?.draft.initial.sessionId === null,
        startNewCardio: () => { void open(null); },
        editCardio: id => { void open(id); },
        deleteCardio: remove,
        setCardioField,
        cancelCardio: cancel,
        saveCardio: save,
    }} />;
}
