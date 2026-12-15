import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useKindeCandidateProfile } from '../../hooks/profile/useKindeCandidateProfile';
import { useProfileEditor } from '../../hooks/profile/useProfileEditor';
import { accountFitnessProtocol } from '../../lib/auth/accountFitnessProtocol';
import type { KindeProfileDraft } from '../../lib/auth/kindeCandidateProfileDraft';
import { useDialogStore } from '../../store/useDialogStore';
import { KindeOnlineEditor } from '../UI/KindeOnlineEditor';
import { KindeDeviceDraftRecovery } from '../UI/KindeDeviceDraftRecovery';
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
    save: (commit?: (realm: Realm, draft: KindeProfileDraft) => Promise<DraftSave>) => Promise<DraftSave>; discard: () => void;
}) {
    const showAlert = useDialogStore(state => state.showAlert);
    const editor = useProfileEditor({
        owner: snapshot.owner, profile: snapshot.data.profile, capture: realm.captureEditWitness,
        deviceDraft: draft, dispatch: async () => { await save(); },
    }, showAlert);
    const canReview = !draft.initial.submitted && draft.initialReview.some(entry => entry.basis !== entry.current);
    const inspect = () => {
        const entries = draft.reviewRecovery();
        const selected = entries.filter(entry => entry.status !== 'conflict');
        const conflicts = entries.filter(entry => entry.status === 'conflict');
        return {
            entries: selected,
            original: Object.fromEntries(entries.map(entry => [entry.field, entry.basis])),
            proposed: Object.fromEntries(entries.map(entry => [entry.field, entry.proposed])),
            current: Object.fromEntries(entries.map(entry => [entry.field, entry.current])),
            result: Object.fromEntries(entries.map(entry => [entry.field, entry.status === 'conflict' ? entry.current : entry.proposed])),
            retained: conflicts.length ? Object.fromEntries(conflicts.map(entry => [entry.field, entry.proposed])) : undefined,
            status: selected.length === 0 ? 'conflict' as const
                : selected.every(entry => entry.status === 'already-current') ? 'already-current' as const : 'available' as const,
        };
    };
    return <>
        {draft.initial.submitted && <p role="status">Salvataggio da verificare. La bozza è conservata sul dispositivo.</p>}
        <fieldset disabled={draft.initial.submitted} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <DataBiometry editor={editor} />
        </fieldset>
        {canReview && <KindeDeviceDraftRecovery scope={draft} label="profilo"
            inspect={inspect} current={() => !!realm.captureEditWitness()?.isCurrent()}
            apply={review => save((active, handle) => active.saveProfileDraft(handle, { kind: 'profile-recovery', entries: review.entries }))} />}
        {(editor.hasDeviceDraft || draft.initial.submitted) && <>
            {!draft.initial.submitted && <p role="status">Bozza cifrata conservata su questo dispositivo. Salvataggio online non ancora confermato.</p>}
            <button type="button" className="btn" onClick={discard}>Elimina bozza locale</button>
        </>}
    </>;
}

/** The verified realm owns both the visible profile and its writer. */
export function KindeCandidateBiometry({ realm, isActive = true }: { realm: Realm; isActive?: boolean }) {
    if (accountFitnessProtocol() !== 4) return <OrdinaryBiometry realm={realm} />;
    if (!isActive || realm.state.phase !== 'ready') return null;
    const { snapshot } = realm.state;
    return <KindeOnlineEditor realm={realm} snapshot={snapshot} label="il profilo biometrico"
        open={active => active.openProfileDraft()} saveDraft={(active, draft) => active.saveProfileDraft(draft)}
        View={PersistedBiometry} />;
}
