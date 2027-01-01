import equal from 'fast-deep-equal';
import type { WorkoutCompletionDraft } from '../workoutSessionPreparation';
import type { Exercise, UserData, WorkoutReadiness, WorkoutSession } from '../../types';
import { mergeActivePains } from '../calc/workoutSession';
import { applyDomainOperations, type DomainOperation } from '../sync/domainOperations';
import { ACTIVE_WORKOUT_DRAFT } from '../sync/deviceStorageKeys';
import { requireDate } from '../sync/domainOperations/validation';
import { normalizeTimerSnapshot, stoppedWorkoutTimer, type WorkoutTimerSnapshot } from '../workoutTimerSnapshot';
import { z } from '../zod';
import { KindeDraftDiscarded, openKindeCatalogDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';
import { parseKindeWorkoutSnapshot } from './kindeCandidateWorkoutSnapshot';

export const WORKOUT_SLOT = ACTIVE_WORKOUT_DRAFT;

const readinessRating = z.number().int().min(1).max(5).optional();
const readinessSchema = z.object({
    energy: readinessRating,
    stress: readinessRating,
    motivation: readinessRating,
    muscleRecovery: readinessRating,
}).strict();
const reviewSchema = z.object({
    endedAt: z.number().int().positive().nullable(),
    values: z.object({
        mood: z.string(), pump: z.string(), fatigue: z.string(), water: z.string(), pains: z.array(z.string()),
    }).strict(),
}).strict().nullable();
const timerSchema = z.unknown().transform(value => {
    const timer = normalizeTimerSnapshot(value);
    if (!timer || !equal(timer, value)) throw new Error('Timer della seduta non verificabile.');
    return timer;
}).default(stoppedWorkoutTimer);

const workoutSchema = z.unknown().transform((value): WorkoutSession => {
    const parsed = parseKindeWorkoutSnapshot(value);
    if (parsed.isEditingHistory || parsed.originalHistoryId) throw new Error('Seduta attiva non valida.');
    requireDate(parsed.date ?? '');
    return parsed;
});

const storedSchema = z.strictObject({
    version: z.literal(2),
    workout: workoutSchema,
    /** The account already holds this workout as its active one. */
    online: z.boolean(),
    readiness: readinessSchema,
    review: reviewSchema,
    timer: timerSchema,
    /** Setup notes written during the session, with the value they replaced. */
    notes: z.record(z.string(), z.strictObject({ base: z.string(), value: z.string() })),
    /** The person ended it: it only waits for its one delivery. Server time. */
    closure: z.strictObject({ kind: z.enum(['complete', 'delete']), writtenAt: z.number().int().positive() }).nullable(),
    submitted: z.boolean(),
}).superRefine(({ workout, review, closure, submitted }, context) => {
    if ((submitted && !closure) || (workout.globalEndTime !== undefined) !== (closure?.kind === 'complete')
        || (review?.endedAt && (!workout.globalStartTime || review.endedAt < workout.globalStartTime))) {
        context.addIssue({ code: 'custom', message: 'La sequenza della seduta non è verificabile.' });
    }
});
export type StoredWorkout = z.infer<typeof storedSchema>;
type KindeWorkoutReview = { endedAt: number | null; values: WorkoutCompletionDraft } | null;
export type KindeWorkoutEdit = {
    workout: WorkoutSession;
    readiness: Omit<WorkoutReadiness, 'capturedAt'>;
    review: KindeWorkoutReview;
    timer: WorkoutTimerSnapshot;
};
export const parseStoredWorkout = (value: unknown): StoredWorkout => storedSchema.parse(value);

export type KindeWorkoutDraft = { close: () => void };

export class KindeWorkoutDraftConflict extends Error {
    constructor() { super('La seduta è cambiata nel diario online.'); }
}

function noteOperations(library: readonly Exercise[], notes: StoredWorkout['notes'], pick: 'base' | 'value'): DomainOperation[] {
    return Object.entries(notes).flatMap(([id, note]): DomainOperation[] => {
        const exercise = library.find(item => item.id === id);
        // An exercise deleted elsewhere takes its notes with it.
        if (!exercise || (exercise.notes ?? '') === note[pick]) return [];
        return [exercise.isDefault ? { type: 'catalog.exercise.patch', id, patch: { notes: note[pick] } }
            : { type: 'exercise.edit', id, fields: { notes: note[pick] } }];
    });
}

function closingOperations({ workout, closure, online }: StoredWorkout, data: UserData): DomainOperation[] {
    const id = workout.id!;
    const active = data.activeWorkout?.id;
    if (closure?.kind === 'delete') return active === id ? [{ type: 'active-workout.set', workout: null, deletedWorkoutId: id }] : [];
    if (online && active !== id) throw new KindeWorkoutDraftConflict();
    // The same workout already in history only still needs its notes.
    if (data.history?.some(item => item.id === id)) return [];
    // Another workout became active in the account: it stays, this one is history.
    if (active !== undefined && active !== id) return [{ type: 'history.upsert', workout }];
    return [{ type: 'workout.complete', workout, expectedActiveWorkoutId: id,
        activePains: mergeActivePains(data.activePains ?? [], workout.pains ?? []) }];
}

function historyDelivery(stored: StoredWorkout, data: UserData) {
    const existing = data.history?.find(item => item.id === stored.workout.id);
    if (!existing) return 'missing';
    // The ID alone proves neither delivery of this copy nor delivery of its notes.
    // A matching history row with notes still to apply is unfinished delivery, not a conflict.
    if (!equal(existing, stored.workout)) return 'different';
    return stored.closure?.kind === 'complete'
        && noteOperations(data.library ?? [], stored.notes, 'value').length === 0 ? 'confirmed' : 'missing';
}

/** The one delivery of a workout ended on this device. Anything that changed
 * online in the meantime stays, unless this device wrote the same data later. */
export async function openKindeCandidateWorkoutDraft({ data, ...scope }: KindeDraftScope & { data: UserData }):
Promise<KindeCatalogDraftController<KindeWorkoutDraft>> {
    const device = await openKindeCatalogDraft<StoredWorkout>({
        ...scope, key: WORKOUT_SLOT, parse: parseStoredWorkout,
        // An empty slot, also after its delivery was proved, has nothing left to send.
        initialize: () => { throw new KindeDraftDiscarded(); },
    });
    try {
        const stored = device.editable();
        if (!stored.closure) throw new Error('Seduta ancora in corso.');
        const history = historyDelivery(stored, data);
        if (history === 'different') throw new KindeWorkoutDraftConflict();
        const pendingNotes = stored.closure?.kind === 'complete'
            ? noteOperations(data.library ?? [], stored.notes, 'value') : [];
        if (history === 'confirmed' || (!closingOperations(stored, data).length && pendingNotes.length === 0)) {
            device.discard();
            throw new KindeDraftDiscarded();
        }
        return {
            handle: { close: device.close },
            prepare: (latest: UserData) => {
                const submitted = device.editable();
                const history = historyDelivery(submitted, latest);
                if (history === 'different') throw new KindeWorkoutDraftConflict();
                if (history === 'confirmed') {
                    return { ...device.prepareCommit(submitted, []), shown: latest, writtenAt: submitted.closure?.writtenAt };
                }
                const notes = submitted.closure?.kind === 'complete' ? submitted.notes : {};
                // Notes apply to the value they replaced: a later one written elsewhere wins.
                const before = noteOperations(latest.library ?? [], notes, 'base');
                const shown = before.length ? applyDomainOperations(latest, before) : latest;
                return {
                    ...device.prepareCommit(submitted,
                        [...closingOperations(submitted, shown), ...noteOperations(shown.library ?? [], notes, 'value')],
                        basis => {
                            if (submitted.online && submitted.closure?.kind === 'complete'
                                && basis.data.activeWorkout?.id !== submitted.workout.id) throw new KindeWorkoutDraftConflict();
                        }),
                    shown, writtenAt: submitted.closure?.writtenAt,
                };
            },
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
