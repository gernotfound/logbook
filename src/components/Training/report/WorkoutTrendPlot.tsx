import { axisTicks } from '../../UI/chartGeometry';
import { formatDecimal } from '../../../lib/utils/displayText';

interface WorkoutTrendPlotProps {
    values: Array<number | null>;
    selected: number;
    breaks?: boolean[];
    compact?: boolean;
    label: string;
}

export function WorkoutTrendPlot({ values, selected, breaks, compact = false, label }: WorkoutTrendPlotProps) {
    const known = values.filter((value): value is number => value !== null);
    if (!known.length) return null;
    // Scale before calculating ticks to keep extreme legacy inputs finite.
    const max = Math.max(...known);
    const scale = max >= 1e12 || (max > 0 && max < .01) ? max : 1;
    const scaled = values.map(value => value === null ? null : value / scale);
    const ticks = axisTicks(scaled, false);
    const min = ticks[0];
    const range = ticks[ticks.length - 1] - min;
    const yOf = (value: number) => range > 0 ? Math.max(8, Math.min(92, 92 - 84 * (value - min) / range)) : 50;
    const points = scaled.map((value, index) => value === null ? null : {
        x: (index + .5) * 100 / values.length, y: yOf(value),
    });
    const mainTicks = [ticks[0], ticks[Math.floor(ticks.length / 2)], ticks[ticks.length - 1]];
    const selectedPoint = points[selected];
    const previous = points[selected - 1];
    const comparable = !breaks?.[selected];
    const positive = comparable && previous && selectedPoint && selectedPoint.y < previous.y;
    const accent = positive ? ' is-up' : '';

    return (
        <div className={compact ? 'workout-trend workout-trend-mini' : 'workout-trend'} role="img" aria-label={label}>
            {!compact && <div className="workout-trend-axis" aria-hidden="true">
                {[...new Set(mainTicks)].map(tick => <span key={tick} style={{ top: `${yOf(tick)}%` }}>
                    {scale === 1 ? formatDecimal(tick) : (tick * scale).toExponential(1)}
                </span>)}
            </div>}
            <div className="workout-trend-plot" aria-hidden="true">
                <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                    {!compact && [...new Set(ticks)].map(tick => <line key={tick} x1={0} x2={100} y1={yOf(tick)} y2={yOf(tick)}
                        className={mainTicks.includes(tick) ? 'workout-trend-grid' : 'workout-trend-grid is-minor'} vectorEffect="non-scaling-stroke" />)}
                    {!compact && previous && comparable && <line x1={previous.x} x2={previous.x} y1={previous.y} y2={92}
                        className="workout-trend-guide" vectorEffect="non-scaling-stroke" />}
                    {!compact && selectedPoint && <line x1={selectedPoint.x} x2={selectedPoint.x} y1={selectedPoint.y} y2={92}
                        className={`workout-trend-guide${accent}`} vectorEffect="non-scaling-stroke" />}
                    {points.map((point, index) => {
                        const earlier = points[index - 1];
                        if (!point || !earlier || breaks?.[index]) return null;
                        const className = index === selected ? ` is-selected${accent}` : index > selected ? ' is-later' : '';
                        return <line key={index} x1={earlier.x} x2={point.x} y1={earlier.y} y2={point.y}
                            className={`workout-trend-segment${className}`} vectorEffect="non-scaling-stroke" />;
                    })}
                </svg>
                {points.map((point, index) => point && <span key={index}
                    className={`workout-trend-dot${index === selected ? ` is-selected${accent}` : ''}`}
                    style={{ left: `${point.x}%`, top: `${point.y}%` }} />)}
            </div>
        </div>
    );
}
