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
    onlineRetained: z.array(snapshotSchema).optional(),
    evidenceOnly: z.literal(true).optional(),
});

type ExerciseDraftSnapshot = { id: string; basis: ExerciseDraft | null; values: ExerciseDraft };
type AccountExerciseDraft = ExerciseDraftSnapshot & {
    version: 1;
    submitted: boolean;
    onlineRetained?: ExerciseDraftSnapshot[];
    evidenceOnly?: true;
};

export type KindeExerciseDraft = {
    initial: { values: ExerciseDraft; editingId: string | null; submitted: boolean };
    hasRetainedInput: boolean;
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
        afterResolution: record => record.onlineRetained?.length
            ? { ...observed(), onlineRetained: record.onlineRetained, evidenceOnly: true } : null,
    });
    try {
        let draft = device.current();
        if (verifyDraftView && !draft.submitted) {
            const diverged = !draft.evidenceOnly && !matchesBasis(draft, library);
            const onlineRetained = draft.onlineRetained?.filter(record => matchesBasis(record, library));
            if (diverged || onlineRetained?.length !== draft.onlineRetained?.length) {
                const next = diverged ? observed(exercise ?? library.find(item => item.id === draft.id && !item.isDefault)) : draft;
                await device.discardConflict({ ...next, onlineRetained }, Boolean(onlineRetained?.length || (!diverged && !next.evidenceOnly)));
                draft = device.current();
            }
        }
        const diverges = (record: AccountExerciseDraft) => !record.evidenceOnly && !matchesBasis(record, library);
        const showCurrent = !!resolveAttempt && !draft.submitted && (draft.evidenceOnly || diverges(draft));
        if (exercise && (draft.id !== exercise.id || !draft.basis) && !showCurrent) {
            throw new Error('Riprendi la bozza in corso prima di aprire un altro esercizio.');
        }
        const current = showCurrent ? observed(exercise ?? (draft.evidenceOnly ? undefined
            : library.find(item => item.id === draft.id && !item.isDefault))) : draft;

        return {
            handle: {
                initial: { values: structuredClone(current.values), editingId: current.basis ? current.id : null, submitted: current.submitted },
                hasRetainedInput: !!resolveAttempt && Boolean(draft.onlineRetained?.length || showCurrent),
                write: values => {
                    const active = device.editable();
                    if (!resolveAttempt) { device.persist({ ...active, values }); return; }
                    const diverged = diverges(active);
                    const retained = [...(active.onlineRetained ?? [])];

                    const basis = active.evidenceOnly || diverged ? current : active;
                    device.persist({ version: 1, id: basis.id, basis: basis.basis, values, submitted: false,
                        ...(retained.length ? { onlineRetained: retained } : {}) });
                },
                discard: device.discard, close: device.close,
            },
            prepare: ({ library: archive = [] }) => {
                const submitted = device.editable();
                if (resolveAttempt && (submitted.evidenceOnly || diverges(submitted))) {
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
