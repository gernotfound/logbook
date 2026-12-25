/** Number shown to the person, with the Italian decimal comma. Never for stored or exported values. */
export function formatDecimal(value: number, minDigits = 0, maxDigits = Math.max(minDigits, 2)): string {
    return value.toLocaleString('it-IT', { minimumFractionDigits: minDigits, maximumFractionDigits: maxDigits });
}

export function countLabel(count: number, singular: string, plural: string): string {
    return `${count} ${count === 1 ? singular : plural}`;
}
