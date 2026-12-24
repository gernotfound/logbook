import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KindeCandidateTrainingCycles } from '../../../src/components/Training/KindeCandidateTrainingCycles';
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
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Impossibile salvare il ciclo. La bozza cifrata resta sul dispositivo.'));
        expect(screen.getByLabelText<HTMLInputElement>(/^Nome/).value).toBe('Blocco B');
        await waitFor(() => expect(button('Salva modifiche').disabled).toBe(false));
        fireEvent.click(button('Salva modifiche'));
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Salva modifiche' })).toBeNull());
        expect(saveCycleDraft).toHaveBeenCalledTimes(2);
    });

    it.each([
        [{ submitted: true }, /Salvataggio già tentato/],
    ])('locks a draft that needs verification: %j', async (initial, message) => {
        const { realm, draft } = fixture(initial);
        await openEditor(realm);
        expect(screen.getByText(message)).toBeDefined();
        fireEvent.change(screen.getByLabelText(/^Nome/), { target: { value: 'Altro' } });
        expect(draft.write).not.toHaveBeenCalled();
        expect(button('Salva modifiche').disabled).toBe(true);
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

    it('discards only after confirmation and keeps the copy when discarding fails', async () => {
        const { realm, draft } = fixture();
        await openEditor(realm);
        dialog.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(button('Elimina bozza ciclo')); });
        expect(draft.discard).not.toHaveBeenCalled();
        draft.discard.mockImplementationOnce(() => { throw new Error('locked'); });
        await act(async () => { fireEvent.click(button('Elimina bozza ciclo')); });
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Impossibile eliminare la bozza. Copia conservata.');
        expect(screen.getByLabelText(/^Nome/)).toBeDefined();
        await act(async () => { fireEvent.click(button('Elimina bozza ciclo')); });
        expect(screen.queryByLabelText(/^Nome/)).toBeNull();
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
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Impossibile duplicare il ciclo. Verifica il ciclo e le schede collegate.');
    });

    it('opens the chosen cycle and keeps its draft when closed', async () => {
        const { realm, draft, openCycleDraft } = fixture();
        openCycleDraft.mockRejectedValueOnce(new Error('locked'));
        render(<KindeCandidateTrainingCycles realm={realm} />);
        await chooseCycleAction('Modifica');
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Impossibile aprire il ciclo. Usa “+ Crea” per verificare la bozza.');
        await chooseCycleAction('Modifica');
        expect(openCycleDraft).toHaveBeenLastCalledWith('c1');
        fireEvent.click(button('Chiudi e conserva bozza'));
        expect(draft.close).toHaveBeenCalledOnce();
        expect(draft.discard).not.toHaveBeenCalled();
        expect(button('Crea ciclo')).toBeDefined();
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
            library={[bench]} isCurrent={() => current} onClose={onClose} onSave={onSave} />);
        return { draft, onClose, onSave, endSession: () => { current = false; } };
    }
    const name = () => screen.getByLabelText<HTMLInputElement>('Nome scheda');

    it('keeps the last stored name when the device refuses a keystroke and blocks saving', async () => {
        const { draft, onSave } = setup();
        draft.write.mockImplementation(() => { throw new Error('quota'); });
        fireEvent.change(name(), { target: { value: 'Tirata' } });
        expect(screen.getByRole('alert').textContent).toContain('L’ultima copia verificata è conservata');
        expect(name().value).toBe('Spinta');
        await act(async () => { fireEvent.click(button('Salva modifiche')); });
        expect(onSave).not.toHaveBeenCalled();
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

    it('shows a save already attempted as a read-only preview', async () => {
        const { draft, onClose } = setup({ submitted: true });
        expect(screen.getByRole<HTMLFieldSetElement>('group', { name: 'Valori della bozza' }).disabled).toBe(true);
        dialog.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(button('Elimina bozza')); });
        expect(draft.discard).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(button('Elimina bozza')); });
        expect(draft.discard).toHaveBeenCalledOnce();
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

    it('adds and removes muscles without touching one this version does not know', () => {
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
        fireEvent.click(button(/^Rimuovi gran dorsale/i));
        expect(ids()).toEqual([['futuro'], []]);
        fireEvent.click(button('Rimuovi Futuro dai muscoli primari'));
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

    function setup(initial: Record<string, unknown> = {}) {
        const draft = deviceDraft({ ...edit, stale: false, submitted: false, ...initial });
        const saveHistoryWorkoutDraft = vi.fn(async (_draft: unknown): Promise<unknown> => confirmed);
        const account = accountRealm({ library: [bench], history: [] }, { saveHistoryWorkoutDraft });
        const isCurrent = () => account.realm.captureEditWitness()!.isCurrent();
        const onClose = vi.fn();
        render(<KindeHistoryWorkoutEditor draft={draft as unknown as Parameters<typeof KindeHistoryWorkoutEditor>[0]['draft']}
            isCurrent={isCurrent} realm={account.realm} onClose={onClose} />);
        return { ...account, draft, saveHistoryWorkoutDraft, onClose };
    }
    const save = () => act(async () => { fireEvent.click(button('Salva modifiche')); });
    const duration = () => screen.getByLabelText<HTMLInputElement>('Durata della sessione');

    it('keeps the draft after a failed save and closes only after a confirmed one', async () => {
        const { saveHistoryWorkoutDraft, onClose, draft } = setup();
        saveHistoryWorkoutDraft.mockRejectedValueOnce(new Error('offline'));
        await save();
        expect(screen.getByRole('alert').textContent).toContain('Salvataggio non confermato');
        expect(onClose).not.toHaveBeenCalled();
        expect(draft.discard).not.toHaveBeenCalled();
        await save();
        expect(onClose).toHaveBeenCalledOnce();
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
        expect(screen.getByRole('alert').textContent).toContain('Modifica non salvata sul dispositivo');
        await save();
        expect(saveHistoryWorkoutDraft).not.toHaveBeenCalled();
    });

    it.each([{ stale: true }, { submitted: true }])('offers only discard for a draft that needs verification: %j', async initial => {
        const { draft, onClose } = setup(initial);
        expect(screen.queryByRole('button', { name: 'Salva modifiche' })).toBeNull();
        dialog.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(button('Scarta bozza dello storico')); });
        expect(draft.discard).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(button('Scarta bozza dello storico')); });
        expect(draft.discard).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledOnce();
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
        fireEvent.click(button(/^Rimuovi dolore/));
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
        expect(screen.getByRole('alert').textContent).toContain('Impossibile salvare la nota');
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

    it('closes without deleting the draft', () => {
        const { draft, onClose } = setup();
        fireEvent.click(button('Chiudi e conserva bozza'));
        expect(draft.close).toHaveBeenCalledOnce();
        expect(draft.discard).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('stays open when the draft cannot be discarded', async () => {
        const { draft, onClose } = setup();
        draft.discard.mockImplementation(() => { throw new Error('storage'); });
        await act(async () => { fireEvent.click(button('Annulla modifica')); });
        expect(screen.getByRole('alert').textContent).toContain('Impossibile scartare la bozza');
        expect(onClose).not.toHaveBeenCalled();
    });
});
