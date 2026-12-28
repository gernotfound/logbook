import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useProfileEditor } from '../../hooks/profile/useProfileEditor';
import type { KindeProfileDraft } from '../../lib/auth/kindeCandidateProfileDraft';
import { useDialogStore } from '../../store/useDialogStore';
import { KindeOnlineEditor } from '../UI/KindeOnlineEditor';
import DataBiometry from './DataBiometry';
import { DRAFT_ONLY_HERE } from '../../lib/userMessage';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Snapshot = Extract<Realm['state'], { phase: 'ready' }>['snapshot'];
type DraftSave = Awaited<ReturnType<Realm['saveProfileDraft']>>;

function PersistedBiometry({ realm, snapshot, draft, save, discard }: {
    realm: Realm; snapshot: Snapshot; draft: KindeProfileDraft;
    save: () => Promise<DraftSave>; discard: () => void;
}) {
    const showAlert = useDialogStore(state => state.showAlert);
    const editor = useProfileEditor({
        owner: snapshot.owner, profile: snapshot.data.profile, capture: realm.captureEditWitness,
        deviceDraft: draft, dispatch: async () => { await save(); },
    }, showAlert);
    return <>
        <DataBiometry editor={editor} />
        {editor.hasDeviceDraft && <>
            <p role="status">{DRAFT_ONLY_HERE}</p>
            <button type="button" className="btn btn-danger" onClick={discard}>Elimina bozza locale</button>
        </>}
    </>;
}

/** The verified realm owns both the visible profile and its writer. */
export function KindeCandidateBiometry({ realm, isActive = true }: { realm: Realm; isActive?: boolean }) {
    if (!isActive || realm.state.phase !== 'ready') return null;
    const { snapshot } = realm.state;
    return <KindeOnlineEditor realm={realm} snapshot={snapshot} label="il profilo biometrico"
        open={active => active.openProfileDraft()} saveDraft={(active, draft) => active.saveProfileDraft(draft)}
        View={PersistedBiometry} />;
}
