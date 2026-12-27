import { openArchiveRecord, readArchiveCiphertext, writeArchiveRecord } from './secureArchiveRepository';
import { requireUnlockedLocalKey } from './secureArchiveSession';
import { getStorageMarker } from '../storageIntegrity';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { generateId } from '../utils/date';
import { normalizeStorageOwner } from './owner';
import { validateLocalEnvelope, type LocalEnvelope } from './localEnvelopeValidation';
import { CURRENT_DATA_SCHEMA, CURRENT_LOCAL_ENVELOPE, CURRENT_SYNC_PROTOCOL } from '../schemaEvolution';

const parse = (value: unknown) => UserDataSchema.parse(value) as unknown as UserData;

export const currentEnvelopeVersions = () => ({
    version: CURRENT_LOCAL_ENVELOPE,
    dataSchemaVersion: CURRENT_DATA_SCHEMA,
    syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
});

/** Envelope 5 keeps the fields of the retired sync between devices, empty: no
 * code reads them, but every version of the app requires them to be present. */
export function newLocalEnvelope(owner: string, data: UserData, completeMonths: string[] = []): LocalEnvelope {
    return { ...currentEnvelopeVersions(), owner, actorId: generateId('actor'), actorSeq: 0, clock: {}, data,
        baseline: data, completeMonths, pending: [], syncMetaByDocument: {}, revision: 0 };
}

type VerifiedArchive = Readonly<{ ciphertext: string; envelope: LocalEnvelope }>;

/** Private copy of the archive this tab last authenticated and validated. It
 * belongs to one unlocked vault key: locking the vault makes it unreachable. */
const verifiedByKey = new WeakMap<Uint8Array, VerifiedArchive>();

/** Every call reads IndexedDB and the vault again. Only bytes other than the
 * ones already authenticated are decrypted and validated. */
async function openVerifiedLocal(owner: string): Promise<VerifiedArchive | undefined> {
    const key = requireUnlockedLocalKey(owner);
    const known = verifiedByKey.get(key);
    if (known && await readArchiveCiphertext(owner) === known.ciphertext
        && requireUnlockedLocalKey(owner) === key) return known;
    const record = await openArchiveRecord<unknown>(owner);
    const envelope = validateLocalEnvelope(record?.value, owner);
    if (!record || !envelope) return undefined;
    const verified = { ciphertext: record.ciphertext, envelope };
    if (requireUnlockedLocalKey(owner) === key) verifiedByKey.set(key, verified);
    return verified;
}

export async function readLocal(owner: string): Promise<LocalEnvelope | undefined> {
    const verified = await openVerifiedLocal(normalizeStorageOwner(owner));
    return verified && structuredClone(verified.envelope);
}

/** Atomic change of the envelope, inside one IndexedDB transaction as before:
 * concurrent writers keep their order. The callback stays synchronous, must
 * not edit its input and returns it unchanged for a no-op. */
export async function updateLocal(
    owner: string, transform: (current: LocalEnvelope | undefined) => LocalEnvelope,
): Promise<void> {
    const key = requireUnlockedLocalKey(owner);
    let written: LocalEnvelope | undefined;
    const ciphertext = await writeArchiveRecord<unknown>(owner, raw => {
        const known = verifiedByKey.get(key)?.envelope;
        const current = known && raw === known ? known : validateLocalEnvelope(raw, owner);
        const next = transform(current);
        if (current && next === current) return raw;
        return written = next;
    }, { verified: stored => {
        const known = verifiedByKey.get(key);
        return known?.ciphertext === stored ? known.envelope : undefined;
    } });
    if (written && ciphertext !== undefined) {
        // Keep exactly what a later reading of these bytes would return.
        verifiedByKey.set(key, { ciphertext, envelope: JSON.parse(JSON.stringify(written)) as LocalEnvelope });
    }
}

export async function initializeLocal(owner: string, data: UserData, completeMonths?: string[], guard?: () => boolean): Promise<void> {
    owner = normalizeStorageOwner(owner);
    const parsed = structuredClone(parse(data));
    await updateLocal(owner, current => {
        if (guard && !guard()) throw new Error('Inizializzazione locale invalidata dal cambio sessione');
        // Bootstrap is create-if-absent, not a replacement write: the journal
        // can be empty (especially for guest or an acknowledged account) while
        // a concurrent tab has already committed durable business edits.
        if (current) return current;
        if (owner === 'guest' && getStorageMarker(undefined, owner)) {
            throw new Error('Archivio guest precedentemente salvato ma non più disponibile: dati superstiti preservati per il recupero.');
        }
        return newLocalEnvelope(owner, parsed, completeMonths);
    });
}

