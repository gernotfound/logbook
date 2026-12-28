import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KindeCandidateFitnessSnapshot } from '../../lib/auth/kindeCandidateFitnessRealm';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { getLocalDateString, shiftDateString } from '../../lib/utils/date';
import { useDialogStore } from '../../store/useDialogStore';
import { KindeCandidateHome } from './KindeCandidateHome';

vi.mock('../../store/useAppStore', () => ({
    useAppStore: () => { throw new Error('Account Home cannot read the guest archive'); },
}));
vi.mock('./widgets/RecoveryBentoCard', () => ({
    default: ({ activePains, muscleColors, onTogglePain }: {
        activePains: string[];
        muscleColors?: Record<string, string>;
        onTogglePain: (id: string) => void;
    }) => (
        <div>Dolori account: {activePains.join(', ')}
            <div data-testid="account-recent-muscles">{Object.keys(muscleColors ?? {}).sort().join(', ')}</div>
            <button onClick={() => onTogglePain('muscle-1')}>Modifica dolore</button>
        </div>
    ),
}));
vi.mock('../analytics/WeeklyVolumeChart', () => ({ default: () => <div>Volume account</div> }));
vi.mock('../analytics/VolumeCaloriesCorrelationChart', () => ({ default: () => <div>Correlazione account</div> }));
vi.mock('./WeightChart', () => ({
    default: ({ chartData }: { chartData: { labels: string[]; values: Array<number | null> } }) => (
        <div>Grafico peso: {chartData.labels.join(',')} | {chartData.values.map(value => value ?? '').join(',')}</div>
    ),
}));

const OWNER = 'user:k_' + 'H'.repeat(43);
const PRINCIPAL = { uid: 'k_' + 'H'.repeat(43), fenceEpoch: 1, healthConsentRevision: 1 };

function createRealm(snapshot: KindeCandidateFitnessSnapshot, current = () => true) {
    return {
        state: { phase: 'ready', snapshot },
        submit: vi.fn().mockResolvedValue({ kind: 'cloud-acknowledged' }),
        captureEditWitness: vi.fn(() => ({ owner: snapshot.owner, isCurrent: current })),
    } as unknown as ReturnType<typeof useKindeCandidateFitnessLifecycle>;
}

function snapshotWith(data: KindeCandidateFitnessSnapshot['data']): KindeCandidateFitnessSnapshot {
    return { owner: OWNER, principal: PRINCIPAL, data } as unknown as KindeCandidateFitnessSnapshot;
}

