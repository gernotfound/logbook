import { Logic } from '../logic';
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
const draftInputSchema = z.strictObject({
    date: z.string().refine(value => Logic.parseDateInput(value) === value),
    basis: z.string().max(2048),
    hasExisting: z.boolean(),
    values: valuesSchema,
});
const draftSchema = draftInputSchema.extend({
    version: z.literal(1),
    submitted: z.boolean(),
    retained: z.array(draftInputSchema).optional(),
    evidenceOnly: z.literal(true).optional(),
});

type StoredSleepDraft = z.infer<typeof draftSchema>;

export type KindeSleepDraft = {
    initial: { date: string; hasExisting: boolean; values: SleepDraftValues; submitted: boolean };
    hasRetainedInput: boolean;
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
    if (Logic.parseDateInput(date) !== date || date > Logic.getLocalDateString()) {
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
        afterResolution: record => record.retained?.length
            ? { ...observe(record.date), retained: record.retained, evidenceOnly: true } : null,
    });
    try {
        let stored = device.current();
        if (verifyDraftView && !stored.submitted) {
            const matches = (input: z.infer<typeof draftInputSchema>) => input.basis === basisForDay(dayAtDate(input.date));
            const diverged = !stored.evidenceOnly && !matches(stored);
            const retained = stored.retained?.filter(matches);
            if (diverged || retained?.length !== stored.retained?.length) {
                const next = diverged ? observe(stored.date) : stored;
                await device.discardConflict({ ...next, retained }, Boolean(retained?.length || (!diverged && !next.evidenceOnly)));
                stored = device.current();
            }
        }
        // Keep the date of the active draft. An evidence-only record leaves
        // the picker free to open the requested day.
        const observed = observe(stored.evidenceOnly ? date : stored.date);
        const diverges = (record: StoredSleepDraft) => !!resolveAttempt && !record.evidenceOnly
            && record.basis !== observed.basis;
        const showCurrent = !!resolveAttempt && !stored.submitted && (stored.evidenceOnly || diverges(stored));
        const visible = showCurrent ? observed : stored;
        return {
            handle: {
                initial: {
                    date: visible.date, hasExisting: visible.hasExisting,
                    values: structuredClone(visible.values), submitted: stored.submitted,
                },
                hasRetainedInput: Boolean(stored.retained?.length || showCurrent),
                write: values => {
                    const original = device.editable();
                    if (!resolveAttempt) { device.persist({ ...original, values }); return; }
                    device.persist({ ...observed, values, retained: original.retained });
                },
                discard: device.discard, close: device.close,
            },
            prepare: () => {
                const submitted = device.editable();
                if (resolveAttempt && (submitted.evidenceOnly || diverges(submitted))) {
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
