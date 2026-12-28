import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const ui = vi.hoisted(() => ({
    state: { userData: null as any, dataOwner: 'user:a', syncHealth: 'synced' },
    durable: { data: null as any, revision: 7 },
    confirm: vi.fn(),
    alert: vi.fn(),
    current: true,
    session: { owner: 'user:a', epoch: 0 },
}));
vi.mock('../../../src/store/useAppStore', () => ({ useAppStore: { getState: () => ui.state } }));
vi.mock('../../../src/store/useDialogStore', () => ({ useDialogStore: { getState: () => ({ showConfirm: ui.confirm, showAlert: ui.alert }) } }));
vi.mock('../../../src/lib/sync/session', () => ({
    captureSession: () => ({ ...ui.session }),
    isCurrentSession: (snapshot: { owner: string; epoch: number }) =>
        ui.current && snapshot.owner === ui.session.owner && snapshot.epoch === ui.session.epoch,
}));
vi.mock('../../../src/lib/sync/localRepository', () => ({
    readLocal: vi.fn(async () => ({ data: structuredClone(ui.durable.data), revision: ui.durable.revision })),
}));
import { Exporter } from '../../../src/lib/export';
import { createBackup, createShareBackup } from '../../../src/lib/backup';
import { UserDataSchema } from '../../../src/lib/schema';
const payload = createShareBackup(UserDataSchema.parse({ library: [{ id: 'shared', name: 'Squat' }] }) as any);
const names = () => ui.state.userData.library.map((item: { name: string }) => item.name);
const file = { content: JSON.stringify(payload) } as unknown as File & { content: string };
beforeEach(() => {
    vi.resetAllMocks(); ui.current = true; ui.session = { owner: 'user:a', epoch: 0 };
    ui.state = { userData: UserDataSchema.parse({ profile: { height: '170' } }), dataOwner: 'user:a', syncHealth: 'synced' };
    ui.durable = { data: structuredClone(ui.state.userData), revision: 7 };
    ui.confirm.mockResolvedValue(true);
    vi.stubGlobal('FileReader', class {
        result = ''; onload = () => {}; onerror = () => {};
        readAsText(input: { content: string }) { this.result = input.content; queueMicrotask(() => this.onload()); }
    });
});
afterEach(() => vi.unstubAllGlobals());
it('commits only after confirmation and reports local-pending without claiming cloud confirmation', async () => {
    const save = vi.fn(async update => { expect(ui.confirm).toHaveBeenCalled(); ui.state.userData = update(ui.state.userData); ui.state.syncHealth = 'local-pending'; return { ok: false, status: 'local-pending', error: new Error('offline') } as const; });
    await Exporter.importShareJson(file, save);
    expect(names()).toEqual(['Squat']);
    expect(ui.state.userData.profile.height).toBe('170');
    expect(ui.alert).toHaveBeenCalledWith(expect.stringContaining('non è ancora confermata'));
});
it('does not overwrite an edit made while the preview was open', async () => {
    ui.confirm.mockImplementation(async () => { ui.state.userData.profile.height = '175'; return true; });
    const save = vi.fn(async update => { ui.state.userData = update(ui.state.userData); return { ok: true, status: 'synced' } as const; });
    await expect(Exporter.importShareJson(file, save)).rejects.toThrow('diario è cambiato');
    expect(ui.state.userData.profile.height).toBe('175');
});
it('cancels after an account change during confirmation', async () => {
    ui.confirm.mockImplementation(async () => { ui.current = false; return true; });
    const save = vi.fn();
    await expect(Exporter.importShareJson(file, save)).rejects.toThrow('Sessione cambiata');
    expect(save).not.toHaveBeenCalled(); expect(ui.alert).not.toHaveBeenCalled();
});
it('rejects an A-to-B-to-A session replacement during confirmation, even with the original owner', async () => {
    ui.confirm.mockImplementation(async () => {
        ui.session = { owner: 'user:b', epoch: 1 };
        ui.session = { owner: 'user:a', epoch: 2 };
        return true;
    });
    const save = vi.fn();
    await expect(Exporter.importShareJson(file, save)).rejects.toThrow('Sessione cambiata');
    expect(save).not.toHaveBeenCalled();
    expect(ui.state.dataOwner).toBe('user:a');
});

