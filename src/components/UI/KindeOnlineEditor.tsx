import { useEffect, useRef, useState, type ComponentType } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useDialogStore } from '../../store/useDialogStore';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Snapshot = Extract<Realm['state'], { phase: 'ready' }>['snapshot'];
type DraftSave = Awaited<ReturnType<Realm['savePlanningDraft']>>;

export function KindeOnlineEditor<Draft extends { close: () => void; discard: () => void }>({
    realm, snapshot, open, saveDraft, View, label,
}: {
    realm: Realm; snapshot: Snapshot; open: (realm: Realm) => Promise<Draft>;
    saveDraft: (realm: Realm, draft: Draft) => Promise<DraftSave>;
    View: ComponentType<{ realm: Realm; snapshot: Snapshot; draft: Draft; save: () => Promise<DraftSave>; discard: () => void }>;
    label: string;
}) {
    const latest = useRef({ realm, open });
    const saving = useRef(false);
    const [opened, setOpened] = useState<{ snapshot: Snapshot; draft: Draft; isCurrent: () => boolean } | null>(null);
    const [error, setError] = useState<Snapshot | null>(null);
    const [retry, setRetry] = useState(0);
    const showConfirm = useDialogStore(state => state.showConfirm);
    const showAlert = useDialogStore(state => state.showAlert);
    useEffect(() => { latest.current = { realm, open }; }, [realm, open]);
    useEffect(() => {
        let cancelled = false;
        let handle: Draft | undefined;
        // A StrictMode cleanup must not start a second device-lock acquisition.
        queueMicrotask(() => {
            if (cancelled) return;
            void (async () => {
                const { realm: active, open: openCurrent } = latest.current;
                const witness = active.captureEditWitness();
                if (!witness?.isCurrent()) { setError(snapshot); return; }
                try {
                    handle = await openCurrent(active);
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
        ? <p role="alert">Impossibile aprire {label}. La bozza esistente è conservata. <button type="button" className="btn" onClick={() => { setError(null); setOpened(null); setRetry(value => value + 1); }}>Riprova</button></p>
        : <p role="status">Apertura in corso…</p>;
    const save = async () => {
        if (saving.current || !entry.isCurrent()) throw new Error('Sessione cambiata.');
        saving.current = true;
        try {
            return await saveDraft(realm, entry.draft);
        } finally { saving.current = false; }
    };
    const discard = async () => {
        if (saving.current || !entry.isCurrent()) return;
        if (!await showConfirm('Eliminare la bozza da questo dispositivo?') || !entry.isCurrent() || saving.current) return;
        try {
            entry.draft.discard();
            setOpened(null);
            setRetry(value => value + 1);
        } catch { if (entry.isCurrent()) await showAlert('Impossibile eliminare la bozza.'); }
    };
    return <View realm={realm} snapshot={snapshot} draft={entry.draft} save={save} discard={() => { void discard(); }} />;
}

