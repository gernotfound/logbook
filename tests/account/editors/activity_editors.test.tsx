import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KindeCandidateActivity } from '../../../src/components/Data/KindeCandidateActivity';
import { KindeDraftDiscarded } from '../../../src/lib/auth/kindeCandidateCatalogDraft';
import { EMPTY_CARDIO_DRAFT } from '../../../src/lib/activityCardioForm';
import { getLocalDateString, shiftDateString } from '../../../src/lib/utils/date';
import type { CardioSession, NutritionDay } from '../../../src/types';
import { accountRealm, afterSave, confirmed, dayOf, deferred, deviceDraft, dialogs, type Realm } from './accountEditorFixture';

const today = getLocalDateString();
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
let dialog: ReturnType<typeof dialogs>;
beforeEach(() => { dialog = dialogs(); });
afterEach(cleanup);

function stepsFixture({ day, submitted = false }: { day?: Partial<NutritionDay>; submitted?: boolean } = {}) {
    const draft = deviceDraft({ date: today, steps: day?.steps === undefined ? '' : String(day.steps), submitted });
    const openStepsDraft = vi.fn(async (_date: string) => draft);
    const saveStepsDraft = vi.fn(async (_draft: unknown): Promise<unknown> => confirmed);
    const account = accountRealm({ nutrition: day ? { [today]: dayOf(today, day) } : {} }, { openStepsDraft, saveStepsDraft });
    return { ...account, draft, openStepsDraft, saveStepsDraft };
}

async function openSteps(realm: Realm) {
    render(<KindeCandidateActivity realm={realm} />);
    fireEvent.click(button(/^(Inserisci|Modifica) passi$/));
    await screen.findByRole('form', { name: 'Modulo passi account' });
}
const typeSteps = (value: string) => fireEvent.change(screen.getByLabelText('Numero di passi'), { target: { value } });
const submitSteps = () => fireEvent.submit(screen.getByRole('form', { name: 'Modulo passi account' }));

