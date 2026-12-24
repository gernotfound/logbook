import { deviceKey, readDeviceValueStrict, writeDeviceValue } from './deviceStorage';
import { stableStorageKeyInventory } from './stableStorageKeyInventory';
import { newWriterRevisionId, type WriterLineageReference } from './writerLineage';
import { assertStableWriterEvidence } from './writerEvidenceConsistency';

const INTENT_PREFIX = 'draft:buffered-intent:';
const INTENT_ID_PATTERN = /^[a-f0-9]{32}$/;

function validIntentName(name: string): boolean {
    return name.startsWith(INTENT_PREFIX) && INTENT_ID_PATTERN.test(name.slice(INTENT_PREFIX.length));
}

type BufferedWriterIntent = {
    __logbookBufferedWriterIntent: 1;
    owner: string;
    draftName: string;
    value: string;
    revisionId?: string;
    parent?: WriterLineageReference;
};

export type BufferedWriterEvidence = { name: string; raw: string; value: string; revisionId?: string; parent?: WriterLineageReference };
export type BufferedRecoveryEntry = {
    name: string;
    draftName: string;
    value: string;
};

/** Each editor gets a distinct synchronous device key; no shared CAS is needed to protect its own latest input. */
export function createBufferedWriterIntentName(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return INTENT_PREFIX + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function parseWriterEvidence(name: string, owner: string, raw: string): BufferedWriterEvidence {
    let value: unknown;
    try { value = JSON.parse(raw); } catch { throw new Error('Intenzione bozza non valida: originale conservato.'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Intenzione bozza senza provenienza: originale conservato.');
    }
    const record = value as Partial<BufferedWriterIntent>;
    if (!validIntentName(name) || record.__logbookBufferedWriterIntent !== 1 || record.owner !== owner
        || typeof record.draftName !== 'string' || !record.draftName.startsWith('draft:buffered:')
        || typeof record.value !== 'string'
        || (record.revisionId !== undefined
            && (typeof record.revisionId !== 'string' || !/^[a-f0-9]{32}$/.test(record.revisionId)))
        || (record.parent !== undefined
            && (!record.parent || typeof record.parent !== 'object'
                || typeof record.parent.name !== 'string'
                || !validIntentName(record.parent.name)
                || record.parent.name === name
                || !((typeof record.parent.revisionId === 'string'
                    && INTENT_ID_PATTERN.test(record.parent.revisionId)
                    && record.parent.raw === undefined)
                    || (typeof record.parent.raw === 'string'
                        && record.parent.revisionId === undefined))))) {
        throw new Error('Metadati intenzione bozza non validi: originale conservato.');
    }
    return { name, raw, value: record.value, revisionId: record.revisionId, parent: record.parent };
}

/** 
 * Enumerate both encrypted and pre-vault owner namespaces, never another owner.
 * Ambiguous/orphaned writers must be exported explicitly, not auto-selected.
 */
function ownerWriterNames(owner: string): Set<string> {
    const ownerPrefix = deviceKey('', owner);
    const names = new Set<string>();
    const inventory = stableStorageKeyInventory('Inventario copie bufferizzate modificato durante la lettura.');
    for (const key of inventory) {
        if (!key.startsWith(ownerPrefix)) continue;
        const suffix = key.slice(ownerPrefix.length);
        const name = suffix.startsWith('sealed:') ? suffix.slice('sealed:'.length) : suffix;
        if (name.startsWith(INTENT_PREFIX)) names.add(name);
    }
    return names;
}

/** Explicit diagnostics only; never promote, clear, re-label or commit a witness. */
export function inspectBufferedRecoveryEvidence(owner: string): BufferedRecoveryEntry[] {
    const names = ownerWriterNames(owner);
    if (names.size > 1024) throw new Error('Troppe copie per l’anteprima: conserva il Backup JSON.');
    const scanned: (BufferedRecoveryEntry & { raw: string })[] = [];
    let total = 0;
    for (const name of names) {
        const raw = readDeviceValueStrict(name, owner);
        if (raw === null) throw new Error('Copia scomparsa durante la verifica.');
        const parsed = parseWriterEvidence(name, owner, raw);
        const draftName = (JSON.parse(raw) as BufferedWriterIntent).draftName;
        total += parsed.value.length;
        if (parsed.value.length > 100_000 || total > 1_000_000) {
            throw new Error('Copie troppo grandi per l’anteprima: conserva il Backup JSON.');
        }
        scanned.push({ name, draftName, value: parsed.value, raw });
    }
    assertStableWriterEvidence(names, undefined, scanned, () => ownerWriterNames(owner), {
        inventory: 'Copie o consenso cambiati durante la verifica. Riprova.',
        value: 'Copia modificata durante la verifica. Riprova.',
    }, name => readDeviceValueStrict(name, owner), () => undefined);
    return scanned.map(({ raw: _raw, ...entry }) => entry)
        .sort((a, b) => a.draftName.localeCompare(b.draftName) || a.name.localeCompare(b.name));
}

export function readBufferedWriterEvidence(owner: string, draftName: string): BufferedWriterEvidence[] {
    const names = ownerWriterNames(owner);
    const matches: BufferedWriterEvidence[] = [];
    const scanned: BufferedWriterEvidence[] = [];
    for (const name of names) {
        const raw = readDeviceValueStrict(name, owner);
        if (raw === null) throw new Error('Intenzione bozza scomparsa durante la lettura.');
        // Malformed/unknown-owner records fail closed before filtering.
        const evidence = parseWriterEvidence(name, owner, raw);
        scanned.push(evidence);
        const record = JSON.parse(raw) as BufferedWriterIntent;
        if (record.draftName === draftName) {
            matches.push(evidence);
            if (matches.length > 64) throw new Error('Troppe bozze concorrenti: esportazione di recupero necessaria.');
        }
    }
    assertStableWriterEvidence(names, undefined, scanned, () => ownerWriterNames(owner), {
        inventory: 'Copie bufferizzate o consenso cambiati durante la lettura.',
        value: 'Copia bufferizzata modificata durante la verifica.',
    }, name => readDeviceValueStrict(name, owner), () => undefined);
    return matches;
}

/**
 * Synchronously preserve this editor's latest value BEFORE attempting any shared-key update.
 * Writers in different tabs use different keys even if they read the same shared image.
 */
/** Only a genuinely absent previously written slot may be resealed under a new random key. */
export class BufferedWriterConsumedError extends Error {
    constructor() {
        super('Intenzione bozza già confermata da un altro editor; serve nuova testimonianza.');
        this.name = 'BufferedWriterConsumedError';
    }
}

export function writeBufferedWriterIntent(
    name: string, owner: string, draftName: string, value: string,
    expectedRaw: string | null,
    parent?: WriterLineageReference,
): string {
    if (!validIntentName(name) || !draftName.startsWith('draft:buffered:')) {
        throw new Error('Identità intenzione bozza non valida.');
    }
    const current = readDeviceValueStrict(name, owner);
    if (current === null && expectedRaw !== null) throw new BufferedWriterConsumedError();
    if (current !== expectedRaw) throw new Error('Intenzione bozza modificata esternamente: copia conservata.');
    let previousParent: WriterLineageReference | undefined;
    if (current !== null) {
        const evidence = parseWriterEvidence(name, owner, current);
        const parsed = JSON.parse(evidence.raw) as BufferedWriterIntent;
        if (parsed.draftName !== draftName) throw new Error('Intenzione bozza associata a un altro campo.');
        previousParent = evidence.parent;
    }
    const raw = JSON.stringify({
        __logbookBufferedWriterIntent: 1, owner, draftName, value,
        revisionId: newWriterRevisionId(),
        ...((previousParent ?? (current === null ? parent : undefined))
            ? { parent: previousParent ?? parent } : {}),
    } satisfies BufferedWriterIntent);
    writeDeviceValue(name, raw, owner);
    return raw;
}

export function clearBufferedWriterIntent(name: string, owner: string, expectedRaw: string): void {
    if (!validIntentName(name)) throw new Error('Identità intenzione bozza non valida.');
    const current = readDeviceValueStrict(name, owner);
    if (current !== expectedRaw) throw new Error('Intenzione bozza diversa: originale conservato.');
    parseWriterEvidence(name, owner, current);
    writeDeviceValue(name, null, owner);
}
