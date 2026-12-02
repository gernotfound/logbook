import React from 'react';
import { useAppStore } from '../../../src/store/useAppStore';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import { renderWithAuthenticatedTestOwner, renderWithProviders, emptyUserData } from '../../setup';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';

import App from '../../../src/App';
import HomeView from '../../../src/components/Home/HomeView';
import TrainingView from '../../../src/components/Training/TrainingView';
import TrainingSession from '../../../src/components/Training/TrainingSession';
import TrainingRoutines from '../../../src/components/Training/TrainingRoutines';
import TrainingHistory from '../../../src/components/Training/TrainingHistory';
import TrainingExercises from '../../../src/components/Training/TrainingExercises';
import NutritionView from '../../../src/components/Nutrition/NutritionView';
import NutritionMeals from '../../../src/components/Nutrition/NutritionMeals';
import NutritionPlanning from '../../../src/components/Nutrition/NutritionPlanning';
import CustomFoodForm from '../../../src/components/Nutrition/CustomFoodForm';
import DataView from '../../../src/components/Data/DataView';
import SettingsView from '../../../src/components/SettingsView';
import WorkoutTimer from '../../../src/components/Training/WorkoutTimer';
import MuscleModel from '../../../src/components/Training/MuscleModel';

describe('Render Test Suite - Zero Crash Verification', () => {
  beforeEach(async () => {
    await prepareUnlockedTestArchive();
    useAppStore.setState({ localPersistenceBlocked: false, compatibilityStatus: 'ok', syncHealth: 'synced' });
  });

  test('renders the legacy AuthProvider App shell without crashing', async () => {
    renderWithProviders(<App />);
    await screen.findByRole('navigation');
  });

  test('renders HomeView without crashing', async () => {
    const onNavigateMock = vi.fn();
    const { container } = renderWithAuthenticatedTestOwner(<HomeView onNavigate={onNavigateMock} />);
    expect(container.querySelector('#view-home')).not.toBeNull();
    screen.getByText(/TheLogBook/i);
    await act(async () => {
      await Promise.all([
        import('../../../src/components/analytics/WeeklyVolumeChart'),
        import('../../../src/components/analytics/VolumeCaloriesCorrelationChart'),
      ]);
    });
    expect(container.querySelector('#home-analytics-section')).not.toBeNull();
  });

  test('renders TrainingView with its active session panel', () => {
    const setSubTabMock = vi.fn();
    renderWithAuthenticatedTestOwner(
      <TrainingView subTab="session" setSubTab={setSubTabMock} />
    );
    expect(screen.getByRole('tab', { name: 'Sessione' }).getAttribute('aria-selected')).toBe('true');
    const panel = screen.getByRole('tabpanel', { name: 'Sessione' });
    within(panel).getByText('Scegli dall’archivio');
  });

  test('renders TrainingView with routines subtab', async () => {
    const setSubTabMock = vi.fn();
    renderWithAuthenticatedTestOwner(
      <TrainingView subTab="routines" setSubTab={setSubTabMock} />
    );
    expect(screen.getByRole('tab', { name: 'Schede' }).getAttribute('aria-selected')).toBe('true');
    await screen.findByRole('button', { name: /Crea scheda/i });
  });

  test('renders TrainingView with history subtab', async () => {
    const setSubTabMock = vi.fn();
    renderWithAuthenticatedTestOwner(
      <TrainingView subTab="history" setSubTab={setSubTabMock} />
    );
    expect(screen.getByRole('tab', { name: 'Storico' }).getAttribute('aria-selected')).toBe('true');
    await screen.findByText(/Storico Allenamenti/i);
  });

  test('renders TrainingView with exercises subtab', async () => {
    const setSubTabMock = vi.fn();
    renderWithAuthenticatedTestOwner(
      <TrainingView subTab="exercises" setSubTab={setSubTabMock} />
    );
    expect(screen.getByRole('tab', { name: 'Esercizi' }).getAttribute('aria-selected')).toBe('true');
    await screen.findByRole('button', { name: /Crea esercizio/i });
  });

  test('renders TrainingSession with no active workout', () => {
    const { container } = renderWithAuthenticatedTestOwner(<TrainingSession />);
    expect(container.textContent).toContain('Scegli dall’archivio');
  });

  test('renders TrainingSession with active workout', () => {
    const activeWorkout = {
      id: 'w_test_1',
      routineId: 'r1',
      routineName: 'Scheda A - Upper',
      date: '2026-07-26',
      globalStartTime: Date.now(),
      exercises: [
        {
          exId: 'ex1',
          sets: [{ id: 's1', kg: '80', reps: '10' }],
          sessionNote: 'Note per test'
        }
      ]
    };
    const { container } = renderWithAuthenticatedTestOwner(<TrainingSession />, {
      localWorkout: activeWorkout,
      userData: { 
        ...emptyUserData, 
        activeWorkout,
        library: [{ id: 'ex1', name: 'Panca Piana' }] 
      } as any
    });
    expect(container.textContent).toContain('Scheda A - Upper');
    expect(container.textContent).toContain('Panca Piana');
  });

  test('renders TrainingRoutines without crashing', () => {
    renderWithAuthenticatedTestOwner(<TrainingRoutines />);
    screen.getByRole('button', { name: 'Crea scheda' });
  });

  test('renders TrainingHistory / HistoryView without crashing', () => {
    renderWithAuthenticatedTestOwner(<TrainingHistory />);
    screen.getByText(/Storico Allenamenti/i);
  });

  test('renders TrainingExercises without crashing', () => {
    renderWithAuthenticatedTestOwner(<TrainingExercises />);
    screen.getByRole('button', { name: /Crea esercizio/i });
  });

  test('renders NutritionView with meals subtab', () => {
    const setSubTabMock = vi.fn();
    renderWithAuthenticatedTestOwner(
      <NutritionView subTab="meals" setSubTab={setSubTabMock} />
    );
    expect(screen.getByRole('tab', { name: 'Pasti' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel', { name: 'Pasti' })).not.toBeNull();
  });

  test('renders NutritionMeals without crashing', () => {
    renderWithAuthenticatedTestOwner(<NutritionMeals />);
    screen.getByText(/Cerca Alimento/i);
  });

  test('renders NutritionPlanning without crashing', () => {
    renderWithAuthenticatedTestOwner(<NutritionPlanning />);
    screen.getByText(/Pianificazione Macro/i);
  });
  test('renders CustomFoodForm without crashing', () => {
    const cfData = { name: '', brand: '', unit: 'g', pieceWeight: '', kcal: '', carbs: '', pro: '', fat: '' };
    const setCfDataMock = vi.fn();
    const saveCustomFoodMock = vi.fn();
    const setShowCustomModalMock = vi.fn();
    const { container } = renderWithAuthenticatedTestOwner(
      <CustomFoodForm
        cfData={cfData}
        setCfData={setCfDataMock}
        saveCustomFood={saveCustomFoodMock}
        showCustomModal={true}
        setShowCustomModal={setShowCustomModalMock}
      />
    );
    expect(container.querySelector('#cf-name')).not.toBeNull();
  });

  test('renders SettingsView without crashing', () => {
    renderWithAuthenticatedTestOwner(<SettingsView />);
    screen.getByRole('button', { name: /Account e accesso/i });
  });

  test('renders DataView without crashing', () => {
    renderWithAuthenticatedTestOwner(<DataView />);
    screen.getByText(/Nuova misurazione/i);
  });

  test('renders WorkoutTimer without crashing', () => {
    const { container } = renderWithAuthenticatedTestOwner(
      <WorkoutTimer />
    );
    expect(container.textContent).toMatch(/\d{2}:\d{2}/);
  });

  test('renders MuscleModel without crashing', () => {
    const { container } = renderWithAuthenticatedTestOwner(<MuscleModel selectedMuscles={['chest']} />);
    expect(container.querySelector('svg')).not.toBeNull();
  });

});
