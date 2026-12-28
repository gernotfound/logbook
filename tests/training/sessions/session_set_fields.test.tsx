import { act, fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SessionCardioFields from '../../../src/components/Training/session/SessionCardioFields';
import { SessionSetAdvancedSegments } from '../../../src/components/Training/session/SessionSetAdvancedSegments';
import { SessionSetPrimaryFields } from '../../../src/components/Training/session/SessionSetPrimaryFields';
import { useDialogStore } from '../../../src/store/useDialogStore';
import type { SessionExerciseSet } from '../../../src/types';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { emptyUserData, renderWithReadyGuest } from '../../setup';

const fill = (field: HTMLElement, value: string) => act(async () => { fireEvent.change(field, { target: { value } }); fireEvent.blur(field); });
beforeEach(async () => { await prepareUnlockedTestArchive('guest'); });

describe('cardio fields of a live session', () => {
    const onUpdateSet = vi.fn();
    const show = (set: Partial<SessionExerciseSet>) => {
        onUpdateSet.mockReset();
        renderWithReadyGuest(<SessionCardioFields set={{ id: 's1', ...set } as SessionExerciseSet} exerciseInstanceId="e1"
            exIndex={2} onUpdateSet={onUpdateSet} />, { userData: emptyUserData });
    };

    it('stores each value under its own field', async () => {
        show({});
        await fill(screen.getByLabelText('Velocità media'), '10.5');
        await fill(screen.getByLabelText('Inclinazione (%)'), '2');
        await fill(screen.getByLabelText('Kcal stimate'), '350');
        expect(onUpdateSet.mock.calls).toEqual([[2, 's1', 'speed', '10.5'], [2, 's1', 'incline', '2'], [2, 's1', 'kcal', '350']]);
    });

    it('works out the average speed from distance and duration', async () => {
        show({ time: '30' });
        await fill(screen.getByLabelText('Distanza (km)'), '6');
        expect(onUpdateSet.mock.calls).toEqual([[2, 's1', 'distance', '6'], [2, 's1', 'speed', '12.00']]);
    });

    it('works out the average speed when the duration comes last', async () => {
        show({ distance: '5' });
        await fill(screen.getByLabelText('Durata (min)'), '60');
        expect(onUpdateSet.mock.calls).toEqual([[2, 's1', 'time', '60'], [2, 's1', 'speed', '5.00']]);
    });
});

describe('main fields of a live session', () => {
    const onUpdateSet = vi.fn();
    const show = (trackingType: 'weight_reps' | 'time') => {
        onUpdateSet.mockReset();
        renderWithReadyGuest(<SessionSetPrimaryFields set={{ id: 's1' } as SessionExerciseSet} exIndex={3} trackingType={trackingType}
            onUpdateSet={onUpdateSet} recoveryPrefix="" />, { userData: emptyUserData });
    };

    it('stores weight and repetitions', async () => {
        show('weight_reps');
        await fill(screen.getByPlaceholderText('Kg'), '82.5');
        await fill(screen.getByPlaceholderText('Reps'), '8');
        expect(onUpdateSet.mock.calls).toEqual([[3, 's1', 'kg', '82.5'], [3, 's1', 'reps', '8']]);
    });

    it('stores the added weight and the time of a timed exercise', async () => {
        show('time');
        await fill(screen.getByPlaceholderText('Kg (opz)'), '10');
        await fill(screen.getByPlaceholderText(/^Tempo/), '60s');
        expect(onUpdateSet.mock.calls).toEqual([[3, 's1', 'kg', '10'], [3, 's1', 'time', '60s']]);
        expect(screen.queryByPlaceholderText('Reps')).toBeNull();
    });
});

describe('advanced technique fields of a live session', () => {
    const updateSegment = vi.fn();
    const removeSegment = vi.fn();
    const updateTarget = vi.fn();
    const show = (set: Partial<SessionExerciseSet>) => {
        for (const mock of [updateSegment, removeSegment, updateTarget]) mock.mockReset();
        const full = { id: 's1', kg: '50', reps: '10', ...set } as SessionExerciseSet;
        renderWithReadyGuest(<SessionSetAdvancedSegments set={full} exIndex={1} recoveryPrefix="" advancedSegments={full.segments ?? []}
            onUpdateSpecialSet={updateSegment} onRemoveSpecialSet={removeSegment} onUpdateSetTarget={updateTarget} />, { userData: emptyUserData });
    };
    const input = (id: string) => document.getElementById(id) as HTMLInputElement;

    it('stores rest, weight, repetitions and target of the chosen segment only', async () => {
        show({ segments: [{ id: 'a', kg: '', reps: '', technique: 'rep_match' }, { id: 'b', kg: '', reps: '', technique: 'rep_match' }] });
        await fill(input('seg-rest-s1-b'), '15');
        await fill(input('seg-kg-s1-b'), '42.5');
        await fill(input('seg-reps-s1-b'), '6');
        await fill(input('seg-target-s1-b'), '20');
        expect(updateSegment.mock.calls).toEqual([
            [1, 's1', 'segments', 'b', 'restBeforeSeconds', 15], [1, 's1', 'segments', 'b', 'kg', '42.5'],
            [1, 's1', 'segments', 'b', 'reps', '6'], [1, 's1', 'segments', 'b', 'target', { type: 'reps', reps: 20 }],
        ]);
        vi.mocked(useDialogStore.getState().showConfirm).mockResolvedValueOnce(true);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Rimuovi Rep-match 2' })); });
        expect(removeSegment).toHaveBeenCalledExactlyOnceWith(1, 's1', 'segments', 'b');
    });

    it('removes an emptied rest or target instead of storing zero', async () => {
        show({ technique: 'rep_match', target: { type: 'reps', reps: 30 },
            segments: [{ id: 'a', kg: '', reps: '', technique: 'rep_match', restBeforeSeconds: 15, target: { type: 'reps', reps: 20 } }] });
        await fill(input('seg-rest-s1-a'), '');
        await fill(input('seg-target-s1-a'), '');
        await fill(input('target-s1'), '');
        expect(updateSegment.mock.calls).toEqual([
            [1, 's1', 'segments', 'a', 'restBeforeSeconds', undefined], [1, 's1', 'segments', 'a', 'target', undefined],
        ]);
        expect(updateTarget).toHaveBeenCalledExactlyOnceWith(1, 's1', undefined);
    });

    it('asks for seconds in an isometry, and for no rest in a dropset', async () => {
        show({ segments: [{ id: 'a', kg: '', reps: '', technique: 'isometry' }, { id: 'b', kg: '', reps: '', technique: 'dropset' }] });
        await fill(input('seg-time-s1-a'), '30');
        expect(updateSegment).toHaveBeenCalledExactlyOnceWith(1, 's1', 'segments', 'a', 'time', '30');
        expect([input('seg-reps-s1-a'), input('seg-rest-s1-a'), input('seg-rest-s1-b')]).toEqual([null, null, null]);
        expect(input('seg-reps-s1-b')).not.toBeNull();
    });
});
