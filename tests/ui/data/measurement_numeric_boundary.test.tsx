import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyUserData } from '../../setup';
import { UserDataSchema } from '../../../src/lib/schema';
import { captureSession } from '../../../src/lib/sync/session';
import { initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { useAppStore } from '../../../src/store/useAppStore';
import { useNutritionMeasurements } from '../../../src/hooks/useNutritionMeasurements';
import { useDialogStore } from '../../../src/store/useDialogStore';
import type { UserProfile } from '../../../src/types';
import { calculateBodyFatByMethod } from '../../../src/lib/calc/bodyFat';
import { parseMeasurementNumber, prepareBodyMeasurements } from '../../../src/lib/nutrition/measurementInput';

const DATE = '2026-09-24';
const metrics = {
    weight: '75',
    waist: '85,5',
    neck: '38',
    hip: '',
    chest: '',
    shoulders: '',
    biceps: '',
    thighs: '',
    calves: '',
};

describe('measurement inputs and Navy provenance', () => {
    it('uses one strict decimal grammar for body metrics and the Navy formula', () => {
        expect(prepareBodyMeasurements(metrics)).toEqual({
            ok: true,
            values: {
                weight: 75, waist: 85.5, neck: 38, hip: undefined,
                chest: undefined, shoulders: undefined,
                biceps: undefined, thighs: undefined, calves: undefined,
            },
        });
        expect(parseMeasurementNumber('180,5')).toBe(180.5);
        for (const raw of ['0x55', '0b101', '8.5e1', '85cm', '85.2.1', 'Infinity', ' ']) {
            expect(parseMeasurementNumber(raw)).toBeNull();
            expect(prepareBodyMeasurements({ ...metrics, waist: raw })).toEqual({
                ok: false, reason: 'optional',
            });
            expect(calculateBodyFatByMethod('navy_male', {
                height: 180, waist: raw, neck: 38,
            })).toBeNull();
        }
        expect(prepareBodyMeasurements({ ...metrics, weight: '7.5e1' })).toEqual({
            ok: false, reason: 'weight',
        });
        expect(prepareBodyMeasurements({ ...metrics, neck: '0' })).toEqual({
            ok: false, reason: 'optional',
        });
    });

    it.each([
        ['weight', '20', '500', ['19.9', '500.1', '999999']],
        ['waist', '5', '300', ['4.9', '300.1', '999999']],
    ] as const)('accepts only a plausible %s', (field, lowest, highest, refused) => {
        for (const value of [lowest, highest]) {
            expect(prepareBodyMeasurements({ ...metrics, [field]: value })).toMatchObject({ ok: true, values: { [field]: Number(value) } });
        }
        for (const value of refused) {
            expect(prepareBodyMeasurements({ ...metrics, [field]: value })).toEqual({
                ok: false, reason: field === 'weight' ? 'weight' : 'optional',
            });
        }
    });

    describe('durable measurement save', () => {
        let owner: string;
        beforeEach(async () => {
            localStorage.clear();
            owner = captureSession().owner;
            useAppStore.getState().resetStore();
            await prepareUnlockedTestArchive(owner);
            const initial = UserDataSchema.parse({
                ...emptyUserData,
                profile: { height: '180', gender: 'M' },
                nutrition: {},
            });
            await initializeLocal(owner, initial);
            useAppStore.setState({ userData: initial, dataOwner: owner, localPersistenceBlocked: false });
        });
        afterEach(() => {
            cleanup();
            localStorage.clear();
            useAppStore.getState().resetStore();
            vi.restoreAllMocks();
        });

        it('rejects non-decimal circumference before any durable domain commit and retains its draft', async () => {
            const { result } = renderHook(() => useNutritionMeasurements(DATE));
            act(() => {
                result.current.setWeight('75');
                result.current.setWaist('0x55');
                result.current.setNeck('38');
            });
            await act(async () => {
                expect(await result.current.calculateAndSave(undefined, true)).toBe(false);
            });
            expect(result.current.waist).toBe('0x55');
            expect(useAppStore.getState().userData?.nutrition?.[DATE]).toBeUndefined();
            expect((await readLocal(owner))?.data.nutrition?.[DATE]).toBeUndefined();
        });

        it('commits a canonical decimal and matching BF provenance to the sealed local archive', async () => {
            const { result } = renderHook(() => useNutritionMeasurements(DATE));
            act(() => {
                result.current.setWeight(metrics.weight);
                result.current.setWaist(metrics.waist);
                result.current.setNeck(metrics.neck);
            });
            await act(async () => {
                expect(await result.current.calculateAndSave(undefined, true)).toBe(true);
            });

            const expected = calculateBodyFatByMethod('navy_male', {
                height: 180, waist: 85.5, neck: 38,
            });
            // Independently calculated and rounded from the male Navy formula.
            expect(expected).toBe(16.5);
            const memory = useAppStore.getState().userData?.nutrition?.[DATE];
            const durable = (await readLocal(owner))?.data.nutrition?.[DATE];
            for (const day of [memory, durable]) {
                expect(day?.weight).toBe(75);
                expect(day?.waist).toBe(85.5);
                expect(day?.neck).toBe(38);
                expect(day?.bf).toBe(expected);
                expect(day?.bfProvenance).toEqual({
                    method: 'us_navy',
                    inputs: { heightCm: 180, waistCm: 85.5, neckCm: 38, gender: 'M' },
                });
            }
        });

        const dialogs = vi.mocked(useDialogStore.getState());
        const fill = (values: Partial<Record<'weight' | 'waist' | 'neck' | 'hip', string>>, profile?: UserProfile) => {
            if (profile) useAppStore.setState(state => ({ userData: { ...state.userData!, profile } }));
            const { result } = renderHook(() => useNutritionMeasurements(DATE));
            act(() => {
                result.current.setWeight(values.weight ?? '75');
                if (values.waist) result.current.setWaist(values.waist);
                if (values.neck) result.current.setNeck(values.neck);
                if (values.hip) result.current.setHip(values.hip);
            });
            return result;
        };

        it.each<[string, Parameters<typeof fill>[0], UserProfile, string]>([
            ['the sex is unknown', { waist: '85', neck: '38' }, { height: '180' }, 'Imposta il sesso nella sezione Biometria'],
            ['the height is unknown', { waist: '85', neck: '38' }, { gender: 'M' }, 'Imposta la tua altezza'],
            ['a man leaves out the neck', { waist: '85' }, { height: '180', gender: 'M' }, 'inserisci vita e collo.'],
            ['a woman leaves out the hips', { waist: '70', neck: '32' }, { height: '165', gender: 'F' }, 'inserisci vita, collo e fianchi.'],
            ['the waist is not larger than the neck', { waist: '38', neck: '38' }, { height: '180', gender: 'M' }, 'Verifica che la vita sia maggiore del collo.'],
            ['the female measures give no result', { waist: '10', neck: '90', hip: '20' }, { height: '165', gender: 'F' }, 'Verifica vita, collo e fianchi.'],
            ['the weight is impossible', { weight: '999999' }, { height: '180', gender: 'M' }, 'Valori ammessi: da 20 a 500 kg.'],
            ['the waist is impossible', { waist: '999999', neck: '38' }, { height: '180', gender: 'M' }, 'Valori ammessi: da 5 a 300 cm.'],
            ['the stored height is impossible', { waist: '85', neck: '38' }, { height: '-5', gender: 'M' }, 'Imposta la tua altezza'],
            ['the weight is missing', { weight: '0' }, { height: '180', gender: 'M' }, 'Inserisci un valore valido per il peso.'],
        ])('explains why body fat is not calculated when %s, and saves nothing', async (_case, values, profile, message) => {
            dialogs.showAlert.mockClear();
            const result = fill(values, profile);
            await act(async () => { expect(await result.current.calculateAndSave(undefined, true)).toBe(false); });
            expect(dialogs.showAlert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(message));
            expect((await readLocal(owner))?.data.nutrition?.[DATE]).toBeUndefined();
        });

        it('uses the hips for a woman and records them with the result', async () => {
            const result = fill({ weight: '60', waist: '70', neck: '32', hip: '95' }, { height: '165', gender: 'F' });
            await act(async () => { expect(await result.current.calculateAndSave(undefined, true)).toBe(true); });
            const day = (await readLocal(owner))?.data.nutrition?.[DATE];
            // 495 / (1.29579 - 0.35004 log10(70 + 95 - 32) + 0.22100 log10(165)) - 450
            expect(day?.bf).toBe(24.9);
            expect(day?.bfProvenance).toEqual({
                method: 'us_navy', inputs: { heightCm: 165, waistCm: 70, neckCm: 32, hipCm: 95, gender: 'F' },
            });
        });

        it('deletes a measurement only after confirmation', async () => {
            const result = fill({ waist: '85' });
            await act(async () => { expect(await result.current.calculateAndSave()).toBe(true); });
            dialogs.showConfirm.mockResolvedValueOnce(false);
            await act(() => result.current.handleDeleteMeasurement(DATE));
            expect((await readLocal(owner))?.data.nutrition?.[DATE]).toMatchObject({ weight: 75, waist: 85 });
            dialogs.showConfirm.mockResolvedValueOnce(true);
            await act(() => result.current.handleDeleteMeasurement(DATE));
            const day = (await readLocal(owner))?.data.nutrition?.[DATE];
            expect(day?.weight ?? null).toBeNull();
            expect(day?.waist ?? null).toBeNull();
            expect(result.current.hasExistingData).toBe(false);
        });
    });
});
