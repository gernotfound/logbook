import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { createDefaultNutritionPlanning } from '../../../src/lib/nutritionDefaults';
import { planningEditorValues } from '../../../src/lib/nutrition/planningDraft';
import type { KindePlanningDraft } from '../../../src/lib/auth/kindeCandidatePlanningDraft';
import type { KindeCandidateFitnessRealm, KindeCandidateFitnessSnapshot } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import type { useKindeAccountSession } from '../../../src/contexts/auth/useKindeAccountSession';
import { openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { useKindeCandidateFitnessLifecycle } from '../../../src/contexts/auth/useKindeCandidateFitnessLifecycle';
import { KindeCandidateNutritionPlanning } from '../../../src/components/Nutrition/KindeCandidateNutritionPlanning';
import { KindeCandidateJournalStatus } from '../../../src/components/UI/KindeCandidateJournalStatus';
import { registerKindeCandidateFitnessLifecycleFixture, owner, snapshot, confirmed, mockRealm } from './kindeCandidateFitnessLifecycleFixture';


vi.mock('../../../src/lib/auth/kindeCandidateFitnessRealm', () => ({
    openKindeOnlineFitnessRealm: vi.fn(),
}));

registerKindeCandidateFitnessLifecycleFixture();

const planningDraft = (weight: number): KindePlanningDraft => ({
    initial: { values: { ...planningEditorValues(createDefaultNutritionPlanning(), weight), weight }, submitted: false, dirty: false },
    hasRetainedInput: false, write: vi.fn(), matchesBasis: () => true, reviewRecovery: vi.fn(),
    discard: vi.fn(), close: vi.fn(),
});
const unconfirmed = { outcome: { kind: 'local-pending' as const, pendingCount: 1 }, draftCleared: false };

describe('React candidate lifecycle: explicit owner access without promoting Kinde to Account Auth', () => {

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
        const draft = planningDraft(78);
        const reopened = planningDraft(78);
        reopened.initial.values.notes = 'Prova';
        fake.openPlanningDraft.mockResolvedValueOnce(draft).mockResolvedValue(reopened);
        fake.savePlanningDraft.mockResolvedValueOnce(unconfirmed);
        vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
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

        await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Salvataggio online non confermato'));
        expect(draft.write).toHaveBeenLastCalledWith(expect.objectContaining({ onDaysCount: '3', weight: 78, notes: 'Prova' }));
        expect(fake.savePlanningDraft.mock.calls.map(([saved]) => saved)).toEqual([draft]);
        expect(fake.submit).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: 'Salva pianificazione' })).toBeNull();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Verifica salvataggio' })); });
        expect(await screen.findByDisplayValue('Prova')).toBeDefined();
        expect(screen.queryByRole('status')).toBeNull();
        expect(fake.refresh).toHaveBeenCalledTimes(1);
        expect(fake.savePlanningDraft).toHaveBeenCalledTimes(1);
        await act(async () => { rerender(<Candidate session={confirmed(2)} />); });
        expect(screen.queryByRole('status')).toBeNull();
        expect(screen.queryByRole('textbox', { name: /Note/ })).toBeNull();
    });

    it('keeps planning locally pending when D1 has not acknowledged its journal', async () => {
        const draft = planningDraft(78);
        const savePlanningDraft = vi.fn(async () => unconfirmed);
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
            openPlanningDraft: async () => draft, savePlanningDraft,
            captureEditWitness: () => ({ owner, isCurrent: () => true }),
        } as unknown as ReturnType<typeof useKindeCandidateFitnessLifecycle>;

        render(<KindeCandidateNutritionPlanning realm={realm} />);
        fireEvent.change(await screen.findByRole('textbox', { name: /Note/ }), {
            target: { value: 'Solo sul dispositivo' },
        });
        fireEvent.click(screen.getByRole('button', { name: 'Salva pianificazione' }));

        expect(await screen.findByText('Salvataggio online non confermato')).toBeDefined();
        expect(draft.write).toHaveBeenLastCalledWith(expect.objectContaining({ weight: 78, notes: 'Solo sul dispositivo' }));
        expect(savePlanningDraft).toHaveBeenCalledExactlyOnceWith(draft);
    });

    it('never publishes a stale view after a terminal D1 failure', async () => {
        const fake = mockRealm();
        fake.submit.mockRejectedValueOnce(new Error('D1 terminal refusal'));
        vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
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
        expect(openKindeOnlineFitnessRealm).toHaveBeenCalledTimes(2);
        expect(fake.submit).toHaveBeenCalledTimes(1);
    });
});