describe('account steps editor', () => {
    it('keeps the draft and refuses a blind retry after a failed save', async () => {
        const { realm, draft, saveStepsDraft } = stepsFixture();
        saveStepsDraft.mockRejectedValueOnce(new Error('offline'));
        await openSteps(realm);
        typeSteps('8200');
        submitSteps();
        expect((await screen.findByRole('alert')).textContent).toContain('Chiudi e riapri');
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Il salvataggio online non è confermato. Quello che hai scritto resta su questo dispositivo: riprova.');
        expect(draft.write).toHaveBeenLastCalledWith('8200');
        submitSteps();
        await act(async () => {});
        expect(saveStepsDraft).toHaveBeenCalledTimes(1);
        fireEvent.click(button('Chiudi'));
        expect(draft.close).toHaveBeenCalledOnce();
        expect(draft.discard).not.toHaveBeenCalled();
    });

    it.each(['', '-1', '12.5'])('rejects %j without sending anything', async value => {
        const { realm, saveStepsDraft } = stepsFixture({ day: { steps: 10 } });
        await openSteps(realm);
        typeSteps(value);
        submitSteps();
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledWith('Inserisci un numero intero di passi uguale o maggiore di zero.'));
        expect(saveStepsDraft).not.toHaveBeenCalled();
    });

    it('closes with its device draft when something else is saved, and frees the day for the next editor', async () => {
        const { realm, openStepsDraft } = stepsFixture();
        const view = render(<KindeCandidateActivity realm={realm} />);
        fireEvent.click(button('Inserisci passi'));
        await screen.findByRole('form', { name: 'Modulo passi account' });
        expect(button('Aggiungi cardio').disabled).toBe(true);
        view.rerender(<KindeCandidateActivity realm={afterSave(realm)} />);
        expect(screen.queryByRole('form', { name: 'Modulo passi account' })).toBeNull();
        expect(button('Aggiungi cardio').disabled).toBe(false);
        await act(async () => { fireEvent.click(button('Inserisci passi')); });
        expect(openStepsDraft).toHaveBeenCalledTimes(2);
        expect(screen.getByRole('form', { name: 'Modulo passi account' })).toBeDefined();
    });

    it('never displays a value the device could not store', async () => {
        const { realm, draft, saveStepsDraft } = stepsFixture({ day: { steps: 10 } });
        draft.write.mockImplementation(() => { throw new Error('quota'); });
        await openSteps(realm);
        typeSteps('999');
        expect(await screen.findByRole('alert')).toBeDefined();
        expect(screen.getByLabelText<HTMLInputElement>('Numero di passi').value).toBe('10');
        submitSteps();
        await act(async () => {});
        expect(saveStepsDraft).not.toHaveBeenCalled();
    });

    it('closes without warnings when the save is confirmed but the device copy remains', async () => {
        const { realm, saveStepsDraft } = stepsFixture();
        saveStepsDraft.mockResolvedValueOnce({ ...confirmed, draftCleared: false });
        await openSteps(realm);
        typeSteps('1');
        submitSteps();
        await waitFor(() => expect(screen.queryByRole('form', { name: 'Modulo passi account' })).toBeNull());
        expect(dialog.alert).not.toHaveBeenCalled();
    });

    it('releases a draft that finishes opening after the session ended', async () => {
        const { realm, draft, openStepsDraft, endSession } = stepsFixture();
        const opening = deferred<typeof draft>();
        openStepsDraft.mockReturnValueOnce(opening.promise);
        render(<KindeCandidateActivity realm={realm} />);
        fireEvent.click(button(/^(Inserisci|Modifica) passi$/));
        endSession();
        await act(async () => { opening.resolve(draft); });
        expect(draft.close).toHaveBeenCalledOnce();
        expect(screen.queryByRole('form', { name: 'Modulo passi account' })).toBeNull();
    });

    it('explains a failed opening and lets the user try again', async () => {
        const { realm, openStepsDraft } = stepsFixture();
        openStepsDraft.mockRejectedValueOnce(new Error('locked'));
        render(<KindeCandidateActivity realm={realm} />);
        fireEvent.click(button(/^(Inserisci|Modifica) passi$/));
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledWith('Non è stato possibile aprire i passi. Riprova.'));
        fireEvent.click(button(/^(Inserisci|Modifica) passi$/));
        expect(await screen.findByRole('form', { name: 'Modulo passi account' })).toBeDefined();
    });

    it('leaves the form but keeps the device copy when the session has ended', async () => {
        const { realm, draft, endSession } = stepsFixture();
        await openSteps(realm);
        endSession();
        fireEvent.click(button('Annulla'));
        expect(draft.discard).not.toHaveBeenCalled();
        expect(draft.close).toHaveBeenCalledOnce();
    });

    it('removes the recorded steps with the value the user saw as precondition', async () => {
        const { realm, submit } = stepsFixture({ day: { steps: 4321 } });
        render(<KindeCandidateActivity realm={realm} />);
        fireEvent.click(button('Rimuovi passi registrati'));
        await waitFor(() => expect(submit).toHaveBeenCalledExactlyOnceWith({
            type: 'activity-steps.clear', date: today, expected: expect.objectContaining({ steps: 4321 }),
        }));
    });

    it('does not remove steps when the session ends during confirmation', async () => {
        const { realm, submit, endSession } = stepsFixture({ day: { steps: 4321 } });
        const answer = deferred<boolean>();
        dialog.confirm.mockReturnValueOnce(answer.promise);
        render(<KindeCandidateActivity realm={realm} />);
        fireEvent.click(button('Rimuovi passi registrati'));
        endSession();
        await act(async () => { answer.resolve(true); });
        expect(submit).not.toHaveBeenCalled();
    });

    it('drops the input at once and frees the day for a new edit', async () => {
        const { realm, draft } = stepsFixture();
        await openSteps(realm);
        fireEvent.click(button('Annulla'));
        await waitFor(() => expect(screen.queryByRole('form', { name: 'Modulo passi account' })).toBeNull());
        expect(draft.discard).toHaveBeenCalledOnce();
        expect(button('Aggiungi cardio').disabled).toBe(false);
        expect(button(/^(Inserisci|Modifica) passi$/).disabled).toBe(false);
    });

    it('asks before dropping typed steps', async () => {
        const { realm, draft } = stepsFixture();
        await openSteps(realm);
        fireEvent.change(screen.getByRole('form', { name: 'Modulo passi account' }).querySelector('input')!, { target: { value: '9876' } });
        dialog.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(button('Annulla')); });
        expect(draft.discard).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(button('Annulla')); });
        expect(dialog.confirm).toHaveBeenCalledTimes(2);
        expect(draft.discard).toHaveBeenCalledOnce();
    });

    it('says when the device cannot drop the input and frees the day', async () => {
        const { realm, draft } = stepsFixture();
        draft.discard.mockImplementation(() => { throw new Error('quota'); });
        await openSteps(realm);
        fireEvent.click(button('Annulla'));
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('L’annullamento non è riuscito: quello che hai scritto è ancora su questo dispositivo. Riprova.'));
        expect(screen.queryByRole('form', { name: 'Modulo passi account' })).toBeNull();
        expect(button('Aggiungi cardio').disabled).toBe(false);
    });

    it('reports a refused removal and stays silent for a save still to be sent', async () => {
        const { realm, submit, saveStepsDraft } = stepsFixture({ day: { steps: 4321 } });
        submit.mockRejectedValueOnce(new Error('conflict'));
        render(<KindeCandidateActivity realm={realm} />);
        fireEvent.click(button('Rimuovi passi registrati'));
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Non è certo che i passi siano stati rimossi. Controlla e riprova.'));
        await waitFor(() => expect(button(/^(Inserisci|Modifica) passi$/).disabled).toBe(false));
        fireEvent.click(button(/^(Inserisci|Modifica) passi$/));
        await screen.findByRole('form', { name: 'Modulo passi account' });
        saveStepsDraft.mockResolvedValueOnce({ outcome: { kind: 'local-pending' }, draftCleared: false });
        submitSteps();
        await waitFor(() => expect(screen.queryByRole('form', { name: 'Modulo passi account' })).toBeNull());
        expect(dialog.alert).toHaveBeenCalledOnce();
    });

    it('stays silent when the session ends during a save', async () => {
        const { realm, saveStepsDraft, endSession } = stepsFixture({ day: { steps: 1 } });
        saveStepsDraft.mockImplementationOnce(async () => { endSession(); throw new Error('closed'); });
        await openSteps(realm);
        submitSteps();
        expect(await screen.findByRole('alert')).toBeDefined();
        expect(dialog.alert).not.toHaveBeenCalled();
    });
});

