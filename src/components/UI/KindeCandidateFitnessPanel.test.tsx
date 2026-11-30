import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { KindeCandidateFitnessPanel } from './KindeCandidateFitnessPanel';

vi.mock('../../contexts/auth/useKindeCandidateFitnessLifecycle', () => ({
    useKindeCandidateFitnessLifecycle: vi.fn(),
}));
vi.mock('../Home/KindeCandidateHome', () => ({
    KindeCandidateHome: ({ onNavigate, onOpenSettings }: {
        onNavigate: (section: 'training' | 'nutrition') => void;
        onOpenSettings: () => void;
    }) => <div>Riepilogo verificato
        <button onClick={() => onNavigate('nutrition')}>Vai al diario</button>
        <button onClick={onOpenSettings}>Apri impostazioni</button>
    </div>,
}));
vi.mock('../Training/KindeCandidateWorkout', () => ({
    KindeCandidateWorkout: () => <label>Bozza allenamento<input aria-label="Bozza allenamento" /></label>,
}));
vi.mock('../Training/KindeCandidateTrainingHistory', () => ({ KindeCandidateTrainingHistory: () => <div>Storico account</div> }));
vi.mock('../Training/KindeCandidateTrainingCycles', () => ({ KindeCandidateTrainingCycles: () => null }));
vi.mock('../Training/KindeCandidateRoutines', () => ({ KindeCandidateRoutines: () => null }));
vi.mock('../Training/KindeCandidateExercises', () => ({ KindeCandidateExercises: () => null }));
vi.mock('../Nutrition/KindeCandidateNutritionPlanning', () => ({ KindeCandidateNutritionPlanning: () => null }));
vi.mock('../Nutrition/KindeCandidateNutritionMeals', () => ({ KindeCandidateNutritionMeals: () => <div>Diario account</div> }));
vi.mock('../Data/KindeCandidateBiometry', () => ({ KindeCandidateBiometry: () => null }));
vi.mock('../Data/KindeCandidateMeasurements', () => ({ KindeCandidateMeasurements: () => null }));
vi.mock('../Data/KindeCandidateMeasurementHistory', () => ({ KindeCandidateMeasurementHistory: () => null }));
vi.mock('../Data/KindeCandidateSleep', () => ({ KindeCandidateSleep: () => null }));
vi.mock('../Data/KindeCandidateActivity', () => ({ KindeCandidateActivity: () => null }));
vi.mock('../../store/useAppStore', () => ({
    useAppStore: () => { throw new Error('The Kinde navigation must not read guest state'); },
}));

const session = { busy: false, logout: vi.fn() } as unknown as ReturnType<typeof useKindeAccountSession>;
const open = vi.fn().mockResolvedValue(undefined);
const suspend = vi.fn();
const recheck = vi.fn().mockResolvedValue(undefined);
const trustedView = { phase: 'consent-confirmed' };
const ready = {
    phase: 'ready', view: trustedView,
    snapshot: { owner: 'k_account', principal: {}, data: { pendingConflicts: {} } },
    hasPendingJournal: false,
} as unknown as ReturnType<typeof useKindeCandidateFitnessLifecycle>['state'];

function setRealmState(state: ReturnType<typeof useKindeCandidateFitnessLifecycle>['state']) {
    vi.mocked(useKindeCandidateFitnessLifecycle).mockReturnValue({
        state, open, suspend, recheck,
    } as unknown as ReturnType<typeof useKindeCandidateFitnessLifecycle>);
}

describe('Kinde account navigation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setRealmState(ready);
    });

    it('opens the verified Home and navigates without consulting the guest store', () => {
        render(<KindeCandidateFitnessPanel session={session} management={<div>Gestione repliche</div>} />);
        expect(screen.getByText('Riepilogo verificato')).toBeDefined();
        const nav = screen.getByRole('navigation', { name: 'Navigazione principale' });
        expect(within(nav).getByRole('button', { name: 'Home' }).getAttribute('aria-current')).toBe('page');
        fireEvent.click(within(nav).getByRole('button', { name: 'Allenamento' }));
        expect(screen.getByRole('group', { name: 'Sezione allenamento account' })).toBeDefined();
        expect(screen.getByText('Storico account').closest('[aria-label="Sezione allenamento account"]'))
            .toHaveProperty('style.display', 'block');
        const draft = screen.getByRole('textbox', { name: 'Bozza allenamento' });
        fireEvent.change(draft, { target: { value: 'Serie in corso' } });
        fireEvent.click(within(nav).getByRole('button', { name: 'Nutrizione' }));
        expect(screen.getByText('Diario account').closest('[aria-label="Sezione nutrizione account"]'))
            .toHaveProperty('style.display', 'block');
        fireEvent.click(within(nav).getByRole('button', { name: 'Allenamento' }));
        expect(screen.getByRole('textbox', { name: 'Bozza allenamento' })).toBe(draft);
        expect((draft as HTMLInputElement).value).toBe('Serie in corso');
    });

    it('shows account management in Settings and leaves the guest store untouched', () => {
        render(<KindeCandidateFitnessPanel session={session} management={<div>Gestione repliche</div>} />);
        fireEvent.click(screen.getByRole('button', { name: 'Apri impostazioni' }));
        expect(screen.getByRole('heading', { name: 'Impostazioni' })).toBeDefined();
        expect(screen.getByText('Gestione repliche')).toBeDefined();
        expect(screen.getByRole('button', { name: 'Prepara file CSV' })).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: 'Termina sessione TheLogBook' }));
        expect(session.logout).toHaveBeenCalledOnce();
    });

    it('hides health, navigation and Settings during a required receipt recheck', () => {
        const view = render(<KindeCandidateFitnessPanel session={session} management={<div>Gestione repliche</div>} />);
        fireEvent.click(screen.getByRole('button', { name: 'Allenamento' }));
        const draft = screen.getByRole('textbox', { name: 'Bozza allenamento' });
        fireEvent.change(draft, { target: { value: 'Bozza durevole' } });
        setRealmState({ phase: 'recheck-required', view: trustedView } as typeof ready);
        view.rerender(<KindeCandidateFitnessPanel session={session} management={<div>Gestione repliche</div>} />);
        expect(screen.queryByRole('navigation', { name: 'Navigazione principale' })).toBeNull();
        expect(screen.queryByText('Riepilogo verificato')).toBeNull();
        expect(draft.closest('[aria-label="Sezione allenamento account"]'))
            .toHaveProperty('style.display', 'none');
        expect((draft as HTMLInputElement).value).toBe('Bozza durevole');
        fireEvent.click(screen.getByRole('button', { name: 'Verifica salvataggio' }));
        expect(recheck).toHaveBeenCalledOnce();
    });

    it('requires explicit archive opening before exposing the account shell', () => {
        setRealmState({ phase: 'closed' });
        render(<KindeCandidateFitnessPanel session={session} management={<div>Gestione repliche</div>} />);
        expect(screen.queryByRole('navigation', { name: 'Navigazione principale' })).toBeNull();
        expect(screen.queryByText('Riepilogo verificato')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Apri archivio account' }));
        expect(open).toHaveBeenCalledOnce();
    });
});
