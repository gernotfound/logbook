import { useState, type ReactNode } from 'react';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { KindeCandidateHome } from '../Home/KindeCandidateHome';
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
import { BottomNavContent } from './BottomNavContent';

type Session = ReturnType<typeof useKindeAccountSession>;
type Section = 'home' | 'training' | 'nutrition' | 'data';

/** Mounted only by the isolated account entry after consent. */
export function KindeCandidateFitnessPanel({ session, management }: { session: Session; management: ReactNode }) {
    const realm = useKindeCandidateFitnessLifecycle({ session, enabled: !session.busy });
    const [failed, setFailed] = useState(false);
    const [section, setSection] = useState<Section>('home');
    const [settingsOpen, setSettingsOpen] = useState(false);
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
                        onClick={() => {
                            setSection('home');
                            setSettingsOpen(false);
                            run(realm.open);
                        }}>Apri archivio account</button>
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
                    {phase !== 'opening' && phase !== 'ready' && (
                        <button type="button" className="btn" onClick={() => {
                            setFailed(false);
                            setSettingsOpen(false);
                            realm.suspend();
                        }}>Torna alla gestione account</button>
                    )}
                    <KindeCandidateJournalStatus state={realm.state} />
                    {phase === 'ready' && (
                        <div className="kinde-candidate-app">
                            <div className="kinde-candidate-app-content" style={{ display: settingsOpen ? 'none' : 'block' }}>
                                <div style={{ display: section === 'home' ? 'block' : 'none' }}>
                                    <KindeCandidateHome snapshot={realm.state.snapshot}
                                        onNavigate={setSection} onOpenSettings={() => setSettingsOpen(true)} />
                                </div>
                            </div>
                            {settingsOpen && (
                                <div className="kinde-candidate-app-content" aria-label="Impostazioni account">
                                    <h1>Impostazioni</h1>
                                    <button type="button" className="btn" onClick={() => setSettingsOpen(false)}>
                                        Torna alla Home
                                    </button>
                                    {management}
                                    <button type="button" className="btn" onClick={() => {
                                        setSettingsOpen(false);
                                        realm.suspend();
                                    }}>Chiudi archivio account</button>
                                    <button type="button" className="btn" disabled={session.busy}
                                        onClick={() => { void session.logout(); }}>Termina sessione TheLogBook</button>
                                </div>
                            )}
                        </div>
                    )}
                    {phase !== 'unavailable' && <>
                        {/* Section changes preserve all editors. During receipt recheck,
                            preserve only the original mounted components that retain
                            device drafts or nested tabs; others must reset pending UI. */}
                        <div className="kinde-candidate-app-content" role="group" aria-label="Sezione allenamento account"
                            style={{ display: phase === 'ready' && !settingsOpen && section === 'training' ? 'block' : 'none' }}>
                            <KindeCandidateWorkout realm={realm} />
                            {phase === 'ready' && <KindeCandidateTrainingHistory realm={realm} />}
                            {phase === 'ready' && <KindeCandidateTrainingCycles realm={realm} />}
                            {phase === 'ready' && <KindeCandidateRoutines realm={realm} />}
                            {phase === 'ready' && <KindeCandidateExercises realm={realm} />}
                        </div>
                        <div className="kinde-candidate-app-content" role="group" aria-label="Sezione nutrizione account"
                            style={{ display: phase === 'ready' && !settingsOpen && section === 'nutrition' ? 'block' : 'none' }}>
                            {phase === 'ready' && <KindeCandidateNutritionPlanning realm={realm} />}
                            <KindeCandidateNutritionMeals realm={realm} />
                        </div>
                        <div className="kinde-candidate-app-content" role="group" aria-label="Sezione dati account"
                            style={{ display: phase === 'ready' && !settingsOpen && section === 'data' ? 'block' : 'none' }}>
                            <KindeCandidateBiometry realm={realm} />
                            {phase === 'ready' && <KindeCandidateMeasurements realm={realm} />}
                            {phase === 'ready' && <KindeCandidateMeasurementHistory realm={realm} />}
                            {phase === 'ready' && <KindeCandidateSleep realm={realm} />}
                            <KindeCandidateActivity realm={realm} />
                        </div>
                    </>}
                    {phase === 'ready' && <BottomNavContent
                        activeTab={settingsOpen ? 'home' : section}
                        setActiveTab={tab => { setSettingsOpen(false); setSection(tab as Section); }}
                        hasNutritionConflict={!!realm.state.snapshot.data.pendingConflicts?.nutritionPlanning} />}
                </>
            )}
            {(failed || phase === 'unavailable') && (
                <p role="alert">Impossibile verificare l’archivio. Riprova dopo aver verificato la sessione.</p>
            )}
        </section>
    );
}
