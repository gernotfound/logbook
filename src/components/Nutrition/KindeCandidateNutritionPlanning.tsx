import { KindeOnlineEditor } from '../UI/KindeOnlineEditor';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import type { KindePlanningDraft } from '../../lib/auth/kindeCandidatePlanningDraft';
import { useNutritionPlanningEditor } from '../../hooks/useNutritionPlanningEditor';
import { useDialogStore } from '../../store/useDialogStore';
import { NutritionPlanningForm } from './NutritionPlanningForm';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Snapshot = Extract<Realm['state'], { phase: 'ready' }>['snapshot'];

function PersistedPlanningForm({ realm, snapshot, draft, save, discard }: {
    realm: Realm; snapshot: Snapshot; draft: KindePlanningDraft;
    save: () => ReturnType<Realm['savePlanningDraft']>; discard: () => void;
}) {
    const showAlert = useDialogStore(state => state.showAlert);
    const editor = useNutritionPlanningEditor({
        owner: snapshot.owner, data: snapshot.data, capture: realm.captureEditWitness, draft,
        dispatch: async () => (await save()).outcome.kind === 'local-pending' ? 'local-pending' : 'durable',
    }, showAlert);
    return <>
        {draft.initial.submitted && <p role="status">Salvataggio da verificare. La bozza è conservata sul dispositivo.</p>}
        <fieldset disabled={draft.initial.submitted} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <NutritionPlanningForm editor={editor} />
        </fieldset>
        {(editor.saveStatus === 'device-draft' || draft.initial.submitted)
            && <button type="button" className="btn" onClick={discard}>Elimina bozza locale</button>}
    </>;
}

export function KindeCandidateNutritionPlanning({ realm, isActive = true }: { realm: Realm; isActive?: boolean }) {
    if (!isActive || realm.state.phase !== 'ready') return null;
    const { snapshot } = realm.state;
    return <KindeOnlineEditor realm={realm} snapshot={snapshot} label="la pianificazione"
            open={active => active.openPlanningDraft()} saveDraft={(active, draft) => active.savePlanningDraft(draft)}
            View={PersistedPlanningForm} />;
}
