import DataChart from '../UI/DataChart';
import type { buildHomeWeightChart } from '../../lib/calc/homeHealthMetrics';

/** Fewer days, larger points: a year of measurements stays readable. */
function dotRadius(days: number): number {
    if (days <= 7) return 5;
    if (days <= 30) return 4;
    return days <= 180 ? 3 : 2;
}

export default function WeightChart({ chartData: { labels, values } }: { chartData: ReturnType<typeof buildHomeWeightChart> }) {
    return <DataChart
        ariaLabel="Andamento del peso corporeo in chilogrammi"
        labels={labels}
        titleOf={index => `Data: ${labels[index]}`}
        series={[{
            kind: 'line',
            name: 'Peso corporeo (kg)',
            values,
            color: 'var(--chart-series)',
            dot: dotRadius(labels.length),
            formatTick: value => `${value} kg`,
            describe: index => `Peso: ${values[index]} kg`,
        }]}
    />;
}
