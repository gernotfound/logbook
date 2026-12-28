import { KindeOnlineEditor } from '../UI/KindeOnlineEditor';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import type { KindePlanningDraft } from '../../lib/auth/kindeCandidatePlanningDraft';
import { useNutritionPlanningEditor } from '../../hooks/useNutritionPlanningEditor';
import { useConfirmedClose } from '../../hooks/useConfirmedClose';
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
    const cancel = useConfirmedClose(discard, () => true);
    return <>
        <NutritionPlanningForm editor={editor} />
        {editor.saveStatus === 'device-draft'
            && <button type="button" className="btn" onClick={() => { void cancel(); }}>Annulla</button>}
    </>;
}

export function KindeCandidateNutritionPlanning({ realm, isActive = true }: { realm: Realm; isActive?: boolean }) {
    if (!isActive || realm.state.phase !== 'ready') return null;
    const { snapshot } = realm.state;
    return <KindeOnlineEditor realm={realm} snapshot={snapshot} label="la pianificazione"
            open={active => active.openPlanningDraft()} saveDraft={(active, draft) => active.savePlanningDraft(draft)}
            View={PersistedPlanningForm} />;
}
