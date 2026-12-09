import { DomainParsers } from '../schema';
import { readBrowserValueStrict } from './browserStorage';
import { stableStorageKeyInventory } from './stableStorageKeyInventory';
import type { WorkoutSession } from '../../types';
import { deviceKey, protectedDeviceKey, readDeviceValueStrict } from './deviceStorage';
import { assertWorkoutSessionIdentities } from './domainOperations/validation';

const VERSION = 1;
export const MAX_SEQUENCE = Number.MAX_SAFE_INTEGER - 1;
const tokenPattern = /^[a-f0-9]{32}$/;
const SLOT_PREFIX = 'workout-intent:';
export const slotName = (id: string) => SLOT_PREFIX + id;

export type PlainWorkoutSnapshot = {
    __logbookWorkoutSnapshot: 1;
    owner: string;
    consentRevision: number;
    workout: WorkoutSession;
};

export const readDeviceConsentRevision = (owner: string): number | undefined => {
    if (!owner.startsWith('user:')) return undefined;
    const saved = readBrowserValueStrict(`logbook:v2:${owner}:health-consent-generation`);
    if (saved === null) return undefined;
    const revision = Number(saved);
    if (!/^[1-9]\d*$/.test(saved) || !Number.isSafeInteger(revision)) {
        throw new Error('Generazione consenso workout non verificabile: copia preservata.');
    }
    return revision;
};

/** An account snapshot without its source consent epoch is not safe to hydrate or rewrite. */
export function assertWorkoutSnapshotEpoch(
    owner: string, sourceRevision?: number, envelopeRevision?: number,
): void {
    if (!owner.startsWith('user:')) return;
    const current = readDeviceConsentRevision(owner);
    if (envelopeRevision !== undefined && current !== undefined && envelopeRevision !== current) {
        throw new Error('Generazione consenso locale incoerente: workout preservato.');
    }
    if (sourceRevision === undefined) {
        throw new Error('Workout di una generazione di consenso non verificabile: copia preservata.');
    }
    if (sourceRevision !== current || (envelopeRevision !== undefined && sourceRevision !== envelopeRevision)) {
        throw new Error('Workout appartenente a una generazione di consenso precedente: copia preservata.');
    }
}


export type WorkoutDeviceIntent = {
    __logbookWorkoutIntent: 1;
    owner: string;
    generation: string;
    sequence: number;
    // A device-only edit must prove the originating account consent epoch.
    // Guest device state does not use an account consent revision.
    consentRevision?: number;
    // Identifies each edit even when concurrent tabs allocate the same sequence.
    intentId: string;
    // Every snapshot names its predecessor, so committed descendants can prove
    // which unacknowledged versions they supersede without a shared write lock.
    parentIntentId?: string;
    // Bounded ancestry proves stale retries without retaining unbounded keys.
    ancestorIds?: string[];
    // Frozen when the first synchronous snapshot is written. Used to fence an
    // untracked cross-tab envelope, not to replace the journal.
    baseline: WorkoutSession | null;
    workout: WorkoutSession;
};

export function validatedWorkout(value: unknown, strictIdentity = true): WorkoutSession {
    const parsed = DomainParsers.parseActiveWorkout(value);
    if (!parsed || !parsed.id || !value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Snapshot workout di recupero non valido.');
    }
    if (strictIdentity) assertWorkoutSessionIdentities(parsed, 'Recupero allenamento');
    // Keep the precise snapshot bytes. Zod's field sanitizers must not silently
    // discard a device draft or make the next edit look like a competing tab.
    return value as WorkoutSession;
}


export function parseIntent(value: unknown, owner: string): WorkoutDeviceIntent | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || !Object.hasOwn(value, '__logbookWorkoutIntent')) return null;
    const raw = value as Partial<WorkoutDeviceIntent>;
    if (owner.startsWith('user:') && raw.consentRevision === undefined) {
        throw new Error('Intento workout senza provenienza del consenso: copia preservata.');
    }
    if (typeof raw.intentId !== 'string' || !tokenPattern.test(raw.intentId)) {
        throw new Error('Intento workout senza identificativo verificabile: copia preservata.');
    }
    if (raw.__logbookWorkoutIntent !== VERSION || raw.owner !== owner
        || typeof raw.generation !== 'string' || !tokenPattern.test(raw.generation)
        || typeof raw.sequence !== 'number' || !Number.isSafeInteger(raw.sequence)
        || raw.sequence < 1 || raw.sequence > MAX_SEQUENCE
        || (raw.consentRevision !== undefined && (!Number.isSafeInteger(raw.consentRevision)
            || raw.consentRevision < 1))
        || (raw.parentIntentId !== undefined && (typeof raw.parentIntentId !== 'string' || !tokenPattern.test(raw.parentIntentId)))
        || (raw.ancestorIds !== undefined && (!Array.isArray(raw.ancestorIds) || raw.ancestorIds.length > 64
            || raw.ancestorIds.some(id => typeof id !== 'string' || !tokenPattern.test(id))
            || new Set(raw.ancestorIds).size !== raw.ancestorIds.length
            || (raw.parentIntentId !== undefined && raw.ancestorIds[0] !== raw.parentIntentId)))
        || (raw.baseline !== null && (!raw.baseline || typeof raw.baseline !== 'object'))) {
        throw new Error('Metadati workout di recupero incompatibili: archivio preservato.');
    }
    const workout = validatedWorkout(raw.workout);
    const baseline = raw.baseline === null ? null : validatedWorkout(raw.baseline, false);
    return { __logbookWorkoutIntent: 1, owner, generation: raw.generation, sequence: raw.sequence,
        ...(raw.consentRevision !== undefined ? { consentRevision: raw.consentRevision } : {}),
        intentId: raw.intentId,
        ...(raw.parentIntentId ? { parentIntentId: raw.parentIntentId } : {}),
        ...(raw.ancestorIds ? { ancestorIds: raw.ancestorIds } : {}), baseline, workout };
}

