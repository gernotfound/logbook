import type { BodyFatProvenance, NutritionDay, UserProfile } from '../../types';
import { calculateBodyFatByMethod } from '../calc/bodyFat';
import { BODY_FAT_MESSAGE, parseHeightCm, parseManualBodyFat } from './measurementInput';

type BodyFatPreparation =
    | { ok: true; bf: number | undefined; bfProvenance: BodyFatProvenance | undefined }
    | { ok: false; message: string };

/** What the manual field starts from: an estimate is never offered as if it had been typed. */
export function manualBodyFatText(day?: Pick<NutritionDay, 'bf' | 'bfProvenance'>): string {
    return day?.bfProvenance?.method === 'us_navy' ? '' : day?.bf?.toString() ?? '';
}

/** The body fat of one measurement, typed or estimated: one rule for guest and account. */
export function prepareBodyFat({ calculateBf, manualBf, measures, profile }: {
    calculateBf: boolean;
    manualBf: string;
    measures: { waist?: number; neck?: number; hip?: number };
    profile: Pick<UserProfile, 'gender' | 'height'> | undefined;
}): BodyFatPreparation {
    if (!calculateBf) {
        const bf = parseManualBodyFat(manualBf);
        if (bf === null) return { ok: false, message: BODY_FAT_MESSAGE };
        // No provenance means typed by the person. A new method name would make
        // the lossless read of an older open version refuse the whole archive.
        return { ok: true, bf, bfProvenance: undefined };
    }
    const gender = profile?.gender;
    if (gender !== 'M' && gender !== 'F') {
        return { ok: false, message: 'Imposta il sesso nella sezione Biometria per calcolare la massa grassa.' };
    }
    const female = gender === 'F';
    const { waist, neck } = measures;
    const hip = female ? measures.hip : undefined;
    if (!waist || !neck || (female && !hip)) {
        return { ok: false, message: female
            ? 'Per il calcolo US Navy inserisci vita, collo e fianchi.'
            : 'Per il calcolo US Navy inserisci vita e collo.' };
    }
    const height = parseHeightCm(profile?.height);
    if (height === null) {
        return { ok: false, message: 'Imposta la tua altezza nella sezione Biometria per calcolare la massa grassa.' };
    }
    const bf = calculateBodyFatByMethod(female ? 'navy_female' : 'navy_male', { gender, height, waist, neck, hip });
    if (bf === null || !Number.isFinite(bf)) {
        return { ok: false, message: female
            ? 'Impossibile calcolare la massa grassa. Verifica vita, collo e fianchi.'
            : 'Impossibile calcolare la massa grassa. Verifica che la vita sia maggiore del collo.' };
    }
    return { ok: true, bf: Math.round(bf * 10) / 10, bfProvenance: {
        method: 'us_navy',
        inputs: { heightCm: height, waistCm: waist, neckCm: neck, ...(female ? { hipCm: hip } : {}), gender },
    } };
}
