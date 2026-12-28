import { deviceKey, protectedDeviceKey, readDeviceValueStrict } from '../../../src/lib/sync/deviceStorage';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { BrowserStorageError } from '../../../src/lib/sync/browserStorage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { emptyUserData } from '../../setup';
import { useAppStore } from '../../../src/store/useAppStore';
import { useWorkoutSession } from '../../../src/hooks/useWorkoutSession';
import { useNutritionPlanning } from '../../../src/hooks/useNutritionPlanning';
import { useDialogStore } from '../../../src/store/useDialogStore';
import { GlobalDialog } from '../../../src/components/UI/GlobalDialog';
import { clearSyncTimers } from '../../../src/store/slices/createSyncSlice';
import { draftRegistry } from '../../../src/lib/utils/draftRegistry';
import { captureSession } from '../../../src/lib/sync/session';
import { evaluateGuestJournal } from '../../../src/lib/sync/guestJournalStatus';
import { persistWorkoutSnapshot } from '../../../src/lib/sync/workoutDeviceSnapshot';

// Exercise the actual dialog store; the account API remains mocked at the network boundary.
vi.unmock('../../../src/store/useDialogStore');
const workout = { id: 'w-audit', date: '2026-09-10', routineName: 'Test', exercises: [], globalStartTime: 1000 };

