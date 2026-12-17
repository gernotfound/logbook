import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';
import { createDefaultNutritionPlanning } from '../../../src/lib/nutritionDefaults';
import type { KindeCandidateFitnessRealm, KindeCandidateFitnessSnapshot } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import type { useKindeAccountSession } from '../../../src/contexts/auth/useKindeAccountSession';
import { openKindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { useKindeCandidateFitnessLifecycle } from '../../../src/contexts/auth/useKindeCandidateFitnessLifecycle';
import { useKindeCandidateProfile } from '../../../src/hooks/profile/useKindeCandidateProfile';
import { KindeCandidateNutritionPlanning } from '../../../src/components/Nutrition/KindeCandidateNutritionPlanning';
import { KindeCandidateJournalStatus } from '../../../src/components/UI/KindeCandidateJournalStatus';
import { registerKindeCandidateFitnessLifecycleFixture, owner, snapshot, confirmed, mockRealm } from './kindeCandidateFitnessLifecycleFixture';

vi.mock('../../../src/lib/auth/accountFitnessProtocol', () => ({ ACCOUNT_FITNESS_PROTOCOL: 3 }));

vi.mock('../../../src/lib/auth/kindeCandidateFitnessRealm', () => ({
    openKindeCandidateFitnessRealm: vi.fn(),
}));

registerKindeCandidateFitnessLifecycleFixture();

describe('React candidate lifecycle: explicit owner access without promoting Kinde to Firebase Auth', () => {
    it('routes the same biometric editor through the Kinde realm writer, never the legacy store', async () => {
        const fake = mockRealm();
        const edited = { ...snapshot, data: { ...snapshot.data, profile: { height: '191' } } };
        fake.snapshot.mockReturnValueOnce(snapshot).mockReturnValueOnce(edited);
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => {
            const lifecycle = useKindeCandidateFitnessLifecycle({ session, enabled: true });
            const profile = useKindeCandidateProfile(lifecycle);
            return { lifecycle, profile };
        });
        expect(result.current.profile.height).toBe('');
        await act(async () => { await result.current.lifecycle.open(); });
        expect(result.current.profile.height).toBe('180');
        act(() => { result.current.profile.setHeight('191'); });
        await act(async () => { await result.current.profile.handleSaveProfile(); });
        expect(fake.submit).toHaveBeenCalledExactlyOnceWith({
            type: 'profile.patch',
            patch: { height: '191' },
        });
        expect(result.current.profile.height).toBe('191');
        expect(authenticatedIdentitySource.hasReader()).toBe(false);
    });

    it('keeps a locally durable Kinde edit distinct from cloud ACK until trusted reconciliation', async () => {
        const fake = mockRealm();
        fake.submit.mockResolvedValueOnce({ kind: 'local-pending', pendingCount: 1 } as never);
        const edited = { ...snapshot, data: { ...snapshot.data, profile: { height: '192' } } };
        fake.snapshot.mockReturnValueOnce(snapshot)
            .mockReturnValueOnce(edited);
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => {
            const lifecycle = useKindeCandidateFitnessLifecycle({ session, enabled: true });
            const profile = useKindeCandidateProfile(lifecycle);
            return { lifecycle, profile };
        });
        await act(async () => { await result.current.lifecycle.open(); });
        act(() => { result.current.profile.setHeight('192'); });
        await act(async () => { await result.current.profile.handleSaveProfile(); });
        expect(fake.submit).toHaveBeenCalledTimes(1);
        expect(result.current.lifecycle.state.phase).toBe('recheck-required');
        expect(result.current.profile.height).toBe('');
        await act(async () => { await result.current.lifecycle.recheck(); });
        expect(fake.refresh).toHaveBeenCalledTimes(1);
        expect(fake.submit).toHaveBeenCalledTimes(1);
        expect(result.current.profile.height).toBe('192');
    });

    it('does not send a biometric draft from an obsolete account observer', async () => {
        const fake = mockRealm();
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const { result, rerender } = renderHook(
            ({ session }) => {
                const lifecycle = useKindeCandidateFitnessLifecycle({ session, enabled: true });
                const profile = useKindeCandidateProfile(lifecycle);
                return { lifecycle, profile };
            },
            { initialProps: { session: confirmed(1) } },
        );
        await act(async () => { await result.current.lifecycle.open(); });
        act(() => { result.current.profile.setHeight('193'); });
        expect(result.current.profile.height).toBe('193');
        rerender({ session: confirmed(2) });
        expect(result.current.profile.height).toBe('');
        await act(async () => { await result.current.profile.handleSaveProfile(); });
        expect(fake.submit).not.toHaveBeenCalled();
        expect(fake.close).toHaveBeenCalledTimes(1);
        expect(authenticatedIdentitySource.readUid()).toBeNull();
    });

    it('edits and reconciles nutrition planning through the Kinde realm without a legacy writer', async () => {
        const fake = mockRealm();
        const withWeight = { ...snapshot, data: {
            ...snapshot.data,
            nutrition: { '2026-11-20': { date: '2026-11-20', weight: 78, kcal: 0, carbs: 0, pro: 0, fat: 0 } },
        } };
        const saved = { ...withWeight, data: { ...withWeight.data, nutritionPlanning: {
            ...createDefaultNutritionPlanning(), onDaysCount: 3, weight: 78, notes: 'Prova',
        } } };
        fake.snapshot.mockReturnValueOnce(withWeight).mockReturnValueOnce(saved);
        fake.submit.mockResolvedValueOnce({ kind: 'local-pending', pendingCount: 1 } as never);
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        function Candidate({ session }: { session: ReturnType<typeof useKindeAccountSession> }) {
            const realm = useKindeCandidateFitnessLifecycle({ session, enabled: true });
            return <>
                <button type="button" onClick={realm.open}>Apri account</button>
                {realm.state.phase === 'recheck-required' && (
                    <button type="button" onClick={realm.recheck}>Verifica salvataggio</button>
                )}
                <KindeCandidateJournalStatus state={realm.state} />
                {realm.state.phase === 'ready' && <KindeCandidateNutritionPlanning realm={realm} />}
            </>;
        }
        const { rerender } = render(<Candidate session={confirmed(1)} />);
        expect(screen.queryByRole('button', { name: 'Salva pianificazione' })).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Apri account' })); });
        fireEvent.change(await screen.findByLabelText(/Giorni ON/), { target: { value: '3' } });
        fireEvent.change(screen.getByRole('textbox', { name: /Note/ }), { target: { value: 'Prova' } });
        fireEvent.click(screen.getByRole('button', { name: 'Salva pianificazione' }));

        await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Conferma cloud in attesa'));
        expect(fake.submit).toHaveBeenCalledExactlyOnceWith({
            type: 'nutrition-planning.replace',
            value: expect.objectContaining({ onDaysCount: 3, weight: 78, notes: 'Prova' }),
            origin: 'user-edited',
        });
        expect(screen.queryByRole('button', { name: 'Salva pianificazione' })).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Verifica salvataggio' })); });
        expect(await screen.findByDisplayValue('Prova')).toBeDefined();
        expect(screen.queryByRole('status')).toBeNull();
        expect(fake.refresh).toHaveBeenCalledTimes(1);
        expect(fake.submit).toHaveBeenCalledTimes(1);
        await act(async () => { rerender(<Candidate session={confirmed(2)} />); });
        expect(screen.queryByRole('status')).toBeNull();
        expect(screen.queryByRole('textbox', { name: /Note/ })).toBeNull();
        expect(authenticatedIdentitySource.hasReader()).toBe(false);
    });

    it('keeps planning locally pending when D1 has not acknowledged its journal', async () => {
        const pendingSubmit = vi.fn(async () => ({ kind: 'local-pending' as const, pendingCount: 1 }));
        const localSnapshot: KindeCandidateFitnessSnapshot = {
            ...snapshot,
            data: {
                ...snapshot.data,
                nutrition: { '2026-11-20': {
                    date: '2026-11-20', weight: 78, kcal: 0, carbs: 0, pro: 0, fat: 0,
                } },
            },
        };
        // Hold the verified realm open to inspect the editor's own receipt status.
        // The parent lifecycle independently covers its unmount/recheck transition.
        const realm = {
            state: { phase: 'ready', view: confirmed().view, snapshot: localSnapshot, hasPendingJournal: false },
            submit: pendingSubmit,
            captureEditWitness: () => ({ owner, isCurrent: () => true }),
        } as unknown as ReturnType<typeof useKindeCandidateFitnessLifecycle>;

        render(<KindeCandidateNutritionPlanning realm={realm} />);
        fireEvent.change(screen.getByRole('textbox', { name: /Note/ }), {
            target: { value: 'Solo sul dispositivo' },
        });
        fireEvent.click(screen.getByRole('button', { name: 'Salva pianificazione' }));

        expect(await screen.findByText('Pianificazione salvata sul dispositivo. Conferma cloud in attesa.')).toBeDefined();
        expect(pendingSubmit).toHaveBeenCalledExactlyOnceWith({
            type: 'nutrition-planning.replace',
            value: expect.objectContaining({ weight: 78, notes: 'Solo sul dispositivo' }),
            origin: 'user-edited',
        });
    });

    it('never publishes a stale view after a terminal D1 failure', async () => {
        const fake = mockRealm();
        fake.submit.mockRejectedValueOnce(new Error('D1 terminal refusal'));
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({
            session, enabled: true,
        }));
        await act(async () => { await result.current.open(); });
        await act(async () => {
            await expect(result.current.submit({ type: 'profile.patch', patch: { height: '182' } }))
                .rejects.toThrow('D1 terminal refusal');
        });
        expect(result.current.state.phase).toBe('unavailable');
        expect(fake.close).toHaveBeenCalledTimes(1);
        await act(async () => { await result.current.open(); });
        expect(result.current.state.phase).toBe('ready');
        expect(openKindeCandidateFitnessRealm).toHaveBeenCalledTimes(2);
        expect(fake.submit).toHaveBeenCalledTimes(1);
        expect(authenticatedIdentitySource.hasReader()).toBe(false);
    });
});
