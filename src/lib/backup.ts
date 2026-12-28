import equal from 'fast-deep-equal';
import { DomainParsers, UserDataSchema } from './schema';
import type { UserData } from '../types';
import { getLocalDateString } from './utils/date';
import { normalizeBusinessId } from './businessIdentity';
import { requireCanonicalWorkoutDate } from './sync/monthlyIntegrity';
import { assertWorkoutSessionIdentities } from './sync/domainOperations/validation';
import { calculateLoggedMealTotals } from './nutrition/calculateLoggedMealTotals';
import { findLossyNormalization } from './sync/businessNormalizationIntegrity';
import {
    CURRENT_BACKUP_SCHEMA,
    CURRENT_DATA_SCHEMA,
    CURRENT_SYNC_PROTOCOL,
    normalizeBackupRecord,
} from './schemaEvolution';
import { UserMessageError } from './userMessage';

export interface BackupCoverage {
    scope: 'device' | 'cloud-and-device';
    months: string[];
    readStartedAt?: string;
    readCompletedAt?: string;
}
export interface BackupPayload {
    format: 'logbook-backup';
    version: typeof CURRENT_BACKUP_SCHEMA;
    dataSchemaVersion: typeof CURRENT_DATA_SCHEMA;
    syncProtocolVersion: typeof CURRENT_SYNC_PROTOCOL | 4;
    type: 'backup';
    owner: string | null;
    exportedAt: string;
    coverage: BackupCoverage;
    userData: UserData;
    recovery?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
const arrays = ['library', 'routines', 'history', 'customFoods', 'trainingCycles', 'supplements'] as const;
const SHARED_COLLECTIONS = ['library', 'routines', 'trainingCycles'] as const;

function validateBusinessData(value: unknown): asserts value is Record<string, unknown> {
    if (!isRecord(value)) throw new Error('Dati del file non validi. Il file originale non è stato modificato.');
    const checkIds = (items: unknown, path: string) => {
        if (!Array.isArray(items)) throw new Error(`${path}: atteso un elenco.`);
        const ids = new Set<string>();
        for (const item of items) {
            const rawId = isRecord(item) ? item.id : undefined;
            const id = normalizeBusinessId(rawId);
            if (!id) throw new Error(`${path}: identificativo non valido.`);
            if (ids.has(id)) throw new Error(`${path}: identificativo duplicato ${id}.`);
            ids.add(id);
        }
    };
    for (const key of arrays) if (value[key] !== undefined) checkIds(value[key], key);

    if (Array.isArray(value.history)) {
        const ids = new Set<string>();
        for (const item of value.history) {
            const rawId = isRecord(item) ? item.id : undefined;
            const id = normalizeBusinessId(rawId);
            if (!id) throw new Error('history: elemento senza identificativo valido.');
            if (ids.has(id)) throw new Error(`history: identificativo duplicato ${id}.`);
            ids.add(id);
            if (!isRecord(item)) throw new Error('history: elemento non valido.');
            assertWorkoutSessionIdentities(item as any, `history.${id}`);
            requireCanonicalWorkoutDate(item as any, `history.${id}`);
        }
    }

    if (Array.isArray(value.routines)) for (const [index, routine] of value.routines.entries()) {
        if (!isRecord(routine) || routine.exercises === undefined) continue;
        if (!Array.isArray(routine.exercises)) throw new Error(`routines.${index}.exercises: atteso un elenco.`);
        const seen = new Set<string>();
        for (const exercise of routine.exercises) {
            if (!isRecord(exercise)) throw new Error(`routines.${index}.exercises: elemento senza identificativo valido.`);
            const normalized = normalizeBusinessId(exercise.exId);
            if (!normalized) throw new Error(`routines.${index}.exercises: esercizio senza identificativo valido.`);
            if (seen.has(normalized)) throw new Error(`routines.${index}.exercises: identificativo duplicato ${normalized}.`);
            seen.add(normalized);
        }
    }

    if (Array.isArray(value.trainingCycles)) for (const [index, cycle] of value.trainingCycles.entries()) {
        if (!isRecord(cycle) || cycle.routines === undefined) continue;
        if (!Array.isArray(cycle.routines)) throw new Error(`trainingCycles.${index}.routines: atteso un elenco.`);
        const seen = new Set<string>();
        for (const routine of cycle.routines) {
            if (!isRecord(routine)) throw new Error(`trainingCycles.${index}.routines: elemento senza identificativo valido.`);
            const normalized = normalizeBusinessId(routine.routineId);
            if (!normalized) throw new Error(`trainingCycles.${index}.routines: routine senza identificativo valido.`);
            if (seen.has(normalized)) throw new Error(`trainingCycles.${index}.routines: identificativo duplicato ${normalized}.`);
            seen.add(normalized);
        }
    }

    for (const key of ['profile', 'nutrition', 'catalogOverrides', 'pendingConflicts']) {
        if (value[key] !== undefined && !isRecord(value[key])) throw new Error(`${key}: atteso un oggetto.`);
    }
    if (isRecord(value.nutrition)) for (const [date, day] of Object.entries(value.nutrition)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || getLocalDateString(new Date(`${date}T12:00:00`)) !== date || !isRecord(day) || day.date !== date) {
            throw new Error(`Giornata nutrizione non valida o incoerente: ${date}.`);
        }
        for (const key of ['meals', 'supplementsIntake', 'cardioSessions']) {
            if (day[key] === undefined) continue;
            checkIds(day[key], `nutrition.${date}.${key}`);
            for (const item of day[key] as unknown[]) {
                if (!isRecord(item)) continue;
                const normalizedId = normalizeBusinessId(item.id);
                if (!normalizedId) throw new Error(`nutrition.${date}.${key}: identificativo non valido.`);
                if (key === 'supplementsIntake') {
                    const normalizedSupplementId = normalizeBusinessId(item.supplementId);
                    if (!normalizedSupplementId) {
                        throw new Error(`nutrition.${date}.supplementsIntake: integratore senza identificativo valido.`);
                    }
                }
            }
        }
    }
}