describe('owner-scoped Kinde Home projection', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('shows the complete dashboard from the verified owner and routes into account sections', async () => {
        const today = getLocalDateString();
        const snapshot = snapshotWith({ nutrition: { [today]: { date: today, kcal: 1234, carbs: 135, pro: 90, fat: 34, weight: 78 } } });
        const onNavigate = vi.fn();
        const onOpenSettings = vi.fn();
        render(<KindeCandidateHome realm={createRealm(snapshot)} onNavigate={onNavigate}
            onOpenSettings={onOpenSettings} />);
        expect(screen.getByText('1234')).toBeDefined();
        expect(screen.getByText('78')).toBeDefined();
        expect(screen.getByText('Dolori account:')).toBeDefined();
        expect(screen.getByText('Andamento readiness')).toBeDefined();
        expect(screen.getByText('Andamento peso corporeo')).toBeDefined();
        await waitFor(() => expect(screen.getByText('Volume account')).toBeDefined());
        await waitFor(() => expect(screen.getByText('Correlazione account')).toBeDefined());
        fireEvent.click(screen.getByRole('button', { name: 'Nutrizione: apri il diario alimentare' }));
        expect(onNavigate).toHaveBeenCalledWith('nutrition');
        fireEvent.click(screen.getByRole('button', { name: 'Apri impostazioni' }));
        expect(onOpenSettings).toHaveBeenCalledOnce();
    });

    it('routes a completed workout to history rather than a new session', () => {
        const date = getLocalDateString();
        const snapshot = snapshotWith({ history: [{ id: 'completed', date, exercises: [], routineName: 'Allenamento completato' }] });
        const onNavigate = vi.fn();
        render(<KindeCandidateHome realm={createRealm(snapshot)} onNavigate={onNavigate} onOpenSettings={vi.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Vai allo storico degli allenamenti' }));
        expect(onNavigate).toHaveBeenCalledWith('training-history');
    });

    it('submits one pain toggle through the fenced account realm, not the guest store', async () => {
        const snapshot = snapshotWith({ activePains: ['muscle-1'] });
        const realm = createRealm(snapshot);
        render(<KindeCandidateHome realm={realm} onNavigate={vi.fn()} onOpenSettings={vi.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Modifica dolore' }));
        await waitFor(() => expect(realm.submit).toHaveBeenCalledExactlyOnceWith({ type: 'active-pains.set', pains: [] }));
    });

    it('keeps a pain when the person changes their mind or the account changes while they decide', async () => {
        const confirm = vi.mocked(useDialogStore.getState().showConfirm);
        let current = true;
        const realm = createRealm(snapshotWith({ activePains: ['muscle-1'] }), () => current);
        render(<KindeCandidateHome realm={realm} onNavigate={vi.fn()} onOpenSettings={vi.fn()} />);
        const press = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Modifica dolore' })); });
        confirm.mockResolvedValueOnce(false);
        await press();
        confirm.mockImplementationOnce(async () => { current = false; return true; });
        await press();
        expect(realm.submit).not.toHaveBeenCalled();
    });

    it('removes only the chosen pain from the list refreshed while the question was open', async () => {
        const confirm = vi.mocked(useDialogStore.getState().showConfirm);
        let answer!: (confirmed: boolean) => void;
        confirm.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
        const realm = createRealm(snapshotWith({ activePains: ['muscle-1'] }));
        const home = (pains: string[]) => <KindeCandidateHome onNavigate={vi.fn()} onOpenSettings={vi.fn()}
            realm={{ ...realm, state: { phase: 'ready', snapshot: snapshotWith({ activePains: pains }) } } as typeof realm} />;
        const { rerender } = render(home(['muscle-1']));
        fireEvent.click(screen.getByRole('button', { name: 'Modifica dolore' }));
        rerender(home(['muscle-1', 'muscle-2']));
        await act(async () => { answer(true); });
        expect(realm.submit).toHaveBeenCalledExactlyOnceWith({ type: 'active-pains.set', pains: ['muscle-2'] });
    });

    it('refuses a pain toggle if the owner witness was revoked', () => {
        const snapshot = snapshotWith({ activePains: [] });
        const realm = createRealm(snapshot, () => false);
        render(<KindeCandidateHome realm={realm} onNavigate={vi.fn()} onOpenSettings={vi.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Modifica dolore' }));
        expect(realm.submit).not.toHaveBeenCalled();
    });

    it('shows the same streak, latest weight and recent muscles as the shared Home formulas', async () => {
        const today = getLocalDateString();
        const yesterday = shiftDateString(today, -1);
        const now = Date.now();
        const snapshot = snapshotWith({
            history: [
                { id: 'today', date: today, globalStartTime: now - 60_000, exercises: [{ exId: 'ex_bench', sessionNote: '', sets: [{ id: 's1', kg: '80', reps: '8' }] }] },
                { id: 'yesterday', date: yesterday, globalStartTime: now - 24 * 60 * 60 * 1000, exercises: [] },
            ],
            library: [{ id: 'ex_bench', name: 'Panca', muscles: ['chest_lower'], secondaryMuscles: [], setsCount: 1, sets: [] }],
            nutrition: {
                [yesterday]: { date: yesterday, kcal: 0, carbs: 0, pro: 0, fat: 0, weight: '79,5' },
                [today]: { date: today, kcal: 0, carbs: 0, pro: 0, fat: 0, weight: '81kg' },
            },
        });
        render(<KindeCandidateHome realm={createRealm(snapshot)} onNavigate={vi.fn()} onOpenSettings={vi.fn()} />);
        expect(screen.getByText('Streak').closest('.home-badge')?.textContent).toContain('2');
        expect(screen.getByText('Ultimo peso').parentElement?.textContent).toContain('79,5');
        expect(screen.getByTestId('account-recent-muscles').textContent).toContain('chest_lower');
        await waitFor(() => expect(screen.getByText(/Grafico peso:/)).toBeDefined());
        expect(screen.getByText(/Grafico peso:/).textContent).toContain('79.5');
    });

    it('updates recent muscles from the clock without rescanning historical workout sets', () => {
        vi.useFakeTimers();
        const now = Date.now();
        const exercises = [{ exId: 'ex_test', sessionNote: '', sets: [{ id: 'set-1', kg: '60', reps: '10' }] }];
        let exerciseReads = 0;
        const oldWorkout = {
            id: 'old-workout',
            globalStartTime: now - 365 * 24 * 60 * 60 * 1000,
            get exercises() { exerciseReads++; return exercises; },
        };
        const upcomingWorkout = {
            id: 'upcoming',
            globalStartTime: now + 30_000,
            exercises,
        };
        const snapshot = snapshotWith({
            library: [{ id: 'ex_test', name: 'Panca', muscles: ['chest_lower'], secondaryMuscles: [], setsCount: 1, sets: [] }],
            history: [oldWorkout, upcomingWorkout],
        });
        render(<KindeCandidateHome realm={createRealm(snapshot)} onNavigate={vi.fn()} onOpenSettings={vi.fn()} />);
        expect(exerciseReads).toBeGreaterThan(0);
        const readsAtInitialRender = exerciseReads;
        expect(screen.getByTestId('account-recent-muscles').textContent).toBe('');

        act(() => { vi.advanceTimersByTime(60_000); });
        expect(screen.getByTestId('account-recent-muscles').textContent).toContain('chest_lower');
        expect(exerciseReads).toBe(readsAtInitialRender);

        act(() => {
            vi.setSystemTime(new Date(now + 73 * 60 * 60 * 1000));
            vi.advanceTimersByTime(60_000);
        });
        expect(screen.getByTestId('account-recent-muscles').textContent).toBe('');
        expect(exerciseReads).toBe(readsAtInitialRender);
    });

    it('rescans muscles and weights only after history, library or nutrition change', () => {
        const today = getLocalDateString();
        const yesterday = shiftDateString(today, -1);
        const exercises = [{ exId: 'ex_bench', sessionNote: '', sets: [{ id: 's1', kg: '70', reps: '8' }] }];
        let exerciseReads = 0;
        const workout = {
            id: 'recent',
            date: yesterday,
            globalStartTime: Date.now() - 24 * 60 * 60 * 1000,
            get exercises() { exerciseReads++; return exercises; },
        };
        const first = snapshotWith({
            history: [workout],
            library: [{ id: 'ex_bench', name: 'Panca', muscles: ['chest_lower'], secondaryMuscles: [], setsCount: 1, sets: [] }],
            nutrition: { [today]: { date: today, kcal: 0, carbs: 0, pro: 0, fat: 0, weight: 80 } },
        });
        const view = render(<KindeCandidateHome realm={createRealm(first)} onNavigate={vi.fn()} onOpenSettings={vi.fn()} />);
        expect(screen.getByTestId('account-recent-muscles').textContent).toContain('chest_lower');
        expect(screen.getByText('80')).toBeDefined();
        const readsAfterFirst = exerciseReads;

        view.rerender(<KindeCandidateHome realm={createRealm(first)} onNavigate={vi.fn()} onOpenSettings={vi.fn()} />);
        expect(exerciseReads).toBe(readsAfterFirst);
        expect(screen.getByText('80')).toBeDefined();

        const updated = snapshotWith({
            history: [workout],
            library: [{ id: 'ex_bench', name: 'Panca', muscles: ['triceps'], secondaryMuscles: [], setsCount: 1, sets: [] }],
            nutrition: { [today]: { date: today, kcal: 0, carbs: 0, pro: 0, fat: 0, weight: 81.2 } },
        });
        view.rerender(<KindeCandidateHome realm={createRealm(updated)} onNavigate={vi.fn()} onOpenSettings={vi.fn()} />);
        expect(exerciseReads).toBeGreaterThan(readsAfterFirst);
        expect(screen.getByTestId('account-recent-muscles').textContent).toContain('triceps');
        expect(screen.getByText('81,2')).toBeDefined();
    });

    it('rebuilds the weight chart when the selected period changes', async () => {
        const today = getLocalDateString();
        const snapshot = snapshotWith({
            nutrition: { [today]: { date: today, kcal: 0, carbs: 0, pro: 0, fat: 0, weight: 77 } },
        });
        render(<KindeCandidateHome realm={createRealm(snapshot)} onNavigate={vi.fn()} onOpenSettings={vi.fn()} />);
        await waitFor(() => expect(screen.getByText(/Grafico peso:/)).toBeDefined());
        const weekChart = screen.getByText(/Grafico peso:/).textContent ?? '';
        fireEvent.click(screen.getByRole('button', { name: '1 mese' }));
        await waitFor(() => expect(screen.getByText(/Grafico peso:/).textContent).not.toBe(weekChart));
        expect(screen.getByRole('button', { name: '1 mese' }).getAttribute('aria-pressed')).toBe('true');
    });
});
