import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useWorkoutSession } from '../../../src/hooks/useWorkoutSession';
import TrainingView from '../../../src/components/Training/TrainingView';
import { activateGuestSession, GUEST_SESSION_KEY, invalidateSession } from '../../../src/lib/sync/session';
import { useAppStore } from '../../../src/store/useAppStore';
import { useDialogStore } from '../../../src/store/useDialogStore';
import { emptyUserData } from '../../setup';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { draftRegistry } from '../../../src/lib/utils/draftRegistry';

beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('logbook_is_guest', 'true');
    localStorage.setItem(GUEST_SESSION_KEY, 'guest-workout-current-generation');
    activateGuestSession('guest-workout-current-generation');
    useAppStore.getState().resetStore();
});

describe('Allenamento guest indipendente da Account', () => {
    it('importa la vista e gli hook senza inizializzare l’SDK di identità legacy', () => {
        expect(typeof TrainingView).toBe('function');
        const { result } = renderHook(() => useWorkoutSession());
        expect(typeof result.current.endWorkout).toBe('function');
        expect(typeof result.current.deleteWorkout).toBe('function');
    });

    it('non committa la chiusura del workout se la generazione guest cambia durante la conferma', async () => {
        let confirm!: (accepted: boolean) => void;
        const showConfirm = vi.mocked(useDialogStore.getState().showConfirm);
        showConfirm.mockImplementationOnce(() => new Promise(resolve => { confirm = resolve; }));
        const dispatch = vi.fn();
        const originalDispatch = useAppStore.getState().dispatchDomainOperation;
        useAppStore.setState({
            localWorkout: { id: 'guest-workout-obsoleto', routineName: 'Seduta', exercises: [] },
            dataOwner: 'guest',
            dispatchDomainOperation: dispatch,
        });
        try {
            const { result } = renderHook(() => useWorkoutSession());
            let pending!: ReturnType<typeof result.current.endWorkout>;
            act(() => { pending = result.current.endWorkout(); });
            act(() => { invalidateSession(); });
            await act(async () => { confirm(true); expect(await pending).toBeNull(); });
            expect(dispatch).not.toHaveBeenCalled();
            expect(useAppStore.getState().localWorkout?.id).toBe('guest-workout-obsoleto');
        } finally {
            act(() => { useAppStore.setState({ dispatchDomainOperation: originalDispatch }); });
        }
    });

    describe('chiusura con richieste sovrapposte', () => {
        const originalDispatch = useAppStore.getState().dispatchDomainOperation;
        const running = (id: string) => ({ id, routineName: 'Seduta', exercises: [] });
        const dispatch = vi.fn();
        let answer!: (accepted: boolean) => void;
        beforeEach(async () => {
            await prepareUnlockedTestArchive('guest');
            dispatch.mockReset().mockResolvedValue({ ok: false, status: 'failed' });
            vi.mocked(useDialogStore.getState().showConfirm).mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
            useAppStore.setState({ localWorkout: running('in-corso'), userData: { ...emptyUserData }, dataOwner: 'guest', dispatchDomainOperation: dispatch });
        });
        afterEach(() => { act(() => { useAppStore.setState({ dispatchDomainOperation: originalDispatch }); }); });

        it('ignora un secondo "Termina" mentre il primo aspetta la conferma', async () => {
            const { result } = renderHook(() => useWorkoutSession());
            const first = result.current.endWorkout();
            expect(await result.current.endWorkout(false)).toBeNull();
            expect(dispatch).not.toHaveBeenCalled();
            await act(async () => { answer(false); expect(await first).toBeNull(); });
        });

        it('non elimina la seduta che ne ha sostituita un’altra durante la conferma', async () => {
            const { result } = renderHook(() => useWorkoutSession());
            const pending = result.current.deleteWorkout();
            act(() => { useAppStore.setState({ localWorkout: running('nuova') }); });
            await act(async () => { answer(true); expect(await pending).toBe(false); });
            expect(dispatch).not.toHaveBeenCalled();
            expect(useAppStore.getState().localWorkout?.id).toBe('nuova');
        });

        it('avvisa e non termina quando le ultime modifiche non si possono conservare', async () => {
            const showAlert = vi.mocked(useDialogStore.getState().showAlert);
            showAlert.mockClear();
            const unsaved = () => { throw new Error('memoria piena'); };
            draftRegistry.register(unsaved);
            try {
                const { result } = renderHook(() => useWorkoutSession());
                await act(async () => { expect(await result.current.endWorkout(false)).toBeNull(); });
                expect(showAlert).toHaveBeenCalledWith(expect.stringContaining('non sono salvate sul dispositivo'));
                expect(dispatch).not.toHaveBeenCalled();
                expect(useAppStore.getState()).toMatchObject({ localPersistenceBlocked: true, localWorkout: { id: 'in-corso' } });
            } finally { draftRegistry.unregister(unsaved); }
        });
    });
});
