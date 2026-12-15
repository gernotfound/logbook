import { dateLabel, fieldLabel } from './recoveryValueLabels';

export function BusinessValue({ value }: { value: unknown }) {
    if (value === null || value === undefined) return <>Nessun valore</>;
    if (typeof value === 'boolean') return <>{value ? 'Sì' : 'No'}</>;
    if (Array.isArray(value)) return value.length ? <ol>{value.map((item, index) =>
        <li key={index}><BusinessValue value={item} /></li>)}</ol> : <>Nessun elemento</>;
    if (typeof value === 'object') {
        const fields = Object.entries(value);
        return fields.length ? <dl>{fields.map(([name, item]) => <div key={name}>
            <dt>{fieldLabel(name)}</dt><dd><BusinessValue value={item} /></dd>
        </div>)}</dl> : <>Nessun valore</>;
    }
    if (value === '') return <>Campo vuoto</>;
    return <>{dateLabel(String(value))}</>;
}
