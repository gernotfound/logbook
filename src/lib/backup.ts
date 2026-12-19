import equal from 'fast-deep-equal';
import { DomainParsers, UserDataSchema } from './schema';
import type { UserData } from '../types';
import { getLocalDateString } from './utils/date';
import { normalizeBusinessId } from './businessIdentity';
import { requireCanonicalWorkoutDate } from './sync/monthlyIntegrity';
import { assertWorkoutSessionIdentities } from './sync/domainOperations/validation';
import { selectBackupDeviceDrafts } from './backupDeviceDraftSelection';
import { calculateLoggedMealTotals } from './nutrition/calculateLoggedMealTotals';
import { findLossyNormalization } from './sync/businessNormalizationIntegrity';
import {
    CURRENT_BACKUP_SCHEMA,
    CURRENT_DATA_SCHEMA,
    CURRENT_SYNC_PROTOCOL,
    normalizeBackupRecord,
} from './schemaEvolution';

export type ImportMode = 'merge' | 'restore';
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
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function parseBackupCoverage(value: unknown): BackupCoverage {
    if (!isRecord(value)) throw new Error('Coverage del backup mancante o non valida.');
    if (value.scope !== 'device' && value.scope !== 'cloud-and-device') {
        throw new Error('Coverage del backup non valida: scope sconosciuto.');
    }
    if (!Array.isArray(value.months) || value.months.some(month => typeof month !== 'string' || !MONTH_RE.test(month))) {
        throw new Error('Coverage del backup non valida: mesi non validi.');
    }
    const months = value.months as string[];
    if (new Set(months).size !== months.length) throw new Error('Coverage del backup non valida: mesi duplicati.');
    if (value.readStartedAt !== undefined && typeof value.readStartedAt !== 'string') {
        throw new Error('Coverage del backup non valida: inizio lettura non valido.');
    }
    if (value.readCompletedAt !== undefined && typeof value.readCompletedAt !== 'string') {
        throw new Error('Coverage del backup non valida: fine lettura non valida.');
    }
    return {
        scope: value.scope,
        months: [...months],
        ...(value.readStartedAt !== undefined ? { readStartedAt: value.readStartedAt } : {}),
        ...(value.readCompletedAt !== undefined ? { readCompletedAt: value.readCompletedAt } : {}),
    };
}