const walk: CardioSession = { id: 'walk', modality: 'walk', durationMinutes: 30, intensity: 'low' };
const run: CardioSession = { id: 'run', modality: 'run', durationMinutes: 20, intensity: 'high', startedAt: 1_000 };
const validCardio = { ...EMPTY_CARDIO_DRAFT, modality: 'walk', durationMinutes: '30', intensity: 'low' };

function cardioFixture(initial: Record<string, unknown> = {}) {
    const draft = deviceDraft({ sessionId: null, values: validCardio, submitted: false, ...initial });
    const openCardioDraft = vi.fn(async (_date: string, _id: string | null) => draft);
    const saveCardioDraft = vi.fn(async (_draft: unknown): Promise<unknown> => confirmed);
    const account = accountRealm({ nutrition: { [today]: dayOf(today, { cardioSessions: [walk, run] }) } }, { openCardioDraft, saveCardioDraft });
    return { ...account, draft, openCardioDraft, saveCardioDraft };
}
async function openCardio(realm: Realm) {
    render(<KindeCandidateActivity realm={realm} />);
    fireEvent.click(button('Aggiungi cardio'));
    await screen.findByRole('button', { name: 'Salva cardio' });
}

describe('account cardio editor', () => {
    it('lists timed sessions first', () => {
        render(<KindeCandidateActivity realm={cardioFixture().realm} />);
        const items = screen.getAllByRole('article').map(item => item.textContent);
        expect(items).toHaveLength(2);
        expect(items[0]).toContain('20 min');
        expect(items[1]).toContain('30 min');
    });

    it('keeps the editor and its input open when the save fails, then saves on retry', async () => {
        const { realm, draft, saveCardioDraft } = cardioFixture();
        saveCardioDraft.mockRejectedValueOnce(new Error('offline'));
        await openCardio(realm);
        fireEvent.change(screen.getByLabelText('Durata (min)'), { target: { value: '45' } });
        fireEvent.click(button('Salva cardio'));
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledWith('Il salvataggio online non è confermato. Quello che hai scritto resta su questo dispositivo: riprova.'));
        expect(screen.getByLabelText<HTMLInputElement>('Durata (min)').value).toBe('45');
        expect(draft.close).not.toHaveBeenCalled();
        await waitFor(() => expect(button('Salva cardio').disabled).toBe(false));
        fireEvent.click(button('Salva cardio'));
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Salva cardio' })).toBeNull());
        expect(saveCardioDraft).toHaveBeenCalledTimes(2);
    });

    it('stores every detail of the session under its own field', async () => {
        const { realm, draft } = cardioFixture({ values: EMPTY_CARDIO_DRAFT });
        await openCardio(realm);
        const values = { modality: 'run', durationMinutes: '45', intensity: 'high', structure: 'intervals',
            averageHeartRate: '150', distanceKm: '7,5', startTime: '18:30', notes: 'Pista' };
        const labels = { modality: 'Modalità', durationMinutes: 'Durata (min)', intensity: 'Intensità', structure: 'Struttura',
            averageHeartRate: 'Frequenza cardiaca media (bpm)', distanceKm: 'Distanza (km)', startTime: 'Ora di inizio', notes: 'Note' };
        for (const [field, value] of Object.entries(values)) {
            fireEvent.change(screen.getByLabelText(labels[field as keyof typeof labels]), { target: { value } });
        }
        expect(draft.write.mock.lastCall![0]).toEqual({ ...EMPTY_CARDIO_DRAFT, ...values });
    });

    it('leaves an empty session without asking', async () => {
        const { realm, draft } = cardioFixture({ values: EMPTY_CARDIO_DRAFT });
        await openCardio(realm);
        await act(async () => { fireEvent.click(button('Annulla')); });
        expect(draft.discard).toHaveBeenCalledOnce();
        expect(dialog.confirm).not.toHaveBeenCalled();
    });

    it('does not send an invalid session', async () => {
        const { realm, saveCardioDraft } = cardioFixture({ values: { ...validCardio, averageHeartRate: '999' } });
        await openCardio(realm);
        fireEvent.submit(button('Salva cardio').closest('form')!);
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledWith('Inserisci una frequenza cardiaca media valida.'));
        expect(saveCardioDraft).not.toHaveBeenCalled();
    });

    it('stops editing as soon as the device refuses a keystroke', async () => {
        const { realm, draft } = cardioFixture();
        draft.write.mockImplementation(() => { throw new Error('quota'); });
        await openCardio(realm);
        fireEvent.change(screen.getByLabelText('Durata (min)'), { target: { value: '45' } });
        expect(screen.getByText(/L’ultima modifica non è stata salvata/)).toBeDefined();
        expect(screen.getByLabelText<HTMLInputElement>('Durata (min)').value).toBe('30');
        expect(button('Salva cardio').disabled).toBe(true);
        fireEvent.click(button('Chiudi'));
        expect(draft.close).toHaveBeenCalledOnce();
        expect(draft.discard).not.toHaveBeenCalled();
    });

    it('deletes exactly the chosen session and reports a refusal', async () => {
        const { realm, submit } = cardioFixture();
        submit.mockRejectedValueOnce(new Error('conflict'));
        render(<KindeCandidateActivity realm={realm} />);
        const item = screen.getAllByRole('article')[1];
        fireEvent.click(within(item).getByRole('button', { name: /^Elimina/ }));
        await waitFor(() => expect(submit).toHaveBeenCalledExactlyOnceWith({
            type: 'cardio-session.delete', date: today, sessionId: 'walk', expected: walk,
        }));
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledWith('Non è certo che la sessione cardio sia stata rimossa. Controlla e riprova.'));
    });

    it('explains a failed opening, except when the person chose to discard the draft', async () => {
        const { realm, openCardioDraft } = cardioFixture();
        openCardioDraft.mockRejectedValueOnce(new KindeDraftDiscarded());
        render(<KindeCandidateActivity realm={realm} />);
        fireEvent.click(button('Aggiungi cardio'));
        await waitFor(() => expect(button('Aggiungi cardio').disabled).toBe(false));
        expect(dialog.alert).not.toHaveBeenCalled();
        openCardioDraft.mockRejectedValueOnce(new Error('locked'));
        fireEvent.click(button('Aggiungi cardio'));
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Non è stato possibile aprire la sessione.')));
        await waitFor(() => expect(button(/^(Inserisci|Modifica) passi$/).disabled).toBe(false));
    });

    it('releases a draft that finishes opening after the session ended', async () => {
        const { realm, draft, openCardioDraft, endSession } = cardioFixture();
        const opening = deferred<typeof draft>();
        openCardioDraft.mockReturnValueOnce(opening.promise);
        render(<KindeCandidateActivity realm={realm} />);
        fireEvent.click(button('Aggiungi cardio'));
        endSession();
        await act(async () => { opening.resolve(draft); });
        expect(draft.close).toHaveBeenCalledOnce();
        expect(screen.queryByRole('button', { name: 'Salva cardio' })).toBeNull();
    });

    it('asks before dropping the input, and frees the day even when the device refuses', async () => {
        const { realm, draft } = cardioFixture();
        await openCardio(realm);
        expect(document.body.textContent).not.toMatch(/bozza/i);
        const press = (name: string) => act(async () => { fireEvent.click(button(name)); });
        dialog.confirm.mockResolvedValueOnce(false);
        await press('Annulla');
        expect(draft.discard).not.toHaveBeenCalled();
        await press('Chiudi modulo cardio');
        expect(draft.discard).toHaveBeenCalledOnce();
        expect(dialog.confirm).toHaveBeenCalledTimes(2);
        draft.discard.mockImplementationOnce(() => { throw new Error('quota'); });
        await press('Aggiungi cardio');
        await press('Annulla');
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('L’annullamento non è riuscito: quello che hai scritto è ancora su questo dispositivo. Riprova.');
        expect(screen.queryByRole('button', { name: 'Salva cardio' })).toBeNull();
        expect(button(/^(Inserisci|Modifica) passi$/).disabled).toBe(false);
    });

    it.each([
        confirmed,
        { ...confirmed, draftCleared: false },
        { outcome: { kind: 'local-pending' }, draftCleared: false },
    ])('closes without warnings after %j', async outcome => {
        const { realm, saveCardioDraft } = cardioFixture();
        saveCardioDraft.mockResolvedValueOnce(outcome);
        await openCardio(realm);
        fireEvent.click(button('Salva cardio'));
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Salva cardio' })).toBeNull());
        expect(dialog.alert).not.toHaveBeenCalled();
    });

    it('does not delete a session when the session ends during confirmation', async () => {
        const { realm, submit, endSession } = cardioFixture();
        dialog.confirm.mockImplementationOnce(async () => { endSession(); return true; });
        render(<KindeCandidateActivity realm={realm} />);
        fireEvent.click(within(screen.getAllByRole('article')[1]).getByRole('button', { name: /^Elimina/ }));
        await waitFor(() => expect(dialog.confirm).toHaveBeenCalledWith('Eliminare questa sessione cardio?'));
        await act(async () => {});
        expect(submit).not.toHaveBeenCalled();
    });
});

