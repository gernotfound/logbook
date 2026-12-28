/**
 * Parse a complete, finite, unsigned decimal measurement. This is the same
 * input boundary for US Navy calculations and persisted body metrics:
 * Number() would reinterpret hexadecimal, binary or exponent notation.
 */
export function parseMeasurementNumber(value: unknown): number | null {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string') return null;
    const normalized = value.trim();
    if (!/^\d+(?:[.,]\d+)?$/.test(normalized)) return null;
    const parsed = Number(normalized.replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : null;
}

/** Widest values a person can have: they stop typos, they do not judge the body. */
export const HEIGHT_CM = { min: 50, max: 250 } as const;
const WEIGHT_KG = { min: 20, max: 500 } as const;
const CIRCUMFERENCE_CM = { min: 5, max: 300 } as const;
const BODY_FAT_PERCENT = { min: 2, max: 75 } as const;

const within = (value: number, range: { min: number; max: number }) => value >= range.min && value <= range.max;

/** The stored height is free text: only a plausible one can be saved or used in a formula. */
export function parseHeightCm(value: unknown): number | null {
    const height = parseMeasurementNumber(value);
    return height !== null && within(height, HEIGHT_CM) ? height : null;
}

export interface BodyMeasurementDraft {
    weight: string;
    waist: string;
    neck: string;
    hip: string;
    chest: string;
    shoulders: string;
    biceps: string;
    thighs: string;
    calves: string;
}

type BodyMeasurementValues = {
    weight: number;
} & {
    [K in Exclude<keyof BodyMeasurementDraft, 'weight'>]: number | undefined;
};

type Preparation =
    | { ok: true; values: BodyMeasurementValues }
    | { ok: false; reason: 'weight' | 'optional' };

export function bodyMeasurementMessage(reason: 'weight' | 'optional'): string {
    return reason === 'weight'
        ? `Inserisci un valore valido per il peso. Valori ammessi: da ${WEIGHT_KG.min} a ${WEIGHT_KG.max} kg.`
        : `Inserisci misure numeriche valide. Valori ammessi: da ${CIRCUMFERENCE_CM.min} a ${CIRCUMFERENCE_CM.max} cm.`;
}

function optionalCircumference(value: string): number | undefined | null {
    if (value === '') return undefined;
    const parsed = parseMeasurementNumber(value);
    return parsed !== null && within(parsed, CIRCUMFERENCE_CM) ? parsed : null;
}

export const BODY_FAT_MESSAGE = `Inserisci una massa grassa valida. Valori ammessi: da ${BODY_FAT_PERCENT.min} a ${BODY_FAT_PERCENT.max}%.`;

/** The percentage read elsewhere, for example on a scale: empty means not recorded, null not acceptable. */
export function parseManualBodyFat(value: string): number | undefined | null {
    if (value === '') return undefined;
    const parsed = parseMeasurementNumber(value);
    return parsed !== null && within(parsed, BODY_FAT_PERCENT) ? parsed : null;
}

export function prepareBodyMeasurements(form: BodyMeasurementDraft): Preparation {
    const weight = parseMeasurementNumber(form.weight);
    if (weight === null || !within(weight, WEIGHT_KG)) return { ok: false, reason: 'weight' };
    const parsed = {
        waist: optionalCircumference(form.waist),
        neck: optionalCircumference(form.neck),
        hip: optionalCircumference(form.hip),
        chest: optionalCircumference(form.chest),
        shoulders: optionalCircumference(form.shoulders),
        biceps: optionalCircumference(form.biceps),
        thighs: optionalCircumference(form.thighs),
        calves: optionalCircumference(form.calves),
    };
    if (Object.values(parsed).some(value => value === null)) {
        return { ok: false, reason: 'optional' };
    }
    return {
        ok: true,
        values: {
            weight,
            waist: parsed.waist ?? undefined,
            neck: parsed.neck ?? undefined,
            hip: parsed.hip ?? undefined,
            chest: parsed.chest ?? undefined,
            shoulders: parsed.shoulders ?? undefined,
            biceps: parsed.biceps ?? undefined,
            thighs: parsed.thighs ?? undefined,
            calves: parsed.calves ?? undefined,
        },
    };
}
