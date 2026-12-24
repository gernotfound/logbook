import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useNutritionPlanning } from '../../src/hooks/useNutritionPlanning';
import { useNutritionPlanningEditor } from '../../src/hooks/useNutritionPlanningEditor';
import NutritionPlanning from '../../src/components/Nutrition/NutritionPlanning';
import { captureSession, invalidateSession } from '../../src/lib/sync/session';
import { UserDataSchema } from '../../src/lib/schema';
import { useAppStore } from '../../src/store/useAppStore';
import { useDialogStore } from '../../src/store/useDialogStore';
import type { UserData } from '../../src/types';

const plan = (weight: number) => ({
    weight,
    onDaysCount: 4,
    avgMacros: { carbsPerKg: 3.5, proPerKg: 2, fatPerKg: 1 },
    onBoost: { carbsPercent: 20, proPercent: 0, fatPercent: 0 },
    normocalorica: { kcal: 2500, carbs: 300, pro: 160, fat: 70 },
});
const data = (weight: number) => UserDataSchema.parse({ nutritionPlanning: plan(weight) }) as UserData;
let originalDispatch: ReturnType<typeof useAppStore.getState>['dispatchDomainOperation'];

beforeEach(() => {
    originalDispatch = useAppStore.getState().dispatchDomainOperation;
    useAppStore.setState({
        userData: data(75),
        dataOwner: captureSession().owner,
        localPersistenceBlocked: false,
        dispatchDomainOperation: vi.fn(async () => ({ ok: true as const, status: 'synced' as const })),
    });
});
afterEach(() => {
    cleanup();
    useAppStore.setState({ dispatchDomainOperation: originalDispatch });
});

