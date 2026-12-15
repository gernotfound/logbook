import equal from 'fast-deep-equal';
import { z } from 'zod';
import type { DocumentData } from './documentProjection';
import { setOwnDataProperty } from '../utils/object';

export const LEGACY_DATA_SOURCE_ID = 'legacy-v5-device-data';
const unitId = z.string().min(1).max(2048);
const recoveryChoiceSchema = z.strictObject({
    unitId, decision: z.enum(['recover', 'keep-current']),
});
export const recoveryChoicesSchema = z.array(recoveryChoiceSchema).min(1)
    .refine(items => new Set(items.map(item => item.unitId)).size === items.length);
export const recoverySelectionSchema = z.strictObject({
    sourceId: z.string().min(16).max(128), sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
    choices: recoveryChoicesSchema,
});
export type RecoverySelection = z.infer<typeof recoverySelectionSchema>;
type Value = { present: false } | { present: true; value: unknown };
// null denotes an unavailable preimage, not proof that the value was absent.
type Part = { path: string; fields: string[]; original: Value | null; proposed: Value; current: Value };
export type RecoveryUnit = {
    id: string; category: string; parts: Part[];
    status: 'available' | 'already-current' | 'conflict';
};
type Documents = ReadonlyMap<string, DocumentData>;
const record = (value: unknown): value is DocumentData =>
    value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
function read(documents: Documents, path: string, fields: string[]): Value {
    let value: unknown = documents.get(path);
    for (const field of fields) {
        if (!record(value) || !Object.hasOwn(value, field) || value[field] === undefined) return { present: false };
        value = value[field];
    }
    return { present: true, value };
}
const ownKeys = (value: Value) => value.present && record(value.value) ? Object.keys(value.value) : [];
const dayGroups = [
    ['meals', 'kcal', 'carbs', 'pro', 'fat'],
    ['weight', 'bf', 'bfProvenance', 'neck', 'waist', 'hip', 'chest', 'shoulders', 'biceps', 'thighs', 'calves', 'measurementTime'],
    ['sleepHours', 'sleepDeep', 'sleepLight', 'sleepRem', 'sleepAwake'],
    ['steps', 'stepsSource', 'stepsCapturedAt'],
    ['cardioSessions'], ['supplementsIntake'], ['isDayOn'],
] as const;
const dayCategories = ['meals', 'measurements', 'sleep', 'steps', 'cardio', 'supplements', 'day-type'];
const catalogFields = ['library', 'customFoods', 'catalogOverrides', 'routines', 'trainingCycles', 'activeCycleId', 'supplements'];
const lifecycleFields = ['activeWorkout', 'activePains'];

/** Derive selection identities solely from the immutable before/after pair.
 * Arrays and dependent fields are atomic, not positional patches. Independent
 * days, history IDs and profile fields remain independently selectable. */
export function compareRecoveryDocuments(original: Documents, proposed: Documents, current: Documents,
    closedWorkoutIds: readonly string[] = []): RecoveryUnit[] {
    const groups = new Map<string, { category: string; parts: Part[]; blocked: boolean }>();
    const add = (identity: string[], category: string, path: string, fields: string[][], blocked = false) => {
        const id = unitId.parse(JSON.stringify(identity));
        const group = groups.get(id) ?? { category, parts: [], blocked: false };
        for (const field of fields) group.parts.push({ path, fields: field,
            original: read(original, path, field), proposed: read(proposed, path, field), current: read(current, path, field) });
        group.blocked ||= blocked;
        groups.set(id, group);
    };
    const rootBefore = original.get('') ?? {};
    const rootAfter = proposed.get('') ?? {};
    const lifecycle = closedWorkoutIds.length > 0 || lifecycleFields.some(key => !equal(rootBefore[key], rootAfter[key]));
    for (const path of [...new Set([...original.keys(), ...proposed.keys()])].sort()) {
        const before = original.get(path) ?? {};
        const after = proposed.get(path) ?? {};
        const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
        if (path === '') {
            if (!equal(before.legalConsent, after.legalConsent)) throw Error('Il recupero non può modificare il consenso.');
            const catalog = catalogFields.filter(key => !equal(before[key], after[key]));
            // A catalog/training operation may change references across these
            // collections. Keep the affected collection changes together.
            if (catalog.length) add(['catalog'], 'catalog', path, catalogFields.map(key => [key]));
            if (lifecycle) add(['workout-lifecycle'], 'workout-lifecycle', path, lifecycleFields.map(key => [key]));
            if (['nutritionPlanning', 'nutritionPlanningOrigin'].some(key => !equal(before[key], after[key]))) {
                add(['nutrition-planning'], 'nutrition-planning', path, [['nutritionPlanning'], ['nutritionPlanningOrigin']]);
            }
            for (const key of keys) {
                if (['legalConsent', 'nutritionPlanning', 'nutritionPlanningOrigin', ...catalogFields, ...lifecycleFields].includes(key)
                    || equal(before[key], after[key])) continue;
                if (key === 'profile' && record(before[key]) && record(after[key])) {
                    const fields = [...new Set([...Object.keys(before[key]), ...Object.keys(after[key])])].sort();
                    for (const field of fields) {
                        if (!equal(before[key][field], after[key][field])) {
                            add(['profile', field], 'profile', path, [[key, field]], !record(current.get(path)?.[key]));
                        }
                    }
                } else add(['root', key], key, path, [[key]]);
            }
        } else if (path.startsWith('history_months/')) {
            for (const id of keys) {
                if (!equal(before[id], after[id])) add(lifecycle ? ['workout-lifecycle'] : ['history', id],
                    lifecycle ? 'workout-lifecycle' : 'history', path, [[id]]);
            }
        } else {
            for (const date of keys) {
                if (equal(before[date], after[date])) continue;
                const beforeDay = before[date];
                const afterDay = after[date];
                if (!record(beforeDay) || !record(afterDay)) {
                    add(['nutrition', date], 'nutrition-day', path, [[date]]);
                    continue;
                }
                const originalDay = read(original, path, [date]);
                const proposedDay = read(proposed, path, [date]);
                const fields = [...new Set([...ownKeys(originalDay), ...ownKeys(proposedDay)])].sort();
                const blocked = !record(current.get(path)?.[date]);
                for (const [index, names] of dayGroups.entries()) {
                    if (names.some(key => !equal(beforeDay[key], afterDay[key]))) {
                        add(['nutrition', date, dayCategories[index]], dayCategories[index], path, names.map(key => [date, key]), blocked);
                    }
                }
                const other = fields.filter(key => !dayGroups.some(names => (names as readonly string[]).includes(key)));
                const changed = other.filter(key => !equal(beforeDay[key], afterDay[key]));
                if (changed.length) add(['nutrition', date, 'other'], 'nutrition-day', path, changed.map(key => [date, key]), blocked);
            }
        }
    }
    return [...groups].flatMap(([id, { category, parts, blocked }]) => {
        if (parts.every(part => equal(part.original, part.proposed))) return [];
        // A workout moved to an unrelated month is a conflict, not a new
        // history record that may be duplicated under the same identity.
        const historyParts = parts.filter(part => part.path.startsWith('history_months/'));
        const movedElsewhere = historyParts.some(part => [...current].some(([path, value]) =>
            path.startsWith('history_months/') && Object.hasOwn(value, part.fields[0])
            && !historyParts.some(candidate => candidate.path === path && candidate.fields[0] === part.fields[0])));
        const status = blocked || movedElsewhere ? 'conflict' : parts.every(part => equal(part.current, part.proposed)) ? 'already-current'
            : parts.every(part => equal(part.current, part.original) || equal(part.current, part.proposed)) ? 'available' : 'conflict';
        return [{ id, category, parts, status } as RecoveryUnit];
    });
}

