import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PreSessionCheckIn from '../../../src/components/Training/PreSessionCheckIn';
import { UserDataSchema } from '../../../src/lib/schema';
import { readDeviceValueStrict, writeDeviceValue } from '../../../src/lib/sync/deviceStorage';
import { captureSession, invalidateSession } from '../../../src/lib/sync/session';
import { useAppStore } from '../../../src/store/useAppStore';
import type { UserData } from '../../../src/types';
import { startGuestSession } from '../../guestSession';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';

const NAME = 'draft:pre-session:w';
let owner: string;
const saved = () => readDeviceValueStrict(NAME, owner);
const save = (value: unknown) => writeDeviceValue(NAME, value === null ? null : JSON.stringify(value), owner);
const score = (metric: string, value: number) => screen.getByRole<HTMLButtonElement>('button', { name: `${metric}: ${value} su 5` });
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const blocked = () => useAppStore.getState().localPersistenceBlocked;

function mount() {
    const onStart = vi.fn(async () => true);
    const onCancel = vi.fn(async () => true);
    render(<PreSessionCheckIn workoutId="w" onStart={onStart} onCancel={onCancel} />);
    return { onStart, onCancel };
}

beforeEach(async () => {
    startGuestSession();
    owner = captureSession().owner;
    await prepareUnlockedTestArchive(owner);
    useAppStore.setState({ dataOwner: owner, localPersistenceBlocked: false, saveError: null, userData: UserDataSchema.parse({}) as unknown as UserData });
});

it('answers are kept when the check-in is reopened, and removed once the workout starts', async () => {
    save({ energy: 4, stress: 1 });
    const { onStart } = mount();
    expect(score('Energia', 4).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(score('Energia', 4));
    fireEvent.click(score('Recupero muscolare', 5));
    expect(JSON.parse(saved()!)).toEqual({ stress: 1, muscleRecovery: 5 });
    await press('Inizia allenamento');
    expect(onStart).toHaveBeenCalledExactlyOnceWith({ energy: undefined, stress: 1, muscleRecovery: 5 });
    expect(saved()).toBeNull();
    expect(blocked()).toBe(false);
});

it('answers stay when the start or the cancellation does not go through', async () => {
    save({ energy: 4 });
    const { onStart, onCancel } = mount();
    onStart.mockResolvedValueOnce(false);
    onCancel.mockResolvedValueOnce(false);
    await press('Inizia allenamento');
    await press('Annulla allenamento');
    expect(saved()).not.toBeNull();
    await press('Annulla allenamento');
    expect(saved()).toBeNull();
});

it('while the workout starts, nothing else can be pressed', async () => {
    const { onStart, onCancel } = mount();
    let finish!: (started: boolean) => void;
    onStart.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await press('Salta check-in e inizia');
    expect(onStart).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Avvio…' }).disabled).toBe(true);
    expect(score('Energia', 1).disabled).toBe(true);
    await press('Annulla allenamento');
    expect(onCancel).not.toHaveBeenCalled();
    await act(async () => { finish(false); });
    expect(score('Energia', 1).disabled).toBe(false);
});

describe('damaged or changed answers', () => {
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

    it.each([[{ energy: 6 }], [{ stress: 0 }], [{ motivation: 2.5 }], [{ energy: '3' }], [[4]], ['testo']])('%j is kept as it is and blocks the edits', async value => {
        save(value);
        const original = saved();
        const { onStart, onCancel } = mount();
        expect(blocked()).toBe(true);
        expect(useAppStore.getState().saveError).toContain('Quello che stavi scrivendo non si può leggere o salvare su questo dispositivo');
        fireEvent.click(score('Energia', 2));
        await press('Inizia allenamento');
        await press('Annulla allenamento');
        expect(score('Energia', 2).getAttribute('aria-pressed')).toBe('false');
        expect(onStart).not.toHaveBeenCalled();
        expect(onCancel).not.toHaveBeenCalled();
        expect(saved()).toBe(original);
    });

    it('answers given in another tab do not stop this one: each tab saves what it shows', async () => {
        const { onStart } = mount();
        save({ stress: 3 });
        fireEvent.click(score('Energia', 2));
        expect(JSON.parse(saved()!)).toEqual({ energy: 2 });
        save({ stress: 4 });
        await press('Inizia allenamento');
        expect(onStart).toHaveBeenCalledExactlyOnceWith({ energy: 2 });
        expect(blocked()).toBe(false);
    });

    it('cancelling here leaves the answers written later in another tab', async () => {
        const { onCancel } = mount();
        save({ stress: 3 });
        await press('Annulla allenamento');
        expect(onCancel).toHaveBeenCalledOnce();
        expect(JSON.parse(saved()!)).toEqual({ stress: 3 });
        expect(blocked()).toBe(false);
    });

    it('a check-in left open by a closed session does nothing, and does not block the new one', async () => {
        const { onStart } = mount();
        act(() => { invalidateSession(); });
        fireEvent.click(score('Energia', 2));
        await press('Inizia allenamento');
        expect(onStart).not.toHaveBeenCalled();
        expect(blocked()).toBe(false);
    });
});
