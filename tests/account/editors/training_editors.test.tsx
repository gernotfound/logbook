import { useLayoutEffect, type JSXElementConstructor, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KindeCandidateExercises } from '../../../src/components/Training/KindeCandidateExercises';
import { KindeCandidateRoutines } from '../../../src/components/Training/KindeCandidateRoutines';
import { KindeCandidateTrainingHistory } from '../../../src/components/Training/KindeCandidateTrainingHistory';
import { KindeDraftDiscarded } from '../../../src/lib/auth/kindeCandidateCatalogDraft';
import { KindeCandidateTrainingCycles } from '../../../src/components/Training/KindeCandidateTrainingCycles';
import { CycleEditor } from '../../../src/components/Training/planning/CycleEditor';
import { KindeHistoryWorkoutEditor } from '../../../src/components/Training/KindeHistoryWorkoutEditor';
import { KindeExerciseEditor } from '../../../src/components/Training/exercises/KindeExerciseEditor';
import { KindeRoutineEditor } from '../../../src/components/Training/routines/KindeRoutineEditor';
import type { KindeHistoryWorkoutEdit } from '../../../src/lib/auth/kindeCandidateHistoryWorkoutDraft';
import { initialCycleForm } from '../../../src/lib/trainingCycleForm';
import type { Exercise, TrainingCycle, WorkoutRoutine } from '../../../src/types';
import { accountRealm, confirmed, deferred, deviceDraft, dialogs, type Realm } from './accountEditorFixture';

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
let dialog: ReturnType<typeof dialogs>;
beforeEach(() => { dialog = dialogs(); });
afterEach(cleanup);

const bench: Exercise = { id: 'bench', name: 'Panca piana', muscles: ['petto'], setsCount: 0, sets: [], trackingType: 'weight_reps' };
const routine: WorkoutRoutine = {
    id: 'r1', name: 'Spinta', exercises: [{ exId: 'bench', setsCount: 3 }],
};
const cycle: TrainingCycle = {
    id: 'c1', name: 'Blocco A', startDate: '2026-11-02', endDate: '2026-11-29', durationWeeks: 4, sessionsPerWeek: 1,
    routines: [{ routineId: 'r1', frequencyPerWeek: 1 }], progressionMode: 'sequential', createdAt: 1, isActive: true,
} as TrainingCycle;

describe('an exercise, routine or past workout left halfway', () => {
    const slotOf = (key: string) => `logbook:v2:user:k_${'X'.repeat(43)}:sealed:${key}`;
    afterEach(() => localStorage.clear());

    it.each([
        ['draft_exercise', 'openExerciseDraft', KindeCandidateExercises, 'Hai lasciato a metà un esercizio: non è ancora salvato.'],
        ['draft_routine', 'openRoutineDraft', KindeCandidateRoutines, 'Hai lasciato a metà una scheda: non è ancora salvata.'],
    ] as const)('is offered again (%s)', async (key, method, Page, text) => {
        const open = vi.fn().mockRejectedValue(new Error('locked'));
        const { realm } = accountRealm({ library: [bench], routines: [routine] }, { [method]: open });
        const { unmount } = render(<Page realm={realm} />);
        expect(screen.queryByRole('button', { name: 'Riprendi' })).toBeNull();
        unmount();
        localStorage.setItem(slotOf(key), 'sealed');
        render(<Page realm={realm} />);
        expect(screen.getByText(text)).toBeDefined();
        await act(async () => { fireEvent.click(button('Riprendi')); });
        expect(open).toHaveBeenCalledExactlyOnceWith(undefined);
    });

    it('is no longer offered once the workout was deleted elsewhere', async () => {
        const slot = slotOf('draft:history-workout');
        localStorage.setItem(slot, 'sealed');
        const openHistoryWorkoutDraft = vi.fn(async () => { localStorage.removeItem(slot); throw new KindeDraftDiscarded(); });
        const { realm } = accountRealm({ library: [], history: [] }, { openHistoryWorkoutDraft });
        render(<KindeCandidateTrainingHistory realm={realm} />);
        await act(async () => { fireEvent.click(button('Riprendi')); });
        expect(screen.queryByRole('button', { name: 'Riprendi' })).toBeNull();
        expect(dialog.alert).not.toHaveBeenCalled();
    });
});