function validateImportData(value: unknown): asserts value is Record<string, unknown> {
    if (!isRecord(value)) throw new Error('Dati del backup non validi. Il file originale non è stato modificato.');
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

function parsePreservingImportBusiness(value: Record<string, unknown>): UserData {
    const parsed = UserDataSchema.parse(value) as unknown as UserData;
    if (findLossyNormalization(value, parsed)) {
        throw new Error('Il backup contiene dati non conservabili senza perdita: importazione annullata. Conserva il file originale.');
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
    // Guest share keeps the local protocol. Public account share passes the
    // account fitness protocol so the file does not reissue the replica flow.
    protocol: BackupPayload['syncProtocolVersion'] = CURRENT_SYNC_PROTOCOL,
) {
    return {
        ...backupMetadata(null, { scope: 'device', months: [] }),
        syncProtocolVersion: protocol,
        type: 'share' as const,
        userData: structuredClone(userData),
    };
}

export function decodeImport(payload: unknown, owner: string) {
    if (!isRecord(payload)) {
        throw new Error('Formato file non valido o non supportato.');
    }

    // The version discriminator is authoritative before current-container fields.
    // Future backup schemas may change format/type while remaining valid containers.
    const normalized = normalizeBackupRecord(payload);
    if (normalized.format !== 'logbook-backup') throw new Error('Formato file non valido o non supportato.');
    if (normalized.type !== 'backup' && normalized.type !== 'share') throw new Error('Tipo file non valido o non supportato.');

    const share = normalized.type === 'share';
    const coverage = share ? undefined : parseBackupCoverage(normalized.coverage);
    const sourceOwner = typeof normalized.owner === 'string' ? normalized.owner : null;
    if (!share && sourceOwner && sourceOwner !== owner) {
        throw new Error('Sicurezza: Non puoi importare il backup di un altro utente. Accedi con il proprietario del backup.');
    }

    const data = normalized.userData;
    validateImportData(data);
    const sanitizedData = structuredClone(data);
    if (!share && sanitizedData.activeWorkout !== undefined && sanitizedData.activeWorkout !== null) {
        const activeWorkout = DomainParsers.parseActiveWorkout(sanitizedData.activeWorkout);
        if (!activeWorkout) {
            throw new Error('Il backup contiene un allenamento attivo non valido: importazione annullata senza modificare i dati.');
        }
        try {
            assertWorkoutSessionIdentities(activeWorkout, 'activeWorkout');
        } catch (error) {
            throw new Error('Il backup contiene un allenamento attivo con identificativi non validi: importazione annullata.', { cause: error });
        }
    }
    const selected = share
        ? Object.fromEntries(arrays.filter(key => ['library', 'routines', 'trainingCycles'].includes(key) && sanitizedData[key] !== undefined).map(key => [key, sanitizedData[key]]))
        : sanitizedData;
    // Validate the original selected fields before merge collisions can hide
    // loss and before active-workout parsing can discard nested attributes.
    // Legal acceptance is deliberately never imported; share-only exclusions
    // and optional raw recovery evidence are outside the business selection.
    const business = { ...selected };
    delete business.legalConsent;
    parsePreservingImportBusiness(business);

    const onlineEvidence = normalized.syncProtocolVersion === 4;
    const device = !share && !onlineEvidence && isRecord(normalized.recovery) && isRecord(normalized.recovery.device)
        ? normalized.recovery.device : null;
    // Device-only recovery is optional: an oversized or damaged draft section
    // must not invalidate otherwise valid business data. Report the omission
    // explicitly before confirmation and keep the original file untouched.
    let deviceDrafts: ReturnType<typeof selectBackupDeviceDrafts> = [];
    let deviceDraftRecoveryWarning: string | null = null;
    if (!share && onlineEvidence && normalized.recovery !== undefined) {
        deviceDraftRecoveryWarning = 'Le copie di recupero Protocollo 4 restano nel file originale e non sono bozze portabili.';
    } else if (!share) {
        try {
            deviceDrafts = selectBackupDeviceDrafts(normalized.recovery);
        } catch (error) {
            deviceDraftRecoveryWarning = error instanceof Error ? error.message
                : 'Bozze di recupero non verificabili.';
        }
    }
    return { data: selected, share, ownerUnknown: !share && !sourceOwner, coverage,
        hasDeviceRecovery: !share && normalized.recovery !== undefined,
        deviceDrafts, deviceDraftRecoveryWarning,
        deviceWorkoutRaw: typeof device?.workout === 'string' ? device.workout : null,
        deviceTimerRaw: typeof device?.timer === 'string' ? device.timer : null,
        exportedAt: typeof normalized.exportedAt === 'string' ? normalized.exportedAt : '' };
}

function mergeMissing(local: unknown, incoming: unknown): unknown {
    if (local === undefined || local === null || local === '') return structuredClone(incoming);
    if (Array.isArray(local) && Array.isArray(incoming)) {
        if ([...local, ...incoming].every(item => isRecord(item) && item.id !== undefined)) {
            const merged = new Map(local.map(item => [String(item.id), structuredClone(item)]));
            for (const item of incoming) if (!merged.has(String(item.id))) merged.set(String(item.id), structuredClone(item));
            return [...merged.values()];
        }
        return [...new Set([...local, ...incoming])];
    }
    if (isRecord(local) && isRecord(incoming)) {
        return Object.fromEntries([...new Set([...Object.keys(local), ...Object.keys(incoming)])].map(key =>
            [key, Object.hasOwn(incoming, key) ? mergeMissing(local[key], incoming[key]) : structuredClone(local[key])]));
    }
    return structuredClone(local);
}

function restoreWithCoverage(current: UserData, incoming: Record<string, unknown>, coverage?: BackupCoverage): Record<string, unknown> {
    const restored = { ...structuredClone(current), ...structuredClone(incoming) } as Record<string, unknown>;
    if (coverage?.scope !== 'cloud-and-device') {
        if (Array.isArray(incoming.history)) {
            const historyById = new Map<string, unknown>();
            for (const item of current.history ?? []) {
                const id = normalizeBusinessId(item.id);
                if (id) historyById.set(id, structuredClone(item));
            }
            for (const item of incoming.history) {
                const id = isRecord(item) ? normalizeBusinessId(item.id) : null;
                if (id) historyById.set(id, structuredClone(item));
            }
            restored.history = [...historyById.values()];
        }
        if (isRecord(incoming.nutrition)) {
            restored.nutrition = { ...structuredClone(current.nutrition ?? {}), ...structuredClone(incoming.nutrition) };
        }
    }
    return restored;
}

export function prepareImport(current: UserData, incoming: Record<string, unknown>, mode: ImportMode, coverage?: BackupCoverage): { data: UserData; collisions: number } {
    let collisions = 0;
    for (const key of arrays) {
        if (!Array.isArray(incoming[key])) continue;
        const local = new Map((current[key] ?? []).map(item => [String(item.id), item]));
        for (const item of incoming[key] as Array<{ id: string }>) {
            if (local.has(String(item.id)) && !equal(local.get(String(item.id)), item)) collisions++;
        }
    }
    for (const [date, day] of Object.entries(isRecord(incoming.nutrition) ? incoming.nutrition : {})) {
        if (current.nutrition?.[date] && !equal(current.nutrition[date], day)) collisions++;
    }
    const raw = mode === 'restore' ? restoreWithCoverage(current, incoming, coverage) : mergeMissing(current, incoming);
    const data = parsePreservingImportBusiness({ ...(raw as Record<string, unknown>), legalConsent: current.legalConsent });
    for (const [date, day] of Object.entries(data.nutrition ?? {})) {
        if (!day.meals?.length) continue;
        // Validate derived arithmetic in both modes; restore still preserves the recorded totals.
        const totals = calculateLoggedMealTotals(day.meals);
        if (mode === 'merge' && isRecord(incoming.nutrition) && incoming.nutrition[date]
            && !equal(day.meals, current.nutrition?.[date]?.meals)) {
            Object.assign(day, totals);
        }
    }
    return { data, collisions };
}
