import type { NutritionDay, UserData } from '../../types';
import { captureActivitySteps } from '../activity';
import { openScopedDatedDraft } from '../sync/scopedDatedDraft';
import { getLocalDateString, parseDateInput } from '../utils/date';
import { z } from '../zod';
import { onlineDraftAttemptSchema } from '../sync/onlineDraftAttempt';
import { recoverOnlineDatedDraft, KindeDraftConflictError, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const draftSchema = z.object({
    steps: z.string().max(32),
    basis: z.string().max(256),
    submitted: z.enum(['yes', 'no']),
    onlineAttempt: z.string().optional(),
}).strict();

export type KindeStepsDraft = {
    conflictsWithCurrent: boolean;
    initial: { date: string; steps: string; submitted: boolean };
    write: (steps: string) => void;
    discard: () => void;
    close: () => void;
};

const stepsBasis = (day?: NutritionDay) => JSON.stringify(captureActivitySteps(day));
const parseSteps = (value: string): number | undefined => {
    const steps = Number(value);
    return value.trim() && Number.isSafeInteger(steps) && steps >= 0 ? steps : undefined;
};

export async function openKindeCandidateStepsDraft({
    owner, revision, permitted, resolveAttempt, date, day, verifyEquivalent,
}: KindeDraftScope & {
    date: string;
    day?: NutritionDay;
    verifyEquivalent?: (check: (data: UserData) => boolean) => Promise<boolean>;
}): Promise<KindeCatalogDraftController<KindeStepsDraft>> {
    if (parseDateInput(date) !== date || date > getLocalDateString()) throw new Error('Data attività non valida.');
    const draft = await openScopedDatedDraft({ name: 'draft:activity-steps:' + date, owner, revision, permitted });
    try {
        const name = 'draft:activity-steps:' + date;
        await recoverOnlineDatedDraft(name, draft, resolveAttempt);
        const seed = { steps: day?.steps === undefined ? '' : String(day.steps),
            basis: stepsBasis(day), submitted: 'no' as const };
        let initial = draftSchema.parse(draft.current() ?? seed);
        if (verifyEquivalent && resolveAttempt && initial.submitted === 'no' && stepsBasis(day) !== initial.basis) {
            const observed = initial;
            const requested = parseSteps(observed.steps);
            // Equal count from an import isn't the same as a manual entry.
            const matches = (current?: NutritionDay) => requested !== undefined &&
                current?.steps === requested && current.stepsSource === 'manual';
            if (matches(day) && await verifyEquivalent(data => matches(data.nutrition?.[date])) && permitted()) {
                // Both the exact record and writer lineage must still match.
                if (JSON.stringify(draft.current()) !== JSON.stringify(observed)) throw new KindeDraftConflictError();
                draft.clear();
                initial = draftSchema.parse(seed);
            }
        }
        const editable = () => {
            const current = draftSchema.parse(draft.current() ?? initial);
            if (current.submitted === 'yes') throw new Error('Salvataggio già tentato. Verifica l’archivio.');
            return current;
        };
        return {
            handle: {
                initial: { date, steps: initial.steps, submitted: initial.submitted === 'yes' },
                conflictsWithCurrent: !!verifyEquivalent && initial.submitted === 'no' && stepsBasis(day) !== initial.basis,
                write: steps => draft.replace(draftSchema.parse({ ...editable(), steps })),
                discard: draft.discard,
                close: draft.close,
            },
            prepare: current => {
                const submitted = editable();
                const steps = parseSteps(submitted.steps);
                if (steps === undefined) {
                    throw new Error('Inserisci un numero intero di passi uguale o maggiore di zero.');
                }
                if (resolveAttempt && stepsBasis(current.nutrition?.[date]) !== submitted.basis) {
                    throw new KindeDraftConflictError('I passi sono cambiati: bozza cifrata conservata.');
                }
                return {
                    operation: { type: 'activity-steps.set', date, steps, source: 'manual', capturedAt: Date.now() },
                    beforeCommit: (envelope, register) => {
                        if (envelope?.owner !== owner || envelope.consentRevision !== revision) return false;
                        if (stepsBasis(envelope.data.nutrition?.[date]) !== submitted.basis) {
                            throw new Error('I passi sono cambiati: bozza cifrata conservata.');
                        }
                        if (JSON.stringify(editable()) !== JSON.stringify(submitted)) return false;
                        if (register) register(name, marker => draft.replace({ ...submitted, submitted: 'yes', onlineAttempt: JSON.stringify(marker) }));
                        else {
                            if (resolveAttempt) throw new Error('Tentativo Protocollo 4 privo di prova atomica.');
                            draft.replace({ ...submitted, submitted: 'yes' });
                        }
                        return true;
                    },
                    clearAfterCommit: draft.discard,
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