describe.each(['Chiudi', 'Annulla'])('leaving a form with «%s»', leave => {
    const LEAVE = ['Vuoi uscire senza salvare? Quello che hai scritto andrà perso.', 'Uscire senza salvare',
        { confirm: 'Esci', cancel: 'Continua a scrivere' }] as const;
    const emptyExercise = { name: '', notes: '', trackingType: 'weight_reps', isBodyweight: false, equipmentWeight: '',
        selectedMuscles: [], secondaryMuscles: [] };
    const benchValues = { ...emptyExercise, name: 'Panca piana', selectedMuscles: [{ id: 'petto', name: 'Petto' }] };
    const forms = {
        esercizio: { Page: KindeCandidateExercises, open: 'openExerciseDraft', create: 'Crea esercizio', name: 'Nome esercizio',
            fresh: { editingId: null, values: emptyExercise },
            edited: { editingId: 'bench', values: benchValues },
            typed: { editingId: 'bench', values: { ...benchValues, notes: 'Sedile 4' } } },
        scheda: { Page: KindeCandidateRoutines, open: 'openRoutineDraft', create: 'Crea scheda', name: 'Nome scheda',
            fresh: { editing: false, routineId: 'new', name: '', exercises: [] },
            edited: { editing: true, routineId: 'r1', name: 'Spinta', exercises: routine.exercises },
            typed: { editing: true, routineId: 'r1', name: 'Spinta', exercises: [{ exId: 'bench', setsCount: 4 }] } },
        ciclo: { Page: KindeCandidateTrainingCycles, open: 'openCycleDraft', create: 'Crea ciclo', name: 'Nome ciclo',
            fresh: { cycle: null, values: initialCycleForm() },
            edited: { cycle, values: initialCycleForm(cycle) },
            typed: { cycle, values: { ...initialCycleForm(cycle), notes: 'Scarico' } } },
    } as const;
    async function show(kind: keyof typeof forms, state: 'fresh' | 'edited' | 'typed') {
        const { Page, open, create, name } = forms[kind];
        const draft = deviceDraft({ submitted: false, ...forms[kind][state] });
        const account = accountRealm({ library: [bench], routines: [routine], trainingCycles: [cycle], activeCycleId: 'c1', history: [] },
            { [open]: vi.fn(async () => draft) });
        render(<Page realm={account.realm} />);
        await act(async () => { fireEvent.click(button(create)); });
        return { ...account, draft, field: () => screen.queryByLabelText<HTMLInputElement>(name) };
    }
    const close = () => act(async () => { fireEvent.click(button(leave)); });

    describe.each(['esercizio', 'scheda', 'ciclo'] as const)('%s', kind => {
        it.each(['fresh', 'edited'] as const)('closes at once when nothing was written (%s)', async state => {
            const { draft, field } = await show(kind, state);
            await close();
            expect(dialog.confirm).not.toHaveBeenCalled();
            expect(draft.discard).toHaveBeenCalledOnce();
            expect(field()).toBeNull();
        });

        it('asks before dropping what was written, and stays when the person goes on writing', async () => {
            const { draft, field } = await show(kind, 'fresh');
            fireEvent.change(field()!, { target: { value: 'Nuovo' } });
            dialog.confirm.mockResolvedValueOnce(false);
            await close();
            expect(dialog.confirm).toHaveBeenCalledExactlyOnceWith(...LEAVE);
            expect(draft.discard).not.toHaveBeenCalled();
            expect(field()!.value).toBe('Nuovo');
            await close();
            expect(draft.discard).toHaveBeenCalledOnce();
            expect(field()).toBeNull();
        });

        it('asks also for what was written before resuming', async () => {
            await show(kind, 'typed');
            await close();
            expect(dialog.confirm).toHaveBeenCalledExactlyOnceWith(...LEAVE);
        });

        it('keeps the copy when the session ends while the question is open', async () => {
            const { draft, field, endSession } = await show(kind, 'fresh');
            fireEvent.change(field()!, { target: { value: 'Nuovo' } });
            const answer = deferred<boolean>();
            dialog.confirm.mockReturnValueOnce(answer.promise);
            await close();
            endSession();
            await act(async () => { answer.resolve(true); });
            expect(draft.discard).not.toHaveBeenCalled();
            expect(draft.close).toHaveBeenCalled();
        });
    });
});

