import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KindeDeviceDraftRecovery } from './KindeDeviceDraftRecovery';
import { useDialogStore } from '../../store/useDialogStore';

// The shared setup mock always accepts. Use the actual queued dialog store
// here so cancellation and delayed callbacks exercise the real contract.
vi.mock('../../store/useDialogStore', async () => vi.importActual<typeof import('../../store/useDialogStore')>('../../store/useDialogStore'));

const scope = {};
const available = {
    original: { quantity: 100, meal: 'Pranzo' },
    proposed: { quantity: '150', meal: 'Pranzo' },
    current: { quantity: 100, meal: 'Cena' },
    result: { quantity: 150, meal: 'Cena' },
    status: 'available' as const,
};
type Review = Omit<typeof available, 'status'> & { retained?: unknown; status: 'available' | 'already-current' | 'conflict' | 'invalid' };
const inspect = vi.fn<() => Review>();
const apply = vi.fn<(_review: Review) => Promise<void>>();
const current = vi.fn<() => boolean>();
function mount() {
    return render(<KindeDeviceDraftRecovery scope={scope} label="porzione"
        inspect={inspect} current={current} apply={apply} />);
}
const compare = () => fireEvent.click(screen.getByRole('button', { name: /Confronta bozza porzione/ }));
function requestRecovery() {
    fireEvent.click(screen.getByRole('button', { name: 'Recupera modifica' }));
    expect(useDialogStore.getState()).toMatchObject({ isOpen: true, type: 'confirm', title: 'Conferma recupero' });
}
const answer = async (approved: boolean) => {
    await act(async () => {
        if (approved) useDialogStore.getState().onConfirm();
        else useDialogStore.getState().onCancel();
    });
};

beforeEach(() => {
    useDialogStore.getState().cancelAll();
    inspect.mockReset().mockReturnValue(available);
    apply.mockReset().mockResolvedValue(undefined);
    current.mockReset().mockReturnValue(true);
});
afterEach(() => {
    cleanup();
    useDialogStore.getState().cancelAll();
});

describe('device draft recovery confirmation', () => {
    it('shows the effective result, and cancel never submits a change', async () => {
        mount();
        expect(inspect).not.toHaveBeenCalled();
        compare();
        const section = screen.getByRole('region', { name: 'Confronto bozza porzione' });
        const result = within(section).getByText('Risultato dopo la conferma').nextElementSibling;
        expect(result).not.toBeNull();
        expect(within(result as HTMLElement).getByText('Cena')).toBeTruthy();
        expect(apply).not.toHaveBeenCalled();
        requestRecovery();
        await answer(false);
        expect(apply).not.toHaveBeenCalled();
        compare();
        requestRecovery();
        await answer(true);
        expect(apply).toHaveBeenCalledExactlyOnceWith(available);
    });

    it.each(['conflict', 'invalid'] as const)('does not offer recovery for %s', status => {
        inspect.mockReturnValue({ ...available, status });
        mount();
        compare();
        const action = screen.getByRole('button', { name: 'Recupera modifica' }) as HTMLButtonElement;
        expect(action.disabled).toBe(true);
        fireEvent.click(action);
        expect(useDialogStore.getState().isOpen).toBe(false);
        expect(apply).not.toHaveBeenCalled();
        expect(screen.queryByText('Risultato dopo la conferma')).toBeNull();
    });

    it('shows retained conflicts separately from the result and requires explicit confirmation', async () => {
        const partial = { ...available, retained: { height: '184' } };
        inspect.mockReturnValue(partial);
        mount();
        compare();
        const retained = screen.getByText('Modifiche in conflitto conservate sul dispositivo').nextElementSibling;
        expect(retained).not.toBeNull();
        expect(within(retained as HTMLElement).getByText('184')).toBeTruthy();
        requestRecovery();
        expect(useDialogStore.getState().message).toContain('Le altre rimarranno sul dispositivo');
        await answer(true);
        expect(apply).toHaveBeenCalledExactlyOnceWith(partial);
    });

    it('requires a new comparison when the input changes during confirmation', async () => {
        mount();
        compare();
        requestRecovery();
        inspect.mockReturnValue({ ...available, proposed: { quantity: '180', meal: 'Pranzo' },
            result: { quantity: 180, meal: 'Cena' } });
        await answer(true);
        expect(apply).not.toHaveBeenCalled();
        expect(useDialogStore.getState()).toMatchObject({ isOpen: true, type: 'alert',
            message: 'La bozza o i dati sono cambiati. Ripeti il confronto.' });
        await answer(true);
        compare();
        requestRecovery();
        await answer(true);
        expect(apply).toHaveBeenCalledExactlyOnceWith(inspect.mock.results.at(-1)?.value);
    });

    it.each(['offline', 'pagehide', 'freeze', 'owner-change', 'unmount'] as const)(
        'rejects confirmation after %s without applying the preview', async reason => {
            const view = mount();
            compare();
            requestRecovery();
            // The late answer is delivered through the original queue, even
            // if the form has been hidden or unmounted.
            const confirm = useDialogStore.getState().onConfirm;
            await act(async () => {
                if (reason === 'owner-change') current.mockReturnValue(false);
                else if (reason === 'unmount') view.unmount();
                else (reason === 'freeze' ? document : window).dispatchEvent(new Event(reason));
                confirm();
            });
            expect(apply).not.toHaveBeenCalled();
            expect(useDialogStore.getState().isOpen).toBe(false);
        });
});
