import type { ComponentType } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useKindeOnlineEditor } from '../../hooks/useKindeOnlineEditor';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Snapshot = Extract<Realm['state'], { phase: 'ready' }>['snapshot'];
type DraftSave = Awaited<ReturnType<Realm['savePlanningDraft']>>;

export function KindeOnlineEditor<Draft extends { close: () => void; discard: () => void }>({
    realm, snapshot, open, saveDraft, View, label,
}: {
    realm: Realm; snapshot: Snapshot; open: (realm: Realm) => Promise<Draft>;
    saveDraft: (realm: Realm, draft: Draft) => Promise<DraftSave>;
    View: ComponentType<{ realm: Realm; snapshot: Snapshot; draft: Draft; save: (commit?: (realm: Realm, draft: Draft) => Promise<DraftSave>) => Promise<DraftSave>; discard: (ask?: boolean) => void }>;
    label: string;
}) {
    const { entry, closing, failed, reopen, save, discard } = useKindeOnlineEditor({ realm, snapshot, open, saveDraft });
    const visible = entry ?? closing;
    if (!visible) return failed
        ? <p role="alert">Non è stato possibile aprire {label}. Se avevi scritto qualcosa, è ancora su questo dispositivo. <button type="button" className="btn" onClick={reopen}>Riprova</button></p>
        : <p role="status">Apertura in corso…</p>;
    return <div key={visible.id} inert={!entry} aria-busy={!entry}>
        <View realm={realm} snapshot={visible.snapshot} draft={visible.draft} save={save} discard={ask => { void discard(ask); }} />
    </div>;
}