it('propagates storage rejection and never announces success', async () => {
    const save = vi.fn().mockRejectedValue(new Error('quota exceeded'));
    await expect(Exporter.importShareJson(file, save)).rejects.toThrow('quota');
    expect(ui.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Non è certo che l’importazione sia riuscita'));
});
it('does not report success on a resolved failed result', async () => {
    const save = vi.fn(async () => ({ ok: false, status: 'failed', error: new Error('Salvataggio bloccato') } as const));
    await expect(Exporter.importShareJson(file, save)).rejects.toThrow('Importazione non confermata');
    expect(save).toHaveBeenCalledOnce();
    expect(ui.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Non è certo che l’importazione sia riuscita'));
    expect(ui.alert).not.toHaveBeenCalledWith(expect.stringContaining('Importazione completata'));
    expect(ui.state.userData.profile.height).toBe('170');
});
it('uses the durable local-pending result even if a later store status changes', async () => {
    const save = vi.fn(async update => {
        ui.state.userData = update(ui.state.userData);
        // This global UI field may be changed by a separate concurrent sync.
        ui.state.syncHealth = 'synced';
        return { ok: false, status: 'local-pending', error: new Error('offline') } as const;
    });
    await Exporter.importShareJson(file, save);
    expect(ui.alert).toHaveBeenCalledWith(expect.stringContaining('non è ancora confermata'));
    expect(ui.alert).not.toHaveBeenCalledWith(expect.stringContaining('Importazione completata'));
});
it('handles FileReader errors and cancellation before save', async () => {
    vi.stubGlobal('FileReader', class { onerror = () => {}; readAsText() { queueMicrotask(() => this.onerror()); } });
    const save = vi.fn();
    await expect(Exporter.importShareJson(file, save)).rejects.toThrow('leggere');
    expect(save).not.toHaveBeenCalled();
});

it.each([
    ['a lossy share', { ...payload, userData: { library: [{ id: 'shared', name: { lost: 'value' } }] } }, 'Il file è rovinato'],
    ['an own diary backup', createBackup(UserDataSchema.parse({ library: [{ id: 'shared', name: 'Squat' }] }) as any, 'user:a'), 'non può essere importato'],
] as const)('rejects %s before confirmation or save', async (_label, content, message) => {
    const before = structuredClone(ui.state.userData);
    const save = vi.fn();
    const input = { content: JSON.stringify(content) } as unknown as File;
    await expect(Exporter.importShareJson(input, save)).rejects.toThrow(message);
    expect(ui.confirm).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(ui.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(message));
    expect(ui.state.userData).toEqual(before);
    expect(ui.durable.data).toEqual(before);
});

const nested = '['.repeat(20_000) + ']'.repeat(20_000);
it.each([
    ['an empty file', ''],
    ['a truncated file', file.content.slice(0, -10)],
    ['a file that is not JSON', '<html></html>'],
    ['a share nested beyond any limit', JSON.stringify(payload).replace('"library":[', `"library":[{"id":"x","name":"X","sets":${nested}},`)],
])('explains %s in plain Italian, without the technical error', async (_label, content) => {
    const save = vi.fn();
    await expect(Exporter.importShareJson({ content } as unknown as File, save)).rejects.toThrow('Il file è rovinato');
    expect(ui.alert).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Il file è rovinato o non è un file di condivisione/));
    expect(ui.confirm).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
});
it('does not blame the file, nor show technical text, when the device refuses the save', async () => {
    const save = vi.fn().mockRejectedValue(new DOMException('The quota has been exceeded.', 'QuotaExceededError'));
    await expect(Exporter.importShareJson(file, save)).rejects.toThrow('quota');
    expect(ui.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Non è certo che l’importazione sia riuscita'));
});