describe('each account editor reaches only its own archive writer', () => {
    async function opened() {
        const fake = mockRealm();
        vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        await act(async () => { await result.current.open(); });
        const methods = fake as unknown as Record<string, ReturnType<typeof vi.fn>>;
        const hook = () => result.current as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
        const called = () => Object.keys(methods).filter(name => /Draft$/.test(name) && methods[name]!.mock.calls.length);
        return { fake, result, methods, hook, called };
    }

    it.each([
        ['Supplement', []], ['MealPortion', []], ['CustomFood', []], ['Profile', []], ['Planning', []],
        ['Routine', ['r1']], ['Exercise', ['e1']], ['Measurement', ['2026-12-01']], ['Sleep', ['2026-12-01']],
        ['Steps', ['2026-12-01']], ['Cardio', ['2026-12-01', 'c1']], ['Cycle', ['c1']],
        ['Workout', [{ kind: 'free' }, 'raw']], ['HistoryWorkout', ['w1']],
    ] as const)('opens and saves %s', async (name, args) => {
        const { methods, hook, called } = await opened();
        const draft = { close: vi.fn() };
        methods[`open${name}Draft`]!.mockResolvedValue(draft);
        expect(await hook()[`open${name}Draft`]!(...args)).toBe(draft);
        expect(methods[`open${name}Draft`]).toHaveBeenCalledExactlyOnceWith(...args);
        const saved = { outcome: { kind: 'cloud-acknowledged' }, draftCleared: true };
        methods[`save${name}Draft`]!.mockResolvedValue(saved);
        await act(async () => { expect(await hook()[`save${name}Draft`]!(draft)).toBe(saved); });
        expect(methods[`save${name}Draft`]!.mock.calls[0]![0]).toBe(draft);
        expect(called()).toEqual([`open${name}Draft`, `save${name}Draft`]);
    });

    it.each([
        ['saveSupplementIntakeDraft', { kind: 'intake' }], ['removeMealPortionDraft', undefined], ['closeWorkoutDraft', { kind: 'delete' }],
    ])('sends %s with its own choice', async (name, choice) => {
        const { methods, hook, called } = await opened();
        const draft = {};
        methods[name]!.mockResolvedValue({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
        await act(async () => { await hook()[name]!(draft, choice); });
        expect(methods[name]!.mock.calls[0]).toEqual(choice === undefined ? [draft] : [draft, choice]);
        expect(called()).toEqual([name]);
    });

    it('refuses a write whose starting data already changed, and leaves the editor open', async () => {
        const { fake, result } = await opened();
        const patch = { type: 'profile.patch' as const, patch: { height: '181' } };
        await expect(result.current.submit(patch, () => false)).rejects.toThrow();
        expect(fake.submit).not.toHaveBeenCalled();
        expect(result.current.state.phase).toBe('ready');
        const basis = vi.fn(() => true);
        await act(async () => { await result.current.submit(patch, basis); });
        expect(basis).toHaveBeenCalledWith(snapshot.data);
        expect(fake.submit).toHaveBeenCalledExactlyOnceWith(patch, basis);
    });

    it('allows one draft opening at a time', async () => {
        const { fake, result } = await opened();
        let finish!: (draft: never) => void;
        fake.openSleepDraft.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
        const first = result.current.openSleepDraft('2026-12-01');
        await expect(result.current.openStepsDraft('2026-12-01')).rejects.toThrow();
        expect(fake.openStepsDraft).not.toHaveBeenCalled();
        const draft = { close: vi.fn() };
        finish(draft as never);
        expect(await first).toBe(draft);
    });
});
