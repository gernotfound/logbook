import type { RoutineVolumePoint } from '../../../lib/calc/workoutReportVolume';
import { formatItalianDate } from '../../../lib/utils/date';
import { countLabel, formatDecimal } from '../../../lib/utils/displayText';
import { WorkoutTrendPlot } from './WorkoutTrendPlot';

interface WorkoutRoutineTrendProps {
    points: RoutineVolumePoint[];
    selected: number;
    titleId: string;
    onSelect: (index: number) => void;
}

const volumeNumber = new Intl.NumberFormat('it-IT', { useGrouping: true, maximumFractionDigits: 2 });
const formatVolume = (value: number) => volumeNumber.format(value);
const formatKg = (value: number) => `${formatVolume(value)} kg`;
const signed = (value: number) => `${value > 0 ? '+' : ''}${formatDecimal(value, 0, 1)}`;

export function WorkoutRoutineTrend({ points, selected, titleId, onSelect }: WorkoutRoutineTrendProps) {
    const point = points[selected];
    const delta = point.volume !== null && point.previousVolume !== undefined ? point.volume - point.previousVolume : undefined;
    const percent = delta !== undefined && point.previousVolume
        ? (delta / point.previousVolume) * 100 : undefined;
    const hasPercent = percent !== undefined && Number.isFinite(percent);
    const comparisonDate = points[selected - 1]?.date;
    const changes = point.changes && [
        point.changes.higher ? countLabel(point.changes.higher, 'esercizio con più volume', 'esercizi con più volume') : '',
        point.changes.unchanged ? countLabel(point.changes.unchanged, 'invariato', 'invariati') : '',
        point.changes.lower ? countLabel(point.changes.lower, 'esercizio con meno volume', 'esercizi con meno volume') : '',
    ].filter(Boolean).join(' · ');
    const direction = delta !== undefined && delta > 0 ? ' is-up' : '';
    const axisLabel = points.map(item => `${formatItalianDate(item.date) || 'Data non disponibile'}: ${item.volume === null ? 'dati incompleti' : formatKg(item.volume)}`).join('; ');

    return (
        <section className="workout-volume" aria-labelledby={titleId}>
            <div className="workout-volume-header" aria-live="polite">
                <h2 id={titleId}>{point.comparison === 'first' ? 'Prima seduta della scheda' : 'Rispetto all’ultima seduta della scheda'}</h2>
                {delta !== undefined ? <>
                    <p className={`workout-volume-headline${direction}`}>
                        <strong>{hasPercent ? `${signed(percent)}%` : `${signed(delta)} kg`}</strong>
                        {hasPercent && <span>{signed(delta)} kg</span>}
                    </p>
                    <p>Peso totale sollevato <strong>{formatVolume(point.previousVolume!)} → {formatKg(point.volume!)}</strong></p>
                    {changes && <p className="workout-report-muted">{changes}</p>}
                    {comparisonDate && <p className="workout-report-muted">Confronto con il {formatItalianDate(comparisonDate)}</p>}
                </> : <>
                    <p className="workout-volume-headline"><strong>{point.volume === null ? 'Dati incompleti' : formatKg(point.volume)}</strong></p>
                    <p className="workout-report-muted">{point.comparison === 'different'
                        ? 'Sono cambiati gli esercizi o le condizioni di esecuzione.'
                        : point.comparison === 'incomplete'
                            ? 'Mancano i dati per calcolare il peso totale in almeno una delle sedute.'
                            : 'Punto di partenza per il prossimo confronto.'}</p>
                </>}
            </div>
            {points.length > 1 && <figure className="workout-volume-chart">
                <figcaption>
                    <strong>Peso totale per seduta</strong>
                    <span className="workout-report-muted">{countLabel(points.length, 'seduta', 'sedute')} · kg</span>
                </figcaption>
                <WorkoutTrendPlot values={points.map(item => item.volume)} selected={selected}
                    breaks={points.map(item => item.comparison !== 'comparable')} label={axisLabel} />
                <div className="workout-volume-dates" role="group" aria-label="Sedute della scheda">
                    {points.map((item, index) => {
                        const date = formatItalianDate(item.date);
                        return <button key={index} type="button" className="btn workout-volume-date"
                            aria-pressed={index === selected}
                            aria-label={`Seduta ${index + 1}${date ? `, ${date}` : ''}, ${item.volume === null ? 'dati incompleti' : formatKg(item.volume)}`}
                            disabled={index !== points.length - 1 && !item.id} onClick={() => onSelect(index)}>
                            <span>{date ? date.slice(0, 5) : `Seduta ${index + 1}`}</span>
                            <strong>{item.volume === null ? '—' : formatVolume(item.volume)}</strong>
                        </button>;
                    })}
                </div>
                <p className="workout-report-muted">Seleziona una data per rivedere la seduta.</p>
            </figure>}
        </section>
    );
}
