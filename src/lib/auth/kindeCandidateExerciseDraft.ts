import equal from 'fast-deep-equal';
import type { Exercise } from '../../types';
import { normalizeBusinessId } from '../businessIdentity';
import { MUSCLES } from '../constants/muscles';
import { exerciseDraftSchema, type ExerciseDraft } from '../exerciseEditorDraft';
import { buildExerciseEditorFields, exerciseDraftProblem, hasDuplicateExerciseName } from '../exerciseEditorModel';
import type { DomainOperation } from '../sync/domainOperations';
import { generateId } from '../utils/date';
import { z } from '../zod';
import { KindeDraftConflictError, openKindeCatalogDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const snapshotSchema = z.strictObject({
    id: z.string().refine(id => normalizeBusinessId(id) === id),
    basis: exerciseDraftSchema.nullable(),
    values: exerciseDraftSchema,
});
const accountExerciseDraftSchema = snapshotSchema.extend({
    version: z.literal(1),
    submitted: z.boolean(),
});

type ExerciseDraftSnapshot = { id: string; basis: ExerciseDraft | null; values: ExerciseDraft };
type AccountExerciseDraft = ExerciseDraftSnapshot & {
    version: 1;
    submitted: boolean;
};

export type KindeExerciseDraft = {
    initial: { values: ExerciseDraft; editingId: string | null; submitted: boolean };
    write: (values: ExerciseDraft) => void;
    discard: () => void;
    close: () => void;
};

const toMuscles = (ids: readonly string[] = []) => ids.map(id => MUSCLES.find(muscle => muscle.id === id) ?? { id, name: id });
const toDraft = (exercise?: Exercise): ExerciseDraft => ({
    name: exercise?.name ?? '',
    notes: exercise?.notes ?? '',
    trackingType: exercise?.trackingType ?? 'weight_reps',
    selectedMuscles: toMuscles(exercise?.muscles),
    secondaryMuscles: toMuscles(exercise?.secondaryMuscles),
    isBodyweight: exercise?.isBodyweight ?? false,
    equipmentWeight: exercise?.equipmentWeight == null ? '' : String(exercise.equipmentWeight),
});
const comparableDraft = ({ selectedMuscles, secondaryMuscles, ...fields }: ExerciseDraft) => ({
    ...fields,
    selectedMuscles: selectedMuscles.map(muscle => muscle.id),
    secondaryMuscles: secondaryMuscles.map(muscle => muscle.id),
});

export async function openKindeCandidateExerciseDraft({ owner, revision, permitted, resolveAttempt, verifyDraftView, exercise, library }: KindeDraftScope & {
    exercise?: Exercise;
    library: readonly Exercise[];
}): Promise<KindeCatalogDraftController<KindeExerciseDraft>> {
    const observed = (source?: Exercise): AccountExerciseDraft => ({
        version: 1, id: source?.id ?? generateId('ex'),
        basis: source ? toDraft(source) : null, values: toDraft(source), submitted: false,
    });
    const matchesBasis = (record: ExerciseDraftSnapshot, currentLibrary: readonly Exercise[]) => {
        const existing = currentLibrary.find(item => item.id === record.id);
        return record.basis
            ? !!existing && !existing.isDefault && equal(comparableDraft(toDraft(existing)), comparableDraft(record.basis))
            : !existing;
    };
    const device = await openKindeCatalogDraft<AccountExerciseDraft>({
        owner, key: 'draft_exercise', revision, permitted, resolveAttempt, verifyDraftView, parse: value => accountExerciseDraftSchema.parse(value),
        initialize: () => observed(exercise),
    });
    try {
        let draft = device.current();
        const diverges = (record: AccountExerciseDraft) => !matchesBasis(record, library);
        if (!draft.submitted && diverges(draft)) {
            await device.discardConflict(observed(exercise ?? library.find(item => item.id === draft.id && !item.isDefault)));
            draft = device.current();
        }
        const showCurrent = !draft.submitted && diverges(draft);
        if (exercise && (draft.id !== exercise.id || !draft.basis) && !showCurrent) {
            throw new Error('Riprendi la bozza in corso prima di aprire un altro esercizio.');
        }
        const current = showCurrent ? observed(exercise ?? library.find(item => item.id === draft.id && !item.isDefault)) : draft;

        return {
            handle: {
                initial: { values: structuredClone(current.values), editingId: current.basis ? current.id : null, submitted: current.submitted },
                write: values => {
                    const active = device.editable();
                    const basis = diverges(active) ? current : active;
                    device.persist({ version: 1, id: basis.id, basis: basis.basis, values, submitted: false });
                },
                discard: device.discard, close: device.close,
            },
            prepare: ({ library: archive = [] }) => {
                const submitted = device.editable();
                if (diverges(submitted)) {
                    throw new KindeDraftConflictError('Esercizio cambiato nel frattempo. La bozza è stata conservata.');
                }
                const fields = buildExerciseEditorFields(submitted.values);
                const editingId = submitted.basis ? submitted.id : null;
                const problem = exerciseDraftProblem(archive, editingId, submitted.values);
                if (problem) throw new Error(problem);
                const operation: DomainOperation = editingId
                    ? { type: 'exercise.edit', id: editingId, fields }
                    : { type: 'exercise.upsert', exercise: { ...fields, id: submitted.id, setsCount: 3, sets: [] } };
                return device.prepareCommit(submitted, operation, ({ data }) => {
                    const currentLibrary = data.library ?? [];
                    if (hasDuplicateExerciseName(currentLibrary, editingId, fields.name)) {
                        throw new Error('Nome esercizio già presente. La bozza è stata conservata.');
                    }
                    if (!matchesBasis(submitted, currentLibrary)) {
                        throw new KindeDraftConflictError('Esercizio cambiato nel frattempo. La bozza è stata conservata.');
                    }
                });
            },
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
