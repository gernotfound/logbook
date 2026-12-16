import { Logic } from '../logic';
import { prepareSleepPatch, sleepDraftFromDay, type SleepDraftValues } from '../sleepForm';
import type { NutritionDay, UserData } from '../../types';
import type { DomainOperation } from '../sync/domainOperations';
import { z } from '../zod';
import { openKindeCatalogDraft, KindeDraftConflictError, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const SLEEP_FIELDS = ['sleepHours', 'sleepDeep', 'sleepLight', 'sleepRem', 'sleepAwake'] as const;
const valuesSchema = z.object({
    sleepHours: z.string().max(16),
    sleepDeep: z.string().max(16),
    sleepLight: z.string().max(16),
    sleepRem: z.string().max(16),
    sleepAwake: z.string().max(16),
}).strict();
const draftSchema = z.object({
    version: z.literal(1),
    date: z.string().refine(value => Logic.parseDateInput(value) === value),
    basis: z.string().max(2048),
    hasExisting: z.boolean(),
    values: valuesSchema,
    submitted: z.boolean(),
}).strict();

type StoredSleepDraft = z.infer<typeof draftSchema>;

export type KindeSleepDraft = {
    conflictsWithCurrent: boolean;
    initial: { date: string; hasExisting: boolean; values: SleepDraftValues; submitted: boolean };
    write: (values: SleepDraftValues) => void;
    discard: () => void;
    close: () => void;
};

const basisForDay = (day?: Partial<NutritionDay>): string => JSON.stringify(Object.fromEntries(
    SLEEP_FIELDS.filter(field => day && Object.hasOwn(day, field))
        .map(field => [field, day?.[field]]),
));

const hasSleep = (day?: NutritionDay): boolean => SLEEP_FIELDS.some(field =>
    day?.[field] !== undefined && day?.[field] !== null && day?.[field] !== ''
);

export async function openKindeCandidateSleepDraft({
    owner, revision, permitted, resolveAttempt, date, day, nutrition, verifyEquivalent,
}: KindeDraftScope & {
    date: string;
    day?: NutritionDay;
    nutrition?: UserData['nutrition'];
    verifyEquivalent?: (check: (data: UserData) => boolean) => Promise<boolean>;
}): Promise<KindeCatalogDraftController<KindeSleepDraft>> {
    if (Logic.parseDateInput(date) !== date || date > Logic.getLocalDateString()) {
        throw new Error('Data del sonno non valida.');
    }
    const device = await openKindeCatalogDraft<StoredSleepDraft>({
        owner, key: 'draft_sleep', revision, permitted, resolveAttempt,
        parse: value => draftSchema.parse(value),
        initialize: () => ({
            version: 1, date, basis: basisForDay(day),
            hasExisting: hasSleep(day), values: sleepDraftFromDay(day), submitted: false,
        }),
    });
    try {
        let stored = device.current();
        const observed = stored;
        const observedDay = stored.date === date ? day : nutrition?.[stored.date];
        if (verifyEquivalent && resolveAttempt && !stored.submitted && hasSleep(observedDay) &&
            basisForDay(observedDay) !== stored.basis) {
            const prepared = prepareSleepPatch(stored.values);
            const matches = (current?: NutritionDay) => prepared.ok &&
                basisForDay(current) === basisForDay(prepared.patch);
            if (matches(observedDay) &&
                await verifyEquivalent(data => matches(data.nutrition?.[observed.date])) &&
                permitted() && device.current() === observed) {
                device.clear();
                stored = device.current();
            }
        }
        // Keep a divergent draft scoped to its original day.
        const originalDay = stored.date === date ? day : nutrition?.[stored.date];
        return {
            handle: {
                initial: {
                    date: stored.date, hasExisting: stored.hasExisting,
                    values: structuredClone(stored.values), submitted: stored.submitted,
                },
                conflictsWithCurrent: !!verifyEquivalent && !stored.submitted && basisForDay(originalDay) !== stored.basis,
                write: values => device.persist({ ...device.editable(), values }),
                discard: device.discard, close: device.close,
            },
            prepare: current => {
                const submitted = device.editable();
                const prepared = prepareSleepPatch(submitted.values);
                if (!prepared.ok) throw new Error(prepared.message);
                const verify = (data: UserData) => {
                    // Meals, measurements and activity are independent of this group.
                    if (basisForDay(data.nutrition?.[submitted.date]) !== submitted.basis) {
                        const CopyPreserved = resolveAttempt ? KindeDraftConflictError : Error;
                        throw new CopyPreserved('Il sonno è cambiato: bozza cifrata conservata.');
                    }
                };
                if (resolveAttempt) verify(current);
                const operation: DomainOperation = {
                    type: 'nutrition-day.patch', date: submitted.date, patch: prepared.patch,
                };
                return device.prepareCommit(submitted, operation, envelope => verify(envelope.data));
            },
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