describe('nutrition planning edits and session ownership', () => {
    it('associates the visible notes label with its textarea', () => {
        render(<NutritionPlanning />);
        const notes = screen.getByRole('textbox', { name: /Note/ });
        expect((notes as HTMLTextAreaElement).id).toBe('nutrition-planning-notes');
    });

    it('composes separate fields edited before React rerenders', () => {
        const { result } = renderHook(() => useNutritionPlanning());
        act(() => {
            result.current.handleUpdateAvgMacros('carbsPerKg', '4.5');
            result.current.handleUpdateOnBoost('fatPercent', '25');
            result.current.handleUpdate('weight', '81');
        });
        expect(result.current.planning.avgMacros?.carbsPerKg).toBe('4.5');
        expect(result.current.planning.onBoost?.fatPercent).toBe('25');
        expect(result.current.planning.weight).toBe('81');
    });

    it('rejects non-decimal or incomplete draft inputs and converts only validated values on save', async () => {
        const dispatch = vi.fn(async () => ({ ok: true as const, status: 'synced' as const }));
        useAppStore.setState({ dispatchDomainOperation: dispatch });
        const { result } = renderHook(() => useNutritionPlanning());
        act(() => {
            result.current.handleUpdateAvgMacros('carbsPerKg', '0x10');
            result.current.handleUpdateOnBoost('fatPercent', '1e');
        });
        expect(result.current.planning.avgMacros?.carbsPerKg).toBe('0x10');
        expect(result.current.planning.onBoost?.fatPercent).toBe('1e');
        await act(async () => { await result.current.handleSave(); });
        expect(dispatch).not.toHaveBeenCalled();
        expect(result.current.saveStatus).toBe('unsaved');

        act(() => {
            result.current.handleUpdateAvgMacros('carbsPerKg', '4.5');
            result.current.handleUpdateOnBoost('fatPercent', '25');
        });
        await act(async () => { await result.current.handleSave(); });
        expect(dispatch).toHaveBeenCalledOnce();
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: 'nutrition-planning.replace',
            value: expect.objectContaining({
                avgMacros: expect.objectContaining({ carbsPerKg: 4.5 }),
                onBoost: expect.objectContaining({ fatPercent: 25 }),
            }),
        }));
    });

    it('does not silently clamp an invalid days-ON draft before the durable commit', async () => {
        const dispatch = vi.fn(async () => ({ ok: true as const, status: 'synced' as const }));
        useAppStore.setState({ dispatchDomainOperation: dispatch });
        const { result } = renderHook(() => useNutritionPlanning());
        for (const invalid of ['9', '5.5', '0x5', '']) {
            act(() => result.current.handleUpdate('onDaysCount', invalid));
            expect(result.current.planning.onDaysCount).toBe(invalid);
            await act(async () => { await result.current.handleSave(); });
            expect(dispatch).not.toHaveBeenCalled();
        }

        act(() => result.current.handleUpdate('onDaysCount', '5'));
        await act(async () => { await result.current.handleSave(); });
        expect(dispatch).toHaveBeenCalledOnce();
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: 'nutrition-planning.replace',
            value: expect.objectContaining({ onDaysCount: 5 }),
        }));
    });

    it('fills a missing plan with the last measured weight and the default split', () => {
        useAppStore.setState({
            userData: UserDataSchema.parse({
                nutrition: { '2026-08-16': { date: '2026-08-16', weight: 78.5 } }, nutritionPlanning: {},
            }) as UserData,
        });
        const { result } = renderHook(() => useNutritionPlanning());
        expect(result.current.planning).toMatchObject({ weight: 78.5, onDaysCount: 4 });
        expect(result.current.saveStatus).not.toBe('unsaved');
    });

    it.each(['', '0x5'])('an unfinished number (%j) never becomes a broken amount on screen', value => {
        const { result } = renderHook(() => useNutritionPlanning());
        act(() => { result.current.handleUpdateAvgMacros('carbsPerKg', value); });
        expect(result.current.planning.avgMacros?.carbsPerKg).toBe(value);
        expect(result.current.currentOnMacros.carbsPerKg).toBe(0);
        expect(result.current.onMacrosCalc.carbsGrams).toBe(0);
    });

    it.each(['refused', 'thrown'])('keeps the draft and warns when the save is %s', async outcome => {
        const error = new Error('Scrittura rifiutata');
        const showAlert = vi.spyOn(useDialogStore.getState(), 'showAlert').mockResolvedValue();
        useAppStore.setState({
            dispatchDomainOperation: vi.fn(async () => {
                if (outcome === 'thrown') throw error;
                return { ok: false as const, status: 'failed' as const, error };
            }),
        });
        const { result } = renderHook(() => useNutritionPlanning());
        act(() => { result.current.handleUpdate('weight', '92'); });
        await act(async () => { await result.current.handleSave(); });
        expect(result.current.saveStatus).toBe('unsaved');
        expect(result.current.planning.weight).toBe('92');
        expect(useAppStore.getState().userData?.nutritionPlanning?.weight).toBe(75);
        expect(showAlert).toHaveBeenCalledWith('Errore durante il salvataggio della pianificazione.');
        showAlert.mockRestore();
    });

    it('does not clear a newer same-owner draft when an earlier save is acknowledged', async () => {
        let acknowledge!: (result: { ok: true; status: 'synced' }) => void;
        const pending = new Promise<{ ok: true; status: 'synced' }>(resolve => { acknowledge = resolve; });
        const dispatch = vi.fn()
            .mockImplementationOnce(() => pending)
            .mockResolvedValue({ ok: true, status: 'synced' });
        useAppStore.setState({ dispatchDomainOperation: dispatch });
        const { result } = renderHook(() => useNutritionPlanning());

        act(() => result.current.handleUpdate('weight', '90'));
        let firstSave!: Promise<void>;
        act(() => { firstSave = result.current.handleSave(); });
        expect(dispatch).toHaveBeenCalledOnce();
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            type: 'nutrition-planning.replace',
            value: expect.objectContaining({ weight: 90 }),
        }));
        expect(result.current.saveStatus).toBe('saving');

        act(() => result.current.handleUpdate('weight', '92'));
        expect(result.current.planning.weight).toBe('92');
        expect(result.current.saveStatus).toBe('unsaved');

        await act(async () => {
            acknowledge({ ok: true, status: 'synced' });
            await firstSave;
        });
        expect(result.current.planning.weight).toBe('92');
        expect(result.current.saveStatus).toBe('unsaved');

        await act(async () => { await result.current.handleSave(); });
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({
            type: 'nutrition-planning.replace',
            value: expect.objectContaining({ weight: 92 }),
        }));
        expect(result.current.saveStatus).toBe('idle');
    });

    it('ignores an old account epoch during a pending save without clearing newer edits', async () => {
        let resolve!: (result: { ok: true; status: 'synced' }) => void;
        const pendingCommit = new Promise<{ ok: true; status: 'synced' }>(done => { resolve = done; });
        const dispatch = vi.fn(() => pendingCommit);
        useAppStore.setState({ dispatchDomainOperation: dispatch });
        const { result } = renderHook(() => useNutritionPlanning());
        act(() => result.current.handleUpdate('weight', '90'));
        let firstSave!: Promise<void>;
        act(() => { firstSave = result.current.handleSave(); });
        expect(dispatch).toHaveBeenCalledOnce();
        expect(result.current.saveStatus).toBe('saving');

        // The same owner can log out and return: UID equality alone is not continuity.
        invalidateSession();
        act(() => useAppStore.setState({ userData: data(65) }));
        expect(result.current.planning.weight).toBe(65);
        expect(result.current.saveStatus).toBe('idle');

        act(() => result.current.handleUpdate('weight', '66'));
        await act(async () => {
            resolve({ ok: true, status: 'synced' });
            await firstSave;
        });
        expect(result.current.planning.weight).toBe('66');
        expect(result.current.saveStatus).toBe('unsaved');
    });

    it('preserves an explicitly invalid zero weight and refuses substituted persistence', async () => {
        const dispatch = vi.fn(async () => ({ ok: true as const, status: 'synced' as const }));
        useAppStore.setState({ dispatchDomainOperation: dispatch });
        const { result } = renderHook(() => useNutritionPlanning());
        act(() => result.current.handleUpdate('weight', 0));
        expect(result.current.planning.weight).toBe(0);
        await act(async () => { await result.current.handleSave(); });
        expect(dispatch).not.toHaveBeenCalled();
        expect(result.current.saveStatus).toBe('unsaved');
    });

    it('does not stage or submit another owner\'s planning when hydration has not switched', async () => {
        const dispatch = vi.fn(async () => ({ ok: true as const, status: 'synced' as const }));
        useAppStore.setState({ dataOwner: 'user:different', dispatchDomainOperation: dispatch });
        const { result } = renderHook(() => useNutritionPlanning());
        expect(result.current.planning.weight).toBe(80);
        act(() => result.current.handleUpdate('weight', '99'));
        expect(result.current.planning.weight).toBe(80);
        await act(async () => { await result.current.handleSave(); });
        expect(dispatch).not.toHaveBeenCalled();
    });
});

