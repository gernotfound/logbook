import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, renderHook, act, cleanup } from '@testing-library/react';
import React from 'react';
import DataMeasurements from '../../../src/components/Data/DataMeasurements';
import DataView from '../../../src/components/Data/DataView';
import SessionSetRow from '../../../src/components/Training/session/SessionSetRow';
import { useNutritionMeasurements } from '../../../src/hooks/useNutritionMeasurements';
import { useAppStore } from '../../../src/store/useAppStore';
import { useDialogStore } from '../../../src/store/useDialogStore';
import { getLocalDateString } from '../../../src/lib/utils/date';
import { storageOwner } from '../../../src/lib/sync/session';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { readLocal } from '../../../src/lib/sync/localRepository';
import { idbStore } from '../../setup';

function renderMeasurements(overrides: Partial<React.ComponentProps<typeof DataMeasurements>>) {
    return render(
        <DataMeasurements
            profile={{ gender: 'M' }}
            selectedDate="2026-08-10"
            targetDateStr="2026-08-10"
            hasChanges={false} measureTime="08:00"
            setMeasureTime={vi.fn()}
            weight=""
            setWeight={vi.fn()}
            bf=""
            setBf={vi.fn()}
            waist=""
            setWaist={vi.fn()}
            neck=""
            setNeck={vi.fn()}
            hip=""
            setHip={vi.fn()}
            chest=""
            setChest={vi.fn()}
            shoulders=""
            setShoulders={vi.fn()}
            biceps=""
            setBiceps={vi.fn()}
            thighs=""
            setThighs={vi.fn()}
            calves=""
            setCalves={vi.fn()}
            handleCancelEdit={vi.fn()}
            calculateAndSave={vi.fn().mockResolvedValue(undefined)}
            {...overrides}
        />
    );
}

