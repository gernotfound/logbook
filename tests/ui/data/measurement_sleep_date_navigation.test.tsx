import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import DataMeasurements from '../../../src/components/Data/DataMeasurements';
import DataSleep from '../../../src/components/Data/DataSleep';
import { useAppStore } from '../../../src/store/useAppStore';
import type { UserData } from '../../../src/types';
import { createDefaultNutritionPlanning } from '../../../src/lib/nutritionDefaults';

describe('Measurement and sleep date navigation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        useAppStore.setState({
            dataOwner: 'guest',
            userData: {
                profile: { gender: 'M' },
                library: [{ id: 'ex_1', name: 'Panca piana', setsCount: 3, sets: [] }],
                routines: [{ id: 'r_1', name: 'Push', exercises: [{ exId: 'ex_1', setsCount: 3 }] }],
                trainingCycles: [
                    {
                        id: 'cycle_1',
                        name: 'Mesociclo Massa',
                        durationWeeks: 6,
                        routines: [{ routineId: 'r_1', frequencyPerWeek: 2 }],
                        isActive: true
                    }
                ],
                activeCycleId: 'cycle_1',
                history: [],
                nutrition: {},
                customFoods: [],
                activeWorkout: null,
                nutritionPlanning: createDefaultNutritionPlanning(),
                supplements: [],
                activePains: [],
                catalogOverrides: { exercises: {}, foods: {} }
            } satisfies UserData,
            localWorkout: null
        });
    });

    describe('P1-1: Date Navigation in DataMeasurements and DataSleep', () => {
        it('DataMeasurements navigates previous and next days accurately across month boundaries', () => {
            let selectedDate = '2026-08-01';
            const setSelectedDate = vi.fn((newDate: string) => {
                selectedDate = newDate;
            });

            const { rerender } = render(
                <DataMeasurements
                    profile={{ gender: 'M' }}
                    selectedDate={selectedDate}
                    setSelectedDate={setSelectedDate}
                    hasChanges={false} measureTime=""
                    setMeasureTime={vi.fn()}
                    weight=""
                    setWeight={vi.fn()}
                    bf="" setBf={vi.fn()}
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
                    calculateAndSave={vi.fn()}
                />
            );

            // Click previous day from 2026-08-01 -> 2026-07-31
            const prevBtn = screen.getByRole('button', { name: 'Giorno precedente' });
            fireEvent.click(prevBtn);
            expect(setSelectedDate).toHaveBeenCalledWith('2026-07-31');

            // Rerender with 2026-07-31
            rerender(
                <DataMeasurements
                    profile={{ gender: 'M' }}
                    selectedDate="2026-07-31"
                    setSelectedDate={setSelectedDate}
                    hasChanges={false} measureTime=""
                    setMeasureTime={vi.fn()}
                    weight=""
                    setWeight={vi.fn()}
                    bf="" setBf={vi.fn()}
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
                    calculateAndSave={vi.fn()}
                />
            );

            // Click next day from 2026-07-31 -> 2026-08-01
            const nextBtn = screen.getByRole('button', { name: 'Giorno successivo' });
            fireEvent.click(nextBtn);
            expect(setSelectedDate).toHaveBeenCalledWith('2026-08-01');
        });

        it('locks the measurement date while editing an existing history record', () => {
            const setSelectedDate = vi.fn();
            const setValue = vi.fn();
            render(
                <DataMeasurements
                    profile={{ gender: 'M' }} selectedDate="2026-08-01"
                    editingDate="2026-08-01" setSelectedDate={setSelectedDate}
                    hasChanges={false} measureTime="" setMeasureTime={setValue}
                    weight="75" setWeight={setValue} bf="" setBf={setValue}
                    waist="" setWaist={setValue} neck="" setNeck={setValue}
                    hip="" setHip={setValue}
                    chest="" setChest={setValue} shoulders="" setShoulders={setValue}
                    biceps="" setBiceps={setValue} thighs="" setThighs={setValue}
                    calves="" setCalves={setValue}
                    handleCancelEdit={vi.fn()} calculateAndSave={vi.fn()}
                />
            );
            const previous = screen.getByRole('button', { name: 'Giorno precedente' });
            const next = screen.getByRole('button', { name: 'Giorno successivo' });
            const today = screen.getByRole('button', { name: /Torna a oggi/ });
            expect(previous).toHaveProperty('disabled', true);
            expect(next).toHaveProperty('disabled', true);
            expect(today).toHaveProperty('disabled', true);
            fireEvent.click(previous);
            fireEvent.click(next);
            fireEvent.click(today);
            expect(setSelectedDate).not.toHaveBeenCalled();
        });

        it('locks the sleep date while editing an existing record', () => {
            const setSelectedDate = vi.fn();
            const setField = vi.fn();
            const sleepHook = {
                editingDate: '2026-09-01', setEditingDate: vi.fn(), hasChanges: false, cancelEdit: vi.fn(() => true),
                saveSleep: vi.fn(), sleepHours: '07:30', setSleepHours: setField,
                sleepDeep: '', setSleepDeep: setField,
                sleepLight: '', setSleepLight: setField,
                sleepRem: '', setSleepRem: setField,
                sleepAwake: '', setSleepAwake: setField,
            };
            render(<DataSleep sleepHook={sleepHook} selectedDate="2026-09-01"
                setSelectedDate={setSelectedDate} todayDateStr="2026-10-01" />);
            for (const name of ['Giorno precedente', 'Giorno successivo']) {
                const button = screen.getByRole('button', { name });
                expect(button).toHaveProperty('disabled', true);
                fireEvent.click(button);
            }
            const today = screen.getByRole('button', { name: /Torna a oggi/ });
            expect(today).toHaveProperty('disabled', true);
            fireEvent.click(today);
            expect(setSelectedDate).not.toHaveBeenCalled();
        });

        it('DataSleep navigates previous and next days accurately across month boundaries', () => {
            let selectedDate = '2026-09-01';
            const setSelectedDate = vi.fn((newDate: string) => {
                selectedDate = newDate;
            });

            const mockSleepHook = {
                editingDate: null,
                sleepHours: '',
                setSleepHours: vi.fn(),
                sleepDeep: '',
                setSleepDeep: vi.fn(),
                sleepLight: '',
                setSleepLight: vi.fn(),
                sleepRem: '',
                setSleepRem: vi.fn(),
                sleepAwake: '',
                setSleepAwake: vi.fn(),
                saveSleep: vi.fn(),
                setEditingDate: vi.fn(),
                    hasChanges: false, cancelEdit: vi.fn(() => true),
            };

            const { rerender } = render(
                <DataSleep
                    sleepHook={mockSleepHook}
                    selectedDate={selectedDate}
                    setSelectedDate={setSelectedDate}
                    todayDateStr="2026-10-01"
                />
            );

            // Click previous day from 2026-09-01 -> 2026-08-31
            const prevBtn = screen.getByRole('button', { name: 'Giorno precedente' });
            fireEvent.click(prevBtn);
            expect(setSelectedDate).toHaveBeenCalledWith('2026-08-31');

            rerender(
                <DataSleep
                    sleepHook={mockSleepHook}
                    selectedDate="2026-08-31"
                    setSelectedDate={setSelectedDate}
                    todayDateStr="2026-10-01"
                />
            );

            // Click next day from 2026-08-31 -> 2026-09-01
            const nextBtn = screen.getByRole('button', { name: 'Giorno successivo' });
            fireEvent.click(nextBtn);
            expect(setSelectedDate).toHaveBeenCalledWith('2026-09-01');
        });
    });
});
