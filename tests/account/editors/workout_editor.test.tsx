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
const show = (realm: Realm) => render(<KindeCandidateWorkout realm={realm} />);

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
});