describe('UI Alignments - R3 & R4', () => {
    beforeEach(async () => {
        localStorage.clear();
        useAppStore.getState().resetStore();
        await prepareUnlockedTestArchive(storageOwner());
        useAppStore.setState({
            dataOwner: storageOwner(),
            userData: {
                profile: { height: '180', gender: 'M' },
                nutrition: {
                    '2026-08-10': {
                        date: '2026-08-10',
                        weight: 80.5,
                        waist: 85,
                        neck: 38,
                        chest: 105,
                        shoulders: 120,
                        biceps: 38,
                        thighs: 58,
                        calves: 37,
                        kcal: 2200,
                        carbs: 250,
                        pro: 160,
                        fat: 60,
                        meals: []
                    }
                },
                history: [],
                library: [],
                routines: [],
                customFoods: [],
                trainingCycles: [],
                activeCycleId: null,
                activeWorkout: null,
                supplements: []
            }
        });
    });

    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
        useAppStore.getState().resetStore();
    });

    describe('R3: DataMeasurements Date Navigator', () => {
        it('renders Date Navigator with Prec, Succ, and Italian date when setSelectedDate is provided', () => {
            const mockSetSelectedDate = vi.fn();
            const todayStr = getLocalDateString();

            renderMeasurements({
                selectedDate: todayStr,
                targetDateStr: todayStr,
                setSelectedDate: mockSetSelectedDate,
            });

            screen.getByRole('button', { name: 'Giorno precedente' });
            screen.getByRole('button', { name: 'Giorno successivo' });
            screen.getByText('OGGI');

            // Next button is disabled when date is today
            const nextBtn = screen.getByRole('button', { name: 'Giorno successivo' }) as HTMLButtonElement;
            expect(nextBtn.disabled).toBe(true);

            // Click previous button
            const prevBtn = screen.getByRole('button', { name: 'Giorno precedente' });
            fireEvent.click(prevBtn);
            const previousDay = new Date(`${todayStr}T12:00:00`);
            previousDay.setDate(previousDay.getDate() - 1);
            expect(mockSetSelectedDate).toHaveBeenCalledWith(getLocalDateString(previousDay));
        });

        it('allows navigating forward on a past date and offers deletion instead of a meaningless cancel action', () => {
            const mockSetSelectedDate = vi.fn();
            const onDeleteMeasurement = vi.fn();
            const pastDate = '2026-08-10';

            renderMeasurements({
                selectedDate: pastDate,
                targetDateStr: pastDate,
                setSelectedDate: mockSetSelectedDate,
                hasExistingData: true,
                weight: '80.5',
                waist: '85',
                neck: '38',
                onDeleteMeasurement,
            });

            screen.getByText(/Modifica misurazione/i);
            screen.getByText(/Salva modifiche/i);
            expect(screen.queryByRole('button', { name: 'Annulla' })).toBeNull();
            fireEvent.click(screen.getByRole('button', { name: /Elimina/i }));
            expect(onDeleteMeasurement).toHaveBeenCalledWith(pastDate);

            const nextBtn = screen.getByRole('button', { name: 'Giorno successivo' }) as HTMLButtonElement;
            expect(nextBtn.disabled).toBe(false);

            fireEvent.click(nextBtn);
            expect(mockSetSelectedDate).toHaveBeenLastCalledWith('2026-08-11');

            // Click today center text
            const centerDateBlock = screen.getByRole('button', { name: /Torna a oggi/ });
            expect(centerDateBlock.getAttribute('aria-label')).toContain(centerDateBlock.querySelector('strong')?.textContent);
            fireEvent.click(centerDateBlock);
            expect(mockSetSelectedDate).toHaveBeenLastCalledWith(getLocalDateString());
        });

        it('DataView integrates selectedDate and renders DataMeasurements properly', () => {
            render(<DataView subTab="measurements" />);
            screen.getByText('Misurazioni');
            screen.getByRole('button', { name: 'Giorno precedente' });
            screen.getByRole('button', { name: 'Giorno successivo' });
        });

        it('useNutritionMeasurements hook loads past day values when selectedDate is provided', () => {
            const { result } = renderHook(() => useNutritionMeasurements('2026-08-10'));
            
            expect(result.current.targetDateStr).toBe('2026-08-10');
            expect(result.current.weight).toBe('80.5');
            expect(result.current.waist).toBe('85');
            expect(result.current.neck).toBe('38');
            expect(result.current.chest).toBe('105');
            expect(result.current.hasExistingData).toBe(true);
        });

        it('useNutritionMeasurements durably saves to selectedDate without a blocking success dialog', async () => {
            const showAlertSpy = vi.spyOn(useDialogStore.getState(), 'showAlert');
            const { result } = renderHook(() => useNutritionMeasurements('2026-08-05'));
            
            act(() => {
                result.current.setWeight('75.2');
                result.current.setWaist('80');
                result.current.setNeck('37');
            });

            await act(async () => {
                await result.current.calculateAndSave();
            });

            const updatedNutrition = useAppStore.getState().userData?.nutrition;
            expect(updatedNutrition?.['2026-08-05']).toBeDefined();
            expect(updatedNutrition?.['2026-08-05'].weight).toBe(75.2);
            expect(updatedNutrition?.['2026-08-05'].waist).toBe(80);
            expect(updatedNutrition?.['2026-08-05'].neck).toBe(37);
            expect(updatedNutrition?.['2026-08-05'].bf).toBeUndefined();

            const owner = storageOwner();
            const durable = await readLocal(owner);
            expect(durable?.owner).toBe(owner);
            expect(durable?.data.nutrition?.['2026-08-05']).toMatchObject({
                date: '2026-08-05',
                weight: 75.2,
                waist: 80,
                neck: 37,
            });
            expect(durable?.data.nutrition?.['2026-08-05'].bf).toBeUndefined();
            expect(idbStore[`logbook:v2:${owner}`]).toMatch(/^tlb-sealed:v1:/);
            expect(showAlertSpy).not.toHaveBeenCalled();
        });

        it('explicit calculation uses US Navy without manual input', async () => {
            const { result } = renderHook(() => useNutritionMeasurements('2026-08-06'));

            act(() => {
                result.current.setWeight('75');
                result.current.setWaist('82');
                result.current.setNeck('38');
            });

            await act(async () => {
                await result.current.calculateAndSave(undefined, true);
            });

            const day = useAppStore.getState().userData?.nutrition?.['2026-08-06'];
            expect(day?.bf).toBe(13.7);
            expect(day?.bfProvenance).toEqual({
                method: 'us_navy',
                inputs: { heightCm: 180, waistCm: 82, neckCm: 38, gender: 'M' },
            });
        });

        it('keeps a typed BF when only something else is edited', async () => {
            const existing = useAppStore.getState().userData!;
            const day = existing.nutrition?.['2026-08-10'];
            if (!day) throw new Error('Measurement fixture missing');
            useAppStore.setState({
                userData: {
                    ...existing,
                    nutrition: { ...existing.nutrition, '2026-08-10': { ...day, bf: 19.2 } },
                },
            });
            const previousDispatch = useAppStore.getState().dispatchDomainOperation;
            const dispatch = vi.fn().mockResolvedValue({ ok: true, status: 'synced' });
            useAppStore.setState({ dispatchDomainOperation: dispatch });
            try {
                const { result } = renderHook(() => useNutritionMeasurements('2026-08-10'));
                await act(async () => { await result.current.calculateAndSave(); });
                expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
                    type: 'nutrition-day.patch',
                    patch: expect.objectContaining({ bf: 19.2, bfProvenance: undefined }),
                }));
            } finally {
                act(() => { useAppStore.setState({ dispatchDomainOperation: previousDispatch }); });
            }
        });

        it('stores the typed BF of a scale without calling it an estimate, and refuses an impossible one', async () => {
            const showAlertSpy = vi.spyOn(useDialogStore.getState(), 'showAlert').mockResolvedValue(undefined);
            showAlertSpy.mockClear();
            const { result } = renderHook(() => useNutritionMeasurements('2026-08-08'));
            act(() => { result.current.setWeight('75'); result.current.setBf('99'); });
            await act(async () => { expect(await result.current.calculateAndSave()).toBe(false); });
            expect(showAlertSpy).toHaveBeenCalledExactlyOnceWith('Inserisci una massa grassa valida. Valori ammessi: da 2 a 75%.');
            act(() => result.current.setBf('18,4'));
            await act(async () => { expect(await result.current.calculateAndSave()).toBe(true); });
            const day = (await readLocal(storageOwner()))?.data.nutrition?.['2026-08-08'];
            expect(day).toMatchObject({ weight: 75, bf: 18.4 });
            expect(day?.bfProvenance).toBeUndefined();
        });

        it('weight and circumference save does not silently derive BF', async () => {
            const { result } = renderHook(() => useNutritionMeasurements('2026-08-07'));

            act(() => {
                result.current.setWeight('75');
                result.current.setWaist('82');
                result.current.setNeck('38');
            });

            await act(async () => {
                await result.current.calculateAndSave();
            });

            const day = useAppStore.getState().userData?.nutrition?.['2026-08-07'];
            expect(day?.weight).toBe(75);
            expect(day?.waist).toBe(82);
            expect(day?.neck).toBe(38);
            expect(day?.bf).toBeUndefined();
            expect(day?.bfProvenance).toBeUndefined();
        });
        it('clears a previously calculated BF when the calculation is switched off', async () => {
            const existing = useAppStore.getState().userData!;
            const day = existing.nutrition?.['2026-08-10'];
            if (!day) throw new Error('Measurement fixture missing');
            useAppStore.setState({
                userData: {
                    ...existing,
                    nutrition: { ...existing.nutrition,
                        '2026-08-10': { ...day, bf: 19.2, bfProvenance: { method: 'us_navy' } } },
                },
            });
            const previousDispatch = useAppStore.getState().dispatchDomainOperation;
            const dispatch = vi.fn().mockResolvedValue({ ok: true, status: 'synced' });
            useAppStore.setState({ dispatchDomainOperation: dispatch });
            try {
                const { result } = renderHook(() => useNutritionMeasurements('2026-08-10'));
                act(() => result.current.setWeight('81'));
                await act(async () => { await result.current.calculateAndSave(); });
                expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
                    type: 'nutrition-day.patch',
                    patch: expect.objectContaining({ bf: undefined, bfProvenance: undefined }),
                }));
            } finally {
                act(() => { useAppStore.setState({ dispatchDomainOperation: previousDispatch }); });
            }
        });


        it('does not report a failed durable commit as saved or discard edited measurements', async () => {
            const originalDispatch = useAppStore.getState().dispatchDomainOperation;
            const rejectedDispatch = vi.fn().mockResolvedValue({
                ok: false,
                status: 'failed',
                error: new Error('Local commit rejected'),
            });
            useAppStore.setState({ dispatchDomainOperation: rejectedDispatch });
            try {
                const showAlertSpy = vi.spyOn(useDialogStore.getState(), 'showAlert');
                const { result } = renderHook(() => useNutritionMeasurements('2026-08-10'));
                act(() => result.current.setWeight('81'));

                await act(async () => {
                    expect(await result.current.calculateAndSave()).toBe(false);
                });

                expect(rejectedDispatch).toHaveBeenCalledWith(expect.objectContaining({
                    type: 'nutrition-day.patch',
                    date: '2026-08-10',
                    patch: expect.objectContaining({ weight: 81 }),
                }));
                expect(useAppStore.getState().userData?.nutrition?.['2026-08-10']?.weight).toBe(80.5);
                expect(result.current.weight).toBe('81');
                expect(showAlertSpy).toHaveBeenCalledWith('Misurazione non salvata. Riprova prima di chiudere.');
            } finally {
                act(() => { useAppStore.setState({ dispatchDomainOperation: originalDispatch }); });
            }
        });
    });

    describe('R4: SessionSetRow Vertical Centering', () => {
        it('renders input flex container with alignItems: center and ellipsis options button with inline-flex alignment styles', () => {
            const mockSet = {
                id: 'set_1',
                kg: '50',
                reps: '10',
                segments: [
                    { technique: 'dropset' as const, id: 'ds_1', kg: '40', reps: '8' },
                    { technique: 'isometry' as const, reps: '', id: 'iso_1', kg: '30', time: '20' }
                ],
            };

            const onToggleMenu = vi.fn();
            render(
                <SessionSetRow 
                    set={mockSet}
                    sIndex={0}
                    exIndex={0}
                    isOpenMenu={false}
                    onToggleMenu={onToggleMenu}
                    onRemoveSet={vi.fn()}
                    onUpdateSet={vi.fn()}
                    onAddSpecialSet={vi.fn()}
                    onUpdateSpecialSet={vi.fn()}
                    onRemoveSpecialSet={vi.fn()}
                onUpdateSetTarget={vi.fn()}
                />
            );

            const optionsButton = screen.getByLabelText('Opzioni serie 1');
            expect(optionsButton).toBeDefined();
            expect(optionsButton.style.display).toBe('inline-flex');
            expect(optionsButton.style.alignItems).toBe('center');
            expect(optionsButton.style.justifyContent).toBe('center');
            expect(optionsButton.style.alignSelf).toBe('center');
            expect(optionsButton.style.borderRadius).toBe('var(--radius-card)');
            expect(optionsButton.style.width).toBe('44px');
            expect(optionsButton.style.height).toBe('44px');
            fireEvent.click(optionsButton);
            expect(onToggleMenu).toHaveBeenCalledTimes(1);
            expect(onToggleMenu).toHaveBeenCalledWith('set_1');

            // Find input container
            const inputContainer = optionsButton.parentElement;
            expect(inputContainer).toBeDefined();
            expect(inputContainer?.style.alignItems).toBe('center');
            expect(inputContainer?.style.display).toBe('flex');

            screen.getByText('↳ Dropset 1');
            screen.getByText('↳ Isometria 1');
            expect(document.querySelectorAll('.session-advanced-segment-grid.compact')).toHaveLength(2);
        });
    });
});