describe('account training cycles', () => {
    function fixture(initial: Record<string, unknown> = {}, trainingCycles = [cycle]) {
        const draft = deviceDraft({ cycle, values: initialCycleForm(cycle), submitted: false, ...initial });
        const openCycleDraft = vi.fn(async (_id?: string) => draft);
        const saveCycleDraft = vi.fn(async (_draft: unknown): Promise<unknown> => confirmed);
        const account = accountRealm({ trainingCycles, activeCycleId: 'c1', routines: [routine], library: [bench], history: [] },
            { openCycleDraft, saveCycleDraft });
        return { ...account, draft, openCycleDraft, saveCycleDraft };
    }
    async function openEditor(realm: Realm) {
        render(<KindeCandidateTrainingCycles realm={realm} />);
        fireEvent.click(button('Crea ciclo'));
        await screen.findByLabelText(/^Nome/);
    }

    it('keeps the typed values when the save fails, then closes after a confirmed retry', async () => {
        const { realm, draft, saveCycleDraft } = fixture();
        saveCycleDraft.mockRejectedValueOnce(new Error('offline'));
        await openEditor(realm);
        fireEvent.change(screen.getByLabelText(/^Nome/), { target: { value: 'Blocco B' } });
        expect(draft.write).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Blocco B' }));
        fireEvent.click(button('Salva modifiche'));
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Il salvataggio online non è confermato. Quello che hai scritto resta su questo dispositivo: riprova.'));
        expect(screen.getByLabelText<HTMLInputElement>(/^Nome/).value).toBe('Blocco B');
        await waitFor(() => expect(button('Salva modifiche').disabled).toBe(false));
        fireEvent.click(button('Salva modifiche'));
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Salva modifiche' })).toBeNull());
        expect(saveCycleDraft).toHaveBeenCalledTimes(2);
    });

    it('closes without cancelling after a failed save', async () => {
        const { realm, draft, saveCycleDraft } = fixture();
        saveCycleDraft.mockRejectedValueOnce(new Error('offline'));
        await openEditor(realm);
        await act(async () => { fireEvent.click(button('Salva modifiche')); });
        expect(screen.queryByRole('button', { name: 'Annulla' })).toBeNull();
        fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' })[1]!);
        expect(draft.close).toHaveBeenCalledOnce();
        expect(draft.discard).not.toHaveBeenCalled();
    });

    it('stops editing and saving after the session ended', async () => {
        const { realm, draft, saveCycleDraft, endSession } = fixture();
        await openEditor(realm);
        endSession();
        fireEvent.change(screen.getByLabelText(/^Nome/), { target: { value: 'Altro' } });
        expect(draft.write).not.toHaveBeenCalled();
        expect(screen.getByLabelText<HTMLInputElement>(/^Nome/).value).toBe('Blocco A');
        expect(saveCycleDraft).not.toHaveBeenCalled();
    });

    it('releases a draft that finishes opening after the session ended', async () => {
        const { realm, draft, openCycleDraft, endSession } = fixture();
        const opening = deferred<typeof draft>();
        openCycleDraft.mockReturnValueOnce(opening.promise);
        render(<KindeCandidateTrainingCycles realm={realm} />);
        fireEvent.click(button('Crea ciclo'));
        endSession();
        await act(async () => { opening.resolve(draft); });
        expect(draft.close).toHaveBeenCalledOnce();
        expect(screen.queryByLabelText(/^Nome/)).toBeNull();
    });

    it('cancels at once, and closes with the copy kept when the device refuses', async () => {
        const { realm, draft } = fixture();
        await openEditor(realm);
        fireEvent.click(button('Annulla'));
        expect(draft.discard).toHaveBeenCalledOnce();
        expect(dialog.confirm).not.toHaveBeenCalled();
        expect(screen.queryByLabelText(/^Nome/)).toBeNull();
        draft.discard.mockImplementationOnce(() => { throw new Error('locked'); });
        fireEvent.click(button('Crea ciclo'));
        await screen.findByLabelText(/^Nome/);
        fireEvent.click(button('Chiudi'));
        expect(draft.close).toHaveBeenCalledOnce();
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('L’annullamento non è riuscito: quello che hai scritto è ancora su questo dispositivo. Riprova.');
        expect(screen.queryByLabelText(/^Nome/)).toBeNull();
    });

    it('closes when «Annulla» is pressed as soon as the form appears', () => {
        // Runs in the commit that shows the form, before any deferred effect.
        function CancelAtFirstPaint({ children }: { children: ReactNode }) {
            useLayoutEffect(() => { fireEvent.click(button('Annulla')); }, []);
            return children;
        }
        const onCancel = vi.fn();
        render(<CancelAtFirstPaint><CycleEditor initialCycle={cycle} routines={[routine]} onSave={vi.fn()} onCancel={onCancel} /></CancelAtFirstPaint>);
        expect(onCancel).toHaveBeenCalledOnce();
    });

    it('keeps the copy when the device refused the last change', async () => {
        const { realm, draft } = fixture();
        await openEditor(realm);
        draft.write.mockImplementation(() => { throw new Error('quota'); });
        fireEvent.change(screen.getByLabelText(/^Nome/), { target: { value: 'Blocco B' } });
        expect(screen.queryByRole('button', { name: 'Annulla' })).toBeNull();
        fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' })[1]!);
        expect(draft.close).toHaveBeenCalledOnce();
        expect(draft.discard).not.toHaveBeenCalled();
        expect(button('Crea ciclo')).toBeDefined();
    });

    it('offers a cycle left on the device again', async () => {
        const { realm, openCycleDraft } = fixture();
        const slot = `logbook:v2:user:k_${'X'.repeat(43)}:sealed:draft_training_cycle`;
        localStorage.setItem(slot, 'sealed');
        try {
            render(<KindeCandidateTrainingCycles realm={realm} />);
            expect(screen.getByText('Hai lasciato a metà un ciclo: non è ancora salvato.')).toBeDefined();
            await act(async () => { fireEvent.click(button('Riprendi')); });
            expect(openCycleDraft).toHaveBeenCalledExactlyOnceWith(undefined);
            expect(screen.getByLabelText(/^Nome/)).toBeDefined();
        } finally { localStorage.removeItem(slot); }
    });

    async function chooseCycleAction(name: string) {
        fireEvent.click(screen.getAllByRole('button', { name: /^(Azioni|Opzioni|Menu)/ })[0]);
        await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name })); });
    }

    it('removes the displayed cycle only after confirmation', async () => {
        const { realm, submit } = fixture();
        render(<KindeCandidateTrainingCycles realm={realm} />);
        dialog.confirm.mockResolvedValueOnce(false);
        await chooseCycleAction('Elimina');
        expect(submit).not.toHaveBeenCalled();
        await chooseCycleAction('Elimina');
        expect(submit).toHaveBeenCalledExactlyOnceWith({ type: 'training-cycle.remove', expected: cycle, expectedActiveId: 'c1' });
    });

    it('does not remove a cycle when the session ends during confirmation', async () => {
        const { realm, submit, endSession } = fixture();
        const answer = deferred<boolean>();
        dialog.confirm.mockReturnValueOnce(answer.promise);
        render(<KindeCandidateTrainingCycles realm={realm} />);
        await chooseCycleAction('Elimina');
        endSession();
        await act(async () => { answer.resolve(true); });
        expect(submit).not.toHaveBeenCalled();
    });

    it('duplicates with a new identity and reports a refusal', async () => {
        const { realm, submit } = fixture();
        submit.mockRejectedValueOnce(new Error('conflict'));
        render(<KindeCandidateTrainingCycles realm={realm} />);
        await chooseCycleAction('Duplica');
        const operation = submit.mock.calls[0][0] as { type: string; source: unknown; id: string };
        expect(operation).toMatchObject({ type: 'training-cycle.duplicate', source: cycle });
        expect(operation.id).not.toBe('c1');
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Non è certo che il ciclo sia stato duplicato. Controlla prima di riprovare.');
    });

    it('opens the chosen cycle', async () => {
        const { realm, openCycleDraft } = fixture();
        openCycleDraft.mockRejectedValueOnce(new Error('locked'));
        render(<KindeCandidateTrainingCycles realm={realm} />);
        await chooseCycleAction('Modifica');
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Non è stato possibile aprire il ciclo. Potresti averne già uno lasciato a metà: premi «Riprendi» o «Crea» per ritrovarlo.');
        await chooseCycleAction('Modifica');
        expect(openCycleDraft).toHaveBeenLastCalledWith('c1');
        expect(screen.getByLabelText<HTMLInputElement>(/^Nome/).value).toBe('Blocco A');
    });

    it('switches off the active cycle only after confirmation', async () => {
        const { realm, submit } = fixture();
        render(<KindeCandidateTrainingCycles realm={realm} />);
        dialog.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(button('Disattiva ciclo')); });
        expect(submit).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(button('Disattiva ciclo')); });
        expect(submit).toHaveBeenCalledExactlyOnceWith({ type: 'active-cycle.switch', id: null, expectedActiveId: 'c1' });
    });

    it('activates another cycle against the one shown as active', async () => {
        const { realm, submit } = fixture({}, [cycle, { ...cycle, id: 'c2', name: 'Blocco B', isActive: false }]);
        render(<KindeCandidateTrainingCycles realm={realm} />);
        fireEvent.click(button(/Blocco B/));
        await act(async () => { fireEvent.click(button('Imposta come ciclo attivo')); });
        expect(submit).toHaveBeenCalledExactlyOnceWith({ type: 'active-cycle.switch', id: 'c2', expectedActiveId: 'c1' });
        expect(dialog.confirm).not.toHaveBeenCalled();
    });
});