/**
 * One immutable AEAD witness per synchronous edit. Different browser tabs can
 * overwrite the shared workout key, but never each other's random intent key.
 * Journalled descendants supersede their full predecessor chain.
 */
export function readRecoverySlots(owner: string): Array<{ name: string; intent: WorkoutDeviceIntent }> {
    const prefixes = [protectedDeviceKey(SLOT_PREFIX, owner), deviceKey(SLOT_PREFIX, owner)];
    const keys: Array<{ key: string; id: string }> = [];
    const inventory = stableStorageKeyInventory('Inventario copie workout modificato durante il recupero: dati preservati.');
    for (const key of inventory) {
        const prefix = prefixes.find(candidate => key.startsWith(candidate));
        if (prefix) keys.push({ key, id: key.slice(prefix.length) });
    }
    const scanned = keys.sort((a, b) => a.key.localeCompare(b.key)).map(({ id }) => {
        if (!tokenPattern.test(id)) throw new Error('Copia workout di recupero incompatibile: dati preservati.');
        const name = slotName(id);
        const raw = readDeviceValueStrict(name, owner);
        if (!raw) throw new Error('Copia workout modificata durante il recupero: dati preservati.');
        let parsed: unknown;
        try { parsed = JSON.parse(raw); }
        catch { throw new Error('Copia workout corrotta: dati preservati.'); }
        const intent = parseIntent(parsed, owner);
        if (!intent || intent.intentId !== id) throw new Error('Identità della copia workout incoerente: dati preservati.');
        return { name, intent, raw };
    });
    // The first inventory can be internally stable while another tab adds a
    // competing immutable witness during these authenticated value reads.
    const after = stableStorageKeyInventory('Copie workout cambiate durante il recupero: dati preservati.');
    const currentKeys = [...after].filter(key => prefixes.some(prefix => key.startsWith(prefix)));
    if (currentKeys.length !== keys.length || keys.some(({ key }) => !after.has(key))) {
        throw new Error('Copie workout cambiate durante il recupero: dati preservati.');
    }
    for (const slot of scanned) {
        if (readDeviceValueStrict(slot.name, owner) !== slot.raw) {
            throw new Error('Copia workout modificata durante la verifica: dati preservati.');
        }
    }
    return scanned.map(({ name, intent }) => ({ name, intent }));
}

/** Shared synchronous snapshot, complemented by immutable recovery witnesses. */
export function readWorkoutDeviceIntent(owner: string): WorkoutDeviceIntent | null {
    const raw = readDeviceValueStrict('workout', owner);
    if (raw === null) return null;
    let value: unknown;
    try { value = JSON.parse(raw); }
    catch { throw new Error('Snapshot workout esistente corrotto: non può essere sovrascritto.'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Snapshot workout esistente non valido: non può essere sovrascritto.');
    }
    return parseIntent(value, owner);
}

export function unwrapWorkoutDeviceSnapshot(value: unknown, owner: string): {
    workout: unknown; isIntent: boolean; consentRevision?: number;
} {
    const intent = parseIntent(value, owner);
    if (intent) return { workout: intent.workout, isIntent: true, consentRevision: intent.consentRevision };
    if (value && typeof value === 'object' && !Array.isArray(value)
        && Object.hasOwn(value, '__logbookWorkoutSnapshot')) {
        const record = value as Partial<PlainWorkoutSnapshot>;
        if (record.__logbookWorkoutSnapshot !== 1 || record.owner !== owner
            || !Number.isSafeInteger(record.consentRevision) || (record.consentRevision ?? 0) < 1) {
            throw new Error('Metadati dello snapshot workout non validi: copia preservata.');
        }
        return { workout: record.workout, isIntent: false, consentRevision: record.consentRevision };
    }
    return { workout: value, isIntent: false };
}

