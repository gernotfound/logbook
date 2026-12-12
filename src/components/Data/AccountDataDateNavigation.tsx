import { useId } from 'react';
import { shiftDateString } from '../../lib/utils/date';
import DataDateNavigator from './DataDateNavigator';

export function AccountDataDateNavigation({ date, today, onChange, disabled, label, inputLabel }: {
    date: string;
    today: string;
    onChange: (date: string) => void;
    disabled: boolean;
    label?: string;
    inputLabel: string;
}) {
    const inputId = useId();
    const select = (value: string) => {
        if (!disabled && /^\d{4}-\d{2}-\d{2}$/.test(value) && value <= today) onChange(value);
    };
    return <>
        <DataDateNavigator date={date} today={today} label={label}
            onPrevious={() => select(shiftDateString(date, -1))}
            onNext={() => { if (date < today) select(shiftDateString(date, 1)); }}
            onToday={() => select(today)} disabled={disabled} />
        <label className="data-field" htmlFor={inputId}>
            {inputLabel}
            <input id={inputId} type="date" value={date} max={today}
                disabled={disabled} onChange={event => select(event.target.value)} />
        </label>
    </>;
}