beforeEach(async () => {
    localStorage.clear();
    const owner = captureSession().owner;
    await prepareUnlockedTestArchive(owner);
    vi.useFakeTimers();
    useAppStore.setState({
        userData: { ...emptyUserData, history: [], activeWorkout: workout },
        dataOwner: captureSession().owner,
        localWorkout: workout,
        syncing: false,
        syncHealth: 'synced',
        syncPresentation: 'normal',
        localPersistenceBlocked: false,
        compatibilityStatus: 'ok',
        compatibilityError: null,
        saveError: null,
    });
    vi.mocked(evaluateGuestJournal).mockResolvedValue({ ok: true, status: 'synced' });
});
afterEach(() => {
    cleanup();
    clearSyncTimers();
    useDialogStore.getState().onCancel();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('audit interaction regressions', () => {
    it('traps focus, cancels with Escape and restores the launching control', async () => {
        const { container } = render(<><button>Apri</button><GlobalDialog /></>);
        const opener = screen.getByText('Apri');
        opener.focus();
        let confirmation!: Promise<boolean>;
        act(() => { confirmation = useDialogStore.getState().showConfirm('Procedere?'); });
        const cancel = screen.getByText('Annulla');
        const confirm = screen.getByRole('button', { name: 'Conferma' });
        expect(document.activeElement).toBe(cancel);
        expect(container.inert).toBe(true);
        fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
        expect(document.activeElement).toBe(confirm);
        fireEvent.keyDown(confirm, { key: 'Tab' });
        expect(document.activeElement).toBe(cancel);
        fireEvent.keyDown(cancel, { key: 'Escape' });
        expect(await confirmation).toBe(false);
        expect(document.activeElement).toBe(opener);
        expect(container.inert).not.toBe(true);
    });

    it('names the two answers when asked to, for that question alone', async () => {
        render(<GlobalDialog />);
        const names = () => screen.getAllByRole('button').map(button => button.textContent);
        const { showConfirm } = useDialogStore.getState();
        let first!: Promise<boolean>, second!: Promise<boolean>;
        act(() => {
            first = showConfirm('Uscire?', 'Uscire', { confirm: 'Esci', cancel: 'Continua a scrivere' });
            second = showConfirm('Procedere?');
        });
        expect(names()).toEqual(['Continua a scrivere', 'Esci']);
        fireEvent.click(screen.getByRole('button', { name: 'Esci' }));
        expect(await first).toBe(true);
        expect(names()).toEqual(['Annulla', 'Conferma']);
        fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
        expect(await second).toBe(false);
    });

    it('announces a message and closes it with its only button', async () => {
        render(<GlobalDialog />);
        expect(screen.queryByRole('alertdialog')).toBeNull();
        let closed!: Promise<void>;
        act(() => { closed = useDialogStore.getState().showAlert('Non consentito.', 'Attenzione'); });
        const dialog = screen.getByRole('alertdialog', { name: 'Attenzione', description: 'Non consentito.' });
        expect(dialog.getAttribute('aria-modal')).toBe('true');
        expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['OK']);
        fireEvent.click(screen.getByRole('button', { name: 'OK' }));
        await closed;
        expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('answers yes only after the confirmation', async () => {
        render(<GlobalDialog />);
        let answer!: Promise<boolean>;
        act(() => { answer = useDialogStore.getState().showConfirm('Procedere?'); });
        fireEvent.click(screen.getByRole('button', { name: 'Conferma' }));
        expect(await answer).toBe(true);
    });

    it('asks a question once however many times its button is pressed', async () => {
        const ask = () => useDialogStore.getState().showConfirm('Procedere?');
        const answers = Array.from({ length: 20 }, ask);
        act(() => { useDialogStore.getState().onConfirm(); });
        expect((await Promise.all(answers)).filter(Boolean)).toHaveLength(1);
        expect(useDialogStore.getState().isOpen).toBe(false);

        const later = ask();
        expect(useDialogStore.getState().isOpen).toBe(true);
        act(() => { useDialogStore.getState().cancelAll(); });
        await expect(later).resolves.toBe(false);
    });

    it('removes a completed local workout immediately, before a timer or background event', async () => {
        const owner = captureSession().owner;
        persistWorkoutSnapshot(workout, owner);
        expect(localStorage.getItem(protectedDeviceKey('workout', owner))).toMatch(/^tlb-sealed:v1:/);
        expect(localStorage.getItem(deviceKey('workout', owner))).toBeNull();

        act(() => useAppStore.getState().setLocalWorkout(null));
        expect(readDeviceValueStrict('workout', owner)).toBeNull();
        expect(localStorage.getItem(protectedDeviceKey('workout', owner))).toBeNull();
        await act(async () => { vi.advanceTimersByTime(1000); });
        expect(readDeviceValueStrict('workout', owner)).toBeNull();
        expect(localStorage.getItem(deviceKey('workout', owner))).toBeNull();
    });

    it('does not confirm completion when synchronous storage removal fails', () => {
        const owner = captureSession().owner;
        persistWorkoutSnapshot(workout, owner);
        const sealedKey = protectedDeviceKey('workout', owner);
        const originalCiphertext = localStorage.getItem(sealedKey);
        expect(originalCiphertext).toMatch(/^tlb-sealed:v1:/);
        vi.spyOn(localStorage, 'removeItem').mockImplementationOnce(() => { throw new Error('Storage unavailable'); });

        expect(() => useAppStore.getState().setLocalWorkout(null)).toThrow(BrowserStorageError);
        expect(useAppStore.getState().localWorkout?.id).toBe(workout.id);
        expect(useAppStore.getState().localPersistenceBlocked).toBe(true);
        expect(localStorage.getItem(sealedKey)).toBe(originalCiphertext);
        expect(localStorage.getItem(deviceKey('workout', owner))).toBeNull();
        expect(JSON.parse(readDeviceValueStrict('workout', owner)!)).toEqual(workout);
    });

    it('ends a workout once even after double submission and a failed first save', async () => {
        vi.spyOn(useDialogStore.getState(), 'showConfirm').mockResolvedValue(true);
        vi.spyOn(useDialogStore.getState(), 'showAlert').mockResolvedValue();
        vi.mocked(evaluateGuestJournal).mockResolvedValueOnce({ ok: false, status: 'failed', error: new Error('Copia locale non disponibile') });
        const { result } = renderHook(() => useWorkoutSession());
        let first!: Promise<unknown>;
        let duplicate!: Promise<unknown>;
        await act(async () => {
            first = result.current.endWorkout();
            duplicate = result.current.endWorkout();
            await vi.advanceTimersByTimeAsync(1100);
        });
        expect(await first).toBeNull();
        expect(await duplicate).toBeNull();
        expect(useAppStore.getState().localWorkout?.id).toBe(workout.id);
        let retry!: Promise<unknown>;
        await act(async () => {
            retry = result.current.endWorkout();
            await vi.advanceTimersByTimeAsync(1100);
        });
        const completed = await retry;
        expect(completed).toMatchObject({ id: workout.id });
        expect(useAppStore.getState().userData?.history?.filter(item => item.id === workout.id)).toHaveLength(1);
        expect(completed).toEqual(useAppStore.getState().userData?.history?.find(item => item.id === workout.id));
        expect(useAppStore.getState().localWorkout).toBeNull();
    });

    it('blocks workout completion when a device-critical draft cannot flush', async () => {
        vi.spyOn(useDialogStore.getState(), 'showAlert').mockResolvedValue();
        const fail = () => { throw new Error('draft storage failed'); };
        draftRegistry.register(fail);
        try {
            const { result } = renderHook(() => useWorkoutSession());
            let completion!: Promise<unknown>;
            await act(async () => {
                completion = result.current.endWorkout(false, 2_000);
            });

            expect(await completion).toBeNull();
            expect(useAppStore.getState().localWorkout?.id).toBe(workout.id);
            expect(useAppStore.getState().localPersistenceBlocked).toBe(true);
            expect(useAppStore.getState().syncHealth).toBe('failed');
        } finally {
            draftRegistry.unregister(fail);
        }
    });

    it('persists zero ON days through the planning form save', async () => {
        vi.spyOn(useDialogStore.getState(), 'showAlert').mockResolvedValue();
        const { result } = renderHook(() => useNutritionPlanning());
        act(() => result.current.handleUpdate('onDaysCount', 0));
        let save!: Promise<void>;
        await act(async () => {
            save = result.current.handleSave();
            await vi.advanceTimersByTimeAsync(1100);
        });
        await save;
        expect(useAppStore.getState().userData?.nutritionPlanning?.onDaysCount).toBe(0);
    });

    it('rejects invalid macro splits instead of persisting negative or non-finite planning values', async () => {
        const showAlert = vi.spyOn(useDialogStore.getState(), 'showAlert').mockResolvedValue();
        const dispatch = vi.spyOn(useAppStore.getState(), 'dispatchDomainOperation');
        const { result } = renderHook(() => useNutritionPlanning());

        act(() => result.current.handleUpdateOnBoost('carbsPercent', '-175'));

        expect(Number.isFinite(result.current.currentOnMacros.carbsPerKg)).toBe(true);
        expect(Number.isFinite(result.current.currentOffMacros.carbsPerKg)).toBe(true);

        await act(async () => {
            await result.current.handleSave();
        });

        expect(dispatch).not.toHaveBeenCalled();
        expect(showAlert).toHaveBeenCalledWith(expect.stringMatching(/variazioni ON/i));
    });
});
