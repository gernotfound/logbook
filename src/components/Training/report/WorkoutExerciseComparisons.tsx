import { compareExposureCompatibility, formatProgressionReference, progressionQualityLabel, progressionTrendLabel } from '../../../lib/calc/progression';
import { formatItalianDate } from '../../../lib/utils/date';
import { formatDecimal } from '../../../lib/utils/displayText';
import type { NormalizedExposure } from '../../../lib/calc/progression';
import { WorkoutTrendPlot } from './WorkoutTrendPlot';
import type { WorkoutReport } from '../../../lib/calc/workoutReport';

interface WorkoutExerciseComparisonsProps {
    comparisons: WorkoutReport['exerciseComparisons'];
    formatKg: (value: number) => string;
}

function standardSetWeight(exposure: NormalizedExposure): number | undefined {
    const set = exposure.referenceSet;
    if (exposure.trackingType !== 'weight_reps' || !set || set.technique !== 'straight'
        || set.executionMode !== 'standard' || set.segments.length) return undefined;
    return exposure.isBodyweight ? set.effectiveKg : set.effectiveKg ?? set.kg;
}

export function WorkoutExerciseComparisons({ comparisons, formatKg }: WorkoutExerciseComparisonsProps) {
    return (
        <section className="workout-report-exercise-list" aria-label="Progressi per esercizio">
            <h2>Progressi per esercizio</h2>
            {comparisons.map(ex => {
                const progression = ex.progression;
                const recentChain = progression.recentComparable
                    .map(item => formatProgressionReference(item))
                    .join(' → ');

                const { current, previousComparable: previous } = progression;
                const currentWeight = standardSetWeight(current);
                const previousWeight = previous && standardSetWeight(previous);
                const comparableReps = current.referenceSet?.reps;
                const sameReps = comparableReps !== undefined && comparableReps === previous?.referenceSet?.reps;
                const recentWeights = progression.recentComparable.map(item =>
                    item.referenceSet?.reps === comparableReps
                        && compareExposureCompatibility(current, item, false).level === 'high'
                        ? standardSetWeight(item) ?? null : null);
                const delta = currentWeight !== undefined && previousWeight !== undefined && sameReps
                    && previous && compareExposureCompatibility(current, previous, false).level === 'high'
                    ? currentWeight - previousWeight : undefined;
                const weightLabel = (value: number) => `${formatDecimal(value)} kg`;
                const shortComparison = delta !== undefined
                    ? `${formatDecimal(previousWeight!)} → ${weightLabel(currentWeight!)} · ${comparableReps} rip.`
                    : formatProgressionReference(current);

                return (
                    <details key={ex.exId} className="workout-exercise-detail">
                        <summary className="disclosure-summary workout-exercise-summary">
                            <span><strong>{ex.exName}</strong><span className="workout-report-muted">{shortComparison}</span></span>
                            {recentWeights.filter(weight => weight !== null).length > 1
                                ? <WorkoutTrendPlot values={recentWeights} selected={recentWeights.length - 1} compact
                                    label={`Carichi a parità di ripetizioni: ${recentWeights.map(weight => weight === null ? 'non confrontabile' : weightLabel(weight)).join(', ')}`} />
                                : <span aria-hidden="true" />}
                            <span className={delta !== undefined && delta > 0 ? 'is-up' : 'workout-report-muted'}>
                                {delta === undefined ? '' : delta === 0 ? 'Invariato' : `${delta > 0 ? '+' : ''}${weightLabel(delta)}`}
                                {ex.isPR && <span className="workout-exercise-record">Record</span>}
                            </span>
                        </summary>
                        <div className="workout-exercise-detail-body">
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', alignItems: 'flex-start' }}>
                                <div style={{ minWidth: 0 }}>
                                    <span style={{ fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>
                                        {progressionTrendLabel(progression.trendDirection, progression.intent)} · {progressionQualityLabel(progression.quality)}
                                    </span>
                                </div>
                            </div>

                            <div style={{ display: 'grid', gap: '4px' }}>
                                <strong>{progression.headline}</strong>
                                <span style={{ fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>{progression.detail}</span>
                            </div>

                            <div className="workout-report-metrics">
                                <span>Serie <strong>{progression.current.workSets}</strong></span>
                                <span>Ripetizioni <strong>{progression.current.totalReps}</strong></span>
                                <span>
                                    Peso totale sollevato{' '}
                                    <strong>{progression.current.tonnageComplete && progression.current.tonnageKg !== undefined ? formatKg(progression.current.tonnageKg) : '—'}</strong>
                                </span>
                            </div>

                            <div style={{ fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>
                                Condizioni rispetto a prima: <strong style={{ color: 'var(--text-main)' }}>
                                    {progression.comparisonStatus === 'comparable' ? 'simili' : progression.comparisonStatus === 'limited' ? 'simili solo in parte' : 'non confrontabili'}
                                </strong>
                            </div>

                            {progression.previousComparable && (
                                <div style={{ fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>
                                    Ultimo allenamento confrontabile · {formatItalianDate(progression.previousComparable.date) || 'data non disponibile'} ·{' '}
                                    <strong style={{ color: 'var(--text-main)' }}>{formatProgressionReference(progression.previousComparable)}</strong>
                                </div>
                            )}


                            {progression.cycleBaseline && progression.cycleBaseline.sessionId !== progression.previousComparable?.sessionId && (
                                <div style={{ fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>
                                    Primo allenamento confrontabile del ciclo · {formatItalianDate(progression.cycleBaseline.date) || 'data non disponibile'} ·{' '}
                                    <strong style={{ color: 'var(--text-main)' }}>{formatProgressionReference(progression.cycleBaseline)}</strong>
                                </div>
                            )}

                            {progression.bestHistorical && (
                                <div style={{ fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>
                                    Miglior risultato nelle stesse condizioni · {formatItalianDate(progression.bestHistorical.date) || 'data non disponibile'} ·{' '}
                                    <strong style={{ color: 'var(--text-main)' }}>{formatProgressionReference(progression.bestHistorical)}</strong>
                                </div>
                            )}

                            {progression.recentComparable.length >= 2 && (
                                <div style={{ fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                                    Ultimi allenamenti confrontabili: <strong style={{ color: 'var(--text-main)' }}>{recentChain}</strong>
                                </div>
                            )}

                            {current.sets.length > 0 && <table className="workout-report-sets">
                                <caption>Serie registrate</caption>
                                <thead><tr><th scope="col">Serie</th><th scope="col">Risultato</th></tr></thead>
                                <tbody>{current.sets.map((set, index) => <tr key={index}>
                                    <th scope="row">{index + 1}</th>
                                    <td>{formatProgressionReference({ ...current, referenceSet: set })}</td>
                                </tr>)}</tbody>
                            </table>}

                            {progression.qualityReasons.length > 0 && (
                                <div style={{ fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)', borderTop: '1px solid var(--glass-border)', paddingTop: '8px' }}>
                                    {progression.qualityReasons.join(' ')}
                                </div>
                            )}
                        </div>
                    </details>
                );
            })}
        </section>
    );
}