describe('account activity day', () => {
    it('edits one section at a time and freezes the day until the editor closes', async () => {
        const { realm } = stepsFixture({ day: { steps: 5, cardioSessions: [walk] } });
        await openSteps(realm);
        expect(button('Aggiungi cardio').disabled).toBe(true);
        const day = screen.getByLabelText<HTMLInputElement>('Giorno attività');
        expect(day.disabled).toBe(true);
        fireEvent.click(button('Annulla'));
        expect(button('Aggiungi cardio').disabled).toBe(false);
        expect(day.disabled).toBe(false);
    });

    it('opens the draft of the selected day, never of a future one', async () => {
        const { realm, openStepsDraft } = stepsFixture();
        render(<KindeCandidateActivity realm={realm} />);
        const yesterday = shiftDateString(today, -1);
        fireEvent.change(screen.getByLabelText('Giorno attività'), { target: { value: shiftDateString(today, 1) } });
        expect(screen.getByLabelText<HTMLInputElement>('Giorno attività').value).toBe(today);
        fireEvent.change(screen.getByLabelText('Giorno attività'), { target: { value: yesterday } });
        fireEvent.click(button(/^(Inserisci|Modifica) passi$/));
        await waitFor(() => expect(openStepsDraft).toHaveBeenCalledExactlyOnceWith(yesterday));
    });

    it('shows nothing until the account archive is ready', () => {
        const { realm } = stepsFixture();
        const { container } = render(<KindeCandidateActivity realm={{ ...realm, state: { phase: 'closed' } } as Realm} />);
        expect(container.innerHTML).toBe('');
    });
});