function parsePreservingBusiness(value: Record<string, unknown>): UserData {
    const parsed = UserDataSchema.parse(value) as unknown as UserData;
    if (findLossyNormalization(value, parsed)) {
        throw new Error('Il file contiene dati non conservabili senza perdita: operazione annullata.');
    }
    return parsed;
}

function backupMetadata(owner: string | null, coverage: BackupCoverage, recovery?: unknown) {
    return {
        format: 'logbook-backup' as const,
        version: CURRENT_BACKUP_SCHEMA,
        dataSchemaVersion: CURRENT_DATA_SCHEMA,
        syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
        owner,
        exportedAt: new Date().toISOString(),
        coverage,
        recovery,
    };
}

export function createBackup(userData: UserData, owner: string | null, coverage: BackupCoverage = { scope: 'device', months: [] }, recovery?: unknown, protocol: BackupPayload['syncProtocolVersion'] = CURRENT_SYNC_PROTOCOL): BackupPayload {
    return {
        ...backupMetadata(owner, coverage, recovery),
        syncProtocolVersion: protocol,
        type: 'backup',
        userData: structuredClone(userData),
    };
}

export function createShareBackup(
    userData: Pick<UserData, 'library' | 'routines' | 'trainingCycles'>,
    // Guest share keeps the local protocol; account share passes the account
    // protocol, so the file declares the archive it comes from.
    protocol: BackupPayload['syncProtocolVersion'] = CURRENT_SYNC_PROTOCOL,
) {
    return {
        ...backupMetadata(null, { scope: 'device', months: [] }),
        syncProtocolVersion: protocol,
        type: 'share' as const,
        userData: structuredClone(userData),
    };
}

/** Proves in memory that an export keeps every business value it claims to
 * contain. The file is a readable copy: no path loads it back into a diary. */
export function verifyBackupBusiness(backup: BackupPayload): UserData {
    const data: unknown = backup.userData;
    validateBusinessData(data);
    if (data.activeWorkout !== undefined && data.activeWorkout !== null) {
        const activeWorkout = DomainParsers.parseActiveWorkout(data.activeWorkout);
        if (!activeWorkout) throw new Error('Il file contiene un allenamento attivo non valido: operazione annullata.');
        assertWorkoutSessionIdentities(activeWorkout, 'activeWorkout');
    }
    const verified = parsePreservingBusiness(data);
    // Rejects totals that cannot be represented; the recorded ones are kept.
    for (const day of Object.values(verified.nutrition ?? {})) {
        if (day.meals?.length) calculateLoggedMealTotals(day.meals);
    }
    return verified;
}

/** Only files made to share exercises, routines and cycles can be imported.
 * A diary backup is refused whatever its owner: restoring from a file is not
 * a supported operation (PO decision, 2026-12-23). */
export function decodeShareImport(payload: unknown): Record<string, unknown> {
    if (!isRecord(payload)) {
        throw new Error('Formato file non valido o non supportato.');
    }

    // The version discriminator is authoritative before current-container fields.
    // Future backup schemas may change format/type while remaining valid containers.
    const normalized = normalizeBackupRecord(payload);
    if (normalized.format !== 'logbook-backup') throw new Error('Formato file non valido o non supportato.');
    if (normalized.type === 'backup') {
        throw new UserMessageError('Questo file è una copia del diario e non può essere importato. Puoi importare solo file di condivisione con esercizi, schede e pianificazioni.');
    }
    if (normalized.type !== 'share') throw new Error('Tipo file non valido o non supportato.');

    const data = normalized.userData;
    validateBusinessData(data);
    const selected = structuredClone(Object.fromEntries(SHARED_COLLECTIONS
        .filter(key => data[key] !== undefined).map(key => [key, data[key]])));
    // Validate the original fields before collisions with local items can hide loss.
    parsePreservingBusiness(selected);
    return selected;
}

/** Adds the missing shared items. Existing items always win. */
export function prepareShareImport(current: UserData, incoming: Record<string, unknown>): { data: UserData; collisions: number } {
    let collisions = 0;
    const merged: Record<string, unknown> = { ...current };
    for (const key of SHARED_COLLECTIONS) {
        if (!Array.isArray(incoming[key])) continue;
        const items = new Map<string, unknown>((current[key] ?? []).map(item => [String(item.id), item]));
        for (const item of incoming[key] as Array<{ id: unknown }>) {
            const id = String(item.id);
            if (!items.has(id)) items.set(id, item);
            else if (!equal(items.get(id), item)) collisions++;
        }
        merged[key] = [...items.values()];
    }
    return { data: parsePreservingBusiness(structuredClone(merged)), collisions };
}
