import type { TrainingCycleIntent } from '../../types';
import type { NormalizedExposure, ProgressionQuality, ExerciseProgressionAnalysis } from './progression';
import type { ProgressionClassification } from './progressionInternalTypes';
import { formatDecimal } from '../utils/displayText';

export function formatProgressionReference(exposure?: NormalizedExposure): string {
    const set = exposure?.referenceSet;
    if (!set) return 'dati insufficienti';
    if (exposure?.trackingType === 'time') {
        const main = set.timeSeconds !== undefined && set.timeSeconds > 0 ? `${set.timeSeconds}s` : '';
        const segments = set.segments.length
            ? `segmenti ${set.segments.map(segment => segment.timeSeconds !== undefined && segment.timeSeconds > 0 ? `${segment.timeSeconds}s` : '?').join(' + ')}`
            : '';
        return [main, segments].filter(Boolean).join(' · ') || 'tempo non disponibile';
    }
    if (exposure?.trackingType === 'cardio') {
        const minutes = set.timeSeconds !== undefined && set.timeSeconds > 0
            ? `${set.timeSeconds / 60} min` : '';
        const repetitions = set.reps !== undefined && set.reps > 0 ? `${set.reps} ripetizioni` : '';
        return [minutes, repetitions].filter(Boolean).join(' · ') || 'dati cardio insufficienti';
    }
    const load = set.effectiveKg ?? set.kg;
    const output = `${load !== undefined ? formatDecimal(load) : '?'} kg × ${set.reps ?? '?'}`;
    return set.rir === undefined ? output : `${output} · RIR ${set.rir}`;
}

export function describe(
    classification: ProgressionClassification,
    current: NormalizedExposure,
    previous?: NormalizedExposure,
): { headline: string; detail: string } {
    const currentRef = formatProgressionReference(current);
    const previousRef = formatProgressionReference(previous);
    switch (classification) {
        case 'performance_record':
            return { headline: 'Nuovo record', detail: `${previousRef} → ${currentRef}. È il tuo miglior risultato fra gli allenamenti svolti nelle stesse condizioni.` };
        case 'output_up_effort_up':
            return { headline: 'Risultato migliore, con più sforzo', detail: `${previousRef} → ${currentRef}. Hai fatto di più, ma con meno ripetizioni rimaste (RIR).` };
        case 'progression':
            return { headline: 'Risultato migliore', detail: `${previousRef} → ${currentRef}.` };
        case 'stable_less_effort':
            return { headline: 'Stesso risultato, con meno sforzo', detail: `${currentRef}. Hai segnato più ripetizioni rimaste (RIR) rispetto a prima.` };
        case 'stable_more_effort':
            return { headline: 'Stesso risultato, con più sforzo', detail: `${currentRef}. Hai segnato meno ripetizioni rimaste (RIR) rispetto a prima.` };
        case 'stable':
            if (current.trackingType === 'time') {
                return { headline: 'Stessa durata', detail: `${previousRef} → ${currentRef}. La durata da sola non basta a dire che la prestazione è la stessa.` };
            }
            return { headline: 'Stesso risultato', detail: `${previousRef} → ${currentRef}.` };
        case 'output_lower':
            return { headline: 'Risultato più basso', detail: `${previousRef} → ${currentRef}. È solo il confronto fra due allenamenti: non dice nulla sul tuo stato fisico.` };
        case 'volume_progression':
            return {
                headline: 'Più lavoro svolto',
                detail: `${previous?.workSets ?? 0} → ${current.workSets} serie, ${previous?.totalReps ?? 0} → ${current.totalReps} ripetizioni. Serie confrontata: ${previousRef} → ${currentRef}.`,
            };
        case 'maintenance_stable':
            return { headline: 'Mantenimento: stesso risultato', detail: `Serie confrontata: ${previousRef} → ${currentRef}. Lavoro svolto: ${previous?.workSets ?? 0} → ${current.workSets} serie.` };
        case 'maintenance_change':
            return { headline: 'Mantenimento: cosa è cambiato', detail: `Serie confrontata: ${previousRef} → ${currentRef}. Lavoro svolto: ${previous?.workSets ?? 0} → ${current.workSets} serie. Riguarda l'allenamento: non dice se hai mantenuto la massa muscolare.` };
        case 'deload_change':
            return { headline: 'Deload: cosa è cambiato', detail: `Serie confrontata: ${previousRef} → ${currentRef}. Lavoro svolto: ${previous?.workSets ?? 0} → ${current.workSets} serie. Nel deload fare meno è previsto: non conta come un peggioramento.` };
        case 'execution_baseline':
            return { headline: 'Esecuzione: dati registrati', detail: 'TheLogBook si basa sulla modalità, sull\'esecuzione da mantenere e sui valori che hai registrato: non può giudicare la qualità della tecnica.' };
        case 'density_limited':
            return { headline: 'Densità: si confronta solo l\'intero allenamento', detail: 'I tempi dei singoli esercizi non vengono registrati, quindi non si può calcolare la densità di questo esercizio.' };
        case 'new_baseline':
            return {
                headline: 'Nuovo punto di partenza',
                detail: previous
                    ? 'Nessun allenamento precedente è abbastanza simile per un confronto diretto.'
                    : `Primo allenamento registrato con questo esercizio: ${currentRef}.`,
            };
        case 'descriptive_change':
            if (current.trackingType === 'time') {
                return {
                    headline: 'Durata cambiata',
                    detail: `${previousRef} → ${currentRef}. Una durata diversa non indica automaticamente un miglioramento o un peggioramento.`,
                };
            }
            return { headline: 'Risultato misto', detail: `${previousRef} → ${currentRef}. Carico e ripetizioni sono cambiati in direzioni diverse: non si può dire se è un miglioramento.` };
        default:
            return { headline: 'Dati insufficienti', detail: 'I dati registrati non bastano per un confronto.' };
    }
}

export function progressionQualityLabel(quality: ProgressionQuality): string {
    if (quality === 'clear') return 'Confronto affidabile';
    if (quality === 'preliminary') return 'Confronto indicativo';
    return 'Confronto non disponibile';
}

export function progressionTrendLabel(
    direction: ExerciseProgressionAnalysis['trendDirection'],
    intent?: TrainingCycleIntent,
): string {
    if (intent === 'deload') return 'Andamento durante il deload';
    if (intent === 'maintenance') return 'Andamento durante il mantenimento';
    if (direction === 'duration_up') return 'Durata in aumento';
    if (direction === 'duration_down') return 'Durata in diminuzione';
    if (direction === 'up') return 'Andamento in crescita';
    if (direction === 'stable') return 'Andamento stabile';
    if (direction === 'down') return 'Andamento in calo';
    if (direction === 'mixed') return 'Andamento misto';
    return 'Andamento non ancora disponibile';
}