describe('account routine draft editor', () => {
    function setup(initial: Record<string, unknown> = {}) {
        let current = true;
        const draft = deviceDraft({ name: 'Spinta', exercises: routine.exercises, editing: true, routineId: 'r1', submitted: false, ...initial });
        const onClose = vi.fn();
        const onSave = vi.fn(async () => {});
        render(<KindeRoutineEditor draft={draft as unknown as Parameters<typeof KindeRoutineEditor>[0]['draft']}
            library={[bench, { ...bench, id: 'squat', name: 'Squat' }]} routines={[routine]} isCurrent={() => current} onClose={onClose} onSave={onSave} />);
        return { draft, onClose, onSave, endSession: () => { current = false; } };
    }
    const name = () => screen.getByLabelText<HTMLInputElement>('Nome scheda');

    it('keeps the last stored name when the device refuses a keystroke and blocks saving', async () => {
        const { draft, onSave } = setup();
        draft.write.mockImplementation(() => { throw new Error('quota'); });
        fireEvent.change(name(), { target: { value: 'Tirata' } });
        expect(screen.getByRole('alert').textContent).toContain('Quello che hai scritto è su questo dispositivo');
        expect(name().value).toBe('Spinta');
        await act(async () => { fireEvent.click(button('Salva modifiche')); });
        expect(onSave).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: 'Annulla' })).toBeNull();
        fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' })[1]!);
        expect(draft.discard).not.toHaveBeenCalled();
        expect(draft.close).toHaveBeenCalledOnce();
    });

    it('explains an unnamed routine instead of saving it', async () => {
        const { onSave } = setup({ name: '' });
        await act(async () => { fireEvent.click(button('Salva modifiche')); });
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Inserisci il nome della scheda');
        expect(onSave).not.toHaveBeenCalled();
    });

    it('reports a failed save and stays open', async () => {
        const { onSave, onClose, draft } = setup();
        onSave.mockRejectedValueOnce(new Error('offline'));
        await act(async () => { fireEvent.click(button('Salva modifiche')); });
        expect(screen.getByRole('alert')).toBeDefined();
        expect(onClose).not.toHaveBeenCalled();
        expect(draft.discard).not.toHaveBeenCalled();
    });

    it('ignores input and saving after the session ended', async () => {
        const { draft, onSave, endSession } = setup();
        endSession();
        fireEvent.change(name(), { target: { value: 'Tirata' } });
        await act(async () => { fireEvent.click(button('Salva modifiche')); });
        expect(draft.write).not.toHaveBeenCalled();
        expect(onSave).not.toHaveBeenCalled();
    });

    it('stores every field of an exercise', () => {
        const { draft } = setup();
        const stored = () => draft.write.mock.lastCall![0].exercises[0];
        const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

        fill('Ripetizioni minime', '6');
        fill('Ripetizioni massime', '10');
        fill('Esecuzione da mantenere', 'Fermo al petto');
        fill('Ruolo nella scheda', 'primary');
        fill('Cosa vuoi migliorare', 'volume');
        fill('Tecnica serie 2', 'cluster');
        fill('Recupero serie 2', '20');
        fill('Segmenti serie 2', '4');
        fill('Tecnica serie 3', 'rep_match');
        fill('Target ripetizioni serie 3', '30');
        expect(stored()).toEqual({
            exId: 'bench', setsCount: 3, minReps: 6, maxReps: 10, technicalStandard: 'Fermo al petto',
            progressionContract: { role: 'primary', metric: 'volume' },
            setPlans: [{ technique: 'straight' }, { technique: 'cluster', restSeconds: 20, segmentCount: 4 },
                { technique: 'rep_match', target: { type: 'reps', reps: 30 } }],
        });

        fill('Ripetizioni minime', '');
        fill('Esecuzione da mantenere', '');
        fill('Ruolo nella scheda', '');
        fill('Recupero serie 2', '');
        fill('Target ripetizioni serie 3', '');
        expect(stored()).toEqual({
            exId: 'bench', setsCount: 3, maxReps: 10, progressionContract: { metric: 'volume' },
            setPlans: [{ technique: 'straight' }, { technique: 'cluster', segmentCount: 4 }, { technique: 'rep_match' }],
        });

        fill('Cosa vuoi migliorare', '');
        expect(stored().progressionContract).toBeUndefined();
    });

    it('lets the person type a number of segments above nine', async () => {
        const { draft, onSave } = setup({ exercises: [{ exId: 'bench', setsCount: 1, setPlans: [{ technique: 'cluster' }] }] });
        const segments = () => screen.getByLabelText<HTMLInputElement>('Segmenti serie 1');
        fireEvent.change(segments(), { target: { value: '1' } });
        expect(segments().value).toBe('1');
        await act(async () => { fireEvent.click(button('Salva modifiche')); });
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('da 2 a 20 segmenti'));
        expect(onSave).not.toHaveBeenCalled();
        fireEvent.change(segments(), { target: { value: '12' } });
        expect(draft.write.mock.lastCall![0].exercises[0].setPlans).toEqual([{ technique: 'cluster', segmentCount: 12 }]);
        await act(async () => { fireEvent.click(button('Salva modifiche')); });
        expect(onSave).toHaveBeenCalledOnce();
    });

    it('stores the exercises added, moved and removed', async () => {
        const { draft } = setup();
        const stored = () => draft.write.mock.lastCall![0].exercises.map((exercise: { exId: string }) => exercise.exId);
        fireEvent.change(screen.getByRole('combobox', { name: 'Aggiungi esercizio' }), { target: { value: 'squat' } });
        fireEvent.click(screen.getByRole('option', { name: /Squat/ }));
        expect(stored()).toEqual(['bench', 'squat']);
        fireEvent.click(screen.getAllByRole('button', { name: 'Sposta in alto' })[1]);
        expect(stored()).toEqual(['squat', 'bench']);
        fireEvent.click(screen.getAllByRole('button', { name: 'Sposta in basso' })[0]);
        expect(stored()).toEqual(['bench', 'squat']);
        await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Rimuovi esercizio' })[0]); });
        expect(stored()).toEqual(['squat']);
    });

    it.each(['Annulla', 'Chiudi'])('«%s» drops the input at once', leave => {
        const { draft, onClose } = setup();
        fireEvent.click(button(leave));
        expect(draft.discard).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledOnce();
        expect(dialog.confirm).not.toHaveBeenCalled();
    });

    it('keeps the copy after the session ended', () => {
        const { draft, onClose, endSession } = setup();
        endSession();
        fireEvent.click(button('Annulla'));
        expect(draft.discard).not.toHaveBeenCalled();
        expect(draft.close).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('closes and says so when the device refuses to cancel', () => {
        const { draft, onClose } = setup();
        draft.discard.mockImplementation(() => { throw new Error('locked'); });
        fireEvent.click(button('Annulla'));
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('L’annullamento non è riuscito: quello che hai scritto è ancora su questo dispositivo. Riprova.');
        expect(draft.close).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('cannot be closed or changed while a save is running', async () => {
        const { draft, onSave, onClose } = setup();
        const saving = deferred<void>();
        onSave.mockReturnValueOnce(saving.promise);
        await act(async () => { fireEvent.click(button('Salva modifiche')); });
        fireEvent.change(name(), { target: { value: 'Tirata' } });
        fireEvent.click(button('Chiudi'));
        expect(draft.write).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        await act(async () => { saving.resolve(); });
        fireEvent.click(button('Chiudi'));
        expect(onClose).toHaveBeenCalledOnce();
    });
});

describe('account exercise draft editor', () => {
    const values = { name: 'Panca', notes: '', trackingType: 'weight_reps', isBodyweight: false, equipmentWeight: '',
        selectedMuscles: [{ id: 'petto', name: 'Petto' }], secondaryMuscles: [] };
    function setup(initial: Record<string, unknown> = {}, library: Exercise[] = []) {
        let current = true;
        const draft = deviceDraft({ editingId: null, submitted: false, values, ...initial });
        const onClose = vi.fn();
        const onSave = vi.fn(async () => {});
        render(<KindeExerciseEditor draft={draft as unknown as Parameters<typeof KindeExerciseEditor>[0]['draft']}
            library={library} isCurrent={() => current} onClose={onClose} onSave={onSave} />);
        return { draft, onClose, onSave, endSession: () => { current = false; } };
    }
    const save = () => act(async () => { fireEvent.click(button(/^Salva/)); });
    const name = () => screen.getByLabelText<HTMLInputElement>('Nome esercizio');

    it('stores each change and saves it', async () => {
        const { draft, onSave } = setup();
        fireEvent.change(name(), { target: { value: 'Panca inclinata' } });
        expect(draft.write).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Panca inclinata' }));
        await save();
        expect(onSave).toHaveBeenCalledOnce();
    });

    it('stores every field of the exercise', () => {
        const { draft } = setup();
        fireEvent.change(screen.getByLabelText('Note di setup'), { target: { value: 'Sedile 4' } });
        fireEvent.click(screen.getByLabelText(/corpo libero/));
        fireEvent.change(screen.getByLabelText(/^Peso attrezzo/), { target: { value: '20' } });
        fireEvent.click(button('Tempo'));
        expect(draft.write.mock.lastCall![0]).toEqual({ ...values, notes: 'Sedile 4', isBodyweight: true, equipmentWeight: '20', trackingType: 'time' });
    });

    it('adds and removes muscles without touching one this version does not know', async () => {
        const unknown = { id: 'futuro', name: 'Futuro' };
        const { draft } = setup({ values: { ...values, selectedMuscles: [unknown] } });
        const ids = () => {
            const { selectedMuscles, secondaryMuscles } = draft.write.mock.lastCall![0];
            return [selectedMuscles, secondaryMuscles].map(list => list.map((muscle: { id: string }) => muscle.id));
        };
        const search = screen.getByLabelText(/Seleziona muscoli/);
        const pick = (text: string) => {
            fireEvent.focus(search);
            fireEvent.change(search, { target: { value: text } });
            fireEvent.click(screen.getAllByRole('button', { name: new RegExp(text, 'i') }).find(item => item.hasAttribute('aria-pressed'))!);
        };
        pick('gran dorsale');
        const [added] = ids()[0].filter((id: string) => id !== 'futuro');
        expect(added).toEqual(expect.any(String));
        expect(ids()).toEqual([[added, 'futuro'], []]);
        dialog.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(button(/^Rimuovi gran dorsale/i)); });
        expect(ids()).toEqual([[added, 'futuro'], []]);
        await act(async () => { fireEvent.click(button(/^Rimuovi gran dorsale/i)); });
        expect(ids()).toEqual([['futuro'], []]);
        await act(async () => { fireEvent.click(button('Rimuovi Futuro dai muscoli primari')); });
        expect(ids()).toEqual([[], []]);
    });

    it('keeps the last stored value when the device refuses a keystroke', async () => {
        const { draft, onSave } = setup();
        draft.write.mockImplementation(() => { throw new Error('quota'); });
        fireEvent.change(name(), { target: { value: 'X' } });
        expect(name().value).toBe('Panca');
        expect(screen.getByRole('alert')).toBeDefined();
        await save();
        expect(onSave).not.toHaveBeenCalled();
    });

    it('does not lose a muscle this version does not know when another one changes', () => {
        const { draft } = setup({ values: { ...values, selectedMuscles: [...values.selectedMuscles, { id: 'futuro', name: 'Futuro' }] } });
        fireEvent.change(name(), { target: { value: 'Panca stretta' } });
        expect(draft.write).toHaveBeenLastCalledWith(expect.objectContaining({
            selectedMuscles: expect.arrayContaining([expect.objectContaining({ id: 'futuro' })]),
        }));
    });

    it('does nothing after the session ended', async () => {
        const { draft, onSave, endSession } = setup();
        endSession();
        fireEvent.change(name(), { target: { value: 'X' } });
        await save();
        expect(draft.write).not.toHaveBeenCalled();
        expect(onSave).not.toHaveBeenCalled();
    });

    it('drops the input, and says so when the device refuses', async () => {
        const { draft, onClose } = setup();
        const cancel = () => act(async () => { fireEvent.click(button('Annulla')); });
        await cancel();
        expect(draft.discard).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledOnce();
        draft.discard.mockImplementationOnce(() => { throw new Error('locked'); });
        await cancel();
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('L’annullamento non è riuscito: quello che hai scritto è ancora su questo dispositivo. Riprova.');
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it('keeps the copy when leaving after a refused change', () => {
        const { draft, onClose } = setup();
        draft.write.mockImplementation(() => { throw new Error('quota'); });
        fireEvent.change(name(), { target: { value: 'X' } });
        expect(screen.queryByRole('button', { name: 'Annulla' })).toBeNull();
        fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' })[1]!);
        expect(onClose).toHaveBeenCalledOnce();
        expect(draft.close).toHaveBeenCalledOnce();
        expect(draft.discard).not.toHaveBeenCalled();
    });

    it('reports a failed save and stays open', async () => {
        const { onSave, onClose } = setup();
        onSave.mockRejectedValueOnce(new Error('offline'));
        await save();
        expect(screen.getByRole('alert')).toBeDefined();
        expect(onClose).not.toHaveBeenCalled();
    });
});

describe('account history workout editor', () => {
    const edit: KindeHistoryWorkoutEdit = {
        workout: { id: 'w1', routineName: 'Spinta', date: '2026-11-20', isEditingHistory: true, manualDurationStr: '01:00:00',
            exercises: [{ id: 'we1', exId: 'bench', sessionNote: '', sets: [{ id: 's1', kg: '80', reps: '8' }] }] },
        ratings: { mood: '', pump: '', fatigue: '', water: '' },
    } as unknown as KindeHistoryWorkoutEdit;

    function setup(initial: Record<string, unknown> = {}, wrapper?: JSXElementConstructor<{ children: ReactNode }>) {
        const draft = deviceDraft({ ...edit, stale: false, submitted: false, ...initial });
        const saveHistoryWorkoutDraft = vi.fn(async (_draft: unknown): Promise<unknown> => confirmed);
        const account = accountRealm({ library: [bench], history: [] }, { saveHistoryWorkoutDraft });
        const isCurrent = () => account.realm.captureEditWitness()!.isCurrent();
        const onClose = vi.fn();
        render(<KindeHistoryWorkoutEditor draft={draft as unknown as Parameters<typeof KindeHistoryWorkoutEditor>[0]['draft']}
            isCurrent={isCurrent} realm={account.realm} onClose={onClose} />, { wrapper });
        return { ...account, draft, saveHistoryWorkoutDraft, onClose };
    }
    const save = () => act(async () => { fireEvent.click(button('Salva modifiche')); });
    const duration = () => screen.getByLabelText<HTMLInputElement>('Durata della sessione');

    it('keeps the draft after a failed save and closes only after a confirmed one', async () => {
        const { saveHistoryWorkoutDraft, onClose, draft } = setup();
        saveHistoryWorkoutDraft.mockRejectedValueOnce(new Error('offline'));
        await save();
        expect(screen.getByRole('alert').textContent).toContain('Il salvataggio online non è confermato');
        expect(onClose).not.toHaveBeenCalled();
        expect(draft.discard).not.toHaveBeenCalled();
        await save();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('cancels nothing when the session changes while the question is open', async () => {
        const { draft, onClose, endSession } = setup();
        dialog.confirm.mockImplementationOnce(async () => { endSession(); return true; });
        await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Annulla' })[0]!); });
        expect(dialog.confirm).toHaveBeenCalledOnce();
        expect(draft.discard).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('keeps a value entered as soon as the fields appear', () => {
        // Runs in the commit that shows the editor, before any deferred effect.
        function TypeAtFirstPaint({ children }: { children: ReactNode }) {
            useLayoutEffect(() => {
                fireEvent.change(screen.getByLabelText('Acqua bevuta (litri)'), { target: { value: '1.5' } });
            }, []);
            return children;
        }
        const { draft } = setup({}, TypeAtFirstPaint);
        expect(screen.getByLabelText<HTMLInputElement>('Acqua bevuta (litri)').value).toBe('1.5');
        expect(draft.write).toHaveBeenLastCalledWith(expect.objectContaining({
            ratings: expect.objectContaining({ water: '1.5' }),
        }));
    });

    it('rejects an invalid duration', async () => {
        const { saveHistoryWorkoutDraft } = setup();
        fireEvent.change(duration(), { target: { value: 'tanto' } });
        await save();
        expect(screen.getByRole('alert').textContent).toContain('Usa una durata valida');
        expect(saveHistoryWorkoutDraft).not.toHaveBeenCalled();
    });

    it('does not save values the device could not store', async () => {
        const { draft, saveHistoryWorkoutDraft } = setup();
        draft.write.mockImplementation(() => { throw new Error('quota'); });
        fireEvent.change(duration(), { target: { value: '00:30:00' } });
        expect(screen.getByRole('alert').textContent).toContain('L’ultima modifica non è stata salvata');
        await save();
        expect(saveHistoryWorkoutDraft).not.toHaveBeenCalled();
    });

    it('ignores edits and saving after the session ended', async () => {
        const { draft, saveHistoryWorkoutDraft, endSession } = setup();
        endSession();
        fireEvent.change(duration(), { target: { value: '00:30:00' } });
        await save();
        expect(draft.write).not.toHaveBeenCalled();
        expect(saveHistoryWorkoutDraft).not.toHaveBeenCalled();
    });

    it('stores each rating on the device', () => {
        const { draft } = setup();
        const last = () => draft.write.mock.lastCall![0] as KindeHistoryWorkoutEdit;
        for (const [label, field] of [['Umore', 'mood'], ['Pump', 'pump'], ['Stanchezza', 'fatigue']] as const) {
            fireEvent.click(button(`${label}: 4 su 5`));
            expect(last().ratings[field]).toBe('4');
        }
        fireEvent.change(document.getElementById('water-intake')!, { target: { value: '1.5' } });
        expect(last().ratings).toEqual({ mood: '4', pump: '4', fatigue: '4', water: '1.5' });
        expect(last().workout.manualDurationStr).toBe('01:00:00');
    });

    it('keeps a chosen pain in the draft until it is removed', async () => {
        const { draft } = setup();
        const pains = () => (draft.write.mock.lastCall![0] as KindeHistoryWorkoutEdit).workout.pains;
        fireEvent.click(button(/^Dolori muscolari/));
        fireEvent.change(screen.getByPlaceholderText(/Cerca muscolo dolorante/), { target: { value: 'petto destro' } });
        fireEvent.click(await screen.findByRole('button', { name: /^Petto destro.*Aggiungi$/ }));
        expect(pains()).toEqual(['chest_right']);
        dialog.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(button(/^Rimuovi dolore/)); });
        expect(pains()).toEqual(['chest_right']);
        await act(async () => { fireEvent.click(button(/^Rimuovi dolore/)); });
        expect(pains()).toEqual([]);
    });

    it('saves the exercise note in the library, and keeps the draft when it fails', async () => {
        const { submit, onClose, draft } = setup();
        const saveNote = async () => {
            const note = screen.getByLabelText('Note esercizio');
            fireEvent.change(note, { target: { value: 'Sedile 4' } });
            await act(async () => { fireEvent.blur(note); });
        };
        fireEvent.click(button('Setup'));
        submit.mockRejectedValueOnce(new Error('offline'));
        await saveNote();
        expect(screen.getByRole('alert').textContent).toContain('Il salvataggio della nota non è confermato');
        expect(onClose).not.toHaveBeenCalled();
        expect(draft.discard).not.toHaveBeenCalled();
        fireEvent.change(screen.getByLabelText('Note esercizio'), { target: { value: '' } });
        await saveNote();
        expect(submit).toHaveBeenLastCalledWith({ type: 'exercise.edit', id: 'bench', fields: { notes: 'Sedile 4' } });
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('rejects an invalid amount of water', async () => {
        const { saveHistoryWorkoutDraft } = setup({ ratings: { ...edit.ratings, water: '-3' } });
        await save();
        expect(screen.getByRole('alert').textContent).toContain('Inserisci una quantità di acqua valida');
        expect(saveHistoryWorkoutDraft).not.toHaveBeenCalled();
    });

    it('drops the changes only after a confirmation', async () => {
        const { draft, onClose } = setup();
        expect(screen.queryByRole('button', { name: 'Chiudi' })).toBeNull();
        const cancel = () => act(async () => { fireEvent.click(button('Annulla modifica')); });
        dialog.confirm.mockResolvedValueOnce(false);
        await cancel();
        expect(draft.discard).not.toHaveBeenCalled();
        await cancel();
        expect(dialog.confirm).toHaveBeenLastCalledWith('Annullare le modifiche a questo allenamento?');
        expect(draft.discard).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('can be left with the copy kept when the device refuses a change', () => {
        const { draft, onClose } = setup();
        draft.write.mockImplementation(() => { throw new Error('quota'); });
        fireEvent.change(duration(), { target: { value: '00:30:00' } });
        fireEvent.click(button('Chiudi'));
        expect(draft.close).toHaveBeenCalledOnce();
        expect(draft.discard).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('closes and says so when the device refuses to cancel', async () => {
        const { draft, onClose } = setup();
        draft.discard.mockImplementation(() => { throw new Error('storage'); });
        await act(async () => { fireEvent.click(button('Annulla modifica')); });
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('L’annullamento non è riuscito: quello che hai scritto è ancora su questo dispositivo. Riprova.');
        expect(draft.close).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledOnce();
    });
});
