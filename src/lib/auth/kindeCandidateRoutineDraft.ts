import equal from 'fast-deep-equal';
import { accountRoutineDraftSchema } from '../routineRecoverySchema';
import { buildRoutineSaveOperations } from '../routineSaveIntent';
import { KindeDraftConflictError, openKindeCatalogDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';
import { generateId } from '../utils/date';
import { normalizeBusinessId } from '../businessIdentity';
import type { RoutineExercise, WorkoutRoutine } from '../../types';

const KEY = 'draft_routine';
type Values = { name: string; exercises: RoutineExercise[] };
type RoutineDraftSnapshot = Values & { routineId: string; basis: Values | null };
type KindeRoutineDraftValues = RoutineDraftSnapshot & {
    version: 1;
    submitted: boolean;
    onlineRetained?: RoutineDraftSnapshot[];
    evidenceOnly?: true;
};

export type KindeRoutineDraft = {
    initial: Values & { routineId: string; editing: boolean; submitted: boolean };
    hasRetainedInput: boolean;
    write: (values: Values) => void;
    discard: () => void;
    close: () => void;
};

const routineValues = ({ name, exercises }: WorkoutRoutine): Values => ({ name, exercises });
const persistedValues = (value: Values): Values => JSON.parse(JSON.stringify(value)) as Values;

export async function openKindeCandidateRoutineDraft({ owner, revision, permitted, resolveAttempt, verifyDraftView, routine, routines }: KindeDraftScope & {
    routine?: WorkoutRoutine;
    routines: readonly WorkoutRoutine[];
}): Promise<KindeCatalogDraftController<KindeRoutineDraft>> {
    const observed = (source?: WorkoutRoutine): KindeRoutineDraftValues => {
        const basis = source ? persistedValues(routineValues(source)) : null;
        return { version: 1, routineId: source?.id ?? generateId('rtn'), basis, submitted: false,
            name: basis?.name ?? '', exercises: basis?.exercises ?? [] };
    };
    const matchesBasis = (record: RoutineDraftSnapshot, archive: readonly WorkoutRoutine[]) => {
        const existing = archive.find(item => item.id === record.routineId);
        return record.basis ? !!existing && equal(persistedValues(routineValues(existing)), record.basis) : !existing;
    };
    const device = await openKindeCatalogDraft<KindeRoutineDraftValues>({
        owner, key: KEY, revision, permitted, resolveAttempt, verifyDraftView, parse: value => accountRoutineDraftSchema.parse(value),
        initialize: () => observed(routine),
        afterResolution: record => record.onlineRetained?.length
            ? { ...observed(), onlineRetained: record.onlineRetained, evidenceOnly: true } : null,
    });
    try {
        let draft = device.current();
        if (verifyDraftView && !draft.submitted) {
            const diverged = !draft.evidenceOnly && !matchesBasis(draft, routines);
            const onlineRetained = draft.onlineRetained?.filter(record => matchesBasis(record, routines));
            if (diverged || onlineRetained?.length !== draft.onlineRetained?.length) {
                const next = diverged ? observed(routine ?? routines.find(item => item.id === draft.routineId)) : draft;
                await device.discardConflict({ ...next, onlineRetained }, Boolean(onlineRetained?.length || (!diverged && !next.evidenceOnly)));
                draft = device.current();
            }
        }
        const diverges = (record: KindeRoutineDraftValues) => !record.evidenceOnly && !matchesBasis(record, routines);
        const showCurrent = !!resolveAttempt && !draft.submitted && (draft.evidenceOnly || diverges(draft));
        if (routine && (draft.routineId !== routine.id || !draft.basis) && !showCurrent) {
            throw new Error('Riprendi la bozza in corso prima di aprire un’altra scheda.');
        }
        const current = showCurrent ? observed(routine ?? (draft.evidenceOnly ? undefined
            : routines.find(item => item.id === draft.routineId))) : draft;

        const handle: KindeRoutineDraft = {
            initial: {
                name: current.name, exercises: structuredClone(current.exercises),
                routineId: current.routineId, editing: current.basis !== null, submitted: current.submitted,
            },
            hasRetainedInput: !!resolveAttempt && Boolean(draft.onlineRetained?.length || showCurrent),
            discard: device.discard, close: device.close,
            write: values => {
                const active = device.editable();
                if (!resolveAttempt) {
                    device.persist({ ...active, name: values.name, exercises: values.exercises });
                    return;
                }
                const diverged = diverges(active);
                const retained = [...(active.onlineRetained ?? [])];

                const basis = active.evidenceOnly || diverged ? current : active;
                device.persist({ version: 1, routineId: basis.routineId, basis: basis.basis, submitted: false,
                    name: values.name, exercises: values.exercises,
                    ...(retained.length ? { onlineRetained: retained } : {}) });
            },
        };

        return {
            handle,
            prepare: ({ routines: archive = [] }) => {
                const submitted = device.editable();
                if (resolveAttempt && (submitted.evidenceOnly || diverges(submitted))) {
                    throw new KindeDraftConflictError('Scheda cambiata nel frattempo. La bozza è stata conservata.');
                }
                const operation = buildRoutineSaveOperations({
                    name: submitted.name, exercises: submitted.exercises, routines: archive,
                    editingRoutineId: submitted.basis ? submitted.routineId : null,
                    createId: submitted.routineId,
                });
                const originalExercises = new Set(submitted.basis?.exercises.map(exercise => exercise.exId));
                const addedExercises = submitted.exercises.map(exercise => normalizeBusinessId(exercise.exId))
                    .filter(id => !originalExercises.has(id ?? ''));
                return device.prepareCommit(submitted, operation, envelope => {
                    if (!matchesBasis(submitted, envelope.data.routines ?? [])) {
                        throw new KindeDraftConflictError('Scheda cambiata nel frattempo. La bozza è stata conservata.');
                    }
                    const library = new Set(envelope.data.library?.map(exercise => exercise.id));
                    if (addedExercises.some(id => id === null || !library.has(id))) {
                        throw new Error('Un esercizio aggiunto è stato rimosso. La bozza è stata conservata.');
                    }
                });
            },
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
