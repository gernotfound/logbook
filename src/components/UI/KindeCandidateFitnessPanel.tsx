import { useId, useState, type ReactNode } from 'react';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { KindeCandidateBiometry } from '../Data/KindeCandidateBiometry';
import { KindeCandidateMeasurementHistory } from '../Data/KindeCandidateMeasurementHistory';
import { KindeCandidateMeasurements } from '../Data/KindeCandidateMeasurements';
import { KindeCandidateSleep } from '../Data/KindeCandidateSleep';
import { KindeCandidateActivity } from '../Data/KindeCandidateActivity';
import { KindeCandidateNutritionMeals } from '../Nutrition/KindeCandidateNutritionMeals';
import { KindeCandidateNutritionPlanning } from '../Nutrition/KindeCandidateNutritionPlanning';
import { KindeCandidateJournalStatus } from './KindeCandidateJournalStatus';
import { KindeCandidateTrainingHistory } from '../Training/KindeCandidateTrainingHistory';
import { KindeCandidateTrainingCycles } from '../Training/KindeCandidateTrainingCycles';
import { KindeCandidateRoutines } from '../Training/KindeCandidateRoutines';
import { KindeCandidateExercises } from '../Training/KindeCandidateExercises';
import { KindeCandidateWorkout } from '../Training/KindeCandidateWorkout';
import SubNav from './SubNav';

type Session = ReturnType<typeof useKindeAccountSession>;
const SECTIONS = [
    { id: 'training', label: 'Allenamento' },
    { id: 'nutrition', label: 'Nutrizione' },
    { id: 'data', label: 'Dati' },
] as const;
type Section = typeof SECTIONS[number]['id'];

/** Mounted only by the isolated account entry after consent. */
export function KindeCandidateFitnessPanel({ session, management }: { session: Session; management: ReactNode }) {
    const realm = useKindeCandidateFitnessLifecycle({ session, enabled: !session.busy });
    const [failed, setFailed] = useState(false);
    const [section, setSection] = useState<Section>('training');
    const navigationId = useId();
    const { phase } = realm.state;
    const run = (action: () => Promise<void>) => {
        setFailed(false);
        void action().catch(() => setFailed(true));
    };

    return (
        <section aria-label="Archivio account cifrato">
            {phase === 'closed' ? (
                <>
                    <button type="button" className="btn btn-primary" disabled={session.busy}
                        onClick={() => run(realm.open)}>Apri archivio account</button>
                    {management}
                </>
            ) : (
                <>
                    {phase === 'opening' && <p role="status">Verifica dell’archivio in corso…</p>}
                    {phase === 'recheck-required' && (
                        <button type="button" className="btn btn-primary" onClick={() => run(realm.recheck)}>
                            Verifica salvataggio
                        </button>
                    )}
                    {phase !== 'opening' && (
                        <button type="button" className="btn" onClick={() => {
                            setFailed(false);
                            realm.suspend();
                        }}>Torna alla gestione account</button>
                    )}
                    <KindeCandidateJournalStatus state={realm.state} />
                    {phase === 'ready' && <SubNav id={navigationId}
                        label="Sezioni archivio account" items={SECTIONS}
                        value={section} onChange={setSection} />}
                    {phase !== 'unavailable' && <>
                        {/* Section changes preserve all editors. During receipt recheck,
                            preserve only the original mounted components that retain
                            device drafts or nested tabs; others must reset pending UI. */}
                        <div id={`${navigationId}-panel-training`} role="tabpanel"
                            aria-labelledby={`${navigationId}-tab-training`}
                            style={{ display: phase === 'ready' && section === 'training' ? 'block' : 'none' }}>
                            <KindeCandidateWorkout realm={realm} />
                            {phase === 'ready' && <KindeCandidateTrainingHistory realm={realm} />}
                            {phase === 'ready' && <KindeCandidateTrainingCycles realm={realm} />}
                            {phase === 'ready' && <KindeCandidateRoutines realm={realm} />}
                            {phase === 'ready' && <KindeCandidateExercises realm={realm} />}
                        </div>
                        <div id={`${navigationId}-panel-nutrition`} role="tabpanel"
                            aria-labelledby={`${navigationId}-tab-nutrition`}
                            style={{ display: phase === 'ready' && section === 'nutrition' ? 'block' : 'none' }}>
                            {phase === 'ready' && <KindeCandidateNutritionPlanning realm={realm} />}
                            <KindeCandidateNutritionMeals realm={realm} />
                        </div>
                        <div id={`${navigationId}-panel-data`} role="tabpanel"
                            aria-labelledby={`${navigationId}-tab-data`}
                            style={{ display: phase === 'ready' && section === 'data' ? 'block' : 'none' }}>
                            <KindeCandidateBiometry realm={realm} />
                            {phase === 'ready' && <KindeCandidateMeasurements realm={realm} />}
                            {phase === 'ready' && <KindeCandidateMeasurementHistory realm={realm} />}
                            {phase === 'ready' && <KindeCandidateSleep realm={realm} />}
                            <KindeCandidateActivity realm={realm} />
                        </div>
                    </>}
                </>
            )}
            {(failed || phase === 'unavailable') && (
                <p role="alert">Impossibile verificare l’archivio. Riprova dopo aver verificato la sessione.</p>
            )}
        </section>
    );
}
