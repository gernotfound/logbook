import { useMemo } from 'react';
import { computeReadinessTrends } from '../../../lib/calc/analytics';
import type { WorkoutSession } from '../../../types';
import { countLabel, formatDecimal } from '../../../lib/utils/displayText';

const labels = {
    energy: 'Energia',
    stress: 'Stress',
    motivation: 'Motivazione',
    muscleRecovery: 'Recupero muscolare',
} as const;

export default function ReadinessTrendCard({ history }: { history: WorkoutSession[] }) {
    const stats = useMemo(() => computeReadinessTrends(history, 12), [history]);
    const entries = (Object.keys(labels) as Array<keyof typeof labels>).map(key => ({
        key,
        label: labels[key],
        value: stats[key],
    }));

    return (
        <section className="card home-chart-card" aria-labelledby="readiness-trends-title">
            <div className="home-chart-header">
                <div>
                    <h2 id="readiness-trends-title">Andamento readiness</h2>
                    <p className="text-sm home-muted" style={{ margin: '4px 0 0' }}>
                        {stats.sessionsWithReadiness === 1 ? 'Ultimo check-in' : `Ultimi ${stats.sessionsWithReadiness} check-in`} readiness. Le dimensioni restano separate e non vengono combinate in un punteggio unico.
                    </p>
                </div>
            </div>
            {stats.sessionsWithReadiness === 0 ? (
                <div className="home-chart-empty">
                    <p>Nessun check-in readiness disponibile.</p>
                </div>
            ) : (
                <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: '10px', margin: 0 }}>
                    {entries.map(({ key, label, value }) => (
                        <div key={key} style={{ padding: '12px', borderRadius: 'var(--radius-control)', border: '1px solid var(--glass-border)', background: 'var(--surface-light)' }}>
                            <dt className="text-sm home-muted">{label}</dt>
                            <dd style={{ margin: '4px 0 0', fontSize: 'var(--font-size-display-sm)', fontWeight: 700 }}>
                                {value.latest === null ? '—' : `${formatDecimal(value.latest, 1, 1)}/5`}
                            </dd>
                            <span className="text-xs home-muted">
                                Media {value.average === null ? '—' : formatDecimal(value.average, 1, 1)}
                                {value.deltaFromPrevious !== null ? ` · Δ ultima/precedente ${value.deltaFromPrevious > 0 ? '+' : ''}${formatDecimal(value.deltaFromPrevious, 1, 1)}` : ''}
                                {' · '}{countLabel(value.count, 'valore', 'valori')}
                            </span>
                        </div>
                    ))}
                </dl>
            )}
        </section>
    );
}
