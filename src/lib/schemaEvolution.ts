export const CURRENT_DATA_SCHEMA = 1 as const;
export const CURRENT_SYNC_PROTOCOL = 3 as const;
export const CURRENT_LOCAL_ENVELOPE = 5 as const;
export const CURRENT_BACKUP_SCHEMA = 3 as const;

export const UPDATE_REQUIRED_EVENT = 'logbook:update-required' as const;

export class FutureVersionError extends Error {
    readonly code = 'update-required';
    constructor(readonly kind: string, readonly found: number, readonly supported: number) {
        super(`${kind} ${found} non supportato: aggiorna TheLogBook (versione corrente ${supported}).`);
        this.name = 'FutureVersionError';
    }
}

export class LegacyVersionError extends Error {
    readonly code = 'legacy-version-unsupported';
    constructor(readonly kind: string, readonly found: number, readonly supported: number) {
        super(`${kind} ${found} non supportato dalla baseline corrente ${supported}.`);
        this.name = 'LegacyVersionError';
    }
}

export function isUpdateRequiredError(error: unknown): boolean {
    const seen = new Set<unknown>();
    let current = error;
    while (current && typeof current === 'object' && !seen.has(current)) {
        seen.add(current);
        if (current instanceof FutureVersionError || (current as { code?: unknown }).code === 'update-required') return true;
        current = (current as { cause?: unknown }).cause;
    }
    return false;
}

function reportRuntimeUpdateRequired(error: unknown) {
    if (!isUpdateRequiredError(error) || typeof window === 'undefined' || typeof CustomEvent === 'undefined') return;
    window.dispatchEvent(new CustomEvent(UPDATE_REQUIRED_EVENT, { detail: error }));
}

function assertVersionNumber(value: unknown, kind: string): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
        throw new Error(`${kind} non valido.`);
    }
    return value;
}

export function assertCurrentVersion(value: unknown, current: number, kind: string): number {
    const version = assertVersionNumber(value, kind);
    if (version > current) throw new FutureVersionError(kind, version, current);
    if (version < current) throw new LegacyVersionError(kind, version, current);
    return version;
}

export type PersistedRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

function normalizePersistedDimensions(
    record: PersistedRecord,
    kind: string,
): PersistedRecord {
    assertCurrentVersion(record.dataSchemaVersion, CURRENT_DATA_SCHEMA, `${kind} data schema`);
    assertCurrentVersion(record.syncProtocolVersion, CURRENT_SYNC_PROTOCOL, `${kind} sync protocol`);
    return {
        ...structuredClone(record),
        dataSchemaVersion: CURRENT_DATA_SCHEMA,
        syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
    };
}

export function normalizeLocalEnvelopeRecord(raw: unknown): PersistedRecord {
    try {
        if (!isRecord(raw)) throw new Error('Archivio locale non valido.');
        assertCurrentVersion(raw.version, CURRENT_LOCAL_ENVELOPE, 'Formato archivio locale');
        return {
            ...normalizePersistedDimensions(raw, 'Archivio locale'),
            version: CURRENT_LOCAL_ENVELOPE,
        };
    } catch (error) {
        reportRuntimeUpdateRequired(error);
        throw error;
    }
}

export function normalizeBackupRecord(raw: unknown): PersistedRecord {
    if (!isRecord(raw)) throw new Error('Formato backup non valido.');
    assertCurrentVersion(raw.version, CURRENT_BACKUP_SCHEMA, 'Formato backup');
    // A portable backup carries business data, not a replayable sync grant.
    // Guest exports carry the local protocol, account exports protocol 4.
    // The V5 envelope validator must continue to reject Protocol 4.
    assertCurrentVersion(raw.dataSchemaVersion, CURRENT_DATA_SCHEMA, 'Backup data schema');
    const protocol = assertVersionNumber(raw.syncProtocolVersion, 'Backup sync protocol');
    if (protocol !== CURRENT_SYNC_PROTOCOL) assertCurrentVersion(protocol, 4, 'Backup sync protocol');
    return { ...structuredClone(raw), version: CURRENT_BACKUP_SCHEMA,
        dataSchemaVersion: CURRENT_DATA_SCHEMA, syncProtocolVersion: protocol };
}
