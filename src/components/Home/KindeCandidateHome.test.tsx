import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { KindeCandidateFitnessSnapshot } from '../../lib/auth/kindeCandidateFitnessRealm';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { getLocalDateString } from '../../lib/utils/date';
import { KindeCandidateHome } from './KindeCandidateHome';

vi.mock('../../store/useAppStore', () => ({
    useAppStore: () => { throw new Error('Account Home cannot read the guest archive'); },
}));
vi.mock('./widgets/RecoveryBentoCard', () => ({
    default: ({ activePains, onTogglePain }: { activePains: string[]; onTogglePain: (id: string) => void }) => (
        <div>Dolori account: {activePains.join(', ')}
            <button onClick={() => onTogglePain('muscle-1')}>Modifica dolore</button>
        </div>
    ),
}));
vi.mock('../analytics/WeeklyVolumeChart', () => ({ default: () => <div>Volume account</div> }));
vi.mock('../analytics/VolumeCaloriesCorrelationChart', () => ({ default: () => <div>Correlazione account</div> }));

function createRealm(snapshot: KindeCandidateFitnessSnapshot, current = () => true) {
    return {
        state: { phase: 'ready', snapshot },
        submit: vi.fn().mockResolvedValue({ kind: 'cloud-acknowledged' }),
        captureEditWitness: vi.fn(() => ({ owner: snapshot.owner, isCurrent: current })),
    } as unknown as ReturnType<typeof useKindeCandidateFitnessLifecycle>;
}

describe('owner-scoped Kinde Home projection', () => {
    it('shows the complete dashboard from the verified owner and routes into account sections', async () => {
        const today = getLocalDateString();
        const snapshot = {
            owner: 'user:k_' + 'H'.repeat(43), principal: { uid: 'k_' + 'H'.repeat(43), fenceEpoch: 1, healthConsentRevision: 1 },
            data: { nutrition: { [today]: { kcal: 1234, carbs: 135, pro: 90, fat: 34, weight: 78 } } },
        } as unknown as KindeCandidateFitnessSnapshot;
        const onNavigate = vi.fn();
        const onOpenSettings = vi.fn();
        render(<KindeCandidateHome realm={createRealm(snapshot)} onNavigate={onNavigate}
            onOpenSettings={onOpenSettings} />);
        expect(screen.getByText('1234')).toBeDefined();
        expect(screen.getByText('78')).toBeDefined();
        expect(screen.getByText('Dolori account:')).toBeDefined();
        expect(screen.getByText('Trend readiness')).toBeDefined();
        expect(screen.getByText('Trend peso corporeo')).toBeDefined();
        await waitFor(() => expect(screen.getByText('Volume account')).toBeDefined());
        await waitFor(() => expect(screen.getByText('Correlazione account')).toBeDefined());
        fireEvent.click(screen.getByRole('button', { name: 'Nutrizione: apri il diario alimentare' }));
        expect(onNavigate).toHaveBeenCalledWith('nutrition');
        fireEvent.click(screen.getByRole('button', { name: 'Apri impostazioni' }));
        expect(onOpenSettings).toHaveBeenCalledOnce();
    });

    it('routes a completed workout to history rather than a new session', () => {
        const date = getLocalDateString();
        const snapshot = {
            owner: 'user:k_' + 'H'.repeat(43), principal: { uid: 'k_' + 'H'.repeat(43), fenceEpoch: 1, healthConsentRevision: 1 },
            data: { history: [{ id: 'completed', date, exercises: [], routineName: 'Allenamento completato' }] },
        } as unknown as KindeCandidateFitnessSnapshot;
        const onNavigate = vi.fn();
        render(<KindeCandidateHome realm={createRealm(snapshot)} onNavigate={onNavigate} onOpenSettings={vi.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Vai allo storico degli allenamenti' }));
        expect(onNavigate).toHaveBeenCalledWith('training-history');
    });

    it('submits one pain toggle through the fenced account realm, not the guest store', async () => {
        const snapshot = { owner: 'user:k_' + 'H'.repeat(43), principal: { uid: 'k_' + 'H'.repeat(43), fenceEpoch: 1, healthConsentRevision: 1 }, data: { activePains: ['muscle-1'] } } as unknown as KindeCandidateFitnessSnapshot;
        const realm = createRealm(snapshot);
        render(<KindeCandidateHome realm={realm} onNavigate={vi.fn()} onOpenSettings={vi.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Modifica dolore' }));
        await waitFor(() => expect(realm.submit).toHaveBeenCalledExactlyOnceWith({ type: 'active-pains.set', pains: [] }));
    });

    it('refuses a pain toggle if the owner witness was revoked', () => {
        const snapshot = { owner: 'user:k_' + 'H'.repeat(43), principal: { uid: 'k_' + 'H'.repeat(43), fenceEpoch: 1, healthConsentRevision: 1 }, data: { activePains: [] } } as unknown as KindeCandidateFitnessSnapshot;
        const realm = createRealm(snapshot, () => false);
        render(<KindeCandidateHome realm={realm} onNavigate={vi.fn()} onOpenSettings={vi.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Modifica dolore' }));
        expect(realm.submit).not.toHaveBeenCalled();
    });
});
