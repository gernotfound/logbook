import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useKindeCandidateProfile } from '../../hooks/profile/useKindeCandidateProfile';
import { useProfileEditor } from '../../hooks/profile/useProfileEditor';
import { ACCOUNT_FITNESS_PROTOCOL } from '../../lib/auth/accountFitnessProtocol';
import type { KindeProfileDraft } from '../../lib/auth/kindeCandidateProfileDraft';
import { useDialogStore } from '../../store/useDialogStore';
import { KindeOnlineEditor } from '../UI/KindeOnlineEditor';
import DataBiometry from './DataBiometry';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Snapshot = Extract<Realm['state'], { phase: 'ready' }>['snapshot'];
type DraftSave = Awaited<ReturnType<Realm['saveProfileDraft']>>;

function OrdinaryBiometry({ realm }: { realm: Realm }) {
    const editor = useKindeCandidateProfile(realm);
    return realm.state.phase === 'ready' ? <DataBiometry editor={editor} /> : null;
}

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
        {draft.initial.submitted && <p role="status">Salvataggio da verificare. La bozza è conservata sul dispositivo.</p>}
        <fieldset disabled={draft.initial.submitted} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <DataBiometry editor={editor} />
        </fieldset>
        {draft.hasRetainedInput && <p role="status">Per i campi in conflitto sono visibili i dati attuali. La bozza precedente resta nella copia di recupero.</p>}
        {(editor.hasDeviceDraft || draft.initial.submitted || draft.hasRetainedInput) && <>
            {editor.hasDeviceDraft && !draft.initial.submitted && <p role="status">Bozza cifrata conservata su questo dispositivo. Salvataggio online non ancora confermato.</p>}
            <button type="button" className="btn" onClick={discard}>Elimina bozza locale</button>
        </>}
    </>;
}

/** The verified realm owns both the visible profile and its writer. */
export function KindeCandidateBiometry({ realm, isActive = true }: { realm: Realm; isActive?: boolean }) {
    if (ACCOUNT_FITNESS_PROTOCOL !== 4) return <OrdinaryBiometry realm={realm} />;
    if (!isActive || realm.state.phase !== 'ready') return null;
    const { snapshot } = realm.state;
    return <KindeOnlineEditor realm={realm} snapshot={snapshot} label="il profilo biometrico"
        open={active => active.openProfileDraft()} saveDraft={(active, draft) => active.saveProfileDraft(draft)}
        View={PersistedBiometry} />;
}
