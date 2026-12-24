import { z } from 'zod';
import { ACCOUNT_EDITOR_DRAFT_KEYS } from './deviceStorageKeys';
import type { DomainOperation } from './domainOperations';
import type { UserData } from '../../types';
import { normalizeBusinessId } from '../businessIdentity';

const id = z.string().regex(/^[a-f0-9]{32}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const draftName = z.string().refine(name =>
    (ACCOUNT_EDITOR_DRAFT_KEYS as readonly string[]).includes(name)
    || /^draft:activity-(?:steps|cardio):[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(name));

export const onlineDraftAttemptSchema = z.strictObject({
    archiveId: id, attemptId: id, previousId: id.nullable(), requestHash: hash.nullable(),
}).refine(value => value.attemptId !== value.previousId);
export type OnlineDraftAttempt = z.infer<typeof onlineDraftAttemptSchema>;
// Store only the hash of the exact resulting editor target, not a second
// business archive. Unrelated changes (e.g. meals beside a sleep edit) must
// not force manual recovery. A changed target keeps the original witness.
const businessId = z.string().min(1).max(160);
const date = z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
const targetSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('entity'), collection: z.enum(['routines', 'library', 'trainingCycles', 'history', 'customFoods', 'supplements']), id: businessId }),
    z.strictObject({ kind: z.literal('day-fields'), date, fields: z.array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]*$/)).min(1).max(64) }),
    z.strictObject({ kind: z.literal('cardio'), date, id: businessId }),
    z.strictObject({ kind: z.literal('meal-portion'), date, id: businessId }),
    z.strictObject({ kind: z.literal('supplement-intake'), date, id: businessId }),
    z.strictObject({ kind: z.literal('nutrition-planning') }),
    z.strictObject({ kind: z.literal('profile-fields'), fields: z.array(z.enum(['dob', 'height', 'gender'])).min(1).max(3) }),
    z.strictObject({ kind: z.literal('active-workout') }),
    z.strictObject({ kind: z.literal('workout-closure'), id: businessId }),
]);
const effectSchema = z.strictObject({ target: targetSchema, digest: hash });
export type OnlineDraftEffect = z.infer<typeof effectSchema>;
type Target = z.infer<typeof targetSchema>;

export function onlineDraftTarget(operations: readonly DomainOperation[]): Target | undefined {
    if (operations.length !== 1) return undefined;
    const op = operations[0];
    const valid = (target: unknown) => {
        const parsed = targetSchema.safeParse(target);
        return parsed.success ? parsed.data : undefined;
    };
    const entity = (collection: 'routines' | 'library' | 'trainingCycles' | 'history' | 'customFoods' | 'supplements', id: unknown) =>
        valid({ kind: 'entity', collection, id: normalizeBusinessId(id) });
    switch (op.type) {
        case 'routine.create':
        case 'routine.upsert': return entity('routines', op.routine.id);
        case 'routine.edit': return entity('routines', op.id);
        case 'exercise.upsert': return entity('library', op.exercise.id);
        case 'exercise.edit': return entity('library', op.id);
        case 'training-cycle.upsert': return entity('trainingCycles', op.cycle.id);
        case 'history.upsert': return entity('history', op.workout.id);
        case 'nutrition-meal.edit':
        case 'nutrition-meal.delete': return valid({ kind: 'meal-portion', date: op.date, id: op.mealId });
        case 'supplement.upsert':
        case 'supplement.edit': return entity('supplements', op.supplement.id);
        case 'supplement-intake.add': return valid({ kind: 'supplement-intake', date: op.date, id: op.intake.id });
        case 'food.upsert':
        case 'food.edit': return entity('customFoods', op.food.id);
        case 'profile.patch': return valid({ kind: 'profile-fields', fields: Object.keys(op.patch).sort() });
        case 'nutrition-planning.replace': return { kind: 'nutrition-planning' };
        case 'nutrition-day.patch': return valid({ kind: 'day-fields', date: op.date, fields: Object.keys(op.patch).sort() });
        case 'activity-steps.set': return { kind: 'day-fields', date: op.date, fields: ['steps', 'stepsCapturedAt', 'stepsSource'] };
        case 'cardio-session.upsert': return valid({ kind: 'cardio', date: op.date, id: op.session.id });
        case 'active-workout.set':
            return op.workout ? { kind: 'active-workout' } : op.deletedWorkoutId
                ? valid({ kind: 'workout-closure', id: op.deletedWorkoutId }) : undefined;
        case 'workout.complete': return valid({ kind: 'workout-closure', id: op.expectedActiveWorkoutId });
        default: return undefined;
    }
}

