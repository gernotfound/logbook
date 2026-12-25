import { calculateBodyFatByMethod } from '../calc/bodyFat';
import { getLocalDateString, parseDateInput } from '../utils/date';
import { captureMeasurement } from '../nutrition/measurementHistory';
import { hasMeasurementData } from '../nutrition/measurementPresence';
import { parseMeasurementNumber, prepareBodyMeasurements, type BodyMeasurementDraft } from '../nutrition/measurementInput';
import { readBrowserValueStrict } from '../sync/browserStorage';
import { protectedDeviceKey } from '../sync/deviceStorageKeys';
import { z } from '../zod';
import type { BodyFatProvenance, NutritionDay, UserProfile } from '../../types';
import type { DomainOperation } from '../sync/domainOperations';
import { KindeDraftConflictError, openKindeCatalogDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const MEASUREMENT_DRAFT_KEY = 'draft_measurement';

export type KindeMeasurementValues = BodyMeasurementDraft & {
    measureTime: string;
    calculateBf: boolean;
};

const valueSchema = z.object({
    weight: z.string().max(80), waist: z.string().max(80), neck: z.string().max(80),
    hip: z.string().max(80), chest: z.string().max(80), shoulders: z.string().max(80),
    biceps: z.string().max(80), thighs: z.string().max(80), calves: z.string().max(80),
    measureTime: z.string().max(16), calculateBf: z.boolean(),
}).strict();

const draftInputSchema = z.strictObject({
    date: z.string().refine(value => parseDateInput(value) === value),
    basis: z.string().max(8192),
    profileBasis: z.string().max(2048),
    hasExisting: z.boolean(),
    values: valueSchema,
});
const draftSchema = draftInputSchema.extend({
    version: z.literal(1),
    submitted: z.boolean(),
    retained: z.array(draftInputSchema).optional(),
    evidenceOnly: z.literal(true).optional(),
});

type RecordDraft = z.infer<typeof draftSchema>;

export type KindeMeasurementDraft = {
    initial: { date: string; hasExisting: boolean; values: KindeMeasurementValues; submitted: boolean };
    hasRetainedInput: boolean;
    write: (values: KindeMeasurementValues) => void;
    discard: () => void;
    close: () => void;
};

const basisForDay = (day?: NutritionDay): string => JSON.stringify(day ? captureMeasurement(day) : {});
const basisForProfile = (profile?: UserProfile): string =>
    JSON.stringify({ gender: profile?.gender ?? null, height: profile?.height ?? null });

const dayValue = (value: unknown): string => value == null ? '' : String(value);

function initialValues(day?: NutritionDay): KindeMeasurementValues {
    return {
        weight: dayValue(day?.weight),
        waist: dayValue(day?.waist), neck: dayValue(day?.neck), hip: dayValue(day?.hip),
        chest: dayValue(day?.chest), shoulders: dayValue(day?.shoulders),
        biceps: dayValue(day?.biceps), thighs: dayValue(day?.thighs), calves: dayValue(day?.calves),
        measureTime: day?.measurementTime || new Date().toTimeString().slice(0, 5),
        calculateBf: day?.bfProvenance?.method === 'us_navy',
    };
}

function measurementPatch(values: KindeMeasurementValues, profile?: UserProfile) {
    const prepared = prepareBodyMeasurements(values);
    if (!prepared.ok) {
        throw new Error(prepared.reason === 'weight'
            ? 'Inserisci un valore valido per il peso.'
            : 'Inserisci misure numeriche valide.');
    }
    if (values.measureTime !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(values.measureTime)) {
        throw new Error('Orario della misurazione non valido.');
    }
    const measures = prepared.values;
    let bf: number | undefined;
    let bfProvenance: BodyFatProvenance | undefined;
    if (values.calculateBf) {
        const gender = profile?.gender;
        const height = parseMeasurementNumber(profile?.height);
        if ((gender !== 'M' && gender !== 'F') || height === null || height <= 0) {
            throw new Error('Imposta sesso e altezza nella sezione Biometria.');
        }
        if (!measures.waist || !measures.neck || (gender === 'F' && !measures.hip)) {
            throw new Error('Inserisci le circonferenze richieste per il metodo US Navy.');
        }
        const result = calculateBodyFatByMethod(gender === 'F' ? 'navy_female' : 'navy_male', {
            gender, height, waist: measures.waist, neck: measures.neck,
            hip: gender === 'F' ? measures.hip : undefined,
        });
        if (result === null || !Number.isFinite(result)) {
            throw new Error('Impossibile calcolare la massa grassa con le misure inserite.');
        }
        bf = Math.round(result * 10) / 10;
        bfProvenance = {
            method: 'us_navy',
            inputs: {
                heightCm: height, waistCm: measures.waist, neckCm: measures.neck,
                ...(gender === 'F' ? { hipCm: measures.hip } : {}), gender,
            },
        };
    }
    return {
        ...measures,
        hip: profile?.gender === 'F' ? measures.hip : undefined,
        bf, bfProvenance, measurementTime: values.measureTime,
    };
}

/** Presence only, without opening the record: its day is known once it is opened.
 * A copy that cannot be read still counts, because opening it explains the problem. */
export function hasStoredMeasurementDraft(owner: string): boolean {
    try { return readBrowserValueStrict(protectedDeviceKey(MEASUREMENT_DRAFT_KEY, owner)) !== null; }
    catch { return true; }
}

export async function openKindeCandidateMeasurementDraft({
    owner, revision, permitted, resolveAttempt, verifyDraftView, date, dayAtDate, profile,
}: KindeDraftScope & {
    date: string;
    dayAtDate: (date: string) => NutritionDay | undefined;
    profile?: UserProfile;
}): Promise<KindeCatalogDraftController<KindeMeasurementDraft>> {
    if (parseDateInput(date) !== date || date > getLocalDateString()) {
        throw new Error('Data di misurazione non valida.');
    }
    const observe = (target: string): RecordDraft => {
        const day = dayAtDate(target);
        return {
            version: 1, date: target, basis: basisForDay(day), profileBasis: basisForProfile(profile),
            hasExisting: hasMeasurementData(day), values: initialValues(day), submitted: false,
        };
    };
    const device = await openKindeCatalogDraft<RecordDraft>({
        owner, key: MEASUREMENT_DRAFT_KEY, revision, permitted, resolveAttempt, verifyDraftView,
        parse: value => draftSchema.parse(value),
        initialize: () => observe(date),
        afterResolution: record => record.retained?.length
            ? { ...observe(record.date), retained: record.retained, evidenceOnly: true } : null,
    });
    try {
        let stored = device.current();
        if (!stored.submitted) {
            const matches = (input: z.infer<typeof draftInputSchema>) => input.basis === basisForDay(dayAtDate(input.date)) && input.profileBasis === basisForProfile(profile);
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
        const diverges = (record: RecordDraft) => !record.evidenceOnly
            && (record.basis !== observed.basis || record.profileBasis !== observed.profileBasis);
        const showCurrent = !stored.submitted && (stored.evidenceOnly || diverges(stored));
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
                    device.persist({ ...observed, values, retained: original.retained });
                },
                discard: device.discard, close: device.close,
            },
            prepare: ({ profile: latestProfile }) => {
                const submitted = device.editable();
                if (submitted.evidenceOnly || diverges(submitted)) {
                    throw new KindeDraftConflictError('La misurazione è cambiata: bozza conservata.');
                }
                const patch = measurementPatch(submitted.values, latestProfile);
                const operation: DomainOperation = {
                    type: 'nutrition-day.patch', date: submitted.date, patch,
                };
                return device.prepareCommit(submitted, operation, envelope => {
                    if (basisForDay(envelope.data.nutrition?.[submitted.date]) !== submitted.basis) {
                        throw new Error('La misurazione è cambiata: bozza conservata.');
                    }
                    // The profile also controls which circumferences are retained,
                    // even when the optional BF calculation is disabled.
                    if (basisForProfile(envelope.data.profile) !== submitted.profileBasis) {
                        throw new Error('Il profilo biometrico è cambiato: bozza conservata.');
                    }
                });
            },
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
