import { describe, it, expect } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import WeeklyVolumeChart from '../../src/components/analytics/WeeklyVolumeChart';
import VolumeCaloriesCorrelationChart from '../../src/components/analytics/VolumeCaloriesCorrelationChart';
import HomeView from '../../src/components/Home/HomeView';
import { renderWithAuthenticatedTestOwner } from '../setup';
import type { WorkoutSession, NutritionDay, Exercise } from '../../src/types';

describe('Analytics UI Components & Dashboard Integration', () => {
    const mockLibrary: Exercise[] = [
        {
            id: 'ex1',
            name: 'Panca piana',
            setsCount: 3,
            sets: []
        }
    ];

    // The volume widget defaults to a rolling eight-week window. Use a local
    // recent business date instead of an expired fixed fixture date.
    const today = new Date();
    const currentDay = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const mockHistory: WorkoutSession[] = [
        {
            id: 'w1',
            date: currentDay,
            routineName: 'Scheda A',
            exercises: [
                {
                    exId: 'ex1',
                    sessionNote: '',
                    sets: [{ id: 's1', kg: '100', reps: '10', done: true }]
                }
            ]
        }
    ];

    const mockNutrition: Record<string, NutritionDay> = {
        [currentDay]: {
            date: currentDay,
            kcal: 2500,
            carbs: 300,
            pro: 160,
            fat: 70
        }
    };

    describe('WeeklyVolumeChart', () => {
        it('renders chart card header in sentence case', async () => {
            renderWithAuthenticatedTestOwner(
                <WeeklyVolumeChart
                    history={mockHistory}
                    library={mockLibrary}
                    userWeight={80}
                />
            );

            expect(screen.getByText('Volume di allenamento settimanale')).toBeDefined();
            expect(await screen.findByText(/Attuale:/i)).toBeDefined();
        });

        it('changes the selected period when a volume chart button is clicked', async () => {
            renderWithAuthenticatedTestOwner(
                <WeeklyVolumeChart
                    history={mockHistory}
                    library={mockLibrary}
                    userWeight={80}
                    defaultWeeks={8}
                />
            );

            await screen.findByText(/Attuale:/i);
            const btn4 = screen.getByRole('button', { name: '4 sett' });
            const btn8 = screen.getByRole('button', { name: '8 sett' });
            const btn12 = screen.getByRole('button', { name: '12 sett' });

            expect(btn8.getAttribute('aria-pressed')).toBe('true');
            fireEvent.click(btn4);
            await waitFor(() => expect(document.getElementById('weekly-volume-chart-card')?.getAttribute('aria-busy')).toBe('false'));
            expect(btn4.getAttribute('aria-pressed')).toBe('true');
            expect(btn8.getAttribute('aria-pressed')).toBe('false');
            fireEvent.click(btn12);
            await waitFor(() => expect(document.getElementById('weekly-volume-chart-card')?.getAttribute('aria-busy')).toBe('false'));
            expect(btn12.getAttribute('aria-pressed')).toBe('true');
            expect(btn4.getAttribute('aria-pressed')).toBe('false');
        });

        it('recalculates actual weekly volume when changing the selected time window', async () => {
            const olderDate = new Date(today);
            olderDate.setDate(olderDate.getDate() - 42);
            const olderDay = `${olderDate.getFullYear()}-${String(olderDate.getMonth() + 1).padStart(2, '0')}-${String(olderDate.getDate()).padStart(2, '0')}`;
            const history: WorkoutSession[] = [
                ...mockHistory,
                {
                    id: 'w-six-weeks-ago',
                    date: olderDay,
                    exercises: [{
                        exId: 'ex1',
                        sessionNote: '',
                        sets: [{ id: 'older-set', kg: '200', reps: '10', done: true }]
                    }]
                }
            ];
            renderWithAuthenticatedTestOwner(
                <WeeklyVolumeChart
                    history={history}
                    library={mockLibrary}
                    userWeight={80}
                    defaultWeeks={8}
                />
            );

            // 1000 kg in the current week and 2000 kg six weeks ago.
            expect(await screen.findByText('375 kg')).toBeDefined();

            fireEvent.click(screen.getByRole('button', { name: '4 sett' }));
            expect(await screen.findByText('250 kg')).toBeDefined();
            expect(screen.queryByText('375 kg')).toBeNull();

            fireEvent.click(screen.getByRole('button', { name: '8 sett' }));
            expect(await screen.findByText('375 kg')).toBeDefined();
        });

        it('renders empty state when history is empty', async () => {
            renderWithAuthenticatedTestOwner(
                <WeeklyVolumeChart
                    history={[]}
                    library={mockLibrary}
                    userWeight={80}
                />
            );

            expect(await screen.findByText('Nessun dato di allenamento nelle settimane selezionate.')).toBeDefined();
            expect(await screen.findByText('Completa una sessione per visualizzare il volume di allenamento.')).toBeDefined();
        });
    });

    describe('VolumeCaloriesCorrelationChart', () => {
        it('renders correlation chart header and plots a real matching nutrition day', async () => {
            renderWithAuthenticatedTestOwner(
                <VolumeCaloriesCorrelationChart
                    history={mockHistory}
                    nutrition={mockNutrition}
                    library={mockLibrary}
                    userWeight={80}
                />
            );

            expect(screen.getByText('Correlazione volume vs calorie')).toBeDefined();
            expect(await screen.findByRole('img', { name: /Volume e calorie nelle ultime/ })).toBeDefined();
            expect(screen.queryByText('Dati insufficienti per calcolare la correlazione.')).toBeNull();
        });

        it('renders empty state when no workouts or calories exist', async () => {
            renderWithAuthenticatedTestOwner(
                <VolumeCaloriesCorrelationChart
                    history={[]}
                    nutrition={{}}
                    library={mockLibrary}
                    userWeight={80}
                />
            );

            expect(await screen.findByText('Dati insufficienti per calcolare la correlazione.')).toBeDefined();
        });
    });

    describe('HomeView Analytics Integration', () => {
        it('renders HomeView with analytics section and existing widgets', async () => {
            renderWithAuthenticatedTestOwner(<HomeView onNavigate={() => {}} />);

            // Existing elements
            expect(screen.getByText('TheLogBook')).toBeDefined();
            expect(screen.getByText(/Esposizione recente e dolori/i)).toBeDefined();
            expect(screen.getByText('Trend peso corporeo')).toBeDefined();

            // Lazy loaded analytics charts
            await waitFor(() => {
                expect(screen.getByText('Volume di allenamento settimanale')).toBeDefined();
                expect(screen.getByText('Correlazione volume vs calorie')).toBeDefined();
            });
        });
    });
});
