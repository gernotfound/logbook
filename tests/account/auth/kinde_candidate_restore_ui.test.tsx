import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { useKindeAccountSession } from '../../../src/contexts/auth/useKindeAccountSession';
import { KindeCandidateRestorePanel } from '../../../src/components/UI/KindeCandidateRestorePanel';
import { KindeOnlineRecoveryPanel } from '../../../src/components/UI/KindeOnlineRecoveryPanel';
import { useDialogStore } from '../../../src/store/useDialogStore';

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

type RecoveryAction = ReturnType<typeof useKindeAccountSession>['recoverOnlineChanges'];
type RecoveryPreview = Parameters<Parameters<RecoveryAction>[0]>[0];
const sourceId = 'interrupted-save-001';
const recoveryPreview: RecoveryPreview = { sources: [{
    revision: 3, sourceId, sourceHash: 'a'.repeat(64), resolved: [], units: [
        { id: 'height-unit', category: 'profile', status: 'available', parts: [{ path: '', fields: ['profile', 'height'],
            original: { present: true, value: '170' }, proposed: { present: true, value: '180' }, current: { present: true, value: '170' } }] },
        { id: 'steps-unit', category: 'steps', status: 'conflict', parts: [{ path: 'nutrition_months/2026-12', fields: ['2026-12-10', 'steps'],
            original: { present: true, value: 1000 }, proposed: { present: true, value: 2000 }, current: { present: true, value: 3000 } }] },
    ],
}] };

describe('P4 recovery UI without choosing conflicting values', () => {
    it('sends only compatible modifications and distinguishes a pending receipt', async () => {
        const accepted = vi.fn();
        const recover = vi.fn<RecoveryAction>().mockImplementation(async (choose, current) => {
            const result = await choose(recoveryPreview);
            expect(current()).toBe(true);
            accepted(result);
            return { kind: 'local-pending', pendingCount: 1 };
        });
        vi.spyOn(useDialogStore.getState(), 'showConfirm').mockResolvedValue(true);
        render(<KindeOnlineRecoveryPanel session={{ busy: false, recoverOnlineChanges: recover }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Verifica modifiche da recuperare' }));
        const apply = await screen.findByRole('button', { name: 'Recupera modifiche compatibili' });
        expect(screen.getByText(/modifiche in conflitto restano sul dispositivo/)).toBeTruthy();
        expect(screen.queryByText('180')).toBeNull();
        expect(screen.queryByText('3000')).toBeNull();
        expect(screen.queryByRole('combobox')).toBeNull();
        fireEvent.click(apply);
        await screen.findByText(/conferma del server è ancora in attesa/);
        expect(accepted).toHaveBeenCalledWith({ sourceId, choices: [{ unitId: 'height-unit', decision: 'recover' }] });
        expect(screen.queryByText('Recupero confermato dal server.')).toBeNull();
    });

    it.each(['offline', 'unmount'] as const)('abandons an open confirmation on %s and never submits the selection', async boundary => {
        const accepted = vi.fn();
        let confirm!: (value: boolean) => void;
        vi.spyOn(useDialogStore.getState(), 'showConfirm').mockImplementation(() => new Promise(resolve => { confirm = resolve; }));
        const recover = vi.fn<RecoveryAction>().mockImplementation(async (choose, current) => {
            accepted(await choose(recoveryPreview), current());
            return { kind: 'cancelled' };
        });
        const ui = render(<KindeOnlineRecoveryPanel session={{ busy: false, recoverOnlineChanges: recover }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Verifica modifiche da recuperare' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Recupera modifiche compatibili' }));
        await act(async () => {
            if (boundary === 'unmount') ui.unmount();
            else window.dispatchEvent(new Event('offline'));
            confirm(true);
        });
        expect(accepted).toHaveBeenCalledExactlyOnceWith(null, false);
        expect(screen.queryByText('180')).toBeNull();
        expect(screen.queryByText('Recupero confermato dal server.')).toBeNull();
    });

    it('does not offer already resolved sources as new recovery choices', async () => {
        const recover = vi.fn<RecoveryAction>().mockImplementation(async choose => {
            const source = recoveryPreview.sources[0];
            expect(await choose({ sources: [{ ...source, units: [], resolved: source.units.map(unit => unit.id) }] })).toBeNull();
            return { kind: 'cancelled' };
        });
        render(<KindeOnlineRecoveryPanel session={{ busy: false, recoverOnlineChanges: recover }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Verifica modifiche da recuperare' }));
        expect(await screen.findByText('Non ci sono salvataggi interrotti da esaminare.')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Recupera modifiche compatibili' })).toBeNull();
    });

    it('keeps wholly divergent data without a choice or a mutation', async () => {
        const confirm = vi.spyOn(useDialogStore.getState(), 'showConfirm').mockResolvedValue(true);
        const recover = vi.fn<RecoveryAction>().mockImplementation(async choose => {
            const source = recoveryPreview.sources[0];
            expect(await choose({ sources: [{ ...source, units: [source.units[1]] }] })).toBeNull();
            return { kind: 'cancelled' };
        });
        render(<KindeOnlineRecoveryPanel session={{ busy: false, recoverOnlineChanges: recover }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Verifica modifiche da recuperare' }));
        expect(await screen.findByText(/Nessuna modifica compatibile/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Recupera modifiche compatibili' })).toBeNull();
        expect(confirm).not.toHaveBeenCalled();
    });

    it('reconciles an exact equivalent without asking to choose or claiming a new server write', async () => {
        const confirm = vi.spyOn(useDialogStore.getState(), 'showConfirm').mockResolvedValue(true);
        const selected = vi.fn();
        const recover = vi.fn<RecoveryAction>().mockImplementation(async choose => {
            const source = recoveryPreview.sources[0];
            const unit = source.units[0];
            selected(await choose({ sources: [{ ...source, units: [
                { ...unit, status: 'already-current', parts: unit.parts.map(part => ({ ...part, current: part.proposed })) },
                source.units[1],
            ] }] }));
            return { kind: 'resolved-without-cloud-write' };
        });
        render(<KindeOnlineRecoveryPanel session={{ busy: false, recoverOnlineChanges: recover }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Verifica modifiche da recuperare' }));
        await screen.findByText(/Nessun nuovo salvataggio sul server era necessario/);
        expect(selected).toHaveBeenCalledWith({ sourceId, choices: [{ unitId: 'height-unit', decision: 'recover' }] });
        expect(confirm).not.toHaveBeenCalled();
    });
});
