import equal from 'fast-deep-equal';
import type { TrainingCycle } from '../../types';
import { TrainingCycleRoutineItemSchema, TrainingCycleSchema } from '../schemas/schema_training';
import { initialCycleForm, prepareCycleSubmission, type CycleEditorDraft } from '../trainingCycleForm';
import { generateId } from '../utils/date';
import { z } from '../zod';
import { KindeDraftConflictError, openKindeCatalogDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const formSchema = z.object({
    name: z.string(),
    startDate: z.string(),
    endDate: z.string(),
    dateTextInput: z.string(),
    endDateTextInput: z.string(),
    durationWeeks: z.string(),
    sessionsPerWeek: z.string(),
    notes: z.string(),
    strategyIntent: z.enum(['', 'development', 'maintenance', 'deload']),
    progressionFocus: z.enum(['', 'performance', 'volume', 'density', 'execution']),
    primaryMuscles: z.array(z.string()),
    secondaryMuscles: z.array(z.string()),
    cycleRoutines: z.array(TrainingCycleRoutineItemSchema),
}).strict();

const snapshotSchema = z.strictObject({
    expected: TrainingCycleSchema.nullable(),
    values: formSchema,
});
const recordSchema = snapshotSchema.extend({
    version: z.literal(1),
    submitted: z.boolean(),
    onlineRetained: z.array(snapshotSchema).optional(),
    evidenceOnly: z.literal(true).optional(),
});

type CycleDraftSnapshot = { expected: TrainingCycle | null; values: CycleEditorDraft };
type StoredCycleDraft = CycleDraftSnapshot & {
    version: 1;
    submitted: boolean;
    onlineRetained?: CycleDraftSnapshot[];
    evidenceOnly?: true;
};

export type KindeCycleDraft = {
    initial: { cycle: TrainingCycle | null; values: CycleEditorDraft; submitted: boolean };
    hasRetainedInput: boolean;
    write: (values: CycleEditorDraft) => void;
    discard: () => void;
    close: () => void;
};

export async function openKindeCandidateCycleDraft({
    owner, revision, permitted, resolveAttempt, verifyDraftView, cycleId, cycles,
}: KindeDraftScope & {
    cycleId?: string;
    cycles: TrainingCycle[];
}): Promise<KindeCatalogDraftController<KindeCycleDraft>> {
    const requested = cycles.find(item => item.id === cycleId);
    if (cycleId !== undefined && !requested) throw new Error('Ciclo non disponibile.');
    const observed = (source?: TrainingCycle): StoredCycleDraft => ({
        version: 1, expected: source ?? null, values: initialCycleForm(source), submitted: false,
    });
    const matchesBasis = (record: CycleDraftSnapshot, archive: readonly TrainingCycle[]) =>
        equal(archive.find(item => item.id === record.expected?.id) ?? null, record.expected);
    const device = await openKindeCatalogDraft<StoredCycleDraft>({
        owner, revision, permitted, resolveAttempt, verifyDraftView, key: 'draft_training_cycle',
        parse: value => recordSchema.parse(value),
        initialize: () => {
            if (cycleId !== undefined && !requested) throw new Error('Ciclo non disponibile.');
            return recordSchema.parse(observed(requested));
        },
        afterResolution: record => record.onlineRetained?.length
            ? { ...observed(), onlineRetained: record.onlineRetained, evidenceOnly: true } : null,
    });
    try {
        let initial = device.current();
        if (!initial.submitted) {
            const diverged = !initial.evidenceOnly && !matchesBasis(initial, cycles);
            const onlineRetained = initial.onlineRetained?.filter(record => matchesBasis(record, cycles));
            if (diverged || onlineRetained?.length !== initial.onlineRetained?.length) {
                const next = diverged ? observed(requested ?? cycles.find(item => item.id === initial.expected?.id)) : initial;
                await device.discardConflict({ ...next, onlineRetained }, Boolean(onlineRetained?.length || (!diverged && !next.evidenceOnly)));
                initial = device.current();
            }
        }
        const diverges = (record: StoredCycleDraft) => !record.evidenceOnly && !matchesBasis(record, cycles);
        const showCurrent = !initial.submitted && (initial.evidenceOnly || diverges(initial));
        if (cycleId !== undefined && initial.expected?.id !== cycleId && !showCurrent) {
            throw new Error('Riprendi prima la bozza del ciclo già presente.');
        }
        const current = showCurrent ? observed(requested ?? (initial.evidenceOnly ? undefined
            : cycles.find(item => item.id === initial.expected?.id))) : initial;
        return {
            handle: {
                initial: {
                    cycle: structuredClone(current.expected), values: structuredClone(current.values),
                    submitted: current.submitted,
                },
                hasRetainedInput: Boolean(initial.onlineRetained?.length || showCurrent),
                write: values => {
                    const active = device.editable();
                    const diverged = diverges(active);
                    const retained = [...(active.onlineRetained ?? [])];
                    const basis = active.evidenceOnly || diverged ? current : active;
                    device.persist({ version: 1, expected: basis.expected, values, submitted: false,
                        ...(retained.length ? { onlineRetained: retained } : {}) });
                },
                discard: device.discard,
                close: device.close,
            },
            prepare: () => {
                const submitted = device.editable();
                if (submitted.evidenceOnly || diverges(submitted)) {
                    throw new KindeDraftConflictError('Il ciclo originale è cambiato. La bozza cifrata è conservata.');
                }
                const prepared = prepareCycleSubmission(submitted.values);
                if (!prepared.ok) throw new Error(prepared.message);
                const expected = submitted.expected;
                return device.prepareCommit(submitted, {
                    type: 'training-cycle.upsert', expected,
                    cycle: {
                        ...prepared.fields,
                        id: expected?.id ?? generateId('cycle'),
                        createdAt: expected?.createdAt ?? Date.now(),
                        progressionMode: expected?.progressionMode ?? 'sequential',
                        isActive: expected?.isActive ?? false,
                    },
                }, envelope => {
                    if (!matchesBasis(submitted, envelope.data.trainingCycles ?? [])) {
                        throw new KindeDraftConflictError('Il ciclo originale è cambiato. La bozza cifrata è conservata.');
                    }
                });
            },
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
