import type { NutritionDay } from '../../types';
import { captureActivitySteps } from '../activity';
import { openScopedDatedDraft } from '../sync/scopedDatedDraft';
import { getLocalDateString, parseDateInput } from '../utils/date';
import { z } from '../zod';
import { onlineDraftAttemptSchema } from '../sync/onlineDraftAttempt';
import { KindeDraftConflictError, datedDraftCheck, discardOnlineDatedConflict, recoverOnlineDatedDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const draftSchema = z.object({
    steps: z.string().max(32),
    basis: z.string().max(256),
    submitted: z.enum(['yes', 'no']),
    onlineAttempt: z.string().optional(),
}).strict();
type StepsDraftRecord = z.infer<typeof draftSchema>;

export type KindeStepsDraft = {
    initial: { date: string; steps: string; submitted: boolean };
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
    const draft = await openScopedDatedDraft({ name: 'draft:activity-steps:' + date, owner, revision, permitted, check: datedDraftCheck(draftSchema) });
    try {
        const name = 'draft:activity-steps:' + date;
        const observed: StepsDraftRecord = {
            steps: day?.steps === undefined ? '' : String(day.steps),
            basis: stepsBasis(day), submitted: 'no',
        };
        await recoverOnlineDatedDraft(name, draft, resolveAttempt);
        const diverges = (record: StepsDraftRecord) => record.basis !== observed.basis;
        const stored = draft.current();
        if (stored) {
            const record = draftSchema.parse(stored);
            if (record.submitted === 'no' && !record.onlineAttempt && diverges(record)) {
                await discardOnlineDatedConflict(draft, verifyDraftView);
            }
        }
        const initial = draftSchema.parse(draft.current() ?? observed);
        const showCurrent = initial.submitted === 'no' && diverges(initial);
        const editable = () => {
            const current = draftSchema.parse(draft.current() ?? initial);
            if (current.submitted === 'yes') throw new Error('Salvataggio già tentato. Verifica l’archivio.');
            return current;
        };
        return {
            handle: {
                initial: { date, steps: showCurrent ? observed.steps : initial.steps, submitted: initial.submitted === 'yes' },
                write: steps => {
                    editable();
                    draft.replace(draftSchema.parse({ ...observed, steps }));
                },
                discard: draft.discard,
                close: draft.close,
            },
            prepare: () => {
                const submitted = editable();
                if (diverges(submitted)) {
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
                        register(name, marker => draft.replace({ ...submitted, submitted: 'yes', onlineAttempt: JSON.stringify(marker) }));
                        return true;
                    },
                    clearAfterCommit: draft.discard,
                    verifyConfirmed: async () => {
                        const marker = draft.current()?.onlineAttempt;
                        return Boolean(marker && await resolveAttempt(name, onlineDraftAttemptSchema.parse(JSON.parse(marker)), true) === 'equivalent');
                    },
                };
            },
        };
    } catch (error) {
        draft.close();
        throw error;
    }
}
