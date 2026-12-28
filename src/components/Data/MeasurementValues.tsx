import type { MeasurementHistoryDay } from '../../types';
import { formatHistoryDecimal, hasFiniteValue } from './dataHistoryFormatting';

const CIRCUMFERENCES = [
    ['waist', 'Vita'], ['neck', 'Collo'], ['hip', 'Fianchi'], ['chest', 'Torace'],
    ['shoulders', 'Spalle'], ['biceps', 'Braccia'], ['thighs', 'Cosce'], ['calves', 'Polpacci'],
] as const;

type MeasurementValuesDay = Pick<MeasurementHistoryDay, 'weight' | 'bf' | 'bfProvenance' | typeof CIRCUMFERENCES[number][0]>;

/** The recorded measures of one day, only those that hold a value. */
export function MeasurementValues({ day }: { day: MeasurementValuesDay }) {
    return <>
        {hasFiniteValue(day.weight) && <div><strong>{formatHistoryDecimal(day.weight)} kg</strong><span>Peso</span></div>}
        {hasFiniteValue(day.bf) && <div><strong>{formatHistoryDecimal(day.bf)}%</strong><span>BF · {day.bfProvenance?.method === 'us_navy' ? 'US Navy' : 'inserita a mano'}</span></div>}
        {CIRCUMFERENCES.map(([field, label]) => hasFiniteValue(day[field])
            && <div key={field}><strong>{formatHistoryDecimal(day[field])} cm</strong><span>{label}</span></div>)}
    </>;
}
