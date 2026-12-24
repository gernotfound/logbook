import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useActivityTracking } from '../../../src/hooks/useActivityTracking';
import { localDateTimeToTimestamp } from '../../../src/lib/activity';
import { UserDataSchema } from '../../../src/lib/schema';
import { applyDomainOperations, type DomainOperationBatch } from '../../../src/lib/sync/domainOperations';
import { invalidateSession, storageOwner } from '../../../src/lib/sync/session';
import { useAppStore } from '../../../src/store/useAppStore';
import { useDialogStore } from '../../../src/store/useDialogStore';
import type { UserData } from '../../../src/types';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';

const DATE = '2026-09-24';
const originalDispatch = useAppStore.getState().dispatchDomainOperation;
const dispatch = vi.fn(async (operation: DomainOperationBatch) => {
    useAppStore.setState(state => ({ userData: applyDomainOperations(state.userData!, operation) }));
    return { ok: true as const, status: 'synced' as const };
});
const dialogs = vi.mocked(useDialogStore.getState());
const day = () => useAppStore.getState().userData?.nutrition?.[DATE];

beforeEach(async () => {
    vi.useFakeTimers({ now: new Date(2026, 8, 24, 12), toFake: ['Date'] });
    localStorage.clear();
    useAppStore.getState().resetStore();
    await prepareUnlockedTestArchive(storageOwner());
    dispatch.mockClear();
    dialogs.showAlert.mockReset().mockResolvedValue();
    dialogs.showConfirm.mockReset().mockResolvedValue(true);
    useAppStore.setState({
        dataOwner: storageOwner(), dispatchDomainOperation: dispatch,
        userData: UserDataSchema.parse({ nutrition: { [DATE]: { date: DATE, kcal: 2000 } } }) as UserData,
    });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useAppStore.setState({ dispatchDomainOperation: originalDispatch });
});

const mount = () => renderHook(() => useActivityTracking()).result;
type Activity = ReturnType<typeof mount>;
const fill = (activity: Activity, form: Partial<Activity['current']['cardioForm']>) => {
    for (const [field, value] of Object.entries(form)) act(() => activity.current.setCardioField(field, value!));
};
const run = async (action: () => Promise<boolean>) => {
    let result = false;
    await act(async () => { result = await action(); });
    return result;
};

it('steps are saved, corrected and removed without touching the rest of the day', async () => {
    const activity = mount();
    for (const invalid of ['', ' ', '-1', '10.5', 'molti']) {
        act(() => activity.current.setSteps(invalid));
        expect(await run(activity.current.saveSteps)).toBe(false);
    }
    expect(dialogs.showAlert).toHaveBeenCalledTimes(5);
    expect(dispatch).not.toHaveBeenCalled();

    act(() => activity.current.setSteps('0'));
    expect(await run(activity.current.saveSteps)).toBe(true);
    expect(activity.current.savedSteps).toBe(0);
    act(() => activity.current.setSteps('9000'));
    expect(await run(activity.current.saveSteps)).toBe(true);
    expect(day()).toMatchObject({ steps: 9000, stepsSource: 'manual', kcal: 2000 });

    dialogs.showConfirm.mockResolvedValueOnce(false);
    expect(await run(activity.current.clearSteps)).toBe(false);
    expect(day()?.steps).toBe(9000);
    act(() => activity.current.setSteps('12'));
    expect(await run(activity.current.clearSteps)).toBe(true);
    expect(day()).not.toHaveProperty('steps');
    expect(day()?.kcal).toBe(2000);
    expect(activity.current.steps).toBe('');
});

