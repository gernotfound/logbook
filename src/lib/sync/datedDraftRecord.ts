const SNAPSHOT_VERSION = 2;
const TAG = '__logbookDatedDraft';
const REVISION_PATTERN = /^[a-f0-9]{32}$/;

type Values = Record<string, string>;

function newRevisionId(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Read one dated draft. An account draft also proves the consent revision it
 * was typed under; anything unreadable, foreign or from another revision
 * throws, and the caller leaves the stored bytes alone.
 */
export function decodeDatedDraft(raw: string, owner: string, consentRevision?: number): Values | null {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Bozza locale non valida: originale preservato.');
    }
    const record = parsed as Record<string, unknown>;
    if (record[TAG] !== SNAPSHOT_VERSION
        || record.owner !== owner
        || (owner.startsWith('user:') && record.consentRevision === undefined)
        || (record.consentRevision !== undefined
            && (!Number.isSafeInteger(record.consentRevision)
                || (record.consentRevision as number) < 1))
        || typeof record.revisionId !== 'string'
        || !REVISION_PATTERN.test(record.revisionId)) {
        throw new Error('Provenienza della bozza locale non valida: originale preservato.');
    }
    const data: unknown = record.values;
    // A deletion marker holds no health values, whatever its revision.
    if (data === null) return null;
    if (owner.startsWith('user:') && record.consentRevision !== consentRevision) {
        throw new Error('Bozza locale di una generazione di consenso non verificabile: copia originale preservata.');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)
        || Object.values(data).some(value => typeof value !== 'string')) {
        throw new Error('Contenuto della bozza locale non valido: originale preservato.');
    }
    return data as Values;
}

export function encodeDatedDraft(owner: string, values: Values, consentRevision?: number): string {
    if (owner.startsWith('user:') && consentRevision === undefined) {
        throw new Error('Consenso della bozza non verificabile.');
    }
    return JSON.stringify({
        [TAG]: SNAPSHOT_VERSION, owner,
        // Two writes of the same values stay distinguishable, so an editor can
        // tell its own copy from one typed later in another tab.
        revisionId: newRevisionId(),
        ...(owner.startsWith('user:') ? { consentRevision } : {}),
        values,
    });
}
