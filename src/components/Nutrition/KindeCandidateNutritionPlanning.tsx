import { useEffect, useRef, useState } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { accountFitnessProtocol } from '../../lib/auth/accountFitnessProtocol';
import type { KindePlanningDraft } from '../../lib/auth/kindeCandidatePlanningDraft';
import { useNutritionPlanningEditor } from '../../hooks/useNutritionPlanningEditor';
import { useDialogStore } from '../../store/useDialogStore';
import { NutritionPlanningForm } from './NutritionPlanningForm';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Snapshot = Extract<Realm['state'], { phase: 'ready' }>['snapshot'];

function OrdinaryPlanning({ realm }: { realm: Realm }) {
    const showAlert = useDialogStore(state => state.showAlert);
    const snapshot = realm.state.phase === 'ready' ? realm.state.snapshot : null;
    const editor = useNutritionPlanningEditor({
        owner: snapshot?.owner ?? null, data: snapshot?.data, capture: realm.captureEditWitness,
        dispatch: async operation => (await realm.submit(operation)).kind === 'local-pending' ? 'local-pending' : 'durable',
    }, showAlert);
    return snapshot ? <NutritionPlanningForm editor={editor} /> : null;
}

function PersistedPlanningForm({ realm, snapshot, draft, onSave, onDiscard }: {
    realm: Realm; snapshot: Snapshot; draft: KindePlanningDraft;
    onSave: () => Promise<'durable' | 'local-pending'>; onDiscard: () => void;
}) {
    const showAlert = useDialogStore(state => state.showAlert);
    const editor = useNutritionPlanningEditor({
        owner: snapshot.owner, data: snapshot.data, capture: realm.captureEditWitness, draft, dispatch: onSave,
    }, showAlert);
    return <>
        {draft.initial.submitted && <p role="status">Salvataggio da verificare. La bozza è conservata sul dispositivo.</p>}
        <fieldset disabled={draft.initial.submitted} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <NutritionPlanningForm editor={editor} />
        </fieldset>
        {(editor.saveStatus === 'device-draft' || draft.initial.submitted)
            && <button type="button" className="btn" onClick={onDiscard}>Elimina bozza locale</button>}
    </>;
}

function OnlinePlanning({ realm, snapshot }: { realm: Realm; snapshot: Snapshot }) {
    const latestRealm = useRef(realm);
    const saving = useRef(false);
    const [opened, setOpened] = useState<{ snapshot: Snapshot; draft: KindePlanningDraft; isCurrent: () => boolean } | null>(null);
    const [error, setError] = useState<Snapshot | null>(null);
    const [retry, setRetry] = useState(0);
    const showConfirm = useDialogStore(state => state.showConfirm);
    const showAlert = useDialogStore(state => state.showAlert);
    useEffect(() => { latestRealm.current = realm; }, [realm]);
    useEffect(() => {
        let cancelled = false;
        let handle: KindePlanningDraft | undefined;
        // A StrictMode cleanup must not start a second device-lock acquisition.
        queueMicrotask(() => {
            if (cancelled) return;
            void (async () => {
                const active = latestRealm.current;
                const witness = active.captureEditWitness();
                if (!witness?.isCurrent()) { setError(snapshot); return; }
                try {
                    handle = await active.openPlanningDraft();
                    if (cancelled || !witness.isCurrent()) { handle.close(); return; }
                    setOpened({ snapshot, draft: handle, isCurrent: witness.isCurrent });
                    setError(null);
                } catch {
                    if (!cancelled) setError(snapshot);
                }
            })();
        });
        return () => {
            cancelled = true;
            // A save owns its draft until the atomic marker/receipt path settles.
            if (!saving.current) handle?.close();
        };
    }, [snapshot, retry]);
    const entry = opened?.snapshot === snapshot && opened.isCurrent() && error !== snapshot ? opened : null;
    if (!entry) return error === snapshot
        ? <p role="alert">Impossibile aprire la pianificazione. La bozza esistente è conservata. <button type="button" className="btn" onClick={() => { setError(null); setOpened(null); setRetry(value => value + 1); }}>Riprova</button></p>
        : <p role="status">Apertura pianificazione…</p>;
    const save = async () => {
        if (saving.current || !entry.isCurrent()) throw new Error('Sessione cambiata.');
        saving.current = true;
        try {
            const result = await realm.savePlanningDraft(entry.draft);
            return result.outcome.kind === 'local-pending' ? 'local-pending' as const : 'durable' as const;
        } finally { saving.current = false; }
    };
    const discard = async () => {
        if (saving.current || !entry.isCurrent()) return;
        if (!await showConfirm('Eliminare la bozza di pianificazione da questo dispositivo?') || !entry.isCurrent() || saving.current) return;
        try {
            entry.draft.discard();
            setOpened(null);
            setRetry(value => value + 1);
        } catch { if (entry.isCurrent()) await showAlert('Impossibile eliminare la bozza.'); }
    };
    return <PersistedPlanningForm realm={realm} snapshot={snapshot} draft={entry.draft} onSave={save} onDiscard={() => { void discard(); }} />;
}

export function KindeCandidateNutritionPlanning({ realm, isActive = true }: { realm: Realm; isActive?: boolean }) {
    if (accountFitnessProtocol() !== 4) return <OrdinaryPlanning realm={realm} />;
    return isActive && realm.state.phase === 'ready'
        ? <OnlinePlanning realm={realm} snapshot={realm.state.snapshot} /> : null;
}
