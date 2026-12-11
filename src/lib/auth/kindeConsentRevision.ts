// Accepted consent revisions are odd; even revisions attest terminal erasure.
export function isActiveConsentRevision(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value % 2 === 1;
}

export function isTerminalConsentRevision(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 2 && value % 2 === 0;
}

export function parseLocalConsentGeneration(raw: string | null): number {
    if (raw === null) return 0;
    const value = Number(raw);
    if (!isActiveConsentRevision(value) || String(value) !== raw) throw new Error('invalid-local-consent-generation');
    return value;
}

export function parseLocalWithdrawal(raw: string | null): { revision: number; phase: 'staged' | 'pending' | 'withdrawn' } | null {
    if (raw === null) return null;
    if (raw === 'withdrawn') return { revision: 1, phase: 'withdrawn' };
    const match = /^(staged|pending|withdrawn):([1-9]\d*)$/.exec(raw);
    if (!match) throw new Error('invalid-local-withdrawal');
    const revision = parseLocalConsentGeneration(match[2]);
    const phase = match[1] as 'staged' | 'pending' | 'withdrawn';
    if (phase === 'withdrawn' && revision === 1) throw new Error('invalid-local-withdrawal');
    return { revision, phase };
}
