import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KindeDeviceDraftRecovery } from './KindeDeviceDraftRecovery';
import { useDialogStore } from '../../store/useDialogStore';

const scope = {};
const available = {
    original: { quantity: 100, meal: 'Pranzo' },
    proposed: { quantity: '150', meal: 'Pranzo' },
    current: { quantity: 100, meal: 'Cena' },
    result: { quantity: 150, meal: 'Cena' },
    status: 'available' as const,
};
type Review = Omit<typeof available, 'status'> & { status: 'available' | 'already-current' | 'conflict' | 'invalid' };
const inspect = vi.fn<() => Review>();
const apply = vi.fn<(_review: Review) => Promise<void>>();
const current = vi.fn<() => boolean>();
const showConfirm = vi.fn<() => Promise<boolean>>();
const showAlert = vi.fn<() => Promise<void>>();
function mount() {
    return render(<KindeDeviceDraftRecovery scope={scope} label="porzione"
        inspect={inspect} current={current} apply={apply} />);
}
const compare = () => fireEvent.click(screen.getByRole('button', { name: /Confronta bozza porzione/ }));

beforeEach(() => {
    inspect.mockReset().mockReturnValue(available);
    apply.mockReset().mockResolvedValue(undefined);
    current.mockReset().mockReturnValue(true);
    showConfirm.mockReset().mockResolvedValue(true);
    showAlert.mockReset().mockResolvedValue(undefined);
    useDialogStore.setState({ showConfirm, showAlert });
});
const originalDialogs = useDialogStore.getState();
afterEach(() => {
    cleanup();
    useDialogStore.setState({ showConfirm: originalDialogs.showConfirm, showAlert: originalDialogs.showAlert });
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
        showConfirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Recupera modifica' })); });
        expect(apply).not.toHaveBeenCalled();
        compare();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Recupera modifica' })); });
        expect(apply).toHaveBeenCalledExactlyOnceWith(available);
    });

    it.each(['conflict', 'invalid'] as const)('does not offer recovery for %s', status => {
        inspect.mockReturnValue({ ...available, status });
        mount();
        compare();
        const action = screen.getByRole('button', { name: 'Recupera modifica' }) as HTMLButtonElement;
        expect(action.disabled).toBe(true);
        fireEvent.click(action);
        expect(showConfirm).not.toHaveBeenCalled();
        expect(apply).not.toHaveBeenCalled();
        expect(screen.queryByText('Risultato dopo la conferma')).toBeNull();
    });

    it.each(['offline', 'pagehide', 'freeze', 'owner-change', 'unmount'] as const)(
        'rejects confirmation after %s without applying the preview', async reason => {
            let resolve!: (approved: boolean) => void;
            showConfirm.mockImplementationOnce(() => new Promise<boolean>(done => { resolve = done; }));
            const view = mount();
            compare();
            fireEvent.click(screen.getByRole('button', { name: 'Recupera modifica' }));
            expect(showConfirm).toHaveBeenCalledOnce();
            await act(async () => {
                if (reason === 'owner-change') current.mockReturnValue(false);
                else if (reason === 'unmount') view.unmount();
                else (reason === 'freeze' ? document : window).dispatchEvent(new Event(reason));
                resolve(true);
            });
            expect(apply).not.toHaveBeenCalled();
        });
});
