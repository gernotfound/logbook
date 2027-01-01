import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KindeWorkoutSession, type KindeWorkoutHost, type KindeWorkoutStatus } from '../../../src/components/Training/KindeWorkoutSession';
import { KindeDraftDiscarded } from '../../../src/lib/auth/kindeCandidateCatalogDraft';
import { parseStoredWorkout, type StoredWorkout } from '../../../src/lib/auth/kindeCandidateWorkoutDraft';
import { KindeLocalWorkoutUnreadableError } from '../../../src/lib/auth/kindeLocalWorkout';
import { resetWorkoutClockGuard, sampleWorkoutClock } from '../../../src/lib/workoutClockGuard';
import { stoppedWorkoutTimer } from '../../../src/lib/workoutTimerSnapshot';
import { getLocalDateString } from '../../../src/lib/utils/date';
import type { Exercise, UserData, WorkoutSession } from '../../../src/types';
import { accountRealm, confirmed, deferred, dialogs } from './accountEditorFixture';

/** The encrypted slot of this device: it outlives every render of the session. */
const device = vi.hoisted(() => ({
    raw: null as string | null, locked: false, refusesWrites: false, granted: true,
    diary: null as unknown, forgotten: 0, owner: '',
}));
vi.mock('../../../src/lib/auth/kindeWorkoutGrant', () => ({
    deviceKeys: () => [],
    findKindeWorkoutGrant: async () => device.granted ? {
        owner: device.owner, fenceEpoch: 1, healthConsentRevision: 1, recoveryGeneration: 1,
        sessionWitness: 'w', legalConsent: {}, isCurrent: () => device.granted, serverNow: () => Date.now(),
    } : null,
    forgetKindeWorkoutGrants: () => { device.forgotten += 1; device.granted = false; },
}));
vi.mock('../../../src/lib/auth/kindeLocalWorkout', async importOriginal => {
    const actual = await importOriginal<typeof import('../../../src/lib/auth/kindeLocalWorkout')>();
    return {
        ...actual,
        hasStoredKindeWorkout: () => device.raw !== null,
        readKindeLocalDiary: async () => device.diary,
        openKindeLocalWorkout: async () => {
            if (device.locked) throw new Error('La bozza è aperta in un’altra scheda.');
            device.locked = true;
            return {
                read: () => {
                    if (device.raw === 'damaged') throw new actual.KindeLocalWorkoutUnreadableError();
                    return device.raw === null ? null : parseStoredWorkout(JSON.parse(device.raw));
                },
                write: (next: StoredWorkout) => {
                    if (device.refusesWrites) throw new Error('quota');
                    device.raw = JSON.stringify(parseStoredWorkout(next));
                    return parseStoredWorkout(JSON.parse(device.raw));
                },
                discard: () => { device.raw = null; },
                close: async () => { device.locked = false; },
            };
        },
    };
});

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const stored = () => JSON.parse(device.raw!) as StoredWorkout;
let dialog: ReturnType<typeof dialogs>;
let connected: boolean;
const setConnected = (value: boolean) => {
    connected = value;
    window.dispatchEvent(new Event(value ? 'online' : 'offline'));
};
beforeEach(() => {
    dialog = dialogs();
    connected = true;
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => connected);
    Object.assign(device, { raw: null, locked: false, refusesWrites: false, granted: true, diary: null, forgotten: 0,
        owner: 'user:k_' + 'X'.repeat(43) });
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

const bench: Exercise = { id: 'bench', name: 'Panca piana', muscles: ['petto'], setsCount: 0, sets: [], trackingType: 'weight_reps' };
const routine = { id: 'r1', name: 'Spinta', exercises: [{ exId: 'bench', setsCount: 1 }] };
const workout = (started: boolean): WorkoutSession => ({
    id: 'w1', routineName: 'Spinta', date: getLocalDateString(),
    ...(started ? { globalStartTime: Date.now() - 60_000 } : {}),
    exercises: [{ id: 'we1', exId: 'bench', sessionNote: '', sets: [{ id: 's1', kg: '80', reps: '8' }] }],
} as WorkoutSession);
const keep = (started = true, patch: Partial<StoredWorkout> = {}) => {
    device.raw = JSON.stringify({ version: 2, workout: workout(started), online: false, readiness: {}, review: null,
        timer: stoppedWorkoutTimer(), notes: {}, closure: null, submitted: false, ...patch });
};
const diary = (data: Partial<UserData> = {}): Partial<UserData> =>
    ({ library: [bench], history: [], routines: [routine], trainingCycles: [], ...data });

function fixture(data?: Partial<UserData>) {
    const handle = { close: vi.fn() };
    const openWorkoutDraft = vi.fn(async (): Promise<typeof handle> => {
        if (device.locked) throw new Error('La bozza è aperta in un’altra scheda.');
        return handle;
    });
    // A confirmed save empties the slot.
    const saveWorkoutDraft = vi.fn(async (_draft: unknown): Promise<unknown> => { device.raw = null; return confirmed; });
    const account = accountRealm(diary(data), { openWorkoutDraft, saveWorkoutDraft, recheck: vi.fn(async () => undefined) });
    return { ...account, openWorkoutDraft, saveWorkoutDraft };
}
type Props = Parameters<typeof KindeWorkoutSession>[0];
type Account = ReturnType<typeof fixture>;

function show(account: Account | null, props: Partial<Props> = {}, visible = true) {
    const slot = document.createElement('div');
    document.body.append(slot);
    const toHome = vi.fn();
    const onRetry = vi.fn();
    let status!: KindeWorkoutStatus;
    const ready: KindeWorkoutHost | null = account && { slot, visible, blocked: false, failure: false, state: account.realm.state,
        realm: () => account.realm, toPlanning: vi.fn(), toHome };
    const element = (host: KindeWorkoutHost | null, next: Partial<Props>) => <KindeWorkoutSession phase="consent-confirmed" host={host}
        onRetry={onRetry} onStatus={value => { status = value; }} {...props} {...next} />;
    const view = render(element(ready, {}));
    return {
        toHome, onRetry, slot, status: () => status,
        update: (next: Partial<Props>, opened = true) => view.rerender(element(
            opened ? ready : ready && { ...ready, slot: null, state: { phase: 'suspended' } as KindeWorkoutHost['state'] }, next)),
        unmount: () => { view.unmount(); slot.remove(); },
    };
}
const endSession = async () => {
    fireEvent.click(await screen.findByRole('button', { name: /Termina allenamento/ }));
    await act(async () => { fireEvent.click(button('Salva e termina')); });
};

describe('account workout session on the device', () => {
    it('prepares, starts and changes a workout without reaching the account', async () => {
        const account = fixture();
        const view = show(account);
        await screen.findByRole('button', { name: 'Allenamento libero' });
        await act(async () => { fireEvent.click(button('Allenamento libero')); });
        expect(stored()).toMatchObject({ online: false, workout: { exercises: [] } });
        expect(view.status()).toMatchObject({ running: { exercises: { length: 0 } }, standalone: false });
        await act(async () => { fireEvent.click(button('Inizia allenamento')); });
        expect(stored().workout.globalStartTime).toEqual(expect.any(Number));
        expect(button(/Termina allenamento/)).toBeDefined();
        expect(account.saveWorkoutDraft).not.toHaveBeenCalled();
        expect(account.submit).not.toHaveBeenCalled();
    });

    it('stores the check-in with the start, and leaves it out when skipped', async () => {
        keep(false);
        const first = show(fixture());
        fireEvent.click(await screen.findByRole('button', { name: 'Energia: 4 su 5' }));
        fireEvent.click(button('Stress: 2 su 5'));
        fireEvent.click(button('Stress: 2 su 5'));
        await act(async () => { fireEvent.click(button('Inizia allenamento')); });
        const { workout: started } = stored();
        expect(started.readiness).toEqual({ capturedAt: started.globalStartTime, energy: 4 });
        await act(async () => { first.unmount(); });

        keep(false, { readiness: { energy: 4 } });
        show(fixture());
        const skip = await screen.findByRole('button', { name: 'Salta check-in e inizia' });
        await act(async () => { fireEvent.click(skip); });
        expect(stored().workout.globalStartTime).toEqual(expect.any(Number));
        expect(stored().workout.readiness).toBeUndefined();
    });

    it('stores every change to a set, and finds it again after a restart without the network', async () => {
        keep();
        const first = show(fixture());
        fireEvent.click(await screen.findByRole('button', { name: /^Panca piana/ }));
        fireEvent.click(button(/Aggiungi serie/i));
        expect(stored().workout.exercises[0]!.sets).toHaveLength(2);
        await act(async () => { first.unmount(); });

        connected = false;
        device.diary = diary();
        const second = show(null, { phase: 'unavailable' });
        expect(await screen.findByRole('button', { name: /^Panca piana/ })).toBeDefined();
        expect(screen.queryByText(/Senza rete/)).toBeNull();
        expect(screen.getByRole('navigation', { name: 'Navigazione principale' })).toBeDefined();
        expect(second.status()).toMatchObject({ running: { routineName: 'Spinta' }, standalone: true });
        fireEvent.click(button(/^Panca piana/));
        fireEvent.click(button(/Aggiungi serie/i));
        expect(stored().workout.exercises[0]!.sets).toHaveLength(3);
    });

    it('starts a routine after a cold start without the network', async () => {
        connected = false;
        device.diary = diary();
        show(null, { phase: 'unavailable' });
        const start = await screen.findByRole('button', { name: /Spinta/ });
        await act(async () => { fireEvent.click(start); });
        expect(stored().workout).toMatchObject({ routineId: 'r1', exercises: [{ exId: 'bench' }] });
    });

    it('says when the routines were never on this device', async () => {
        connected = false;
        show(null, { phase: 'unavailable' });
        expect(await screen.findByText(/apri il diario una volta con la rete/)).toBeDefined();
    });

    it('keeps the open panel and the focused field when the network drops and returns', async () => {
        keep();
        const view = show(fixture());
        fireEvent.click(await screen.findByRole('button', { name: /^Panca piana/ }));
        const field = view.slot.querySelector<HTMLInputElement>('input')!;
        field.focus();
        act(() => setConnected(false));
        view.update({}, false);
        expect(view.status().standalone).toBe(true);
        expect(view.slot.contains(field)).toBe(false);
        expect(document.activeElement).toBe(field);
        act(() => setConnected(true));
        view.update({}, true);
        expect(view.slot.contains(field)).toBe(true);
        expect(document.activeElement).toBe(field);
    });

    it('blocks the end when the device refused the last change', async () => {
        keep();
        const account = fixture();
        show(account);
        await screen.findByRole('button', { name: /Termina allenamento/ });
        device.refusesWrites = true;
        fireEvent.click(button(/Termina allenamento/));
        expect(screen.getByRole('alert').textContent).toContain('L’ultima modifica non è stata salvata');
        expect(screen.queryByText('Com’è andato l’allenamento?')).toBeNull();
        expect(stored().closure).toBeNull();
    });

    it('keeps the review open when the device cannot store the end, then ends once', async () => {
        keep();
        const account = fixture();
        show(account);
        fireEvent.click(await screen.findByRole('button', { name: /Termina allenamento/ }));
        device.refusesWrites = true;
        await act(async () => { fireEvent.click(button('Salva e termina')); });
        expect(screen.getByRole('alert').textContent).toContain('L’allenamento è ancora aperto');
        device.refusesWrites = false;
        await act(async () => { fireEvent.click(button('Salva e termina')); });
        expect(screen.getByRole('dialog')).toBeDefined();
        await waitFor(() => expect(account.saveWorkoutDraft).toHaveBeenCalledOnce());
    });

    it('keeps the review while the person returns to the session', async () => {
        keep();
        show(fixture());
        fireEvent.click(await screen.findByRole('button', { name: /Termina allenamento/ }));
        expect(stored().review?.endedAt).toEqual(expect.any(Number));
        fireEvent.click(button('Umore: 4 su 5'));
        fireEvent.click(button('Stanchezza: 2 su 5'));
        fireEvent.click(button(/^Dolori muscolari/));
        fireEvent.change(screen.getByPlaceholderText(/Cerca muscolo dolorante/), { target: { value: 'petto destro' } });
        fireEvent.click(await screen.findByRole('button', { name: /^Petto destro.*Aggiungi$/ }));
        expect(stored().review?.values).toEqual({ mood: '4', pump: '', fatigue: '2', water: '', pains: ['chest_right'] });
        await act(async () => { fireEvent.click(button(/^Rimuovi dolore/)); });
        fireEvent.click(button('Torna all’allenamento'));
        expect(stored().review).toEqual({ endedAt: null, values: { mood: '4', pump: '', fatigue: '2', water: '', pains: [] } });
        expect(button(/Termina allenamento/)).toBeDefined();
    });

    it('shows each step from its top, and leaves the page alone otherwise', async () => {
        const scrollTo = vi.spyOn(window, 'scrollTo');
        keep();
        const account = fixture();
        const view = show(account);
        const end = await screen.findByRole('button', { name: /Termina allenamento/ });
        scrollTo.mockClear();
        view.update({}, false);
        view.update({});
        expect(scrollTo).not.toHaveBeenCalled();
        fireEvent.click(end);
        expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior: 'instant' });
        fireEvent.click(button('Umore: 4 su 5'));
        expect(scrollTo).toHaveBeenCalledOnce();
    });

    it('keeps the exercise note with the workout, not in a save of its own', async () => {
        keep();
        const account = fixture();
        show(account);
        fireEvent.click(await screen.findByRole('button', { name: /^Panca piana/ }));
        fireEvent.click(button(/^Setup/));
        const note = screen.getByLabelText('Note esercizio');
        fireEvent.change(note, { target: { value: 'Sedile 4' } });
        await act(async () => { fireEvent.blur(note); });
        expect(stored().notes).toEqual({ bench: { base: '', value: 'Sedile 4' } });
        expect(account.submit).not.toHaveBeenCalled();
        expect(screen.queryByRole('alert')).toBeNull();
    });
});

