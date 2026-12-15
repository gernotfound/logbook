import { KindeOnlineEditor } from '../UI/KindeOnlineEditor';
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

export function KindeCandidateNutritionPlanning({ realm, isActive = true }: { realm: Realm; isActive?: boolean }) {
    if (accountFitnessProtocol() !== 4) return <OrdinaryPlanning realm={realm} />;
    if (!isActive || realm.state.phase !== 'ready') return null;
    const { snapshot } = realm.state;
    return <KindeOnlineEditor realm={realm} snapshot={snapshot} label="la pianificazione"
            open={active => active.openPlanningDraft()} saveDraft={(active, draft) => active.savePlanningDraft(draft)}
            render={(draft, save, discard) => <PersistedPlanningForm realm={realm}
                snapshot={snapshot}
                draft={draft} onSave={async () => (await save()).outcome.kind === 'local-pending' ? 'local-pending' : 'durable'}
                onDiscard={discard} />} />;
}
