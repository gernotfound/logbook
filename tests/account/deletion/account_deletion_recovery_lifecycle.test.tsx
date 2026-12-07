import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({
    findPending: vi.fn(),
    resume: vi.fn(),
    showAlert: vi.fn(),
    purge: vi.fn(),
    resetStore: vi.fn(),
}));

vi.mock('../../../src/lib/db', () => ({
    DB: { purgeCompletedAccountLocalData: boundary.purge },
}));
vi.mock('../../../src/lib/db/db_account', () => ({
    resumeAccountDeletion: boundary.resume,
}));
vi.mock('../../../src/lib/sync/accountGate', () => ({
    listPendingAccountDeletions: boundary.findPending,
}));
vi.mock('../../../src/store/useDialogStore', () => ({
    useDialogStore: { getState: () => ({ showAlert: boundary.showAlert }) },
}));
vi.mock('../../../src/store/useAppStore', () => ({
    useAppStore: { getState: () => ({ resetStore: boundary.resetStore }) },
}));

import { AccountDeletionRecovery } from '../../../src/components/AccountDeletionRecovery';

const pending = { owner: 'user:synthetic-a', uid: 'synthetic-a', startedAt: 1, receiptToken: 'A'.repeat(43) };

function setOnline(value: boolean) {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value });
}
async function settle() {
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

describe('Firebase legacy receipt-only deletion reconciliation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setOnline(true);
        boundary.findPending.mockReturnValue({ markers: [], corrupt: [] });
        boundary.resume.mockResolvedValue(null);
        boundary.showAlert.mockResolvedValue(undefined);
        boundary.purge.mockResolvedValue(undefined);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('never sends a server query without a durable pending deletion marker', async () => {
        render(<AccountDeletionRecovery />);
        await settle();
        expect(boundary.resume).not.toHaveBeenCalled();
        expect(boundary.showAlert).not.toHaveBeenCalled();
    });

    it('keeps an uncompleted receipt visible instead of treating accepted as complete', async () => {
        boundary.findPending.mockReturnValue({ markers: [pending], corrupt: [] });
        boundary.resume.mockResolvedValue({ status: 'pending', message: 'Cancellazione ancora in corso' });
        render(<AccountDeletionRecovery />);
        await settle();
        expect(boundary.resume).toHaveBeenCalledTimes(1);
        expect(boundary.showAlert).toHaveBeenCalledWith('Cancellazione ancora in corso');
        expect(boundary.purge).not.toHaveBeenCalled();
    });

    it('provides a completion context but never purges without the trusted receipt reader', async () => {
        boundary.findPending.mockReturnValue({ markers: [pending], corrupt: [] });
        boundary.resume.mockImplementationOnce(async (context: {
            purgeAllLocalUserData: (owner: string) => Promise<void>;
            resetStore: () => void;
        }) => {
            await context.purgeAllLocalUserData('user:synthetic-a');
            context.resetStore();
            return { status: 'complete' };
        });
        render(<AccountDeletionRecovery />);
        await settle();
        expect(boundary.purge).toHaveBeenCalledExactlyOnceWith('user:synthetic-a');
        expect(boundary.resetStore).toHaveBeenCalledTimes(1);
        expect(boundary.showAlert).not.toHaveBeenCalled();
    });

    it('reports an unreadable receipt rather than assuming it is absent', async () => {
        boundary.findPending.mockReturnValue({ markers: [], corrupt: [new Error('corrupt marker')] });
        boundary.resume.mockRejectedValue(new Error('Ricevuta account danneggiata'));
        render(<AccountDeletionRecovery />);
        await settle();
        expect(console.warn).toHaveBeenCalledWith('Diagnostica tecnica recupero account:', expect.stringContaining('operation=pending-deletion'));
        expect(boundary.showAlert).toHaveBeenCalledWith('Ricevuta account danneggiata');
        expect(boundary.purge).not.toHaveBeenCalled();
    });

    it('blocks recovery when browser storage cannot be read', async () => {
        boundary.findPending.mockImplementation(() => { throw Object.assign(new Error('private owner'), { code: 'browser-storage-error' }); });
        render(<AccountDeletionRecovery />);
        await settle();
        expect(boundary.resume).not.toHaveBeenCalled();
        expect(console.warn).toHaveBeenCalledWith('Diagnostica tecnica recupero account:', expect.stringContaining('kind=integrity'));
        expect(boundary.showAlert).toHaveBeenCalledWith(expect.stringContaining('La copia locale resta conservata'));
    });

    it('does not contact the backend offline and retries on a new online event', async () => {
        boundary.findPending.mockReturnValue({ markers: [pending], corrupt: [] });
        setOnline(false);
        render(<AccountDeletionRecovery />);
        await settle();
        expect(boundary.resume).not.toHaveBeenCalled();
        setOnline(true);
        await act(async () => { window.dispatchEvent(new Event('online')); await Promise.resolve(); });
        expect(boundary.resume).toHaveBeenCalledTimes(1);
    });

    it('coalesces overlapping foreground events without concurrent receipt readers', async () => {
        boundary.findPending.mockReturnValue({ markers: [pending], corrupt: [] });
        let finish!: (value: null) => void;
        boundary.resume.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        render(<AccountDeletionRecovery />);
        await settle();
        await act(async () => {
            window.dispatchEvent(new Event('focus'));
            window.dispatchEvent(new Event('online'));
            document.dispatchEvent(new Event('visibilitychange'));
            await Promise.resolve();
        });
        expect(boundary.resume).toHaveBeenCalledTimes(1);
        await act(async () => { finish(null); await Promise.resolve(); });
        await act(async () => { window.dispatchEvent(new Event('focus')); await Promise.resolve(); });
        expect(boundary.resume).toHaveBeenCalledTimes(2);
    });

    it('preserves a missing receipt as a diagnostic, never as deletion proof', async () => {
        boundary.findPending.mockReturnValue({ markers: [pending], corrupt: [] });
        boundary.resume.mockRejectedValue(new Error('Ricevuta non riconosciuta'));
        render(<AccountDeletionRecovery />);
        await settle();
        expect(boundary.showAlert).toHaveBeenCalledWith('Ricevuta non riconosciuta');
        expect(boundary.purge).not.toHaveBeenCalled();
    });

    it('classifies a failed local finalization separately from pending server work', async () => {
        boundary.findPending.mockReturnValue({ markers: [pending], corrupt: [] });
        const failure = Object.assign(new Error('Pulizia locale incompleta'), {
            code: 'account-deletion-local-finalization-failed',
        });
        boundary.resume.mockRejectedValue(failure);
        render(<AccountDeletionRecovery />);
        await settle();
        expect(console.warn).toHaveBeenCalledWith('Diagnostica tecnica recupero account:', expect.stringContaining('operation=local-finalization'));
        expect(boundary.showAlert).toHaveBeenCalledWith('Pulizia locale incompleta');
    });

    it('does not repeat the same alert on every foreground retry', async () => {
        boundary.findPending.mockReturnValue({ markers: [pending], corrupt: [] });
        boundary.resume.mockRejectedValue(new Error('Cloud incompleto'));
        render(<AccountDeletionRecovery />);
        await settle();
        await act(async () => { window.dispatchEvent(new Event('focus')); await Promise.resolve(); });
        expect(boundary.resume).toHaveBeenCalledTimes(2);
        expect(boundary.showAlert).toHaveBeenCalledTimes(1);
    });
});
