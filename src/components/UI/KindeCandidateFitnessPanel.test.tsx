import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { KindeCandidateFitnessInterruptedError, useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { KindeCandidateFitnessPanel } from './KindeCandidateFitnessPanel';
import * as protocol from '../../lib/auth/accountFitnessProtocol';
import { CloudReplicaCapacityError } from '../../lib/sync/cloudReplicaTransport';

vi.mock(import('../../contexts/auth/useKindeCandidateFitnessLifecycle'), async importOriginal => ({
    ...await importOriginal(),
    useKindeCandidateFitnessLifecycle: vi.fn(),
}));
vi.mock('./KindeCandidateReplicaRegistryPanel', () => ({
    KindeCandidateReplicaRegistryPanel: ({ entryRecovery, onRetirementVerified }: {
        entryRecovery: boolean; onRetirementVerified?: () => void;
    }) => <div data-recovery={String(entryRecovery)}>Registro account verificabile
        <button onClick={onRetirementVerified}>Ritiro verificato</button>
    </div>,
}));
vi.mock('../Home/KindeCandidateHome', () => ({
    KindeCandidateHome: ({ onNavigate, onOpenSettings }: {
        onNavigate: (section: 'training' | 'training-history' | 'nutrition') => void;
        onOpenSettings: () => void;
    }) => <div>Riepilogo verificato
        <button onClick={() => onNavigate('nutrition')}>Vai al diario</button>
        <button onClick={() => onNavigate('training-history')}>Vai allo storico</button>
        <button onClick={onOpenSettings}>Apri impostazioni</button>
    </div>,
}));
vi.mock('../Training/KindeCandidateWorkout', () => ({
    KindeCandidateWorkout: ({ isActive }: { isActive: boolean }) => <label>Bozza allenamento<input aria-label="Bozza allenamento" data-active={String(isActive)} /></label>,
}));
vi.mock('../Training/KindeCandidateTrainingHistory', () => ({ KindeCandidateTrainingHistory: () => <div>Storico account</div> }));
vi.mock('../Training/KindeCandidateTrainingCycles', () => ({ KindeCandidateTrainingCycles: () => <div>Cicli account</div> }));
vi.mock('../Training/KindeCandidateRoutines', () => ({ KindeCandidateRoutines: () => <div>Schede account</div> }));
vi.mock('../Training/KindeCandidateExercises', () => ({ KindeCandidateExercises: () => null }));
vi.mock('../Nutrition/KindeCandidateNutritionPlanning', () => ({ KindeCandidateNutritionPlanning: () => <div>Piano alimentare account</div> }));
vi.mock('../Nutrition/KindeCandidateNutritionMeals', () => ({ KindeCandidateNutritionMeals: () => <div>Diario account</div> }));
vi.mock('../Data/KindeCandidateBiometry', () => ({ KindeCandidateBiometry: () => null }));
vi.mock('../Data/KindeCandidateMeasurements', () => ({ KindeCandidateMeasurementTabs: () => <div>Misure account</div> }));
vi.mock('../Data/KindeCandidateSleep', () => ({ KindeCandidateSleep: () => null }));
vi.mock('../Data/KindeCandidateActivity', () => ({ KindeCandidateActivity: () => <div>Passi account</div> }));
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
    snapshot: { owner: 'user:k_' + 'F'.repeat(43), principal: { uid: 'k_' + 'F'.repeat(43), fenceEpoch: 1, healthConsentRevision: 1 }, data: { pendingConflicts: {} } },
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
        vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
        setRealmState(ready);
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('honors the initial PWA shortcut only after archive verification', async () => {
        setRealmState({ phase: 'closed' });
        const props = { session, management: { account: null, privacy: null, data: null }, autoOpenDiary: true, startupTab: 'nutrition' };
        const { rerender } = render(<KindeCandidateFitnessPanel {...props} />);
        await waitFor(() => expect(open).toHaveBeenCalledOnce());
        expect(screen.queryByRole('navigation')).toBeNull();
        expect(screen.queryByText('Diario account')).toBeNull();
        setRealmState(ready);
        rerender(<KindeCandidateFitnessPanel {...props} />);
        expect(screen.getByRole('button', { name: 'Nutrizione' }).getAttribute('aria-current')).toBe('page');
        expect(screen.getByRole('tab', { name: 'Pasti', selected: true })).toBeDefined();
    });

    it('offers settings rather than obsolete replica recovery when P4 is selected', async () => {
        const selected = vi.spyOn(protocol, 'accountFitnessProtocol').mockReturnValue(4);
        try {
            setRealmState({ phase: 'closed' });
            open.mockRejectedValueOnce(new CloudReplicaCapacityError());
            render(<KindeCandidateFitnessPanel session={session}
                management={{ account: null, privacy: null, data: null }} />);
            fireEvent.click(screen.getByRole('button', { name: 'Apri archivio account' }));
            await waitFor(() => expect(screen.getByRole('button', { name: 'Apri impostazioni e recupero' })).toBeDefined());
            expect(screen.queryByText('Registro account verificabile')).toBeNull();
            expect(screen.queryByText(/limite di cinque/)).toBeNull();
        } finally { selected.mockRestore(); }
    });

    it('opens the recovery data settings directly from the P4 Home', () => {
        const selected = vi.spyOn(protocol, 'accountFitnessProtocol').mockReturnValue(4);
        try {
            if (ready.phase !== 'ready') throw Error('Fixture readiness missing');
            setRealmState({ ...ready, snapshot: { ...ready.snapshot, recoveryCount: 1 } });
            render(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: <div>Recupero verificato</div> }} />);
            fireEvent.click(screen.getByRole('button', { name: 'Recupera modifiche' }));
            expect(screen.getByText('Recupero verificato')).toBeTruthy();
        } finally { selected.mockRestore(); }
    });

    it('keeps the P4 planning instance mounted but hidden during same-realm receipt verification', () => {
        const selected = vi.spyOn(protocol, 'accountFitnessProtocol').mockReturnValue(4);
        try {
            const props = { session, management: { account: null, privacy: null, data: null } };
            const { rerender } = render(<KindeCandidateFitnessPanel {...props} />);
            fireEvent.click(screen.getByRole('button', { name: 'Nutrizione' }));
            fireEvent.click(screen.getByRole('tab', { name: 'Pianificazione' }));
            const planning = screen.getByText('Piano alimentare account');
            setRealmState({ phase: 'opening', view: trustedView } as typeof ready);
            rerender(<KindeCandidateFitnessPanel {...props} />);
            expect(screen.getByText('Piano alimentare account')).toBe(planning);
            expect(planning.closest('[role="tabpanel"]')).toHaveProperty('style.display', 'none');
            setRealmState(ready);
            rerender(<KindeCandidateFitnessPanel {...props} />);
            expect(screen.getByText('Piano alimentare account')).toBe(planning);
            setRealmState({ phase: 'closed' });
            rerender(<KindeCandidateFitnessPanel {...props} />);
            expect(screen.queryByText('Piano alimentare account')).toBeNull();
        } finally { selected.mockRestore(); }
    });

    it('remembers only verified fixed navigation, never a destination from an unopened archive', async () => {
        const remember = vi.fn();
        setRealmState({ phase: 'closed' });
        const props = { session, management: { account: null, privacy: null, data: null }, autoOpenDiary: true,
            startupTab: 'nutrition', onNavigationChange: remember };
        const { rerender } = render(<KindeCandidateFitnessPanel {...props} />);
        await waitFor(() => expect(open).toHaveBeenCalledOnce());
        expect(remember).not.toHaveBeenCalled();
        expect(screen.queryByRole('navigation')).toBeNull();
        setRealmState(ready);
        rerender(<KindeCandidateFitnessPanel {...props} />);
        expect(remember).toHaveBeenCalledWith(expect.objectContaining({ section: 'nutrition', nutritionTab: 'meals' }));
        fireEvent.click(screen.getByRole('tab', { name: 'Alimenti' }));
        expect(remember).toHaveBeenLastCalledWith(expect.objectContaining({ section: 'nutrition', nutritionTab: 'archive', lastDiaryTab: 'archive' }));
        fireEvent.click(screen.getByRole('button', { name: 'Allenamento' }));
        expect(remember).toHaveBeenLastCalledWith(expect.objectContaining({ section: 'training', trainingTab: 'session' }));
    });

    it('restores section and Settings scroll positions and resets a reselected section', () => {
        const original = Object.getOwnPropertyDescriptor(window, 'scrollY');
        const setScroll = (value: number) => Object.defineProperty(window, 'scrollY', { configurable: true, value });
        try {
            render(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: null }} />);
            const nav = screen.getByRole('navigation', { name: 'Navigazione principale' });
            setScroll(125);
            fireEvent.click(within(nav).getByRole('button', { name: 'Allenamento' }));
            expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'instant' });
            setScroll(250);
            fireEvent.click(within(nav).getByRole('button', { name: 'Home' }));
            expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 125, behavior: 'instant' });
            setScroll(125);
            fireEvent.click(within(nav).getByRole('button', { name: 'Allenamento' }));
            expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 250, behavior: 'instant' });
            fireEvent.click(within(nav).getByRole('button', { name: 'Allenamento' }));
            expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'smooth' });
            fireEvent.click(within(nav).getByRole('button', { name: 'Home' }));
            setScroll(75);
            fireEvent.click(screen.getByRole('button', { name: 'Apri impostazioni' }));
            expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'instant' });
            fireEvent.click(screen.getByRole('button', { name: 'Torna alla Home' }));
            expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 75, behavior: 'instant' });
        } finally {
            if (original) Object.defineProperty(window, 'scrollY', original);
            else Reflect.deleteProperty(window, 'scrollY');
        }
    });

    it('opens the verified Home and navigates without consulting the guest store', () => {
        render(<KindeCandidateFitnessPanel session={session} management={{ account: <div>Gestione repliche</div>, privacy: null, data: null }} />);
        expect(screen.getByText('Riepilogo verificato')).toBeDefined();
        expect(document.getElementById('app-container')).not.toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Vai allo storico' }));
        expect(screen.getByRole('tab', { name: 'Storico', selected: true })).toBeDefined();
        fireEvent.click(screen.getByRole('tab', { name: 'Sessione' }));
        const nav = screen.getByRole('navigation', { name: 'Navigazione principale' });
        fireEvent.click(within(nav).getByRole('button', { name: 'Home' }));
        expect(within(nav).getByRole('button', { name: 'Home' }).getAttribute('aria-current')).toBe('page');
        fireEvent.click(within(nav).getByRole('button', { name: 'Allenamento' }));
        expect(screen.getByRole('group', { name: 'Sezione allenamento account' })).toBeDefined();
        expect(screen.getByText('Storico account').closest('[aria-label="Sezione allenamento account"]'))
            .toHaveProperty('style.display', 'block');
        const draft = screen.getByRole('textbox', { name: 'Bozza allenamento' });
        fireEvent.change(draft, { target: { value: 'Serie in corso' } });
        const trainingTabs = screen.getByRole('tablist', { name: 'Sotto-menu Allenamento account' });
        fireEvent.click(within(trainingTabs).getByRole('tab', { name: 'Schede' }));
        expect(screen.getByText('Schede account').closest('[role="tabpanel"]'))
            .toHaveProperty('style.display', 'block');
        expect(draft.closest('[role="tabpanel"]')).toHaveProperty('style.display', 'none');
        expect(draft.getAttribute('data-active')).toBe('false');
        fireEvent.click(within(trainingTabs).getByRole('tab', { name: 'Sessione' }));
        expect(screen.getByRole('textbox', { name: 'Bozza allenamento' })).toBe(draft);
        expect(draft.getAttribute('data-active')).toBe('true');
        fireEvent.click(within(nav).getByRole('button', { name: 'Nutrizione' }));
        expect(draft.getAttribute('data-active')).toBe('false');
        expect(screen.getByText('Diario account').closest('[aria-label="Sezione nutrizione account"]'))
            .toHaveProperty('style.display', 'block');
        fireEvent.click(within(nav).getByRole('button', { name: 'Allenamento' }));
        expect(screen.getByRole('textbox', { name: 'Bozza allenamento' })).toBe(draft);
        expect((draft as HTMLInputElement).value).toBe('Serie in corso');
    });

    it('returns to the default subtab when the selected main section is tapped again', () => {
        render(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: null }} />);
        const nav = screen.getByRole('navigation', { name: 'Navigazione principale' });
        fireEvent.click(within(nav).getByRole('button', { name: 'Allenamento' }));
        const draft = screen.getByRole('textbox', { name: 'Bozza allenamento' });
        fireEvent.change(draft, { target: { value: 'Serie in corso' } });
        fireEvent.click(screen.getByRole('tab', { name: 'Schede' }));
        fireEvent.click(within(nav).getByRole('button', { name: 'Allenamento' }));
        expect(screen.getByRole('tab', { name: 'Sessione', selected: true })).toBeDefined();
        expect(screen.getByRole('textbox', { name: 'Bozza allenamento' })).toBe(draft);
        expect(draft).toHaveProperty('value', 'Serie in corso');

        fireEvent.click(within(nav).getByRole('button', { name: 'Nutrizione' }));
        fireEvent.click(screen.getByRole('tab', { name: 'Pianificazione' }));
        fireEvent.click(within(nav).getByRole('button', { name: 'Nutrizione' }));
        expect(screen.getByRole('tab', { name: 'Pasti', selected: true })).toBeDefined();

        fireEvent.click(within(nav).getByRole('button', { name: 'Dati e statistiche' }));
        fireEvent.click(screen.getByRole('tab', { name: 'Attività' }));
        fireEvent.click(within(nav).getByRole('button', { name: 'Dati e statistiche' }));
        expect(screen.getByRole('tab', { name: 'Misurazioni', selected: true })).toBeDefined();
    });

    it('shows one subpanel per category without remounting the Kinde diary or activity editors', () => {
        render(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: null }} />);
        const nav = screen.getByRole('navigation', { name: 'Navigazione principale' });
        fireEvent.click(within(nav).getByRole('button', { name: 'Nutrizione' }));
        const nutritionTabs = screen.getByRole('tablist', { name: 'Sotto-menu Nutrizione account' });
        expect(within(nutritionTabs).getAllByRole('tab').map(tab => tab.textContent))
            .toEqual(['Pasti', 'Pianificazione', 'Integratori', 'Alimenti', 'Storico']);
        const diary = screen.getByText('Diario account');
        fireEvent.click(within(nutritionTabs).getByRole('tab', { name: 'Pianificazione' }));
        expect(diary.closest('[role="tabpanel"]')).toHaveProperty('style.display', 'none');
        expect(screen.getByText('Piano alimentare account').closest('[role="tabpanel"]'))
            .toHaveProperty('style.display', 'block');
        fireEvent.click(within(nutritionTabs).getByRole('tab', { name: 'Pasti' }));
        expect(screen.getByText('Diario account')).toBe(diary);

        fireEvent.click(within(nav).getByRole('button', { name: 'Dati e statistiche' }));
        const dataTabs = screen.getByRole('tablist', { name: 'Sotto-menu Dati account' });
        const activity = screen.getByText('Passi account');
        fireEvent.click(within(dataTabs).getByRole('tab', { name: 'Attività' }));
        expect(activity.closest('[role="tabpanel"]')).toHaveProperty('style.display', 'block');
        fireEvent.click(within(dataTabs).getByRole('tab', { name: 'Misurazioni' }));
        expect(activity.closest('[role="tabpanel"]')).toHaveProperty('style.display', 'none');
        fireEvent.click(within(dataTabs).getByRole('tab', { name: 'Attività' }));
        expect(screen.getByText('Passi account')).toBe(activity);
    });

    it('shows account management in Settings and leaves the guest store untouched', () => {
        render(<KindeCandidateFitnessPanel session={session} management={{ account: <div>Gestione repliche</div>, privacy: null, data: null }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Apri impostazioni' }));
        expect(screen.getByRole('heading', { name: 'Impostazioni' })).toBeDefined();
        expect(screen.queryByRole('button', { name: 'Prepara file CSV' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Dati e backup/ }));
        expect(screen.getByRole('button', { name: 'Prepara file CSV' })).toBeDefined();
        expect(screen.getByRole('region', { name: 'Condividi con altri atleti' })).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: 'Torna alle impostazioni' }));
        expect(screen.queryByRole('region', { name: 'Condividi con altri atleti' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Account e accesso/ }));
        expect(screen.getByText('Gestione repliche').closest('.settings-detail-stack')).toHaveProperty('style.display', '');
        fireEvent.click(screen.getByRole('button', { name: 'Esci' }));
        expect(session.logout).toHaveBeenCalledOnce();
    });

    it('keeps the active account operation mounted when busy closes the fitness realm', () => {
        const management = { account: <label>Operazione account<input /></label>, privacy: null, data: null };
        const view = render(<KindeCandidateFitnessPanel session={session} management={management} />);
        fireEvent.click(screen.getByRole('button', { name: 'Apri impostazioni' }));
        fireEvent.click(screen.getByRole('button', { name: /Account e accesso/ }));
        const operation = screen.getByRole('textbox', { name: 'Operazione account' });
        fireEvent.change(operation, { target: { value: 'File in elaborazione' } });

        setRealmState({ phase: 'closed' });
        view.rerender(<KindeCandidateFitnessPanel session={{ ...session, busy: true }} management={management} />);
        expect(screen.getByRole('textbox', { name: 'Operazione account' })).toBe(operation);
        expect(screen.queryByRole('navigation', { name: 'Navigazione principale' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Prepara file CSV' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Chiudi archivio account' })).toBeNull();

        view.rerender(<KindeCandidateFitnessPanel session={session} management={management} />);
        expect(screen.getByRole('textbox', { name: 'Operazione account' })).toBe(operation);
        expect(operation).toHaveProperty('value', 'File in elaborazione');
        fireEvent.click(screen.getByRole('button', { name: 'Torna alle impostazioni' }));
        fireEvent.click(screen.getByRole('button', { name: 'Torna alla gestione account' }));
        expect(screen.getByRole('button', { name: 'Apri archivio account' })).toBeDefined();
    });

    it('hides health, navigation and Settings during a required receipt recheck', () => {
        const view = render(<KindeCandidateFitnessPanel session={session} management={{ account: <div>Gestione repliche</div>, privacy: null, data: null }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Allenamento' }));
        const draft = screen.getByRole('textbox', { name: 'Bozza allenamento' });
        fireEvent.change(draft, { target: { value: 'Bozza durevole' } });
        setRealmState({ phase: 'recheck-required', view: trustedView } as typeof ready);
        view.rerender(<KindeCandidateFitnessPanel session={session} management={{ account: <div>Gestione repliche</div>, privacy: null, data: null }} />);
        expect(screen.queryByRole('navigation', { name: 'Navigazione principale' })).toBeNull();
        expect(screen.queryByRole('tablist', { name: 'Sotto-menu Allenamento account' })).toBeNull();
        expect(screen.queryByText('Riepilogo verificato')).toBeNull();
        expect(draft.closest('[aria-label="Sezione allenamento account"]'))
            .toHaveProperty('style.display', 'none');
        expect((draft as HTMLInputElement).value).toBe('Bozza durevole');
        fireEvent.click(screen.getByRole('button', { name: 'Verifica salvataggio' }));
        expect(recheck).toHaveBeenCalledOnce();
    });

    it('shows only the pending receipt status after the offline archive view was lost', () => {
        const view = render(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: null }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Allenamento' }));
        expect(screen.getByRole('textbox', { name: 'Bozza allenamento' })).toBeDefined();
        setRealmState({ phase: 'offline-pending', view: trustedView } as typeof ready);
        view.rerender(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: null }} />);
        expect(screen.getByRole('status').textContent).toBe('Modifiche salvate sul dispositivo. Conferma cloud in attesa.');
        expect(screen.queryByRole('navigation')).toBeNull();
        expect(screen.queryByLabelText('Bozza allenamento')).toBeNull();
        expect(screen.queryByText('Riepilogo verificato')).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Verifica salvataggio' })).toBeNull();
    });

    it('shows the confirmed cloud save and removes editors when the archive needs to be reopened', () => {
        const view = render(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: null }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Allenamento' }));
        expect(screen.getByRole('textbox', { name: 'Bozza allenamento' })).toBeDefined();
        setRealmState({ phase: 'refresh-required', view: trustedView } as typeof ready);
        view.rerender(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: null }} />);
        expect(screen.getByRole('status').textContent).toBe('Salvataggio confermato dal cloud. Riapri l’archivio per continuare.');
        expect(screen.queryByRole('navigation')).toBeNull();
        expect(screen.queryByLabelText('Bozza allenamento')).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Verifica salvataggio' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Torna alla gestione account' }));
        expect(suspend).toHaveBeenCalledOnce();
    });

    it('requests readiness once automatically in the public diary, including StrictMode, without exposing unverified data', async () => {
        setRealmState({ phase: 'closed' });
        const props = { session, management: { account: null, privacy: null, data: null }, autoOpenDiary: true };
        const { rerender } = render(<StrictMode><KindeCandidateFitnessPanel {...props} /></StrictMode>);
        await waitFor(() => expect(open).toHaveBeenCalledOnce());
        expect(screen.queryByRole('navigation', { name: 'Navigazione principale' })).toBeNull();
        expect(screen.queryByText('Riepilogo verificato')).toBeNull();
        setRealmState({ phase: 'opening', view: trustedView } as typeof ready);
        rerender(<StrictMode><KindeCandidateFitnessPanel {...props} /></StrictMode>);
        expect(screen.queryByText('Riepilogo verificato')).toBeNull();
        setRealmState(ready);
        rerender(<StrictMode><KindeCandidateFitnessPanel {...props} /></StrictMode>);
        expect(screen.getByText('Riepilogo verificato')).toBeDefined();
        expect(open).toHaveBeenCalledOnce();
    });

    it('does not automatically open during account work or when the page is hidden or offline', async () => {
        setRealmState({ phase: 'closed' });
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
        const props = { session, management: { account: null, privacy: null, data: null }, autoOpenDiary: true };
        try {
            const { rerender } = render(<KindeCandidateFitnessPanel {...props} />);
            await act(async () => {});
            expect(open).not.toHaveBeenCalled();
            visibility.mockReturnValue('visible');
            online.mockReturnValue(false);
            rerender(<KindeCandidateFitnessPanel {...props} />);
            await act(async () => {});
            expect(open).not.toHaveBeenCalled();
            online.mockReturnValue(true);
            rerender(<KindeCandidateFitnessPanel {...props} session={{ ...session, busy: true }} />);
            await act(async () => {});
            expect(open).not.toHaveBeenCalled();
            rerender(<KindeCandidateFitnessPanel {...props} />);
            await waitFor(() => expect(open).toHaveBeenCalledOnce());
        } finally { visibility.mockRestore(); online.mockRestore(); }
    });

    it('pauses automatic reopening after failure and requires an explicit retry', async () => {
        setRealmState({ phase: 'closed' });
        const pause = vi.fn();
        const props = { session, management: { account: null, privacy: null, data: null }, autoOpenDiary: true, onPauseAutoOpen: pause };
        const { rerender } = render(<KindeCandidateFitnessPanel {...props} />);
        await waitFor(() => expect(open).toHaveBeenCalledOnce());
        setRealmState({ phase: 'unavailable', view: trustedView } as typeof ready);
        rerender(<KindeCandidateFitnessPanel {...props} />);
        await waitFor(() => expect(pause).toHaveBeenCalled());
        expect(screen.queryByRole('navigation')).toBeNull();
        expect(open).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByRole('button', { name: 'Riapri il diario' }));
        expect(suspend).toHaveBeenCalledOnce();
        expect(open).toHaveBeenCalledTimes(2);
    });

    it('opens the registry immediately only after a typed capacity refusal and retains it during account work', async () => {
        setRealmState({ phase: 'closed' });
        open.mockRejectedValueOnce(new CloudReplicaCapacityError());
        const props = { session, management: { account: null, privacy: null, data: null }, autoOpenDiary: true };
        const { rerender } = render(<KindeCandidateFitnessPanel {...props} />);
        await screen.findByText(/limite di cinque registrazioni/);
        expect(screen.getByText('Registro account verificabile').getAttribute('data-recovery')).toBe('true');
        expect(screen.queryByRole('navigation')).toBeNull();
        rerender(<KindeCandidateFitnessPanel {...props} session={{ ...session, busy: true }} />);
        expect(screen.getByText('Registro account verificabile')).toBeDefined();
        expect((screen.getByRole('button', { name: 'Riapri il diario' }) as HTMLButtonElement).disabled).toBe(true);
        rerender(<KindeCandidateFitnessPanel {...props} />);
        fireEvent.click(screen.getByRole('button', { name: 'Riapri il diario' }));
        expect(open).toHaveBeenCalledTimes(2);
        expect(screen.queryByText('Registro account verificabile')).toBeNull();
    });

    it('restores capacity recovery after the previous fitness generation was unmounted without replaying a claim', async () => {
        setRealmState({ phase: 'closed' });
        open.mockRejectedValueOnce(new CloudReplicaCapacityError());
        const pause = vi.fn();
        const props = { session, management: { account: null, privacy: null, data: null }, autoOpenDiary: true, onPauseAutoOpen: pause };
        const first = render(<KindeCandidateFitnessPanel {...props} />);
        await screen.findByText(/limite di cinque registrazioni/);
        expect(pause).toHaveBeenCalledWith('capacity');
        first.unmount();
        render(<KindeCandidateFitnessPanel {...props} autoOpenDiary={false} initialEntryFailure="capacity" />);
        expect(screen.getByText('Registro account verificabile')).toBeDefined();
        expect(screen.queryByRole('button', { name: 'Apri archivio account' })).toBeNull();
        await act(async () => {});
        expect(open).toHaveBeenCalledOnce();
        expect(screen.queryByRole('navigation')).toBeNull();
    });

    it('does not suspend an in-flight readiness again on repeated retry clicks', async () => {
        setRealmState({ phase: 'closed' });
        let finish!: () => void;
        open.mockRejectedValueOnce(new CloudReplicaCapacityError())
            .mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
        render(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: null }} autoOpenDiary />);
        await screen.findByText(/limite di cinque registrazioni/);
        const retry = screen.getByRole('button', { name: 'Riapri il diario' });
        act(() => {
            retry.click();
            retry.click();
        });
        expect(open).toHaveBeenCalledTimes(2);
        expect(suspend).toHaveBeenCalledOnce();
        await act(async () => { finish(); });
    });

    it('retains a real archive failure even if its realm closes before a status render', async () => {
        setRealmState({ phase: 'closed' });
        open.mockRejectedValueOnce(new Error('archive unavailable'));
        const pause = vi.fn();
        render(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: null }}
            autoOpenDiary onPauseAutoOpen={pause} />);
        await screen.findByText(/Impossibile verificare l’archivio/);
        expect(pause).toHaveBeenCalledWith('archive');
    });

    it('does not carry an interrupted observation into the next trusted session', async () => {
        setRealmState({ phase: 'closed' });
        open.mockRejectedValueOnce(new KindeCandidateFitnessInterruptedError());
        const pause = vi.fn();
        const props = { session, management: { account: null, privacy: null, data: null }, autoOpenDiary: true, onPauseAutoOpen: pause };
        const { rerender } = render(<KindeCandidateFitnessPanel {...props} />);
        await waitFor(() => expect(open).toHaveBeenCalledOnce());
        setRealmState({ phase: 'suspended', view: trustedView } as typeof ready);
        rerender(<KindeCandidateFitnessPanel {...props} />);
        expect(screen.getByRole('status', { name: 'Caricamento del diario' })).toBeDefined();
        expect(screen.queryByText(/Impossibile verificare l’archivio/)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Riapri il diario' })).toBeNull();
        expect(pause).not.toHaveBeenCalled();
        expect(open).toHaveBeenCalledOnce();
    });

    it('starts ordinary readiness when the connection returns without a manual action', async () => {
        setRealmState({ phase: 'closed' });
        const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
        try {
            render(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: null }} autoOpenDiary />);
            await act(async () => {});
            expect(open).not.toHaveBeenCalled();
            expect(screen.getByText('In attesa della connessione…')).toBeDefined();
            expect(screen.queryByRole('button', { name: 'Apri archivio account' })).toBeNull();
            online.mockReturnValue(true);
            await act(async () => { window.dispatchEvent(new Event('online')); });
            await waitFor(() => expect(open).toHaveBeenCalledOnce());
        } finally { online.mockRestore(); }
    });

    it('automatically requests fresh readiness after a verified retirement without exposing an unverified Home', async () => {
        setRealmState({ phase: 'closed' });
        open.mockRejectedValueOnce(new CloudReplicaCapacityError());
        const resume = vi.fn();
        const props = { session, management: { account: null, privacy: null, data: null }, autoOpenDiary: true, onResumeAutoOpen: resume };
        const { rerender } = render(<StrictMode><KindeCandidateFitnessPanel {...props} /></StrictMode>);
        await screen.findByText(/limite di cinque registrazioni/);
        fireEvent.click(screen.getByRole('button', { name: 'Ritiro verificato' }));
        await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
        expect(suspend).toHaveBeenCalledOnce();
        expect(resume).toHaveBeenCalled();
        expect(screen.queryByRole('navigation')).toBeNull();
        setRealmState(ready);
        rerender(<StrictMode><KindeCandidateFitnessPanel {...props} /></StrictMode>);
        expect(screen.getByRole('button', { name: 'Home' }).getAttribute('aria-current')).toBe('page');
        expect(open).toHaveBeenCalledTimes(2);
    });

    it('waits for connectivity and foreground before resuming after verified retirement', async () => {
        setRealmState({ phase: 'closed' });
        open.mockRejectedValueOnce(new CloudReplicaCapacityError());
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
        const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
        const props = { session, management: { account: null, privacy: null, data: null }, autoOpenDiary: true };
        try {
            render(<KindeCandidateFitnessPanel {...props} />);
            await screen.findByText(/limite di cinque registrazioni/);
            online.mockReturnValue(false);
            visibility.mockReturnValue('hidden');
            fireEvent.click(screen.getByRole('button', { name: 'Ritiro verificato' }));
            await act(async () => {});
            expect(open).toHaveBeenCalledOnce();
            online.mockReturnValue(true);
            await act(async () => { window.dispatchEvent(new Event('online')); });
            expect(open).toHaveBeenCalledOnce();
            visibility.mockReturnValue('visible');
            await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
            await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
            expect(screen.queryByRole('navigation')).toBeNull();
        } finally { visibility.mockRestore(); online.mockRestore(); }
    });

    it('does not mislabel a generic archive failure as a full registry', async () => {
        setRealmState({ phase: 'closed' });
        open.mockRejectedValueOnce(new Error('unverified'));
        render(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: null }} autoOpenDiary />);
        await screen.findByText(/Impossibile verificare l’archivio/);
        expect(screen.queryByText(/limite di cinque registrazioni/)).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Gestisci registrazioni di sincronizzazione' }));
        expect(screen.getByText('Registro account verificabile')).toBeDefined();
        expect(screen.queryByText(/limite di cinque registrazioni/)).toBeNull();
    });

    it('does not reopen automatically after the user deliberately closes the archive', async () => {
        const pause = vi.fn();
        const props = { session, management: { account: null, privacy: null, data: null }, autoOpenDiary: true, onPauseAutoOpen: pause };
        const { rerender } = render(<KindeCandidateFitnessPanel {...props} />);
        fireEvent.click(screen.getByRole('button', { name: 'Apri impostazioni' }));
        fireEvent.click(screen.getByRole('button', { name: /Account e accesso/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Chiudi archivio account' }));
        expect(pause).toHaveBeenCalledOnce();
        setRealmState({ phase: 'closed' });
        rerender(<KindeCandidateFitnessPanel {...props} />);
        await act(async () => {});
        expect(open).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Apri archivio account' })).toBeDefined();
    });

    it('requires explicit opening in the isolated entry before exposing the account shell', () => {
        setRealmState({ phase: 'closed' });
        render(<KindeCandidateFitnessPanel session={session} management={{ account: <div>Gestione repliche</div>, privacy: null, data: null }} />);
        expect(screen.queryByRole('navigation', { name: 'Navigazione principale' })).toBeNull();
        expect(screen.queryByText('Riepilogo verificato')).toBeNull();
        expect(document.getElementById('app-container')).toBeNull();
        expect(screen.queryByLabelText('Bozza allenamento')).toBeNull();
        expect(screen.queryByText('Gestione repliche')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Apri impostazioni' }));
        fireEvent.click(screen.getByRole('button', { name: /Account e accesso/ }));
        expect(screen.getByText('Gestione repliche').closest('.settings-detail-stack')).toHaveProperty('style.display', '');
        expect(screen.queryByRole('navigation')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Torna alle impostazioni' }));
        fireEvent.click(screen.getByRole('button', { name: 'Torna alla gestione account' }));
        fireEvent.click(screen.getByRole('button', { name: 'Apri archivio account' }));
        expect(open).toHaveBeenCalledOnce();
    });

    it('drops the old workout editor after an explicit close but not during receipt recheck', () => {
        const view = render(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: null }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Allenamento' }));
        const previousDraft = screen.getByRole('textbox', { name: 'Bozza allenamento' });
        fireEvent.change(previousDraft, { target: { value: 'Bozza precedente' } });

        setRealmState({ phase: 'recheck-required', view: trustedView } as typeof ready);
        view.rerender(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: null }} />);
        expect(screen.getByRole('textbox', { name: 'Bozza allenamento', hidden: true })).toBe(previousDraft);

        setRealmState({ phase: 'closed' });
        view.rerender(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: null }} />);
        expect(screen.queryByLabelText('Bozza allenamento')).toBeNull();

        setRealmState(ready);
        view.rerender(<KindeCandidateFitnessPanel session={session} management={{ account: null, privacy: null, data: null }} />);
        const reopenedDraft = screen.getByRole('textbox', { name: 'Bozza allenamento' });
        expect(reopenedDraft).not.toBe(previousDraft);
        expect((reopenedDraft as HTMLInputElement).value).toBe('');
    });
});
