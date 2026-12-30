import type { ReactNode } from 'react';
import { Trophy } from 'lucide-react';
import type { WorkoutReport } from '../../../lib/calc/workoutReport';
import { formatProgressionReference } from '../../../lib/calc/progression';
import { getMuscleName } from '../../../lib/calc/muscleNames';
import { getCycleStrategyLabel } from '../../../lib/trainingCycleStrategy';
import type { WorkoutSession } from '../../../types';
import { WorkoutExerciseComparisons } from './WorkoutExerciseComparisons';
import { formatDecimal } from '../../../lib/utils/displayText';

interface WorkoutReportContentProps {
    workout: WorkoutSession;
    report: WorkoutReport;
    titleId: string;
    routineTrend?: ReactNode;
}

const formatKg = (val: number) => {
    if (val >= 1000) return `${formatDecimal(val / 1000, 2)} t`;
    return `${formatDecimal(val, 0, 1)} kg`;
};

export function WorkoutReportContent({ workout, report, titleId, routineTrend }: WorkoutReportContentProps) {
    const hasAfterSessionData = workout.moodRating != null
        || workout.pumpRating != null
        || workout.fatigueRating != null
        || workout.waterLiters !== undefined
        || (workout.pains?.length ?? 0) > 0;

    const sessionContext = (
        <div className="workout-report-context">
            <section className="workout-report-phase" aria-labelledby={`${titleId}-session`}>
                <h2 id={`${titleId}-session`}>I tuoi progressi</h2>
                <div className="workout-report-metrics">
                    <span>Obiettivo del ciclo <strong>{workout.cycleStrategy?.intent ? getCycleStrategyLabel(workout.cycleStrategy) : 'Non specificato'}</strong></span>
                    {!routineTrend && <span>Peso totale sollevato <strong>{report.totalVolumeIsComplete ? formatKg(report.totalVolume) : 'Dati incompleti'}</strong></span>}
                    <span>Esercizi <strong>{report.exerciseComparisons.length}</strong></span>
                </div>
                {!routineTrend && !report.totalVolumeIsComplete && (
                    <p style={{ margin: 0, fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>
                        Il peso totale non si può calcolare: manca qualche carico o qualche ripetizione, oppure un valore è troppo grande.
                    </p>
                )}
            </section>

            {report.density && (
                <div className="card" style={{ margin: 0, padding: '16px', display: 'grid', gap: '6px' }}>
                    <strong>{report.density.headline}</strong>
                    <span style={{ fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>{report.density.detail}</span>
                </div>
            )}

            {!routineTrend && report.isFirstSession && (
                <div className="card" style={{ margin: 0, padding: '16px', display: 'grid', gap: '6px' }}>
                    <strong style={{ color: 'var(--primary-color)' }}>Nuovo punto di partenza</strong>
                    <span style={{ fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>
                        Non c'è ancora un allenamento precedente da confrontare con questo. I prossimi, con la stessa scheda e gli esercizi svolti nello stesso modo, si confronteranno con questo.
                    </span>
                </div>
            )}
            {workout.readiness && (
                <section className="workout-report-phase" aria-labelledby={`${titleId}-before`}>
                    <h2 id={`${titleId}-before`}>Prima della sessione</h2>
                    <div className="workout-report-metrics">
                        {workout.readiness.energy !== undefined && <span>Energia <strong>{workout.readiness.energy}/5</strong></span>}
                        {workout.readiness.stress !== undefined && <span>Stress <strong>{workout.readiness.stress}/5</strong></span>}
                        {workout.readiness.motivation !== undefined && <span>Motivazione <strong>{workout.readiness.motivation}/5</strong></span>}
                        {workout.readiness.muscleRecovery !== undefined && <span>Recupero muscolare <strong>{workout.readiness.muscleRecovery}/5</strong></span>}
                    </div>
                </section>
            )}

            {hasAfterSessionData && (
                <section className="workout-report-phase" aria-labelledby={`${titleId}-after`}>
                    <h2 id={`${titleId}-after`}>Dopo la sessione</h2>
                    <div className="workout-report-metrics">
                        {workout.moodRating !== undefined && workout.moodRating !== null && <span>Umore <strong>{workout.moodRating}/5</strong></span>}
                        {workout.pumpRating !== undefined && workout.pumpRating !== null && <span>Pump <strong>{workout.pumpRating}/5</strong></span>}
                        {workout.fatigueRating !== undefined && workout.fatigueRating !== null && <span>Fatica <strong>{workout.fatigueRating}/5</strong></span>}
                        {workout.waterLiters !== undefined && <span>Acqua <strong>{workout.waterLiters} L</strong></span>}
                        {workout.pains && workout.pains.length > 0 && <span>Dolori muscolari <strong>{workout.pains.map(getMuscleName).join(', ')}</strong></span>}
                    </div>
                </section>
            )}
        </div>
    );

    return (
        <div className="workout-report-content">
            {routineTrend ?? sessionContext}
            <div className="workout-report-exercises">
                {report.exerciseComparisons.length > 0 && <WorkoutExerciseComparisons comparisons={report.exerciseComparisons} formatKg={formatKg} />}
                {report.newPRs.length > 0 && (
                    <div className="card" style={{ margin: 0, padding: '16px', background: 'var(--warning-soft)', border: '1px solid var(--warning-color)' }}>
                        <h3 style={{ margin: '0 0 12px', color: 'var(--warning-color)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <Trophy size={16} /> Nuovi record
                        </h3>
                        <div style={{ display: 'grid', gap: '8px' }}>
                            {report.newPRs.map(pr => (
                                <div key={pr.exId} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', alignItems: 'baseline' }}>
                                    <span>{pr.exName}</span>
                                    <strong style={{ color: 'var(--warning-color)', textAlign: 'right' }}>
                                        {formatProgressionReference(pr.progression.current)}
                                    </strong>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

            </div>
            {routineTrend && <details className="workout-report-more">
                <summary className="disclosure-summary">Dettagli della sessione</summary>
                {sessionContext}
            </details>}
        </div>
    );
}