export function readOnlineDraftTarget(data: UserData, target: Target): unknown {
    switch (target.kind) {
        case 'entity': return data[target.collection]?.find(item => normalizeBusinessId(item.id) === target.id) ?? null;
        case 'day-fields': {
            const day = data.nutrition?.[target.date] as unknown as Record<string, unknown> | undefined;
            // Presence matters: a missing measurement is not a recorded zero.
            return target.fields.map(field => day && Object.hasOwn(day, field) && day[field] !== undefined
                ? { value: day[field] } : null);
        }
        case 'supplement-intake': return data.nutrition?.[target.date]?.supplementsIntake?.find(item => item.id === target.id) ?? null;
        case 'meal-portion': return { meal: data.nutrition?.[target.date]?.meals?.find(item => item.id === target.id) ?? null };
        case 'cardio': return data.nutrition?.[target.date]?.cardioSessions?.find(item => item.id === target.id) ?? null;
        case 'profile-fields': return target.fields.map(field => data.profile?.[field] === undefined ? null : { value: data.profile[field] });
        case 'nutrition-planning': return { plan: data.nutritionPlanning ?? null, origin: data.nutritionPlanningOrigin ?? null };
        case 'active-workout': return data.activeWorkout ?? null;
        case 'workout-closure': return { active: data.activeWorkout?.id === target.id,
            history: data.history?.find(item => item.id === target.id) ?? null };
    }
}

const entry = z.strictObject({
    attemptId: id, requestHash: hash.nullable(),
    state: z.enum(['staged', 'confirmed', 'recovery', 'unchanged']),
    effect: effectSchema.optional(),
}).refine(value => (value.requestHash === null) === (value.state === 'unchanged'));
export const onlineDraftLedgerSchema = z.strictObject({
    archiveId: id, entries: z.record(draftName, entry),
}).refine(value => new Set(Object.values(value.entries).map(item => item.attemptId)).size === Object.keys(value.entries).length);
export type OnlineDraftLedger = z.infer<typeof onlineDraftLedgerSchema>;
type OnlineDraftAttemptState = 'aborted' | 'staged' | 'confirmed' | 'recovery' | 'unchanged' | 'unknown';
/** `aborted`: never saved, the input is still a draft. `equivalent`: the saved
 * result is the current one. `superseded`: settled, and the data now shows a later write. */
export type OnlineDraftOutcome = 'aborted' | 'equivalent' | 'superseded';
export type ResolveOnlineDraftAttempt = (name: string, marker: OnlineDraftAttempt, freshlyLoaded?: boolean) => Promise<OnlineDraftOutcome>;
export type RegisterOnlineDraftAttempt = (name: string, persist: (marker: OnlineDraftAttempt) => void) => void;

export const newOnlineAttemptId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
    value => value.toString(16).padStart(2, '0')).join('');
export const newOnlineDraftLedger = (): OnlineDraftLedger => ({ archiveId: newOnlineAttemptId(), entries: {} });

/** The synchronous device marker is written before the IndexedDB commit. Only
 * the ledger update in that SAME transaction proves staging. A predecessor
 * and independent archive identity distinguish abort from a lost/rebuilt vault
 * or a superseded marker. Keep one ledger entry per draft slot, not per save. */
export function prepareOnlineDraftAttempt(ledger: OnlineDraftLedger | undefined, attemptId: string,
    requestHash: string | null, effect?: OnlineDraftEffect) {
    let next = ledger;
    let registered = false;
    const register: RegisterOnlineDraftAttempt = (name, persist) => {
        if (!ledger || registered) throw new Error('Provenienza del tentativo non verificabile.');
        draftName.parse(name);
        const marker = onlineDraftAttemptSchema.parse({
            archiveId: ledger.archiveId, attemptId, previousId: ledger.entries[name]?.attemptId ?? null, requestHash,
        });
        next = onlineDraftLedgerSchema.parse({ ...ledger, entries: { ...ledger.entries,
            [name]: { attemptId, requestHash, state: requestHash === null ? 'unchanged' : 'staged', ...(effect ? { effect } : {}) } } });
        registered = true;
        persist(marker);
    };
    return { register, result: () => next };
}

export function settleOnlineDraftAttempt(ledger: OnlineDraftLedger | undefined,
    pending: { batch: { batchId: string }; requestHash: string }, state: 'confirmed' | 'recovery') {
    if (!ledger) return ledger;
    const matches = Object.entries(ledger.entries).filter(([, value]) => value.attemptId === pending.batch.batchId);
    if (!matches.length) return ledger;
    const [name, value] = matches[0];
    if (value.state !== 'staged' || value.requestHash !== pending.requestHash) {
        throw new Error('Ricevuta della bozza non verificabile.');
    }
    return onlineDraftLedgerSchema.parse({ ...ledger, entries: { ...ledger.entries, [name]: { ...value, state } } });
}

export function classifyOnlineDraftAttempt(ledger: OnlineDraftLedger | undefined,
    name: string, input: OnlineDraftAttempt): OnlineDraftAttemptState {
    draftName.parse(name);
    const marker = onlineDraftAttemptSchema.parse(input);
    if (!ledger || marker.archiveId !== ledger.archiveId) return 'unknown';
    const current = ledger.entries[name];
    if (current?.attemptId === marker.attemptId) {
        return current.requestHash === marker.requestHash ? current.state : 'unknown';
    }
    return (current?.attemptId ?? null) === marker.previousId ? 'aborted' : 'unknown';
}
