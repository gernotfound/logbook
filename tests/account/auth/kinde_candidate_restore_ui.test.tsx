import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { useKindeAccountSession } from '../../../src/contexts/auth/useKindeAccountSession';
import { KindeCandidateRestorePanel } from '../../../src/components/UI/KindeCandidateRestorePanel';

type Session = Pick<ReturnType<typeof useKindeAccountSession>, 'busy' | 'restoreCandidateBackup' | 'importCandidateBackup'>;
const selected = (contents: string) => {
    const file = new File([contents], 'backup.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => contents, configurable: true });
    return file;
};
function mount(restore: Session['restoreCandidateBackup']) {
    const session: Session = { busy: false, restoreCandidateBackup: restore, importCandidateBackup: vi.fn() };
    const view = render(<KindeCandidateRestorePanel session={session} />);
    const file = screen.getByLabelText('File backup JSON');
    const confirm = screen.getByLabelText(/Confermo di voler ripristinare questo backup/);
    const start = screen.getByRole('button', { name: 'Avvia ripristino' });
    return { ...view, file, confirm, start };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('CF-05 candidate-only restore entry', () => {
    it('requires explicit file and confirmation before invoking the guarded restore', async () => {
        const restore = vi.fn<Session['restoreCandidateBackup']>()
            .mockResolvedValue({ kind: 'cloud-acknowledged' });
        const ui = mount(restore);
        expect((ui.start as HTMLButtonElement).disabled).toBe(true);
        fireEvent.change(ui.file, { target: { files: [selected('{"type":"backup"}')] } });
        expect((ui.start as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(ui.confirm);
        fireEvent.click(ui.start);
        await screen.findByText(/Ripristino confermato dal server/);
        expect(restore).toHaveBeenCalledTimes(1);
        expect(restore).toHaveBeenCalledWith({ type: 'backup' }, expect.any(Function), expect.any(Function));
    });

    it('uses the distinct incremental import action and reports cancellation without a success claim', async () => {
        const restore = vi.fn<Session['restoreCandidateBackup']>();
        const incremental = vi.fn<Session['importCandidateBackup']>().mockResolvedValue({ kind: 'cancelled' });
        render(<KindeCandidateRestorePanel session={{ busy: false, restoreCandidateBackup: restore, importCandidateBackup: incremental }} />);
        fireEvent.change(screen.getByLabelText('Operazione'), { target: { value: 'merge' } });
        fireEvent.change(screen.getByLabelText('File backup JSON'), { target: { files: [selected('{"type":"share"}')] } });
        fireEvent.click(screen.getByLabelText(/Confermo di voler importare/));
        fireEvent.click(screen.getByRole('button', { name: 'Avvia importazione' }));
        await screen.findByText(/Operazione annullata/);
        expect(incremental).toHaveBeenCalledWith({ type: 'share' }, expect.any(Function), expect.any(Function));
        expect(restore).not.toHaveBeenCalled();
    });

    it('preserves the distinction between locally pending and cloud-acknowledged', async () => {
        const restore = vi.fn<Session['restoreCandidateBackup']>()
            .mockResolvedValue({ kind: 'local-pending', pendingCount: 2 });
        const ui = mount(restore);
        fireEvent.change(ui.file, { target: { files: [selected('{}')] } });
        fireEvent.click(ui.confirm);
        fireEvent.click(ui.start);
        expect((await screen.findByText(/conferma cloud ancora in attesa/)).textContent).toContain('2 operazioni');
        expect(screen.queryByText(/Ripristino confermato dal server/)).toBeNull();
    });

    it('reports the verified restore separately from concurrent edits', async () => {
        const restore = vi.fn<Session['restoreCandidateBackup']>()
            .mockResolvedValue({ kind: 'cloud-acknowledged-with-other-edits' });
        const ui = mount(restore);
        fireEvent.change(ui.file, { target: { files: [selected('{}')] } });
        fireEvent.click(ui.confirm);
        fireEvent.click(ui.start);
        const status = await screen.findByRole('status');
        expect(status.textContent).toContain('altre modifiche');
        expect(status.textContent).not.toContain('conferma cloud ancora in attesa');
    });

    it.each([
        ['already-current', /nessuna modifica necessaria/i],
        ['local-metadata-restored', /Nessuna nuova ricevuta cloud/i],
    ] as const)('reports verified %s without claiming cloud replication', async (kind, message) => {
        const restore = vi.fn<Session['restoreCandidateBackup']>().mockResolvedValue({ kind });
        const ui = mount(restore);
        fireEvent.change(ui.file, { target: { files: [selected('{}')] } });
        fireEvent.click(ui.confirm);
        fireEvent.click(ui.start);
        expect((await screen.findByRole('status')).textContent).toMatch(message);
        expect(screen.queryByText(/Ripristino confermato dal server/)).toBeNull();
        expect(restore).toHaveBeenCalledOnce();
    });

    it('clears an earlier outcome and confirmation when another file is selected', async () => {
        const restore = vi.fn<Session['restoreCandidateBackup']>().mockResolvedValue({ kind: 'already-current' });
        const ui = mount(restore);
        fireEvent.change(ui.file, { target: { files: [selected('{}')] } });
        fireEvent.click(ui.confirm);
        fireEvent.click(ui.start);
        await screen.findByText(/nessuna modifica necessaria/i);
        fireEvent.change(ui.file, { target: { files: [selected('{"new":true}')] } });
        expect(screen.queryByText(/nessuna modifica necessaria/i)).toBeNull();
        expect((ui.confirm as HTMLInputElement).checked).toBe(false);
        expect((ui.start as HTMLButtonElement).disabled).toBe(true);
        expect(restore).toHaveBeenCalledOnce();
    });

    it('never calls restore for unreadable JSON or unmounted pending file read', async () => {
        const restore = vi.fn<Session['restoreCandidateBackup']>()
            .mockResolvedValue({ kind: 'cloud-acknowledged' });
        const ui = mount(restore);
        fireEvent.change(ui.file, { target: { files: [selected('{not-json')] } });
        fireEvent.click(ui.confirm);
        fireEvent.click(ui.start);
        await screen.findByRole('alert');
        expect(restore).not.toHaveBeenCalled();
        ui.unmount();

        let release!: (contents: string) => void;
        const pending = new Promise<string>(resolve => { release = resolve; });
        const delayed = selected('{}');
        Object.defineProperty(delayed, 'text', { value: () => pending, configurable: true });
        const second = mount(restore);
        fireEvent.change(second.file, { target: { files: [delayed] } });
        fireEvent.click(second.confirm);
        fireEvent.click(second.start);
        second.unmount();
        await act(async () => { release('{}'); await pending; });
        expect(restore).not.toHaveBeenCalled();
    });
});