describe('online planning continuity', () => {
    it('carries the original planning basis to the writer after an unrelated same-session refresh', async () => {
        const witness = { owner: 'user:online', isCurrent: () => true };
        const dispatch = vi.fn(async () => 'durable' as const);
        const alert = vi.fn(async () => undefined);
        const original = data(75);
        const { result, rerender } = renderHook(({ server }: { server: UserData }) =>
            useNutritionPlanningEditor({ owner: witness.owner, data: server, capture: () => witness,
                dispatch, requireUnchangedBasis: true }, alert), { initialProps: { server: original } });
        act(() => result.current.handleUpdate('weight', '81'));
        rerender({ server: { ...data(75), profile: { height: '181' } } });
        await act(async () => { await result.current.handleSave(); });
        expect(dispatch).toHaveBeenCalledOnce();
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'nutrition-planning.replace',
            value: expect.objectContaining({ weight: 81 }) }), { basis: original.nutritionPlanning });
    });

    it('retains unsaved input across a hidden same-session refresh and refuses a changed server planning basis', async () => {
        const witness = { owner: 'user:online', isCurrent: () => true };
        const dispatch = vi.fn(async () => 'durable' as const);
        const alert = vi.fn(async () => undefined);
        const { result, rerender } = renderHook(({ visible, server }: { visible: boolean; server: UserData }) =>
            useNutritionPlanningEditor({ owner: visible ? witness.owner : null,
                data: visible ? server : undefined, capture: () => visible ? witness : null,
                dispatch, requireUnchangedBasis: true }, alert),
            { initialProps: { visible: true, server: data(75) } });
        act(() => result.current.handleUpdate('weight', '81'));
        rerender({ visible: false, server: data(75) });
        rerender({ visible: true, server: { ...data(75), profile: { height: '181' } } });
        expect(result.current.planning.weight).toBe('81');
        expect(result.current.saveStatus).toBe('unsaved');
        rerender({ visible: true, server: data(90) });
        await act(async () => { await result.current.handleSave(); });
        expect(dispatch).not.toHaveBeenCalled();
        expect(alert).toHaveBeenCalledWith(expect.stringContaining('Nessun dato del server'));
        expect(result.current.planning.weight).toBe('81');
    });
});