describe('the screen of the device', () => {
    const held = { now: 0, asked: 0 };
    beforeEach(() => {
        Object.assign(held, { now: 0, asked: 0 });
        Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => {
            held.now += 1;
            held.asked += 1;
            return { addEventListener: () => {}, release: async () => { held.now -= 1; } };
        } } });
    });
    afterEach(() => { Reflect.deleteProperty(navigator, 'wakeLock'); });

    it('stays on from the start to the save, also while another page is shown', async () => {
        keep(false);
        const view = show(fixture(), {}, false);
        await waitFor(() => expect(view.status().running).not.toBeNull());
        expect(held.asked).toBe(0);
        await act(async () => { view.unmount(); });

        keep();
        const running = show(fixture(), {}, false);
        await waitFor(() => expect(held.now).toBe(1));
        running.update({ phase: 'checking' }, false);
        running.update({}, true);
        await act(async () => {});
        expect(held).toEqual({ now: 1, asked: 1 });
        await act(async () => { running.unmount(); });
        expect(held.now).toBe(0);

        show(fixture());
        await waitFor(() => expect(held.now).toBe(1));
        await endSession();
        expect(held.now).toBe(0);
    });

    it('may turn off again once the workout is deleted', async () => {
        keep();
        show(fixture());
        await waitFor(() => expect(held.now).toBe(1));
        dialog.confirm.mockResolvedValue(true);
        await act(async () => { fireEvent.click(button(/Elimina/)); });
        expect(held.now).toBe(0);
    });
});

