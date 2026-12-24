import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KindeCandidateWorkout } from '../../../src/components/Training/KindeCandidateWorkout';
import { stoppedWorkoutTimer } from '../../../src/lib/workoutTimerSnapshot';
import { getLocalDateString } from '../../../src/lib/utils/date';
import type { Exercise, UserData, WorkoutSession } from '../../../src/types';
import { accountRealm, confirmed, deferred, deviceDraft, dialogs, type Realm } from './accountEditorFixture';

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
let dialog: ReturnType<typeof dialogs>;
beforeEach(() => { dialog = dialogs(); });
afterEach(cleanup);

const bench: Exercise = { id: 'bench', name: 'Panca piana', muscles: ['petto'], setsCount: 0, sets: [], trackingType: 'weight_reps' };
const workout = (started: boolean): WorkoutSession => ({
    id: 'w1', routineName: 'Spinta', date: getLocalDateString(),
    ...(started ? { globalStartTime: Date.now() - 60_000 } : {}),
    exercises: [{ id: 'we1', exId: 'bench', sessionNote: '', sets: [{ id: 's1', kg: '80', reps: '8' }] }],
} as WorkoutSession);
const absent = () => Promise.reject(new Error('Nessuna seduta da riaprire.'));

function fixture({ started = true, initial = {}, data = {} }: {
    started?: boolean; initial?: Record<string, unknown>; data?: Partial<UserData>;
} = {}) {
    const draft = {
        ...deviceDraft({ workout: workout(started), readiness: {}, review: null, timer: stoppedWorkoutTimer(),
            stale: false, submitted: false, ...initial }),
        resumeWitness: vi.fn(() => null),
    };
    const openWorkoutDraft = vi.fn(async (_origin?: unknown, _raw?: string): Promise<typeof draft> => draft);
    const saveWorkoutDraft = vi.fn(async (_draft: unknown): Promise<unknown> => confirmed);
    const closeWorkoutDraft = vi.fn(async (_draft: unknown, _closure: unknown): Promise<unknown> => confirmed);
    const account = accountRealm({ library: [bench], history: [], routines: [], trainingCycles: [], ...data },
        { openWorkoutDraft, saveWorkoutDraft, closeWorkoutDraft });
    return { ...account, draft, openWorkoutDraft, saveWorkoutDraft, closeWorkoutDraft };
}
type Props = Omit<Parameters<typeof KindeCandidateWorkout>[0], 'realm'>;
const show = (realm: Realm, props: Props = {}) => render(<KindeCandidateWorkout realm={realm} {...props} />);

