import './chart-period-control.css';

interface ChartPeriodControlProps<T extends string | number> {
    label: string;
    options: readonly { id: T; label: string }[];
    value: T;
    onChange: (value: T) => void;
}

/** A named group keeps each chart's independent period accessible. */
export function ChartPeriodControl<T extends string | number>({ label, options, value, onChange }: ChartPeriodControlProps<T>) {
    return (
        <div className="chart-period-control" role="group" aria-label={label}>
            {options.map(option => (
                <button key={option.id} type="button" aria-pressed={value === option.id} onClick={() => onChange(option.id)}>
                    {option.label}
                </button>
            ))}
        </div>
    );
}