it('a cardio session is created, corrected and deleted', async () => {
    const activity = mount();
    act(() => activity.current.startNewCardio());
    expect(activity.current.isCreatingCardio).toBe(true);
    expect(await run(activity.current.saveCardio)).toBe(false);
    expect(dialogs.showAlert).toHaveBeenCalledWith('Seleziona modalità e intensità del cardio.');

    fill(activity, { modality: 'bike', durationMinutes: '30', intensity: 'moderate', distanceKm: '10,5', averageHeartRate: '130', notes: ' in piano ', startTime: '18:00' });
    expect(await run(activity.current.saveCardio)).toBe(true);
    expect(activity.current.editingCardioId).toBeNull();
    const [created] = activity.current.cardioSessions;
    expect(created).toEqual({
        id: expect.any(String), modality: 'bike', durationMinutes: 30, intensity: 'moderate', distanceKm: 10.5,
        averageHeartRate: 130, notes: 'in piano', startedAt: localDateTimeToTimestamp(DATE, '18:00'), source: 'manual',
    });

    act(() => activity.current.startNewCardio());
    expect(activity.current.cardioForm.modality).toBe('');
    fill(activity, { modality: 'walk', durationMinutes: '15', intensity: 'low', startTime: '07:00' });
    await run(activity.current.saveCardio);
    act(() => activity.current.startNewCardio());
    fill(activity, { modality: 'walk', durationMinutes: '5', intensity: 'low' });
    await run(activity.current.saveCardio);
    expect(activity.current.cardioSessions.map(session => session.durationMinutes)).toEqual([15, 30, 5]);

    act(() => activity.current.editCardio(created.id));
    expect(activity.current.cardioForm).toMatchObject({ modality: 'bike', durationMinutes: '30', startTime: '18:00' });
    fill(activity, { durationMinutes: '45', distanceKm: '' });
    expect(await run(activity.current.saveCardio)).toBe(true);
    const edited = activity.current.cardioSessions.find(session => session.id === created.id);
    expect(edited).toMatchObject({ durationMinutes: 45, notes: 'in piano' });
    expect(edited).not.toHaveProperty('distanceKm');

    dialogs.showConfirm.mockResolvedValueOnce(false);
    expect(await run(() => activity.current.deleteCardio(created.id))).toBe(false);
    act(() => activity.current.editCardio(created.id));
    expect(await run(() => activity.current.deleteCardio(created.id))).toBe(true);
    expect(activity.current.editingCardioId).toBeNull();
    expect(activity.current.cardioSessions.map(session => session.durationMinutes)).toEqual([15, 5]);
});

it('a session deleted meanwhile is not created again by its open form', async () => {
    const activity = mount();
    act(() => activity.current.startNewCardio());
    fill(activity, { modality: 'run', durationMinutes: '20', intensity: 'high' });
    expect(await run(activity.current.saveCardio)).toBe(true);
    const { id } = activity.current.cardioSessions[0];
    act(() => activity.current.editCardio(id));
    fill(activity, { durationMinutes: '25' });
    act(() => { void dispatch({ type: 'cardio-session.delete', date: DATE, sessionId: id }); });
    dispatch.mockClear();
    expect(await run(activity.current.saveCardio)).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    expect(dialogs.showAlert).toHaveBeenLastCalledWith(expect.stringContaining('non è più disponibile'));
});

const actions = {
    saveSteps: ['Errore durante il salvataggio dei passi.', (activity: Activity) => activity.current.saveSteps()],
    clearSteps: ['Errore durante la rimozione dei passi.', (activity: Activity) => activity.current.clearSteps()],
    saveCardio: ['Errore durante il salvataggio della sessione cardio.', (activity: Activity) => activity.current.saveCardio()],
    deleteCardio: ['Errore durante l’eliminazione della sessione cardio.', (activity: Activity) => activity.current.deleteCardio('x')],
} as const;

it.each(Object.entries(actions))('%s keeps what was typed and warns when the device refuses it', async (_name, [message, action]) => {
    const activity = mount();
    act(() => activity.current.startNewCardio());
    fill(activity, { modality: 'run', durationMinutes: '20', intensity: 'high' });
    act(() => activity.current.setSteps('500'));
    dispatch.mockResolvedValueOnce({ ok: false, status: 'failed', error: new Error('Memoria piena') } as never);
    expect(await run(() => action(activity))).toBe(false);
    expect(dialogs.showAlert).toHaveBeenCalledExactlyOnceWith(message);
    expect(activity.current.steps).toBe('500');
    expect(activity.current.cardioForm).toMatchObject({ modality: 'run', durationMinutes: '20' });
});

it.each(Object.entries(actions))('%s says nothing to whoever uses the app after a change of session', async (_name, [, action]) => {
    const activity = mount();
    act(() => activity.current.startNewCardio());
    fill(activity, { modality: 'run', durationMinutes: '20', intensity: 'high' });
    act(() => activity.current.setSteps('500'));
    dispatch.mockImplementationOnce(async () => { invalidateSession(); throw new Error('Sessione cambiata'); });
    expect(await run(() => action(activity))).toBe(false);
    expect(dialogs.showAlert).not.toHaveBeenCalled();
});

it('a confirmation answered after a change of session removes nothing', async () => {
    const activity = mount();
    dialogs.showConfirm.mockImplementation(async () => { invalidateSession(); return true; });
    expect(await run(activity.current.clearSteps)).toBe(false);
    expect(await run(() => activity.current.deleteCardio('x'))).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
});