describe('the one save at the end', () => {
    it('delivers the finished workout once and shows its report', async () => {
        keep(true, { workout: { ...workout(true), routineName: 'Allenamento libero' } });
        const account = fixture();
        const view = show(account);
        await endSession();
        await waitFor(() => expect(account.saveWorkoutDraft).toHaveBeenCalledOnce());
        await waitFor(() => expect(screen.queryByText(/Salvataggio dell’allenamento in corso/)).toBeNull());
        expect(screen.getByRole('dialog')).toBeDefined();
        fireEvent.click(button(/Salva come/i));
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Spinta libera' } });
        await act(async () => { fireEvent.click(button(/^Salva/)); });
        expect(account.submit).toHaveBeenCalledExactlyOnceWith({ type: 'routine.create', routine: expect.objectContaining({
            name: 'Spinta libera', exercises: [expect.objectContaining({ exId: 'bench' })],
        }) });
        fireEvent.click(screen.getAllByRole('button', { name: /Chiudi|Continua|Home/ })[0]!);
        expect(view.toHome).toHaveBeenCalledOnce();
        expect(account.saveWorkoutDraft).toHaveBeenCalledOnce();
    });

    it('does not show or save a completed report after switching accounts in the same page', async () => {
        const owner = device.owner;
        keep(true, { workout: { ...workout(true), routineName: 'Seduta del primo account' } });
        const first = fixture();
        const view = show(first);
        await endSession();
        await waitFor(() => expect(first.saveWorkoutDraft).toHaveBeenCalledOnce());
        expect((await screen.findByRole('dialog')).textContent).toContain('Seduta del primo account');

        device.granted = false;
        await act(async () => { view.update({ phase: 'checking', host: null }); });
        device.owner = 'user:k_' + 'Y'.repeat(43);
        device.granted = true;
        const second = fixture({ library: [], history: [], routines: [] });
        const secondState = second.realm.state;
        if (secondState.phase !== 'ready') throw new Error('Second account is not ready.');
        const host: KindeWorkoutHost = {
            slot: view.slot, visible: true, blocked: false, failure: false,
            state: { ...secondState, snapshot: { ...secondState.snapshot, owner: device.owner } },
            realm: () => second.realm, toPlanning: vi.fn(), toHome: vi.fn(),
        };
        await act(async () => { view.update({ host }); });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.queryByRole('button', { name: /Salva come/i })).toBeNull();
        expect(second.submit).not.toHaveBeenCalled();

        device.granted = false;
        await act(async () => { view.update({ phase: 'checking', host: null }); });
        device.owner = owner;
        device.granted = true;
        await act(async () => { view.update({}); });
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('waits for the network, says so, and leaves by itself when it returns', async () => {
        keep();
        const account = fixture();
        const view = show(account);
        await screen.findByRole('button', { name: /Termina allenamento/ });
        act(() => setConnected(false));
        view.update({}, false);
        await endSession();
        expect(screen.getByText(/non ancora salvato online/).textContent).toContain('parte da solo quando torna la rete');
        fireEvent.click(button('Riprova'));
        expect(view.onRetry).toHaveBeenCalledOnce();
        expect(stored().closure).toMatchObject({ kind: 'complete' });
        expect(account.saveWorkoutDraft).not.toHaveBeenCalled();
        act(() => setConnected(true));
        view.update({}, true);
        await waitFor(() => expect(account.saveWorkoutDraft).toHaveBeenCalledOnce());
        await waitFor(() => expect(screen.queryByText(/non ancora salvato online/)).toBeNull());
        expect(device.raw).toBeNull();
    });

    describe('when the device is connected but the diary does not answer', () => {
        beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] }); });
        afterEach(() => { vi.useRealTimers(); });
        const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
        const saving = 'Salvataggio dell’allenamento in corso…';

        it('asks again by itself, first at once and then less often, and only then says it is not saved', async () => {
            keep();
            const account = fixture();
            const view = show(account);
            await screen.findByRole('button', { name: /Termina allenamento/ });
            view.update({ phase: 'unavailable' }, false);
            await pass(120_000);
            expect(view.onRetry).not.toHaveBeenCalled();
            await endSession();
            expect(screen.getByText(saving)).toBeDefined();
            await pass(300);
            expect(view.onRetry).toHaveBeenCalledOnce();
            view.update({ phase: 'checking' }, false);
            await pass(20_000);
            expect(view.onRetry).toHaveBeenCalledOnce();
            view.update({ phase: 'unavailable' }, false);
            expect(screen.getByText(/non ancora salvato online/).textContent).toContain('riproviamo da soli');
            await pass(4_000);
            expect(view.onRetry).toHaveBeenCalledOnce();
            await pass(1_500);
            expect(view.onRetry).toHaveBeenCalledTimes(2);
            view.update({}, true);
            await waitFor(() => expect(account.saveWorkoutDraft).toHaveBeenCalledOnce());
            await waitFor(() => expect(device.raw).toBeNull());
            await pass(120_000);
            expect(view.onRetry).toHaveBeenCalledTimes(2);
        });

        it('waits a minute after too many requests, and does not ask from the background', async () => {
            keep();
            const view = show(fixture());
            await screen.findByRole('button', { name: /Termina allenamento/ });
            view.update({ phase: 'unavailable', rateLimited: true }, false);
            await endSession();
            expect(screen.queryByText(saving)).toBeNull();
            await pass(50_000);
            expect(view.onRetry).not.toHaveBeenCalled();
            await pass(11_000);
            expect(view.onRetry).toHaveBeenCalledOnce();
            vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
            await pass(180_000);
            expect(view.onRetry).toHaveBeenCalledOnce();
        });

        it('opens again a diary that failed after the access was verified', async () => {
            keep();
            const account = fixture();
            const slot = document.createElement('div');
            const retry = vi.fn();
            const element = (failure: KindeWorkoutHost['failure']) => <KindeWorkoutSession phase="consent-confirmed" onRetry={retry} onStatus={() => {}}
                host={{ slot, visible: true, blocked: true, failure, state: { phase: 'unavailable' }, realm: () => account.realm,
                    toPlanning: vi.fn(), toHome: vi.fn() } as unknown as KindeWorkoutHost} />;
            const first = render(element('archive'));
            await endSession();
            await pass(300);
            expect(retry).toHaveBeenCalledOnce();
            expect(screen.getByText(/non ancora salvato online/).textContent).toContain('riproviamo da soli');
            await act(async () => { first.unmount(); });

            // After a restart there is no report on the screen, only the finished workout.
            retry.mockClear();
            const again = render(element(false));
            await pass(70_000);
            expect(retry).not.toHaveBeenCalled();
            again.rerender(element('archive'));
            await pass(300);
            expect(retry).toHaveBeenCalledOnce();
        });

        it('keeps the report on the screen while it asks again, whatever page was open before', async () => {
            keep();
            const view = show(fixture(), {}, false);
            await waitFor(() => expect(view.status().running).not.toBeNull());
            view.update({ phase: 'unavailable' }, false);
            await endSession();
            await pass(300);
            view.update({ phase: 'checking' }, false);
            expect(view.status().standalone).toBe(true);
            expect(screen.getByRole('dialog')).toBeDefined();
        });
    });

    it('delivers after a restart a workout finished without the network, even with the diary on another page', async () => {
        const done = workout(true);
        keep(true, { workout: { ...done, globalEndTime: Date.now() }, closure: { kind: 'complete', writtenAt: Date.now() } });
        const account = fixture();
        show(account, {}, false);
        await waitFor(() => expect(account.saveWorkoutDraft).toHaveBeenCalledOnce());
        expect(device.raw).toBeNull();
    });

    it('offers to retry or drop a workout the account refused', async () => {
        const account = fixture();
        account.saveWorkoutDraft.mockRejectedValueOnce(new Error('refused'));
        keep(true, { workout: { ...workout(true), globalEndTime: Date.now() }, closure: { kind: 'complete', writtenAt: Date.now() } });
        const view = show(account);
        expect(await screen.findByText(/l’invio non è riuscito/)).toBeDefined();
        expect(account.saveWorkoutDraft).toHaveBeenCalledOnce();
        await act(async () => { fireEvent.click(button('Riprova')); });
        await waitFor(() => expect(account.saveWorkoutDraft).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(device.raw).toBeNull());
        await act(async () => { view.unmount(); });

        keep(true, { workout: { ...workout(true), globalEndTime: Date.now() }, closure: { kind: 'complete', writtenAt: Date.now() } });
        const other = fixture();
        other.saveWorkoutDraft.mockRejectedValue(new Error('refused'));
        show(other);
        dialog.confirm.mockResolvedValueOnce(false);
        await screen.findByRole('button', { name: 'Elimina' });
        await act(async () => { fireEvent.click(button('Elimina')); });
        expect(device.raw).not.toBeNull();
        await act(async () => { fireEvent.click(button('Elimina')); });
        await waitFor(() => expect(device.raw).toBeNull());
        expect(await screen.findByRole('heading', { name: 'Sessione' })).toBeDefined();
    });

    it('takes a workout the account already recorded as saved', async () => {
        keep(true, { workout: { ...workout(true), globalEndTime: Date.now() }, closure: { kind: 'complete', writtenAt: Date.now() } });
        const account = fixture();
        account.openWorkoutDraft.mockImplementationOnce(async () => { device.raw = null; throw new KindeDraftDiscarded(); });
        show(account);
        expect(await screen.findByRole('heading', { name: 'Sessione' })).toBeDefined();
        expect(account.saveWorkoutDraft).not.toHaveBeenCalled();
        expect(screen.queryByRole('alert')).toBeNull();
    });
});

