import { getArchiveRecord, observeArchiveRecord, updateArchiveRecord } from './secureArchiveRepository';
import { getStorageMarker } from '../storageIntegrity';
import { ownerConsentRevision } from './localConsentReconciliation';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { generateId } from '../utils/date';
import { normalizeStorageOwner } from './owner';
import { validateLocalEnvelope, type LocalEnvelope } from './localEnvelopeValidation';
import { CURRENT_DATA_SCHEMA, CURRENT_LOCAL_ENVELOPE, CURRENT_SYNC_PROTOCOL } from '../schemaEvolution';

const parse = (value: unknown) => UserDataSchema.parse(value) as unknown as UserData;

const currentEnvelopeVersions = () => ({
    version: CURRENT_LOCAL_ENVELOPE,
    dataSchemaVersion: CURRENT_DATA_SCHEMA,
    syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
});

export async function readLocal(owner: string): Promise<LocalEnvelope | undefined> {
    owner = normalizeStorageOwner(owner);
    return validateLocalEnvelope(await getArchiveRecord<any>(owner), owner);
}

export async function observeLocalArchive(owner: string) {
    owner = normalizeStorageOwner(owner);
    const observed = await observeArchiveRecord(owner);
    if (!observed) return undefined;
    const local = validateLocalEnvelope(observed.value, owner);
    return local ? { local, ciphertextDigest: observed.ciphertextDigest, vault: observed.vault } : undefined;
}

export async function initializeLocal(owner: string, data: UserData, completeMonths?: string[], guard?: () => boolean): Promise<void> {
    owner = normalizeStorageOwner(owner);
    const parsed = structuredClone(parse(data));
    await updateArchiveRecord<any>(owner, raw => {
        if (guard && !guard()) throw new Error('Inizializzazione locale invalidata dal cambio sessione');
        const current = validateLocalEnvelope(raw, owner);
        // Bootstrap is create-if-absent, not a replacement write: the journal
        // can be empty (especially for guest or an acknowledged account) while
        // a concurrent tab has already committed durable business edits.
        if (current) return raw;
        if (owner === 'guest' && getStorageMarker(undefined, owner)) {
            throw new Error('Archivio guest precedentemente salvato ma non più disponibile: dati superstiti preservati per il recupero.');
        }
        return { ...currentEnvelopeVersions(), ...ownerConsentRevision(owner), owner, actorId: generateId('actor'), actorSeq: 0, clock: {}, data: parsed, baseline: parsed, completeMonths: completeMonths ?? [], pending: [], syncMetaByDocument: {}, replica: null, revision: 0 };
    });
}

