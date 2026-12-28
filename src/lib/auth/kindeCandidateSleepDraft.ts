import { getLocalDateString, parseDateInput } from '../utils/date';
import { prepareSleepPatch, sleepDraftFromDay, type SleepDraftValues } from '../sleepForm';
import type { NutritionDay } from '../../types';
import type { DomainOperation } from '../sync/domainOperations';
import { z } from '../zod';
import { KindeDraftConflictError, openKindeCatalogDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const SLEEP_FIELDS = ['sleepHours', 'sleepDeep', 'sleepLight', 'sleepRem', 'sleepAwake'] as const;
const valuesSchema = z.object({
    sleepHours: z.string().max(16),
    sleepDeep: z.string().max(16),
    sleepLight: z.string().max(16),
    sleepRem: z.string().max(16),
    sleepAwake: z.string().max(16),
}).strict();
const draftSchema = z.strictObject({
    date: z.string().refine(value => parseDateInput(value) === value),
    basis: z.string().max(2048),
    hasExisting: z.boolean(),
    values: valuesSchema,
    version: z.literal(1),
    submitted: z.boolean(),
});

type StoredSleepDraft = z.infer<typeof draftSchema>;

export type KindeSleepDraft = {
    /** `saved` is what the diary holds: `values` may already contain input left unfinished. */
    initial: { date: string; hasExisting: boolean; values: SleepDraftValues; saved: SleepDraftValues; submitted: boolean };
    write: (values: SleepDraftValues) => void;
    discard: () => void;
    close: () => void;
};

const basisForDay = (day?: NutritionDay): string => JSON.stringify(Object.fromEntries(
    SLEEP_FIELDS.filter(field => day && Object.hasOwn(day, field))
        .map(field => [field, day?.[field]]),
));

const hasSleep = (day?: NutritionDay): boolean => SLEEP_FIELDS.some(field =>
    day?.[field] !== undefined && day?.[field] !== null && day?.[field] !== ''
);

export async function openKindeCandidateSleepDraft({
    owner, revision, permitted, resolveAttempt, verifyDraftView, date, dayAtDate,
}: KindeDraftScope & {
    date: string;
    dayAtDate: (date: string) => NutritionDay | undefined;
}): Promise<KindeCatalogDraftController<KindeSleepDraft>> {
    if (parseDateInput(date) !== date || date > getLocalDateString()) {
        throw new Error('Data del sonno non valida.');
    }
    const observe = (target: string): StoredSleepDraft => {
        const day = dayAtDate(target);
        return {
            version: 1, date: target, basis: basisForDay(day),
            hasExisting: hasSleep(day), values: sleepDraftFromDay(day), submitted: false,
        };
    };
    const device = await openKindeCatalogDraft<StoredSleepDraft>({
        owner, key: 'draft_sleep', revision, permitted, resolveAttempt, verifyDraftView,
        parse: value => draftSchema.parse(value),
        initialize: () => observe(date),
    });
    try {
        let stored = device.current();
        // Keep the date of the active draft, not the one requested by the picker.
        const observed = observe(stored.date);
        const diverges = (record: StoredSleepDraft) => record.basis !== observed.basis;
        if (!stored.submitted && diverges(stored)) {
            await device.discardConflict(observed);
            stored = device.current();
        }
        const showCurrent = !stored.submitted && diverges(stored);
        const visible = showCurrent ? observed : stored;
        return {
            handle: {
                initial: {
                    date: visible.date, hasExisting: visible.hasExisting,
                    values: structuredClone(visible.values), saved: structuredClone(observed.values),
                    submitted: stored.submitted,
                },
                write: values => {
                    device.editable();
                    device.persist({ ...observed, values });
                },
                discard: device.discard, close: device.close,
            },
            prepare: () => {
                const submitted = device.editable();
                if (diverges(submitted)) {
                    throw new KindeDraftConflictError('Il sonno è cambiato: bozza cifrata conservata.');
                }
                const prepared = prepareSleepPatch(submitted.values);
                if (!prepared.ok) throw new Error(prepared.message);
                const operation: DomainOperation = {
                    type: 'nutrition-day.patch', date: submitted.date, patch: prepared.patch,
                };
                return device.prepareCommit(submitted, operation, envelope => {
                    // Do not turn a stale editor into an overwrite. Only sleep
                    // fields are fenced: concurrent meals, measurements and
                    // activity must remain independently writable.
                    if (basisForDay(envelope.data.nutrition?.[submitted.date]) !== submitted.basis) {
                        throw new Error('Il sonno è cambiato: bozza cifrata conservata.');
                    }
                });
            },
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
