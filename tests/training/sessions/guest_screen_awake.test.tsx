import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import App from '../../../src/App';
import { useAppStore } from '../../../src/store/useAppStore';
import type { WorkoutSession } from '../../../src/types';
import { LEGAL_VERSIONS } from '../../../src/lib/legalVersions';
import { createMockUserData, renderWithReadyGuest } from '../../setup';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';

const workout = (patch: Partial<WorkoutSession> = {}) => ({
    id: 'w1', routineName: 'Spinta', date: '2026-12-28', globalStartTime: Date.now() - 60_000, exercises: [], ...patch,
}) as WorkoutSession;
const diary = (data = {}) => ({ ...createMockUserData(), legalConsent: {
    hasAcceptedTerms: true, hasAcceptedHealthData: true, acceptedAt: '2026-09-30T00:00:00.000Z',
    privacyVersion: LEGAL_VERSIONS.privacy, termsVersion: LEGAL_VERSIONS.terms,
}, ...data });
let held: number;
let asked: number;

beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    await prepareUnlockedTestArchive();
    held = 0;
    asked = 0;
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => {
        held += 1;
        asked += 1;
        return { addEventListener: () => {}, release: async () => { held -= 1; } };
    } } });
});
afterEach(() => {
    Reflect.deleteProperty(navigator, 'wakeLock');
    vi.restoreAllMocks();
});

describe('guest workout and the screen of the device', () => {
    it('keeps the screen on in every page until the workout is over', async () => {
        renderWithReadyGuest(<App />, { localWorkout: workout(), userData: diary() });
        await waitFor(() => expect(held).toBe(1));
        for (const page of ['Allenamento', 'Nutrizione', 'Dati e statistiche', 'Home']) {
            await act(async () => { fireEvent.click(screen.getByRole('button', { name: page })); });
        }
        expect({ held, asked }).toEqual({ held: 1, asked: 1 });
        await act(async () => { useAppStore.setState({ localWorkout: null }); });
        expect(held).toBe(0);
    });

    it('does not hold the screen for a check-in or for an edit of the history', async () => {
        renderWithReadyGuest(<App />, { localWorkout: workout({ globalStartTime: undefined }) });
        await act(async () => { useAppStore.setState({ localWorkout: workout({ isEditingHistory: true }) }); });
        expect(asked).toBe(0);
    });

    it('keeps the screen on for the session suspended under an edit of the history', async () => {
        renderWithReadyGuest(<App />, { localWorkout: workout(),
            userData: diary({ activeWorkout: workout() }) });
        await waitFor(() => expect(held).toBe(1));
        await act(async () => { useAppStore.setState({ localWorkout: workout({ id: 'old', isEditingHistory: true }) }); });
        expect({ held, asked }).toEqual({ held: 1, asked: 1 });
    });
});
