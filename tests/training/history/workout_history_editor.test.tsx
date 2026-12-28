import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkoutSession } from '../../../src/hooks/useWorkoutSession';
import { HISTORY_EDITOR_CONTEXT } from '../../../src/hooks/workout/historyEditorContext';
import { readDeviceValueStrict, writeDeviceValue } from '../../../src/lib/sync/deviceStorage';
import { initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { captureSession } from '../../../src/lib/sync/session';
import { useAppStore } from '../../../src/store/useAppStore';
import { useDialogStore } from '../../../src/store/useDialogStore';
import type { UserData, WorkoutSession } from '../../../src/types';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { emptyUserData } from '../../setup';

const workout = (id: string, extra: Partial<WorkoutSession> = {}): WorkoutSession => ({
    id, date: '2026-08-20', routineName: id, pains: [],
    exercises: [{ id: 'item', exId: 'bench', sets: [{ id: 'set', kg: '50', reps: '8' }], sessionNote: '' }], ...extra,
});
const past = workout('past', { globalDurationStr: '00:45:00' });
const live = workout('live', { globalStartTime: 1_787_200_000_000 });
const { showAlert, showConfirm } = vi.mocked(useDialogStore.getState());
const local = () => useAppStore.getState().localWorkout;
let owner: string;

async function mount(suspended: WorkoutSession | null = live) {
    const userData = { ...emptyUserData, history: [past], activeWorkout: suspended } as UserData;
    await initializeLocal(owner, userData);
    useAppStore.setState({ dataOwner: owner, userData, localWorkout: suspended });
    const { result } = renderHook(() => useWorkoutSession());
    const run = async (action: 'saveHistoryEdit' | 'cancelHistoryEdit') => {
        let done: unknown;
        await act(async () => { done = await result.current[action](); });
        return done;
    };
    const open = async (item = past) => {
        let done: unknown;
        await act(async () => { done = await result.current.startEditHistoricalWorkout(item); });
        return done;
    };
    return { result, run, open };
}

beforeEach(async () => {
    localStorage.clear();
    vi.mocked(showAlert).mockReset().mockResolvedValue(undefined);
    vi.mocked(showConfirm).mockReset().mockResolvedValue(true);
    owner = captureSession().owner;
    await prepareUnlockedTestArchive(owner);
});

describe('editing a past workout', () => {
    it('saves it and gives back the live session exactly as it was left', async () => {
        const { result, run, open } = await mount();
        expect(await open()).toBe(true);
        expect(local()).toMatchObject({ id: 'past', isEditingHistory: true });
        act(() => { result.current.updateSet(0, 'set', 'kg', '60'); result.current.setManualDuration('75 min'); result.current.setMood('4'); });
        expect(await run('saveHistoryEdit')).toBe(true);
        const saved = (await readLocal(owner))!.data;
        expect(saved.history).toHaveLength(1);
        expect(saved.history![0]).toMatchObject({ id: 'past', globalDurationStr: '01:15:00', moodRating: 4, exercises: [{ sets: [{ kg: '60' }] }] });
        expect(saved.history![0].isEditingHistory).toBeFalsy();
        expect(local()).toEqual(live);
        expect(readDeviceValueStrict(HISTORY_EDITOR_CONTEXT, owner)).toBeNull();
        expect(showAlert).not.toHaveBeenCalled();
    });

    it('leaves the history as it was when cancelled, and keeps editing when the question is refused', async () => {
        const { result, run, open } = await mount(null);
        await open();
        expect(showConfirm).not.toHaveBeenCalled();
        act(() => result.current.updateSet(0, 'set', 'kg', '60'));
        showConfirm.mockResolvedValueOnce(false);
        expect(await run('cancelHistoryEdit')).toBe(false);
        expect(local()?.exercises[0].sets[0].kg).toBe('60');
        expect(await run('cancelHistoryEdit')).toBe(true);
        expect(local()).toBeNull();
        expect((await readLocal(owner))!.data.history![0].exercises[0].sets[0].kg).toBe('50');
        expect([await run('cancelHistoryEdit'), await run('saveHistoryEdit')]).toEqual([false, false]);
    });

    it('does not open over another edit, without consent, or for a workout no longer in the history', async () => {
        const { open } = await mount();
        showConfirm.mockResolvedValueOnce(false);
        expect(await open()).toBe(false);
        expect(await open(workout('gone'))).toBe(false);
        expect(local()).toEqual(live);
        expect(await open()).toBe(true);
        expect(await open()).toBe(false);
        expect(showAlert).toHaveBeenLastCalledWith('Stai già modificando un allenamento dello storico. Finisci prima quello.');
    });

    it('keeps the evidence of an earlier interrupted edit instead of replacing it', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { open } = await mount();
        const earlier = JSON.stringify({ version: 1, editorId: 'other', suspended: null });
        writeDeviceValue(HISTORY_EDITOR_CONTEXT, earlier, owner);
        expect(await open()).toBe(false);
        expect(showAlert).toHaveBeenLastCalledWith(expect.stringContaining('Non è stato possibile aprire l’allenamento'));
        expect(readDeviceValueStrict(HISTORY_EDITOR_CONTEXT, owner)).toBe(earlier);
        expect(local()).toEqual(live);
        errors.mockRestore();
    });

    it('keeps the edit open when the duration is wrong, the save fails or the live session cannot be proved', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { result, run, open } = await mount();
        await open();
        act(() => result.current.setManualDuration('10:99'));
        expect(await run('saveHistoryEdit')).toBe(false);
        expect(showAlert).toHaveBeenLastCalledWith(expect.stringContaining('Durata non valida'));
        act(() => result.current.setManualDuration('00:50:00'));
        const dispatch = useAppStore.getState().dispatchDomainOperation;
        act(() => useAppStore.setState({ dispatchDomainOperation: vi.fn().mockResolvedValue({ ok: false, status: 'failed' }) }));
        expect(await run('saveHistoryEdit')).toBe(false);
        expect(showAlert).toHaveBeenLastCalledWith('Modifiche non salvate. Riprova prima di chiudere.');
        act(() => useAppStore.setState({ dispatchDomainOperation: dispatch }));
        writeDeviceValue(HISTORY_EDITOR_CONTEXT, null, owner);
        expect(await run('saveHistoryEdit')).toBe(false);
        expect(showAlert).toHaveBeenLastCalledWith(expect.stringContaining('Sono ancora aperte'));
        expect(await run('cancelHistoryEdit')).toBe(false);
        expect(showAlert).toHaveBeenLastCalledWith(expect.stringContaining('Non è stato possibile tornare all’allenamento in corso'));
        expect(local()).toMatchObject({ id: 'past', isEditingHistory: true, manualDurationStr: '00:50:00' });
        errors.mockRestore();
    });
});

it('starts a workout only from a known routine and never over an open one', async () => {
    const { result } = await mount(null);
    const start = (id?: string) => act(async () => { await result.current.startWorkout(id); });
    await start();
    expect(showAlert).toHaveBeenLastCalledWith('Seleziona una scheda per iniziare!');
    await start('gone');
    expect(showAlert).toHaveBeenLastCalledWith('Scheda non trovata.');
    expect(local()).toBeNull();
    await act(async () => { await result.current.startFreeWorkout(); });
    const opened = local();
    expect(opened).not.toBeNull();
    showAlert.mockClear();
    await start('gone');
    await act(async () => { await result.current.startFreeWorkout(); });
    expect(vi.mocked(showAlert).mock.calls).toEqual([['Hai già un allenamento in corso!'], ['Hai già un allenamento in corso!']]);
    expect(local()).toBe(opened);
});
