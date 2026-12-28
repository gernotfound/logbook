import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { useKindeAccountSession } from '../../../src/contexts/auth/useKindeAccountSession';
import { KindeCandidateShareImportPanel } from '../../../src/components/UI/KindeCandidateShareImportPanel';
import { UserMessageError } from '../../../src/lib/userMessage';

type Session = Pick<ReturnType<typeof useKindeAccountSession>, 'busy' | 'importCandidateShare'>;
const selected = (contents: string) => {
    const file = new File([contents], 'share.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => contents, configurable: true });
    return file;
};
function mount(importCandidateShare: Session['importCandidateShare']) {
    const view = render(<KindeCandidateShareImportPanel session={{ busy: false, importCandidateShare }} />);
    return { ...view, file: screen.getByLabelText('File di condivisione JSON'),
        start: screen.getByRole('button', { name: 'Avvia importazione' }) as HTMLButtonElement };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('account share import entry', () => {
    it('requires an explicit file and offers no restore mode', async () => {
        const run = vi.fn<Session['importCandidateShare']>().mockResolvedValue({ kind: 'cloud-acknowledged' });
        const ui = mount(run);
        expect(ui.start.disabled).toBe(true);
        expect(screen.queryByRole('combobox')).toBeNull();
        expect(ui.container.textContent).not.toMatch(/ripristin/i);
        fireEvent.change(ui.file, { target: { files: [selected('{"type":"share"}')] } });
        fireEvent.click(ui.start);
        await screen.findByText(/completata e salvata online/);
        expect(run).toHaveBeenCalledExactlyOnceWith({ type: 'share' }, expect.any(Function), expect.any(Function));
    });

    it.each([
        [{ kind: 'cancelled' }, /annullata/],
        [{ kind: 'already-current' }, /nessuna modifica necessaria/],
        [{ kind: 'local-pending', pendingCount: 1 }, /^Non ancora salvato/],
    ] as const)('reports %j without claiming success', async (outcome, message) => {
        const ui = mount(vi.fn<Session['importCandidateShare']>().mockResolvedValue(outcome));
        fireEvent.change(ui.file, { target: { files: [selected('{}')] } });
        fireEvent.click(ui.start);
        expect((await screen.findByRole('status')).textContent).toMatch(message);
        expect(screen.queryByText(/completata e salvata online/)).toBeNull();
    });

    it.each([
        [new Error('connection lost'), /^Non è certo che l’importazione sia riuscita/],
        [new UserMessageError('Questo file è una copia del diario.'), /^Questo file è una copia del diario\.$/],
    ])('explains %s without inventing certainty', async (error, message) => {
        const ui = mount(vi.fn<Session['importCandidateShare']>().mockRejectedValue(error));
        fireEvent.change(ui.file, { target: { files: [selected('{}')] } });
        fireEvent.click(ui.start);
        expect((await screen.findByRole('alert')).textContent).toMatch(message);
    });

    it('clears an earlier outcome when another file is selected', async () => {
        const ui = mount(vi.fn<Session['importCandidateShare']>().mockResolvedValue({ kind: 'already-current' }));
        fireEvent.change(ui.file, { target: { files: [selected('{}')] } });
        fireEvent.click(ui.start);
        await screen.findByRole('status');
        fireEvent.change(ui.file, { target: { files: [selected('{"new":true}')] } });
        expect(screen.queryByRole('status')).toBeNull();
    });

    it('never imports unreadable JSON or a file read after unmount', async () => {
        const run = vi.fn<Session['importCandidateShare']>().mockResolvedValue({ kind: 'cloud-acknowledged' });
        const ui = mount(run);
        fireEvent.change(ui.file, { target: { files: [selected('{not-json')] } });
        fireEvent.click(ui.start);
        expect((await screen.findByRole('alert')).textContent).toContain('Il file è rovinato');
        ui.unmount();

        let release!: (contents: string) => void;
        const pending = new Promise<string>(resolve => { release = resolve; });
        const delayed = selected('{}');
        Object.defineProperty(delayed, 'text', { value: () => pending, configurable: true });
        const second = mount(run);
        fireEvent.change(second.file, { target: { files: [delayed] } });
        fireEvent.click(second.start);
        second.unmount();
        await act(async () => { release('{}'); await pending; });
        expect(run).not.toHaveBeenCalled();
    });
});