/** A retained P3 snapshot has no reliable P4 preimage. Offer positive
 * business records only; missing fields never mean deletion. A whole
 * recorded day/workout is one unit until a finer origin is provable.
 * The current catalog and an active workout are not historical evidence. */
export function compareLegacyRecoveryDocuments(proposed: Documents, current: Documents): RecoveryUnit[] {
    const units: RecoveryUnit[] = [];
    const active = read(current, '', ['activeWorkout', 'id']);
    const historyLocations = new Map<string, string>();
    for (const [path, value] of current) {
        if (path.startsWith('history_months/')) for (const id of Object.keys(value)) historyLocations.set(id, path);
    }
    const add = (identity: string[], category: string, path: string, fields: string[], blocked = false) => {
        const value = read(proposed, path, fields);
        if (!value.present || value.value === null || value.value === '') return;
        const actual = read(current, path, fields);
        const status = blocked ? 'conflict' : equal(actual, value) ? 'already-current'
            : actual.present && actual.value !== null && actual.value !== '' ? 'conflict' : 'available';
        units.push({ id: unitId.parse(JSON.stringify(identity)), category,
            parts: [{ path, fields, original: null, proposed: value, current: actual }], status });
    };
    for (const [path, document] of [...proposed].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
        if (path === '') {
            if (record(document.profile)) {
                for (const field of Object.keys(document.profile).sort()) {
                    add(['legacy-profile', field], 'profile', path, ['profile', field], !record(current.get('')?.profile));
                }
            }
            continue;
        }
        for (const id of Object.keys(document).sort()) {
            if (path.startsWith('history_months/')) {
                const moved = historyLocations.get(id);
                add(['legacy-history', id], 'history', path, [id],
                    Boolean(moved && moved !== path) || (active.present && active.value === id));
            } else if (path.startsWith('nutrition_months/')) {
                add(['legacy-nutrition', id], 'nutrition-day', path, [id]);
            }
        }
    }
    return units;
}

/** Only an explicit selection on the exact preview can write. A conflict
 * may be kept as-is but never overwritten by this gateway. Preserve unknown
 * fields and unrelated current values; validate the reconstructed archive
 * at the caller before any durable intent is staged. */
export function applyRecoveryChoices(current: Documents, units: readonly RecoveryUnit[], input: unknown) {
    const choices = recoveryChoicesSchema.parse(input);
    const result = new Map([...current].map(([path, value]) => [path, structuredClone(value)]));
    for (const choice of choices) {
        const unit = units.find(candidate => candidate.id === choice.unitId);
        if (!unit || (choice.decision === 'recover' && unit.status === 'conflict')) throw Error('Scelta di recupero non verificabile.');
        if (choice.decision === 'keep-current') continue;
        for (const part of unit.parts) {
            if (!equal(read(current, part.path, part.fields), part.current)) throw Error('Anteprima di recupero cambiata.');
            if (equal(part.current, part.proposed)) continue;
            let container = result.get(part.path);
            if (!container) { container = {}; result.set(part.path, container); }
            for (const field of part.fields.slice(0, -1)) {
                if (!Object.hasOwn(container, field) || !record(container[field])) throw Error('Contesto del recupero cambiato.');
                container = container[field] as DocumentData;
            }
            const field = part.fields[part.fields.length - 1];
            if (part.proposed.present) setOwnDataProperty(container, field, structuredClone(part.proposed.value));
            else Reflect.deleteProperty(container, field);
        }
    }
    return result;
}
