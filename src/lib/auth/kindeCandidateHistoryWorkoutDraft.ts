import {
    parseOptionalWaterLiters, prepareHistoricalWorkoutForEditing, prepareHistoricalWorkoutForSave,
} from '../workoutSessionPreparation';
import type { UserData, WorkoutSession } from '../../types';
import { requireDate, requireId } from '../sync/domainOperations/validation';
import { equivalentWorkoutSnapshot } from '../sync/workoutSnapshotEquality';
import { parseManualDuration } from '../utils/duration';
import { z } from '../zod';
import { KindeDraftConflictError, KindeDraftDiscarded, openKindeCatalogDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';
import { parseKindeWorkoutSnapshot } from './kindeCandidateWorkoutSnapshot';
import { readBrowserValueStrict } from '../sync/browserStorage';
import { protectedDeviceKey } from '../sync/deviceStorageKeys';

const HISTORY_WORKOUT_DRAFT_KEY = 'draft:history-workout';
const workoutSchema = z.unknown().transform((value): WorkoutSession => parseKindeWorkoutSnapshot(value));
const ratingsSchema = z.object({ mood: z.string(), pump: z.string(), fatigue: z.string(), water: z.string() }).strict();
const editSchema = z.object({ workout: workoutSchema, ratings: ratingsSchema }).strict();
const snapshotSchema = z.strictObject({
    expected: workoutSchema,
    edit: editSchema,
}).superRefine(({ expected, edit: { workout } }, context) => {
    if (expected.isEditingHistory || expected.originalHistoryId || !workout.isEditingHistory
        || workout.id !== expected.id || workout.originalHistoryId !== expected.id || workout.date !== expected.date
        || workout.globalStartTime !== expected.globalStartTime || workout.globalEndTime !== expected.globalEndTime) {
        context.addIssue({ code: 'custom', message: 'La copia appartiene a un’altra seduta dello storico.' });
    }
});
const draftSchema = snapshotSchema.safeExtend({
    version: z.literal(1),
    submitted: z.boolean(),
    onlineRetained: z.array(snapshotSchema).optional(),
    evidenceOnly: z.literal(true).optional(),
});
type StoredHistoryDraft = z.infer<typeof draftSchema>;

export type KindeHistoryWorkoutEdit = z.infer<typeof editSchema>;

export type KindeHistoryWorkoutDraft = {
    initial: KindeHistoryWorkoutEdit & { stale: boolean; submitted: boolean };
    hasRetainedInput: boolean;
    write: (edit: KindeHistoryWorkoutEdit) => void;
    discard: () => void;
    close: () => void;
};

/** Presence only, without opening the record. A copy that cannot be read still counts:
 * opening it is what explains the problem. */
export function hasStoredHistoryWorkoutDraft(owner: string): boolean {
    try { return readBrowserValueStrict(protectedDeviceKey(HISTORY_WORKOUT_DRAFT_KEY, owner)) !== null; }
    catch { return true; }
}

export async function openKindeCandidateHistoryWorkoutDraft({
    owner, revision, permitted, resolveAttempt, verifyDraftView, history, workoutId,
}: KindeDraftScope & {
    history: UserData['history'];
    workoutId?: string;
}): Promise<KindeCatalogDraftController<KindeHistoryWorkoutDraft>> {
    const requested = workoutId ? history?.find(workout => workout.id === workoutId) : undefined;
    if (workoutId !== undefined && !requested) throw new Error('Seduta dello storico non disponibile.');
    const observed = (source: WorkoutSession): StoredHistoryDraft => ({
        version: 1, submitted: false, expected: source,
        edit: {
            workout: prepareHistoricalWorkoutForEditing(source),
            ratings: {
                mood: String(source.moodRating ?? ''), pump: String(source.pumpRating ?? ''),
                fatigue: String(source.fatigueRating ?? ''), water: String(source.waterLiters ?? ''),
            },
        },
    });
    const matchesBasis = (record: Pick<StoredHistoryDraft, 'expected'>, archive: UserData['history']) =>
        equivalentWorkoutSnapshot(archive?.find(workout => workout.id === record.expected.id), record.expected);
    const device = await openKindeCatalogDraft<StoredHistoryDraft>({
        owner, revision, permitted, resolveAttempt, verifyDraftView, key: HISTORY_WORKOUT_DRAFT_KEY,
        parse: value => draftSchema.parse(value),
        initialize: () => {
            if (!requested) throw new Error('Nessuna seduta dello storico da modificare.');
            return draftSchema.parse(observed(requested));
        },
        afterResolution: record => record.onlineRetained?.length
            ? { ...observed(record.expected), onlineRetained: record.onlineRetained, evidenceOnly: true } : null,
    });
    try {
        let draft = device.current();
        if (!draft.submitted) {
            const diverged = !draft.evidenceOnly && !matchesBasis(draft, history);
            const onlineRetained = draft.onlineRetained?.filter(record => matchesBasis(record, history));
            if (diverged || onlineRetained?.length !== draft.onlineRetained?.length) {
                const source = requested ?? history?.find(workout => workout.id === draft.expected.id);
                const next = diverged && source ? observed(source) : draft;
                const discarded = await device.discardConflict({ ...next, onlineRetained,
                    ...(diverged && !source ? { evidenceOnly: true as const } : {}) },
                    Boolean(onlineRetained?.length || (!diverged && !next.evidenceOnly)));
                if (discarded && diverged && !source) throw new KindeDraftDiscarded();
                draft = device.current();
            }
        }
        const diverges = (record: StoredHistoryDraft) => !record.evidenceOnly && !matchesBasis(record, history);
        const showCurrent = !draft.submitted && (draft.evidenceOnly || diverges(draft));
        if (workoutId !== undefined && draft.expected.id !== workoutId && !showCurrent) {
            throw new Error('Riprendi prima la bozza dello storico già presente.');
        }
        const existing = requested ?? history?.find(workout => workout.id === draft.expected.id);
        const current = showCurrent && existing ? observed(existing) : draft;
        const stale = !matchesBasis(current, history);
        const editable = () => {
            if (stale) throw new Error('La seduta originale è cambiata. Copia sul dispositivo conservata.');
            return device.editable();
        };
        return {
            handle: {
                initial: { ...structuredClone(current.edit), stale, submitted: current.submitted },
                hasRetainedInput: Boolean(draft.onlineRetained?.length || (showCurrent && existing)),
                write: ({ workout, ratings }) => {
                    const active = editable();
                    const edit = { workout, ratings };
                    const diverged = diverges(active);
                    const retained = [...(active.onlineRetained ?? [])];
                    const basis = active.evidenceOnly || diverged ? current : active;
                    device.persist({ version: 1, expected: basis.expected, edit, submitted: false,
                        ...(retained.length ? { onlineRetained: retained } : {}) });
                },
                discard: device.discard,
                close: device.close,
            },
            prepare: () => {
                const draft = editable();
                if (draft.evidenceOnly || diverges(draft)) {
                    throw new KindeDraftConflictError('La seduta originale è cambiata. Copia sul dispositivo conservata.');
                }
                const { workout, ratings } = draft.edit;
                const duration = parseManualDuration(workout.manualDurationStr || workout.globalDurationStr || '00:00:00');
                if (duration === null) throw new Error('Durata non valida. Usa il formato ore:minuti:secondi.');
                if (ratings.water.trim() && parseOptionalWaterLiters(ratings.water) === undefined) {
                    throw new Error('Quantità di acqua non valida.');
                }
                const id = requireId(draft.expected.id, 'Seduta nello storico');
                const edited = prepareHistoricalWorkoutForSave(workout, id, ratings, ratings.water, duration);
                requireDate(edited.date ?? '');
                return device.prepareCommit(draft, { type: 'history.upsert', workout: edited }, envelope => {
                    if (!matchesBasis(draft, envelope.data.history)) {
                        throw new KindeDraftConflictError('La seduta originale è cambiata. Copia sul dispositivo conservata.');
                    }
                });
            },
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
