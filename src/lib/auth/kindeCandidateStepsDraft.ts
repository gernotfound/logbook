import type { NutritionDay } from '../../types';
import { captureActivitySteps } from '../activity';
import { openScopedDatedDraft } from '../sync/scopedDatedDraft';
import { getLocalDateString, parseDateInput } from '../utils/date';
import { z } from '../zod';
import { onlineDraftAttemptSchema } from '../sync/onlineDraftAttempt';
import { KindeDraftConflictError, discardOnlineDatedConflict, recoverOnlineDatedDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const stepsValue = z.string().max(32);
const stepsVersion = z.string().max(256);
const retainedSchema = z.array(z.strictObject({ steps: stepsValue, basis: stepsVersion }));
const draftSchema = z.object({
    steps: stepsValue,
    basis: stepsVersion,
    submitted: z.enum(['yes', 'no']),
    onlineAttempt: z.string().optional(),
    onlineRetained: z.string().optional(),
    evidenceOnly: z.literal('yes').optional(),
}).strict();
type StepsDraftRecord = z.infer<typeof draftSchema>;
const retainedFrom = (record: StepsDraftRecord) => record.onlineRetained
    ? retainedSchema.parse(JSON.parse(record.onlineRetained)) : [];

export type KindeStepsDraft = {
    initial: { date: string; steps: string; submitted: boolean };
    hasRetainedInput: boolean;
    write: (steps: string) => void;
    discard: () => void;
    close: () => void;
};

const stepsBasis = (day?: NutritionDay) => JSON.stringify(captureActivitySteps(day));

export async function openKindeCandidateStepsDraft({
    owner, revision, permitted, resolveAttempt, verifyDraftView, date, day,
}: KindeDraftScope & {
    date: string;
    day?: NutritionDay;
}): Promise<KindeCatalogDraftController<KindeStepsDraft>> {
    if (parseDateInput(date) !== date || date > getLocalDateString()) throw new Error('Data attività non valida.');
    const draft = await openScopedDatedDraft({ name: 'draft:activity-steps:' + date, owner, revision, permitted });
    try {
        const name = 'draft:activity-steps:' + date;
        const observed: StepsDraftRecord = {
            steps: day?.steps === undefined ? '' : String(day.steps),
            basis: stepsBasis(day), submitted: 'no',
        };
        const afterResolution = (values: Record<string, string>) => {
            const record = draftSchema.parse(values);
            return retainedFrom(record).length && record.onlineRetained
                ? { ...observed, onlineRetained: record.onlineRetained, evidenceOnly: 'yes' } : null;
        };
        await recoverOnlineDatedDraft(name, draft, resolveAttempt, afterResolution);
        const stored = draft.current();
        if (verifyDraftView && stored) {
            const record = draftSchema.parse(stored);
            if (record.submitted === 'no' && !record.onlineAttempt) {
                const earlier = retainedFrom(record);
                const retained = earlier.filter(input => input.basis === observed.basis);
                const diverged = record.evidenceOnly !== 'yes' && record.basis !== observed.basis;
                if (diverged || retained.length !== earlier.length) {
                    const next = diverged ? observed : record;
                    const { onlineRetained: _old, ...fields } = next;
                    const remaining = retained.length ? { ...fields, onlineRetained: JSON.stringify(retained) } : fields;
                    await discardOnlineDatedConflict(draft, verifyDraftView,
                        retained.length || (!diverged && record.evidenceOnly !== 'yes') ? remaining : undefined);
                }
            }
        }
        const initial = draftSchema.parse(draft.current() ?? observed);
        const diverges = (record: StepsDraftRecord) =>
            !!resolveAttempt && record.evidenceOnly !== 'yes' && record.basis !== observed.basis;
        const showCurrent = !!resolveAttempt && initial.submitted === 'no'
            && (initial.evidenceOnly === 'yes' || diverges(initial));
        const editable = () => {
            const current = draftSchema.parse(draft.current() ?? initial);
            if (current.submitted === 'yes') throw new Error('Salvataggio già tentato. Verifica l’archivio.');
            return current;
        };
        return {
            handle: {
                initial: { date, steps: showCurrent ? observed.steps : initial.steps, submitted: initial.submitted === 'yes' },
                hasRetainedInput: !!resolveAttempt && (retainedFrom(initial).length > 0 || showCurrent),
                write: steps => {
                    const active = editable();
                    if (!resolveAttempt) { draft.replace(draftSchema.parse({ ...active, steps })); return; }
                    const retained = retainedFrom(active);
                    draft.replace(draftSchema.parse({ ...observed, steps,
                        ...(retained.length ? { onlineRetained: JSON.stringify(retained) } : {}) }));
                },
                discard: draft.discard,
                close: draft.close,
            },
            prepare: () => {
                const submitted = editable();
                if (resolveAttempt && (submitted.evidenceOnly === 'yes' || diverges(submitted))) {
                    throw new KindeDraftConflictError('I passi sono cambiati: bozza cifrata conservata.');
                }
                const steps = Number(submitted.steps);
                if (!submitted.steps.trim() || !Number.isSafeInteger(steps) || steps < 0) {
                    throw new Error('Inserisci un numero intero di passi uguale o maggiore di zero.');
                }
                return {
                    operation: { type: 'activity-steps.set', date, steps, source: 'manual', capturedAt: Date.now() },
                    beforeCommit: (envelope, register) => {
                        if (envelope?.owner !== owner || envelope.consentRevision !== revision) return false;
                        if (stepsBasis(envelope.data.nutrition?.[date]) !== submitted.basis) {
                            throw new KindeDraftConflictError('I passi sono cambiati: bozza cifrata conservata.');
                        }
                        if (JSON.stringify(editable()) !== JSON.stringify(submitted)) return false;
                        if (register) register(name, marker => draft.replace({ ...submitted, submitted: 'yes', onlineAttempt: JSON.stringify(marker) }));
                        else {
                            if (resolveAttempt) throw new Error('Tentativo Protocollo 4 privo di prova atomica.');
                            draft.replace({ ...submitted, submitted: 'yes' });
                        }
                        return true;
                    },
                    clearAfterCommit: () => {
                        const current = draft.current();
                        const remaining = resolveAttempt && current ? afterResolution(current) : null;
                        if (!remaining) { draft.discard(); return; }
                        draft.replace(remaining);
                        draft.close();
                    },
                    verifyConfirmed: async () => {
                        const marker = draft.current()?.onlineAttempt;
                        return Boolean(resolveAttempt && marker && await resolveAttempt(name, onlineDraftAttemptSchema.parse(JSON.parse(marker)), true) === 'equivalent');
                    },
                };
            },
        };
    } catch (error) {
        draft.close();
        throw error;
    }
}
