import equal from 'fast-deep-equal';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { accountFitnessProtocol } from '../../lib/auth/accountFitnessProtocol';
import { useNutritionPlanningEditor } from '../../hooks/useNutritionPlanningEditor';
import { useDialogStore } from '../../store/useDialogStore';
import { NutritionPlanningForm } from './NutritionPlanningForm';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;

/** Candidate-only view. The parent owns opening and reconciling the Kinde realm. */
export function KindeCandidateNutritionPlanning({ realm }: { realm: Realm }) {
    const showAlert = useDialogStore(state => state.showAlert);
    const state = realm.state;
    const snapshot = state.phase === 'ready' ? state.snapshot : null;
    const editor = useNutritionPlanningEditor({
        owner: snapshot?.owner ?? null,
        requireUnchangedBasis: accountFitnessProtocol() === 4,
        data: snapshot?.data,
        capture: realm.captureEditWitness,
        dispatch: async (operation, expected) => {
            const outcome = expected
                ? await realm.submit(operation, data => equal(data.nutritionPlanning, expected.basis))
                : await realm.submit(operation);
            return outcome.kind === 'local-pending' ? 'local-pending' : 'durable';
        },
    }, showAlert);

    if (state.phase !== 'ready') return null;
    return <NutritionPlanningForm editor={editor} />;
}