describe('account workout session', () => {
    it('offers a new session only once the archive proved none is open', async () => {
        const { realm, openWorkoutDraft } = fixture();
        const probe = deferred<never>();
        openWorkoutDraft.mockReturnValueOnce(probe.promise);
        show(realm);
        expect(await screen.findByText('Apertura della seduta in corso')).toBeDefined();
        expect(screen.queryByRole('heading', { name: 'Sessione' })).toBeNull();
        await act(async () => { probe.reject(new Error('Nessuna seduta da riaprire.')); });
        expect(await screen.findByRole('heading', { name: 'Sessione' })).toBeDefined();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(openWorkoutDraft).toHaveBeenCalledTimes(1);
    });

    it('does not offer a new session when an existing one cannot be verified', async () => {
        const { realm, openWorkoutDraft } = fixture();
        openWorkoutDraft.mockRejectedValueOnce(new Error('locked by another tab'));
        show(realm);
        expect((await screen.findByRole('alert')).textContent).toContain('La copia è conservata');
        expect(screen.queryByRole('heading', { name: 'Sessione' })).toBeNull();
    });

    it('keeps a prepared session on the device when its start is not confirmed', async () => {
        const { realm, draft, saveWorkoutDraft } = fixture({ started: false });
        saveWorkoutDraft.mockRejectedValueOnce(new Error('offline'));
        show(realm);
        const start = await screen.findByRole('button', { name: 'Inizia allenamento' });
        await act(async () => { fireEvent.click(start); });
        expect(draft.write).toHaveBeenLastCalledWith(expect.objectContaining({
            workout: expect.objectContaining({ globalStartTime: expect.any(Number) }),
        }));
        expect((await screen.findByRole('alert')).textContent).toContain('Avvio conservato sul dispositivo');
        expect(draft.discard).not.toHaveBeenCalled();
    });

    it('does not commit when the device refused the last change', async () => {
        const { realm, draft, saveWorkoutDraft } = fixture();
        show(realm);
        await screen.findByRole('button', { name: 'Sincronizza seduta' });
        draft.write.mockImplementation(() => { throw new Error('quota'); });
        fireEvent.click(button(/Termina allenamento/));
        expect(screen.getByRole('alert').textContent).toContain('Impossibile salvare la bozza sul dispositivo');
        expect(screen.queryByText('Com’è andato l’allenamento?')).toBeNull();
        await act(async () => { fireEvent.click(button('Sincronizza seduta')); });
        expect(saveWorkoutDraft).not.toHaveBeenCalled();
        expect(screen.getByRole('alert').textContent).toContain('Sincronizzazione non confermata');
    });

    it('keeps the session open for review when completion fails, then completes it once', async () => {
        const { realm, draft, closeWorkoutDraft } = fixture();
        closeWorkoutDraft.mockRejectedValueOnce(new Error('offline'));
        show(realm);
        fireEvent.click(await screen.findByRole('button', { name: /Termina allenamento/ }));
        await act(async () => { fireEvent.click(button('Salva e termina')); });
        expect(screen.getByRole('alert').textContent).toContain('Impossibile terminare la seduta');
        expect(screen.getByText('Com’è andato l’allenamento?')).toBeDefined();
        await act(async () => { fireEvent.click(button('Salva e termina')); });
        expect(closeWorkoutDraft).toHaveBeenCalledTimes(2);
        expect(closeWorkoutDraft).toHaveBeenLastCalledWith(draft, { kind: 'complete', endedAt: expect.any(Number) });
        expect(screen.queryByText('Com’è andato l’allenamento?')).toBeNull();
    });

    it('deletes only after confirmation and only in the same session', async () => {
        const { realm, closeWorkoutDraft, draft, endSession } = fixture();
        show(realm);
        const remove = await screen.findByRole('button', { name: 'Elimina' });
        dialog.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(remove); });
        expect(closeWorkoutDraft).not.toHaveBeenCalled();
        const answer = deferred<boolean>();
        dialog.confirm.mockReturnValueOnce(answer.promise);
        fireEvent.click(button('Elimina'));
        endSession();
        await act(async () => { answer.resolve(true); });
        expect(closeWorkoutDraft).not.toHaveBeenCalled();
        expect(draft.discard).not.toHaveBeenCalled();
    });

    it('leaves the session after a confirmed deletion', async () => {
        const { realm, closeWorkoutDraft } = fixture();
        show(realm);
        const remove = await screen.findByRole('button', { name: 'Elimina' });
        await act(async () => { fireEvent.click(remove); });
        expect(closeWorkoutDraft).toHaveBeenCalledExactlyOnceWith(expect.anything(), { kind: 'delete' });
        expect(screen.queryByRole('button', { name: /Termina allenamento/ })).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it.each([
        { isDefault: false, operation: { type: 'exercise.edit', id: 'bench', fields: { notes: 'Sedile 4' } } },
        { isDefault: true, operation: { type: 'catalog.exercise.patch', id: 'bench', patch: { notes: 'Sedile 4' } } },
    ])('saves the exercise note in the library and reopens the session: %j', async ({ isDefault, operation }) => {
        const { realm, submit, openWorkoutDraft } = fixture({ data: { library: [{ ...bench, isDefault }] } });
        show(realm);
        fireEvent.click(await screen.findByRole('button', { name: /^Panca piana/ }));
        fireEvent.click(button(/^Setup/));
        const note = screen.getByLabelText('Note esercizio');
        fireEvent.change(note, { target: { value: 'Sedile 4' } });
        await act(async () => { fireEvent.blur(note); });
        expect(submit).toHaveBeenCalledExactlyOnceWith(operation);
        expect(openWorkoutDraft).toHaveBeenCalledTimes(2);
        expect(await screen.findByRole('button', { name: /Termina allenamento/ })).toBeDefined();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('keeps the device copy when deletion fails', async () => {
        const { realm, closeWorkoutDraft } = fixture();
        closeWorkoutDraft.mockRejectedValueOnce(new Error('offline'));
        show(realm);
        const remove = await screen.findByRole('button', { name: 'Elimina' });
        await act(async () => { fireEvent.click(remove); });
        expect(closeWorkoutDraft).toHaveBeenCalledExactlyOnceWith(expect.anything(), { kind: 'delete' });
        expect(screen.getByRole('alert').textContent).toContain('La copia sul dispositivo è conservata');
        expect(button(/Termina allenamento/)).toBeDefined();
    });

    it.each([{ stale: true }, { submitted: true }])('offers only discard for a copy that needs verification: %j', async initial => {
        const { realm, draft, openWorkoutDraft } = fixture({ initial });
        show(realm);
        const discard = await screen.findByRole('button', { name: 'Scarta copia locale' });
        expect(screen.queryByRole('button', { name: /Termina allenamento/ })).toBeNull();
        expect(draft.write).not.toHaveBeenCalled();
        dialog.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(discard); });
        expect(draft.discard).not.toHaveBeenCalled();
        openWorkoutDraft.mockImplementation(absent);
        await act(async () => { fireEvent.click(button('Scarta copia locale')); });
        expect(draft.discard).toHaveBeenCalledOnce();
    });

    it('releases a draft that finishes opening after the session ended', async () => {
        const { realm, draft, openWorkoutDraft, endSession } = fixture();
        const opening = deferred<typeof draft>();
        openWorkoutDraft.mockReturnValueOnce(opening.promise);
        show(realm);
        await waitFor(() => expect(openWorkoutDraft).toHaveBeenCalledOnce());
        endSession();
        await act(async () => { opening.resolve(draft); });
        expect(draft.close).toHaveBeenCalledOnce();
        expect(draft.write).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: /Termina allenamento/ })).toBeNull();
    });

    it('prepares a free session or the chosen routine, and only by request', async () => {
        const { realm, draft, openWorkoutDraft } = fixture({ started: false, data: {
            routines: [{ id: 'r1', name: 'Spinta', exercises: [] }],
        } });
        openWorkoutDraft.mockImplementationOnce(absent);
        show(realm);
        const free = await screen.findByRole('button', { name: 'Allenamento libero' });
        openWorkoutDraft.mockRejectedValueOnce(new Error('locked'));
        await act(async () => { fireEvent.click(free); });
        expect(screen.getByRole('alert').textContent).toContain('Impossibile preparare un allenamento');
        await act(async () => { fireEvent.click(button('Allenamento libero')); });
        expect(openWorkoutDraft).toHaveBeenLastCalledWith({ kind: 'free' }, undefined);
        expect(draft.write).toHaveBeenCalledExactlyOnceWith(draft.initial);
        expect(screen.queryByRole('alert')).toBeNull();
        expect(button('Inizia allenamento')).toBeDefined();
    });

    it('stores the check-in with the start, and leaves it out when skipped', async () => {
        const { realm, draft, saveWorkoutDraft } = fixture({ started: false });
        saveWorkoutDraft.mockRejectedValue(new Error('offline'));
        show(realm);
        fireEvent.click(await screen.findByRole('button', { name: 'Energia: 4 su 5' }));
        fireEvent.click(button('Stress: 2 su 5'));
        fireEvent.click(button('Stress: 2 su 5'));
        await act(async () => { fireEvent.click(button('Inizia allenamento')); });
        const started = draft.write.mock.lastCall![0].workout;
        expect(started.readiness).toEqual({ capturedAt: started.globalStartTime, energy: 4, stress: undefined });

        cleanup();
        const skipped = fixture({ started: false, initial: { readiness: { energy: 4 } } });
        show(skipped.realm);
        const skip = await screen.findByRole('button', { name: 'Salta check-in e inizia' });
        await act(async () => { fireEvent.click(skip); });
        expect(skipped.draft.write.mock.lastCall![0].workout.readiness).toBeUndefined();
        expect(skipped.saveWorkoutDraft).toHaveBeenCalledOnce();
    });

    it('stores every change to a set on the device', async () => {
        const { realm, draft } = fixture();
        show(realm);
        await screen.findByRole('button', { name: 'Sincronizza seduta' });
        fireEvent.click(button(/^Panca piana/));
        const before = draft.write.mock.calls.length;
        fireEvent.click(button(/Aggiungi serie/i));
        expect(draft.write).toHaveBeenCalledTimes(before + 1);
        expect(draft.write.mock.lastCall![0].workout.exercises[0].sets).toHaveLength(2);
    });

    it('keeps the final review while the person returns to the session', async () => {
        const { realm, draft } = fixture();
        show(realm);
        fireEvent.click(await screen.findByRole('button', { name: /Termina allenamento/ }));
        const endedAt = draft.write.mock.lastCall![0].review.endedAt;
        expect(endedAt).toEqual(expect.any(Number));
        fireEvent.click(button('Torna all’allenamento'));
        expect(draft.write.mock.lastCall![0].review).toMatchObject({ endedAt: null, values: { pains: [] } });
        expect(button('Sincronizza seduta')).toBeDefined();
    });

    it('keeps ratings and pains of the review on the device', async () => {
        const { realm, draft } = fixture();
        show(realm);
        fireEvent.click(await screen.findByRole('button', { name: /Termina allenamento/ }));
        const values = () => draft.write.mock.lastCall![0].review.values;
        fireEvent.click(button('Umore: 4 su 5'));
        fireEvent.click(button('Stanchezza: 2 su 5'));
        fireEvent.click(button(/^Dolori muscolari/));
        fireEvent.change(screen.getByPlaceholderText(/Cerca muscolo dolorante/), { target: { value: 'petto destro' } });
        fireEvent.click(await screen.findByRole('button', { name: /^Petto destro.*Aggiungi$/ }));
        expect(values()).toEqual({ mood: '4', pump: '', fatigue: '2', water: '', pains: ['chest_right'] });
        fireEvent.click(button(/^Rimuovi dolore/));
        expect(values()).toEqual({ mood: '4', pump: '', fatigue: '2', water: '', pains: [] });
    });

    it('shows the report from the confirmed history and saves it as a routine', async () => {
        const done = { ...workout(true), routineName: 'Allenamento libero' };
        const onNavigateHome = vi.fn();
        const { realm, submit, closeWorkoutDraft } = fixture({ data: { history: [done] } });
        closeWorkoutDraft.mockResolvedValueOnce({ ...confirmed, draftCleared: false });
        show(realm, { onNavigateHome });
        fireEvent.click(await screen.findByRole('button', { name: /Termina allenamento/ }));
        await act(async () => { fireEvent.click(button('Salva e termina')); });
        expect(screen.getByRole('dialog')).toBeDefined();
        expect(screen.getByRole('alert').textContent).toContain('Una copia locale resta disponibile');
        fireEvent.click(button(/Salva come/i));
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Spinta libera' } });
        await act(async () => { fireEvent.click(button(/^Salva/)); });
        expect(submit).toHaveBeenCalledExactlyOnceWith({ type: 'routine.create', routine: expect.objectContaining({
            name: 'Spinta libera', exercises: [expect.objectContaining({ exId: 'bench' })],
        }) });
        fireEvent.click(screen.getAllByRole('button', { name: /Chiudi|Continua|Home/ })[0]!);
        expect(onNavigateHome).toHaveBeenCalledOnce();
    });

    it('does not reopen a session whose completion is still queued', async () => {
        const { realm, closeWorkoutDraft, openWorkoutDraft } = fixture();
        closeWorkoutDraft.mockResolvedValueOnce({ outcome: { kind: 'local-pending' }, draftCleared: false });
        show(realm);
        fireEvent.click(await screen.findByRole('button', { name: /Termina allenamento/ }));
        await act(async () => { fireEvent.click(button('Salva e termina')); });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(openWorkoutDraft).toHaveBeenCalledTimes(1);
    });

    it('reopens with the witness of the same person, and probes again on every visit', async () => {
        const { realm, openWorkoutDraft } = fixture();
        const resumeHint = { clear: vi.fn(), keepScope: vi.fn(), remember: vi.fn(), take: vi.fn(() => 'raw-copy') };
        const view = show(realm, { resumeHint });
        await screen.findByRole('button', { name: 'Sincronizza seduta' });
        expect(openWorkoutDraft).toHaveBeenCalledExactlyOnceWith(undefined, 'raw-copy');
        expect(resumeHint.remember).toHaveBeenCalledWith(expect.objectContaining({ uid: expect.any(String) }), null);
        view.unmount();

        openWorkoutDraft.mockReset().mockRejectedValue(new Error('changed'));
        const other = show(realm, { resumeHint });
        expect((await screen.findByRole('alert')).textContent).toContain('Riapertura automatica non verificabile');
        other.rerender(<KindeCandidateWorkout realm={realm} resumeHint={resumeHint} isActive={false} />);
        openWorkoutDraft.mockReset().mockImplementation(absent);
        other.rerender(<KindeCandidateWorkout realm={realm} resumeHint={resumeHint} isActive />);
        expect(await screen.findByRole('heading', { name: 'Sessione' })).toBeDefined();
        expect(screen.queryByRole('alert')).toBeNull();
    });
});
