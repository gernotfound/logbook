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
import { createBackup } from '../../../src/lib/backup';
import { UserDataSchema } from '../../../src/lib/schema';
const payload = createBackup(UserDataSchema.parse({ profile: { height: '180' } }) as any, 'user:a');
const file = { content: JSON.stringify(payload) } as unknown as File;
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
    await Exporter.importFromJson(file, { uid: 'a' }, save, 'restore');
    expect(ui.state.userData.profile.height).toBe('180');
    expect(ui.alert).toHaveBeenCalledWith(expect.stringContaining('cloud in attesa'));
});
it('warns before business import when optional draft recovery is malformed, without restoring it', async () => {
    const original = createBackup(UserDataSchema.parse({ profile: { height: '180' } }) as any,
        'user:a', { scope: 'device', months: [] }, { device: { draft_routine: '{' } });
    const corruptedRecoveryFile = { content: JSON.stringify(original) } as unknown as File;
    const save = vi.fn(async update => {
        ui.state.userData = update(ui.state.userData);
        return { ok: true, status: 'synced' } as const;
    });
    await Exporter.importFromJson(corruptedRecoveryFile, { uid: 'a' }, save, 'restore');
    expect(ui.confirm).toHaveBeenCalledOnce();
    expect(ui.confirm).toHaveBeenCalledWith(
        expect.stringContaining('Le bozze del file NON saranno ripristinate'), 'Anteprima importazione',
    );
    expect(save).toHaveBeenCalledOnce();
    expect(ui.state.userData.profile.height).toBe('180');
    expect(ui.alert).toHaveBeenCalledWith(expect.stringContaining('Bozze non ripristinate'));
});

it('does not overwrite an edit made while the preview was open', async () => {
    ui.confirm.mockImplementation(async () => { ui.state.userData.profile.height = '175'; return true; });
    const save = vi.fn(async update => { ui.state.userData = update(ui.state.userData); return { ok: true, status: 'synced' } as const; });
    await expect(Exporter.importFromJson(file, { uid: 'a' }, save, 'restore')).rejects.toThrow('dati sono cambiati');
    expect(ui.state.userData.profile.height).toBe('175');
});
it('cancels after an account change during confirmation', async () => {
    ui.confirm.mockImplementation(async () => { ui.current = false; return true; });
    const save = vi.fn();
    await expect(Exporter.importFromJson(file, { uid: 'a' }, save)).rejects.toThrow('Sessione cambiata');
    expect(save).not.toHaveBeenCalled(); expect(ui.alert).not.toHaveBeenCalled();
});
it('rejects an A-to-B-to-A session replacement during confirmation, even with the original owner', async () => {
    ui.confirm.mockImplementation(async () => {
        ui.session = { owner: 'user:b', epoch: 1 };
        ui.session = { owner: 'user:a', epoch: 2 };
        return true;
    });
    const save = vi.fn();
    await expect(Exporter.importFromJson(file, { uid: 'a' }, save)).rejects.toThrow('Sessione cambiata');
    expect(save).not.toHaveBeenCalled();
    expect(ui.state.dataOwner).toBe('user:a');
});

it('propagates storage rejection and never announces success', async () => {
    const save = vi.fn().mockRejectedValue(new Error('quota exceeded'));
    await expect(Exporter.importFromJson(file, { uid: 'a' }, save)).rejects.toThrow('quota');
    expect(ui.alert).toHaveBeenCalledExactlyOnceWith('quota exceeded');
});
it.each(['rejected', 'failed'] as const)('does not report or continue recovery on a resolved %s result', async status => {
    const save = vi.fn(async () => ({ ok: false, status, error: new Error('Salvataggio bloccato') } as const));
    await expect(Exporter.importFromJson(file, { uid: 'a' }, save, 'restore')).rejects.toThrow('Importazione non confermata');
    expect(save).toHaveBeenCalledOnce();
    expect(ui.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Importazione non confermata'));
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
    await Exporter.importFromJson(file, { uid: 'a' }, save, 'restore');
    expect(ui.alert).toHaveBeenCalledWith(expect.stringContaining('cloud in attesa'));
    expect(ui.alert).not.toHaveBeenCalledWith(expect.stringContaining('Importazione completata'));
});
it('handles FileReader errors and cancellation before save', async () => {
    vi.stubGlobal('FileReader', class { onerror = () => {}; readAsText() { queueMicrotask(() => this.onerror()); } });
    const save = vi.fn();
    await expect(Exporter.importFromJson(file, { uid: 'a' }, save)).rejects.toThrow('leggere');
    expect(save).not.toHaveBeenCalled();
});

it.each(['merge', 'restore'] as const)('rejects a lossy %s backup before confirmation, save or optional device recovery', async mode => {
    const original = createBackup(UserDataSchema.parse({}) as any, 'user:a',
        { scope: 'device', months: [] }, { device: { draft_routine: '{"name":"recover"}' } });
    const malformed = { ...original, userData: { profile: { height: '180' }, extraBusiness: 'preserve' } };
    const before = structuredClone(ui.state.userData);
    const save = vi.fn();
    const input = { content: JSON.stringify(malformed) } as unknown as File;
    await expect(Exporter.importFromJson(input, { uid: 'a' }, save, mode)).rejects.toThrow('dati non conservabili senza perdita');
    expect(ui.confirm).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(ui.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Conserva il file originale'));
    expect(ui.state.userData).toEqual(before);
    expect(ui.durable.data).toEqual(before);
});