describe('what the person reads and can still do', () => {
    const finished = (patch: Partial<StoredWorkout> = {}) => keep(true, {
        workout: { ...workout(true), globalEndTime: Date.now() }, closure: { kind: 'complete', writtenAt: Date.now() }, ...patch });

    it('lets the session go on once the device accepts changes again', async () => {
        keep(false);
        show(fixture());
        const start = await screen.findByRole('button', { name: 'Inizia allenamento' });
        device.refusesWrites = true;
        fireEvent.click(button('Energia: 4 su 5'));
        expect(screen.getByRole('alert').textContent).toContain('L’ultima modifica non è stata salvata');
        device.refusesWrites = false;
        await act(async () => { fireEvent.click(start); });
        expect(stored().workout.globalStartTime).toBeUndefined();
        fireEvent.click(button('Energia: 4 su 5'));
        expect(screen.queryByRole('alert')).toBeNull();
        await act(async () => { fireEvent.click(start); });
        expect(stored().workout).toMatchObject({ globalStartTime: expect.any(Number), readiness: { energy: 4 } });
    });

    it('asks once when the button is pressed twice', async () => {
        keep();
        show(fixture());
        const remove = await screen.findByRole('button', { name: 'Elimina' });
        const answer = deferred<boolean>();
        dialog.confirm.mockReturnValue(answer.promise);
        fireEvent.click(remove);
        fireEvent.click(remove);
        expect(dialog.confirm).toHaveBeenCalledOnce();
        await act(async () => { answer.resolve(false); });
        expect(stored().closure).toBeNull();
    });

    it('tries again by itself after a refusal when the access is verified again', async () => {
        finished();
        const account = fixture();
        account.saveWorkoutDraft.mockRejectedValueOnce(new Error('refused'));
        const view = show(account);
        await screen.findByText(/l’invio non è riuscito/);
        await act(async () => { view.update({ phase: 'checking' }, false); });
        await act(async () => { view.update({}, true); });
        await waitFor(() => expect(account.saveWorkoutDraft).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(device.raw).toBeNull());
    });

    it('asks the diary to verify itself again when its view expired', async () => {
        finished();
        const account = fixture();
        const recheck = vi.mocked(account.realm.recheck);
        account.saveWorkoutDraft.mockRejectedValue(new Error('refused'));
        const slot = document.body.appendChild(document.createElement('div'));
        const host = (phase: string) => ({ slot, visible: true, blocked: false, toPlanning: vi.fn(), toHome: vi.fn(),
            state: phase === 'ready' ? account.realm.state : { phase }, realm: () => account.realm }) as unknown as KindeWorkoutHost;
        const retry = vi.fn();
        const element = (phase: string) => <KindeWorkoutSession phase="consent-confirmed" host={host(phase)} onRetry={retry} onStatus={() => {}} />;
        const view = render(element('ready'));
        await screen.findByText(/l’invio non è riuscito/);
        act(() => setConnected(false));
        view.rerender(element('recheck-required'));
        fireEvent.click(button('Riprova'));
        expect(recheck).toHaveBeenCalledOnce();
        expect(retry).not.toHaveBeenCalled();
        slot.remove();
    });

    it('waits for another editor that is opening its copy before it sends the workout', async () => {
        finished();
        const account = fixture();
        let free = false;
        account.realm.captureEditWitness = () => ({ owner: device.owner, isCurrent: () => free });
        show(account);
        expect(await screen.findByText('Salvataggio dell’allenamento in corso…')).toBeDefined();
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
        expect(account.openWorkoutDraft).not.toHaveBeenCalled();
        free = true;
        await waitFor(() => expect(account.saveWorkoutDraft).toHaveBeenCalledOnce());
    });

    it('explains a deletion that has not reached the account yet', async () => {
        keep(true, { online: true });
        connected = false;
        device.diary = diary();
        show(null, { phase: 'unavailable' });
        const remove = await screen.findByRole('button', { name: 'Elimina' });
        await act(async () => { fireEvent.click(remove); });
        expect(await screen.findByText(/non ancora dall’account\. L’eliminazione parte da sola/)).toBeDefined();
        expect(stored().closure).toMatchObject({ kind: 'delete' });
    });

    it('does not end the workout when the clock of the device changed', async () => {
        keep();
        show(fixture());
        fireEvent.click(await screen.findByRole('button', { name: /Termina allenamento/ }));
        const now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 3_600_000);
        sampleWorkoutClock('w1', stored().workout.globalStartTime!);
        await act(async () => { fireEvent.click(button('Salva e termina')); });
        clock.mockRestore();
        expect(screen.getByRole('alert').textContent).toContain('L’orologio del dispositivo è cambiato');
        expect(stored().closure).toBeNull();
        resetWorkoutClockGuard('w1');
    });

    it('closes the report when the server ends the access', async () => {
        keep();
        const view = show(fixture());
        await endSession();
        expect(await screen.findByRole('dialog')).toBeDefined();
        await act(async () => { view.update({ phase: 'signed-out', host: null }); });
        device.granted = true;
        await act(async () => { view.update({}, true); });
        await screen.findByRole('heading', { name: 'Sessione' });
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('never shows the routines of the previous account', async () => {
        const view = show(fixture());
        await screen.findByRole('button', { name: /Spinta/ });
        device.owner = 'user:k_' + 'Y'.repeat(43);
        await act(async () => { view.update({ phase: 'signed-out', host: null }); });
        device.granted = true;
        connected = false;
        await act(async () => { view.update({ phase: 'unavailable', host: null }); });
        expect(await screen.findByText(/apri il diario una volta con la rete/)).toBeDefined();
        expect(screen.queryByRole('button', { name: /Spinta/ })).toBeNull();
    });

    it('mentions the missing network only to who leaves the workout', async () => {
        keep();
        const view = show(fixture());
        await screen.findByRole('button', { name: /Termina allenamento/ });
        act(() => setConnected(false));
        view.update({}, false);
        expect(screen.queryByText(/Senza rete/)).toBeNull();
        fireEvent.click(button('Allenamento'));
        expect(dialog.alert).not.toHaveBeenCalled();
        fireEvent.click(button('Nutrizione'));
        expect(dialog.alert).toHaveBeenLastCalledWith(expect.stringContaining('Senza rete puoi usare soltanto l’allenamento'));
        expect(view.onRetry).not.toHaveBeenCalled();

        act(() => setConnected(true));
        view.update({ phase: 'unavailable', rateLimited: true }, false);
        expect(screen.queryByText(/non risponde/)).toBeNull();
        fireEvent.click(button('Home'));
        expect(dialog.alert).toHaveBeenLastCalledWith(expect.stringContaining('attendi circa un minuto'));
        expect(view.onRetry).not.toHaveBeenCalled();
        const now = performance.now();
        vi.spyOn(performance, 'now').mockReturnValue(now + 61_000);
        fireEvent.click(button('Home'));
        expect(dialog.alert).toHaveBeenLastCalledWith(expect.stringContaining('non è ancora collegato'));
        expect(view.onRetry).toHaveBeenCalledOnce();
        view.update({ phase: 'unavailable', rateLimited: false }, false);
        fireEvent.click(button('Home'));
        expect(view.onRetry).toHaveBeenCalledTimes(2);
    });

    it('still says why the workout took the place of another page', async () => {
        keep();
        const view = show(fixture(), {}, false);
        await waitFor(() => expect(view.status().running).not.toBeNull());
        act(() => setConnected(false));
        view.update({}, false);
        expect(screen.getByText(/^Senza rete\./).textContent).toContain('L’allenamento funziona lo stesso');
        expect(screen.queryByRole('navigation')).toBeNull();
    });

    it('offers the diary when it did not open again under a running workout', async () => {
        keep();
        const account = fixture();
        const slot = document.createElement('div');
        let status!: KindeWorkoutStatus;
        const host = { slot, visible: true, blocked: true, state: { phase: 'suspended' }, realm: () => account.realm,
            toPlanning: vi.fn(), toHome: vi.fn() } as unknown as KindeWorkoutHost;
        device.diary = diary();
        render(<KindeWorkoutSession phase="consent-confirmed" host={host} onRetry={vi.fn()} onStatus={value => { status = value; }} />);
        await screen.findByRole('button', { name: /Termina allenamento/ });
        expect(status.standalone).toBe(true);
        expect(screen.queryByText(/Il diario non si è riaperto/)).toBeNull();
        fireEvent.click(button('Home'));
        expect(status).toMatchObject({ standalone: false, running: { routineName: 'Spinta' } });
    });
});

describe('deletion, transfer and refusals', () => {
    it.each([{ online: false, saves: 0 }, { online: true, saves: 1 }])('deletes after confirmation: %j', async ({ online, saves }) => {
        keep(true, { online });
        const account = fixture();
        show(account);
        const remove = await screen.findByRole('button', { name: 'Elimina' });
        dialog.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(remove); });
        expect(stored().closure).toBeNull();
        await act(async () => { fireEvent.click(button('Elimina')); });
        expect(await screen.findByRole('heading', { name: 'Sessione' })).toBeDefined();
        expect(account.saveWorkoutDraft).toHaveBeenCalledTimes(saves);
        expect(device.raw).toBeNull();
    });

    it('does not delete when the permission ended while the person was answering', async () => {
        keep();
        show(fixture());
        const remove = await screen.findByRole('button', { name: 'Elimina' });
        const answer = deferred<boolean>();
        dialog.confirm.mockReturnValueOnce(answer.promise);
        fireEvent.click(remove);
        device.granted = false;
        await act(async () => { answer.resolve(true); });
        expect(stored().closure).toBeNull();
    });

    it('continues on the device a workout the account holds as active', async () => {
        const account = fixture({ activeWorkout: workout(true) });
        show(account);
        expect(await screen.findByRole('button', { name: /Termina allenamento/ })).toBeDefined();
        expect(stored()).toMatchObject({ online: true, workout: { id: 'w1' } });
        expect(account.saveWorkoutDraft).not.toHaveBeenCalled();
    });

    it('closes the session, keeps its copy and says so when the server ends the access', async () => {
        keep();
        const view = show(fixture());
        await screen.findByRole('button', { name: /Termina allenamento/ });
        await act(async () => { view.update({ phase: 'signed-out', host: null }); });
        expect(screen.queryByRole('button', { name: /Termina allenamento/ })).toBeNull();
        expect(device.forgotten).toBeGreaterThan(0);
        expect(stored().workout.id).toBe('w1');
        expect(screen.getByText(/accedi per continuare/)).toBeDefined();
        expect(view.status()).toEqual({ running: null, standalone: false });
    });

    it('leaves the editor and says so when the access ends without the network', async () => {
        keep();
        connected = false;
        device.diary = diary();
        const view = show(null, { phase: 'unavailable' });
        const end = await screen.findByRole('button', { name: /Termina allenamento/ });
        expect(screen.queryByText(/accedi per continuare/)).toBeNull();
        device.granted = false;
        await act(async () => { fireEvent.click(end); });
        expect(await screen.findByText(/accedi per continuare/)).toBeDefined();
        expect(screen.queryByRole('button', { name: /Termina allenamento/ })).toBeNull();
        expect(view.status()).toEqual({ running: null, standalone: false });
        expect(stored()).toMatchObject({ workout: { id: 'w1' }, review: null });
        expect(device.locked).toBe(false);
    });

    it('waits for the other tab and does not offer a second session', async () => {
        keep();
        device.locked = true;
        show(fixture());
        expect((await screen.findByRole('alert')).textContent).toContain('un’altra scheda');
        expect(screen.queryByRole('heading', { name: 'Sessione' })).toBeNull();
        device.locked = false;
        await act(async () => { fireEvent.click(button('Riprova')); });
        expect(await screen.findByRole('button', { name: /Termina allenamento/ })).toBeDefined();
    });

    it('drops an unreadable copy only by request', async () => {
        expect(new KindeLocalWorkoutUnreadableError()).toBeInstanceOf(Error);
        device.raw = 'damaged';
        show(fixture());
        const drop = await screen.findByRole('button', { name: 'Elimina la copia' });
        expect(device.raw).toBe('damaged');
        await act(async () => { fireEvent.click(drop); });
        expect(await screen.findByRole('heading', { name: 'Sessione' })).toBeDefined();
    });
});
