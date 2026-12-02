import { describe, it, expect } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import HomeView from '../components/Home/HomeView';
import { renderWithAuthenticatedTestOwner } from '../../tests/setup';
import type { WorkoutSession, NutritionDay, Exercise } from '../types';
import { getLocalDateString, shiftDateString } from '../lib/utils/date';

describe('HomeView Analytics Dashboard Integration Suite (src/views/HomeView.analytics.test.tsx)', () => {
    const today = getLocalDateString();
    const recentDates = [-28, -21, -14, -7].map(days => shiftDateString(today, days));

    const mockLibrary: Exercise[] = [
        {
            id: 'ex_bench',
            name: 'Panca piana',
            muscles: ['petto'],
            trackingType: 'weight_reps',
            setsCount: 3,
            sets: []
        },
        {
            id: 'ex_squat',
            name: 'Squat con bilanciere',
            muscles: ['quadricipiti'],
            trackingType: 'weight_reps',
            setsCount: 3,
            sets: []
        }
    ];

    const mockHistory: WorkoutSession[] = [
        {
            id: 'w1',
            date: recentDates[0],
            routineName: 'Scheda A - Upper',
            exercises: [{ exId: 'ex_bench', sessionNote: '', sets: [{ id: 's1', kg: '100', reps: '10', done: true }] }]
        },
        {
            id: 'w2',
            date: recentDates[1],
            routineName: 'Scheda A - Upper',
            exercises: [{ exId: 'ex_bench', sessionNote: '', sets: [{ id: 's2', kg: '100', reps: '20', done: true }] }]
        },
        {
            id: 'w3',
            date: recentDates[2],
            routineName: 'Scheda A - Upper',
            exercises: [{ exId: 'ex_bench', sessionNote: '', sets: [{ id: 's3', kg: '100', reps: '30', done: true }] }]
        },
        {
            id: 'w4',
            date: recentDates[3],
            routineName: 'Scheda A - Upper',
            exercises: [{ exId: 'ex_bench', sessionNote: '', sets: [{ id: 's4', kg: '100', reps: '40', done: true }] }]
        }
    ];

    const mockNutrition: Record<string, NutritionDay> = {
        [recentDates[0]]: { date: recentDates[0], kcal: 2000, carbs: 250, pro: 150, fat: 60 },
        [recentDates[1]]: { date: recentDates[1], kcal: 2400, carbs: 300, pro: 160, fat: 65 },
        [recentDates[2]]: { date: recentDates[2], kcal: 2800, carbs: 340, pro: 175, fat: 75 },
        [recentDates[3]]: { date: recentDates[3], kcal: 3200, carbs: 380, pro: 190, fat: 85 }
    };

    const mockUserData = {
        profile: { name: 'Test User', weight: 80, bodyFat: 14 },
        library: mockLibrary,
        routines: [],
        history: mockHistory,
        nutrition: mockNutrition,
        customFoods: [],
        activeWorkout: null,
        nutritionPlanning: {
            weight: 80,
            normocalorica: { kcal: 2500, carbs: 300, pro: 160, fat: 70 }
        }
    };

    // Timeout increased to 15000ms: Chart.js rendering within JSDom is extremely CPU-bound.
    // Under full CI parallelization, React layout effect and canvas painting exceed the 5000ms limit.
    it('renders WeeklyVolumeChart card within HomeView with sentence case header', async () => {
        renderWithAuthenticatedTestOwner(<HomeView onNavigate={() => {}} />, {
            userData: mockUserData
        });

        const header = await screen.findByText('Volume di allenamento settimanale', {}, { timeout: 10000 });
        expect(header).toBeDefined();
    }, 15000);

    it('renders VolumeCaloriesCorrelationChart card within HomeView with sentence case header', async () => {
        renderWithAuthenticatedTestOwner(<HomeView onNavigate={() => {}} />, {
            userData: mockUserData
        });

        const header = await screen.findByText('Correlazione volume vs calorie', {}, { timeout: 10000 });
        expect(header).toBeDefined();
    });

    it('updates selected weeks on the weekly volume chart', async () => {
        renderWithAuthenticatedTestOwner(<HomeView onNavigate={() => {}} />, { userData: mockUserData });

        await screen.findByText('Volume di allenamento settimanale', {}, { timeout: 10000 });
        await waitFor(() => expect(document.getElementById('weekly-volume-chart-card')?.getAttribute('aria-busy')).toBe('false'), { timeout: 10000 });
        const controls = within(screen.getByRole('group', { name: 'Periodo del volume di allenamento' }));
        const btn4 = controls.getByRole('button', { name: '4 sett' });
        const btn12 = controls.getByRole('button', { name: '12 sett' });

        expect(btn4.getAttribute('aria-pressed')).toBe('false');
        fireEvent.click(btn4);
        await waitFor(() => expect(document.getElementById('weekly-volume-chart-card')?.getAttribute('aria-busy')).toBe('false'), { timeout: 10000 });
        expect(btn4.getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(btn12);
        await waitFor(() => expect(document.getElementById('weekly-volume-chart-card')?.getAttribute('aria-busy')).toBe('false'), { timeout: 10000 });
        expect(btn12.getAttribute('aria-pressed')).toBe('true');
        expect(btn4.getAttribute('aria-pressed')).toBe('false');
    });

    it('updates selected weeks on the volume/calories correlation chart', async () => {
        renderWithAuthenticatedTestOwner(<HomeView onNavigate={() => {}} />, { userData: mockUserData });

        await screen.findByText('Correlazione volume vs calorie', {}, { timeout: 10000 });
        await waitFor(() => expect(document.getElementById('volume-calories-correlation-card')?.getAttribute('aria-busy')).toBe('false'), { timeout: 10000 });
        const controls = within(screen.getByRole('group', { name: 'Periodo della correlazione volume e calorie' }));
        const btn24 = controls.getByRole('button', { name: '24 sett' });

        expect(btn24.getAttribute('aria-pressed')).toBe('false');
        fireEvent.click(btn24);
        await waitFor(() => expect(document.getElementById('volume-calories-correlation-card')?.getAttribute('aria-busy')).toBe('false'), { timeout: 10000 });
        expect(btn24.getAttribute('aria-pressed')).toBe('true');
        expect(screen.getByRole('img', { name: /Volume e calorie nelle ultime 24 settimane/ })).toBeDefined();
    });

    it('displays empty state fallback in Italian sentence case when history is empty', async () => {
        renderWithAuthenticatedTestOwner(<HomeView onNavigate={() => {}} />, {
            userData: {
                ...mockUserData,
                history: []
            }
        });

        const emptyTitle = await screen.findByText('Nessun dato di allenamento nelle settimane selezionate.', {}, { timeout: 10000 });
        expect(emptyTitle).toBeDefined();
        const emptyDesc = await screen.findByText('Completa una sessione per visualizzare il volume di allenamento.', {}, { timeout: 10000 });
        expect(emptyDesc).toBeDefined();
    });

    it('displays empty state fallback in Italian sentence case when nutrition is empty', async () => {
        renderWithAuthenticatedTestOwner(<HomeView onNavigate={() => {}} />, {
            userData: {
                ...mockUserData,
                nutrition: {}
            }
        });

        const emptyTitle = await screen.findByText('Dati insufficienti per calcolare la correlazione.', {}, { timeout: 10000 });
        expect(emptyTitle).toBeDefined();
        const emptyDesc = await screen.findByText('Registra allenamenti e pasti per visualizzare la relazione tra apporto energetico e carichi.', {}, { timeout: 10000 });
        expect(emptyDesc).toBeDefined();
    });

    it('renders correlation insight text in Italian sentence case for progressive overload data', async () => {
        renderWithAuthenticatedTestOwner(<HomeView onNavigate={() => {}} />, {
            userData: mockUserData
        });

        const insight = await screen.findByText(/Associazione positiva forte/i, {}, { timeout: 10000 });
        expect(insight).toBeDefined();
    }, 15000);

    it('maintains non-interference with existing HomeView widgets and dashboard cards', async () => {
        renderWithAuthenticatedTestOwner(<HomeView onNavigate={() => {}} />, {
            userData: mockUserData
        });

        expect(await screen.findByText('Biometria', {}, { timeout: 10000 })).toBeDefined();
        expect(await screen.findByText('Massa grassa', {}, { timeout: 10000 })).toBeDefined();
        expect(await screen.findByText(/Streak/i, {}, { timeout: 10000 })).toBeDefined();
        expect(await screen.findByText(/Sessioni/i, {}, { timeout: 10000 })).toBeDefined();
        expect(await screen.findByText('Trend peso corporeo', {}, { timeout: 10000 })).toBeDefined();
    });
});
