import { dispatchDurableOperation } from '../lib/sync/dispatchDurableOperation';
import { useState, useMemo, useRef } from 'react';
import { useDatedDraft } from './useDatedDraft';
import { useLocalToday } from './useLocalToday';
import { captureSession, isCurrentSession } from '../lib/sync/session';
import { useAppStore } from '../store/useAppStore';
import { useDialogStore } from '../store/useDialogStore';
import { formatItalianDate } from '../lib/utils/date';
import { manualBodyFatText, prepareBodyFat } from '../lib/nutrition/bodyFatInput';
import { hasMeasurementData } from '../lib/nutrition/measurementPresence';
import { MEASUREMENT_CLEAR_PATCH, selectMeasurementHistory } from '../lib/nutrition/measurementHistory';
import { bodyMeasurementMessage, prepareBodyMeasurements } from '../lib/nutrition/measurementInput';
import type { BodyFatProvenance, NutritionDay, UserProfile } from '../types';

const EMPTY_NUTRITION: Record<string, NutritionDay> = {};
const EMPTY_PROFILE: UserProfile = {};
const EMPTY_MEASUREMENTS_HISTORY: NutritionDay[] = [];

export function useNutritionMeasurements(selectedDate?: string, includeHistory = true) {
    const profile = useAppStore(state => state.userData?.profile || EMPTY_PROFILE);
    const nutrition = useAppStore(state => state.userData?.nutrition || EMPTY_NUTRITION);
    const dispatchDomainOperation = useAppStore(state => state.dispatchDomainOperation);
    const showAlert = useDialogStore(state => state.showAlert);

    const [editingDate, setEditingDate] = useState<string | null>(null);
    const [defaultMeasureTime] = useState(() => new Date().toTimeString().substring(0, 5));
    const saving = useRef(false);
    const todayDateStr = useLocalToday();
    const targetDateStr = selectedDate || editingDate || todayDateStr;
    const targetDayData = nutrition[targetDateStr];
    const field = (name: keyof NutritionDay) => targetDayData?.[name]?.toString() ?? '';
    const draft = useDatedDraft('measurement', targetDateStr, {
        weight: field('weight'), bf: manualBodyFatText(targetDayData), waist: field('waist'), neck: field('neck'), hip: field('hip'),
        chest: field('chest'), shoulders: field('shoulders'), biceps: field('biceps'),
        thighs: field('thighs'), calves: field('calves'), measureTime: field('measurementTime') || defaultMeasureTime
    });
    const { weight, bf, waist, neck, hip, chest, shoulders, biceps, thighs, calves, measureTime } = draft.values;
    const hasExistingData = hasMeasurementData(targetDayData);

    const measurementsHistory = useMemo(() => {
        return includeHistory ? selectMeasurementHistory(nutrition) : EMPTY_MEASUREMENTS_HISTORY;
    }, [nutrition, includeHistory]);

    const handleEditClick = (day: Pick<NutritionDay, 'date'>) => {
        setEditingDate(day.date);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };
    const handleCancelEdit = (): boolean => {
        try {
            if (!draft.clear()) return false;
            setEditingDate(null);
            return true;
        } catch {
            // The shared draft hook reports the storage failure. The editor
            // must stay open until its persisted recovery copy is dealt with.
            return false;
        }
    };
    const handleDeleteMeasurement = async (dateStr: string) => {
        const session = captureSession();
        const submittedDraft = dateStr === targetDateStr ? { ...draft.values } : undefined;
        const confirmed = await useDialogStore.getState().showConfirm(`Sei sicuro di voler eliminare la misurazione del ${formatItalianDate(dateStr)}?`);
        if (!confirmed || !isCurrentSession(session)) return;
        try {
            await dispatchDurableOperation(dispatchDomainOperation, {
                type: 'nutrition-day.patch',
                date: dateStr,
                patch: MEASUREMENT_CLEAR_PATCH,
            });
        } catch {
            if (isCurrentSession(session)) await showAlert('Misurazione non eliminata. Riprova.');
            return;
        }
        if (submittedDraft && isCurrentSession(session)) {
            try { draft.clear(submittedDraft); }
            catch { /* The shared draft hook exposes storage cleanup failure without misreporting the deletion. */ }
        }
    };

    const calculateAndSave = async (e?: { preventDefault(): void }, calculateBf = false) => {
        if (e) e.preventDefault();
        if (saving.current) return false;
        saving.current = true;
        const session = captureSession();
        const submitted = { ...draft.values };
        try {
            const prepared = prepareBodyMeasurements(submitted);
            if (!prepared.ok) {
                await showAlert(bodyMeasurementMessage(prepared.reason));
                return false;
            }
            const measurements = prepared.values;
            const bodyFat = prepareBodyFat({ calculateBf, manualBf: submitted.bf, measures: measurements, profile });
            if (!bodyFat.ok) {
                await showAlert(bodyFat.message);
                return false;
            }
            const targetDate = targetDateStr;
            try {
                if (!isCurrentSession(session)) throw new Error('Sessione cambiata');
                draft.verifyCurrentDraft();
                await dispatchDurableOperation(dispatchDomainOperation, {
                    type: 'nutrition-day.patch',
                    date: targetDate,
                    patch: {
                        weight: measurements.weight,
                        waist: measurements.waist,
                        neck: measurements.neck,
                        hip: profile.gender === 'F' ? measurements.hip : undefined,
                        chest: measurements.chest,
                        shoulders: measurements.shoulders,
                        biceps: measurements.biceps,
                        thighs: measurements.thighs,
                        calves: measurements.calves,
                        bf: bodyFat.bf,
                        bfProvenance: bodyFat.bfProvenance,
                        measurementTime: measureTime,
                    },
                });
                if (!isCurrentSession(session)) return false;
                const cleared = draft.clear(submitted);
                if (cleared && isCurrentSession(session)) setEditingDate(null);
                return cleared;
            } catch {
                if (isCurrentSession(session)) await showAlert('Misurazione non salvata. Riprova prima di chiudere.');
                return false;
            }
        } finally { saving.current = false; }
    };

    return {
        profile,
        targetDateStr,
        editingDate,
        hasChanges: draft.changed,
        hasExistingData,
        bfProvenance: targetDayData?.bfProvenance as BodyFatProvenance | undefined,
        measureTime, setMeasureTime: (value: string) => draft.setField('measureTime', value),
        weight, setWeight: (value: string) => draft.setField('weight', value),
        bf, setBf: (value: string) => draft.setField('bf', value),
        waist, setWaist: (value: string) => draft.setField('waist', value),
        neck, setNeck: (value: string) => draft.setField('neck', value),
        hip, setHip: (value: string) => draft.setField('hip', value),
        chest, setChest: (value: string) => draft.setField('chest', value),
        shoulders, setShoulders: (value: string) => draft.setField('shoulders', value),
        biceps, setBiceps: (value: string) => draft.setField('biceps', value),
        thighs, setThighs: (value: string) => draft.setField('thighs', value),
        calves, setCalves: (value: string) => draft.setField('calves', value),
        measurementsHistory,
        handleEditClick,
        handleCancelEdit,
        calculateAndSave,
        handleDeleteMeasurement
    };
}
