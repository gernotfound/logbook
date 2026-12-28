import { act, render, renderHook, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import DataMeasurements from '../../../src/components/Data/DataMeasurements';
import { useNutritionMeasurements } from '../../../src/hooks/useNutritionMeasurements';
import { UserDataSchema } from '../../../src/lib/schema';
import { initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { captureSession } from '../../../src/lib/sync/session';
import { useAppStore } from '../../../src/store/useAppStore';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { emptyUserData, idbStore } from '../../setup';

const form = (props: Partial<ComponentProps<typeof DataMeasurements>> = {}) => <DataMeasurements
    profile={{ gender: 'M' }} editingDate={null} hasChanges={false} measureTime="08:00" setMeasureTime={vi.fn()} weight="75.5" setWeight={vi.fn()} bf="" setBf={vi.fn()}
    waist="82" setWaist={vi.fn()} neck="" setNeck={vi.fn()} hip="" setHip={vi.fn()} chest="" setChest={vi.fn()}
    shoulders="" setShoulders={vi.fn()} biceps="" setBiceps={vi.fn()} thighs="" setThighs={vi.fn()} calves="" setCalves={vi.fn()}
    handleCancelEdit={vi.fn()} calculateAndSave={vi.fn()} {...props} />;

it('tells a new measurement from an edited one, and asks the hips only when they are used', () => {
    const { rerender } = render(form());
    expect(screen.getByText(/Nuova misurazione/)).toBeDefined();
    expect(screen.getByDisplayValue('75.5')).toBeDefined();
    expect(screen.getByDisplayValue('82')).toBeDefined();
    expect(screen.queryByText('Fianchi')).toBeNull();
    rerender(form({ editingDate: '2026-08-15', profile: { gender: 'F' } }));
    expect(screen.getByText(/Modifica misurazione/i)).toBeDefined();
    expect(screen.getByText('Annulla')).toBeDefined();
    expect(screen.getByRole('button', { name: /Salva modifiche/i })).toBeDefined();
    expect(screen.getByText('Fianchi')).toBeDefined();
});

describe('saving the weight of a day that already has meals', () => {
    const date = '2026-08-10';
    async function prepare() {
        const owner = captureSession().owner;
        const initial = UserDataSchema.parse({ ...emptyUserData, nutrition: { [date]: {
            date, kcal: 2200, carbs: 250, pro: 150, fat: 60, weight: 74,
            meals: [{ id: 'm1', name: 'Pranzo', meal: 'Pranzo', quantity: 1, kcal: 800, carbs: 90, pro: 40, fat: 25 }],
        } } });
        await prepareUnlockedTestArchive(owner);
        await initializeLocal(owner, initial);
        useAppStore.setState({ userData: initial, dataOwner: owner, localPersistenceBlocked: false });
        const sealed = () => idbStore['logbook:v2:' + owner];
        const days = async () => [useAppStore.getState().userData?.nutrition?.[date], (await readLocal(owner))?.data.nutrition?.[date]];
        return { sealed, days, before: sealed() };
    }

    it('keeps the meals, adds no empty measures and stays encrypted', async () => {
        const { sealed, days, before } = await prepare();
        const { result } = renderHook(() => useNutritionMeasurements(date));
        act(() => result.current.setWeight('75'));
        await act(async () => { expect(await result.current.calculateAndSave()).toBe(true); });
        for (const day of await days()) {
            expect(day).toMatchObject({ weight: 75, kcal: 2200, meals: [{ id: 'm1' }] });
            for (const field of ['waist', 'neck', 'hip', 'chest', 'shoulders', 'biceps', 'thighs', 'calves'] as const) expect(day?.[field]).toBeUndefined();
        }
        expect(sealed()).toMatch(/^tlb-sealed:v1:/);
        expect(sealed()).not.toBe(before);
    });

    it('changes nothing when the save is refused', async () => {
        const { sealed, days, before } = await prepare();
        const original = useAppStore.getState().dispatchDomainOperation;
        const dispatch = vi.fn(async () => ({ ok: false as const, status: 'failed' as const, error: new Error('Local commit rejected') }));
        useAppStore.setState({ dispatchDomainOperation: dispatch });
        try {
            const { result } = renderHook(() => useNutritionMeasurements(date));
            act(() => result.current.setWeight('76'));
            await act(async () => { expect(await result.current.calculateAndSave()).toBe(false); });
            expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'nutrition-day.patch', date, patch: expect.objectContaining({ weight: 76 }) }));
            for (const day of await days()) expect(day).toMatchObject({ weight: 74, meals: [{ id: 'm1' }] });
            expect(sealed()).toBe(before);
        } finally {
            act(() => { useAppStore.setState({ dispatchDomainOperation: original }); });
        }
    });
});
