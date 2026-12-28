import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeEvent } from 'react';
import type { UserData } from '../../src/types';

const fixture = vi.hoisted(() => ({
    collectSnapshot: vi.fn(),
    exportBackup: vi.fn(),
    exportShare: vi.fn(),
    exportCsv: vi.fn(),
    importShare: vi.fn(),
    prepareUrl: vi.fn(),
    flush: vi.fn(async () => {}),
    current: true,
    state: {
        userData: null as UserData | null,
        dataOwner: null as string | null,
        saveUserData: vi.fn(),
    },
}));

vi.mock('../../src/lib/sync/session', () => ({
    captureSession: () => ({ owner: 'guest', epoch: 1 }),
    isCurrentSession: () => fixture.current,
}));
vi.mock('../../src/store/useAppStore', () => {
    const useAppStore = Object.assign(
        (selector: (state: unknown) => unknown) => selector(fixture.state),
        { getState: () => ({ ...fixture.state, flushPendingSyncs: fixture.flush }) },
    );
    return { useAppStore };
});
vi.mock('../../src/lib/export', () => ({
    Exporter: {
        exportBackupJson: fixture.exportBackup,
        exportShareJson: fixture.exportShare,
        prepareBackupJsonUrl: fixture.prepareUrl,
        exportToCSV: fixture.exportCsv,
        importShareJson: fixture.importShare,
    },
}));

import { useArchiveTransfers } from '../../src/hooks/useArchiveTransfers';
import { useDialogStore } from '../../src/store/useDialogStore';
import { UserDataSchema } from '../../src/lib/schema';

const empty = () => UserDataSchema.parse({}) as UserData;
const coverage = { scope: 'device', months: [] };
const useTransfersUnderTest = (enabled = true) => useArchiveTransfers({ enabled, collectSnapshot: fixture.collectSnapshot });

beforeEach(() => {
    vi.clearAllMocks();
    fixture.state.userData = empty();
    fixture.state.dataOwner = 'guest';
    fixture.current = true;
    fixture.flush.mockResolvedValue(undefined);
    fixture.collectSnapshot.mockReset().mockImplementation(async (data: UserData) => ({ data, coverage, recovery: { device: {} } }));
    fixture.exportBackup.mockReset().mockResolvedValue(true);
    fixture.exportCsv.mockReset().mockResolvedValue(undefined);
    fixture.importShare.mockReset().mockResolvedValue(undefined);
    fixture.prepareUrl.mockReset().mockReturnValue('blob:backup');
    fixture.exportShare.mockReset().mockResolvedValue({ cyclesCount: 1, routinesCount: 2, libraryCount: 3 });
});

const alert = () => vi.mocked(useDialogStore.getState().showAlert);
const picked = () =>
    ({ target: { files: [new File(['{}'], 'condivisione.json')], value: 'condivisione.json' } }) as unknown as ChangeEvent<HTMLInputElement>;

it.each([
    ['the screen is disabled', () => {}, false],
    ['the session has ended', () => { fixture.current = false; }, true],
    ['the diary in memory is of someone else', () => { fixture.state.dataOwner = 'user:other'; }, true],
    ['the diary is not loaded', () => { fixture.state.userData = null; }, true],
])('exports nothing when %s', async (_case, arrange, enabled) => {
    arrange();
    const { result } = renderHook(() => useTransfersUnderTest(enabled));
    await act(async () => {
        await result.current.handleExportCSV();
        await result.current.handleExportShare();
        await result.current.handleExportBackup();
        await result.current.handlePrepareBackup();
    });
    for (const output of [fixture.exportCsv, fixture.exportShare, fixture.exportBackup, fixture.prepareUrl]) expect(output).not.toHaveBeenCalled();
});

it('exports the diary as CSV and says when it fails', async () => {
    fixture.state.userData = UserDataSchema.parse({ history: [{ id: 'w' }], nutrition: { '2026-08-01': { date: '2026-08-01' } }, library: [{ id: 'e' }] }) as UserData;
    const { history, nutrition, library } = fixture.state.userData;
    const { result } = renderHook(() => useTransfersUnderTest());
    await act(async () => { await result.current.handleExportCSV(); });
    expect(fixture.exportCsv).toHaveBeenCalledExactlyOnceWith(history, nutrition, library);
    expect(alert()).not.toHaveBeenCalled();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fixture.exportCsv.mockRejectedValueOnce(new Error('x'));
    await act(async () => { await result.current.handleExportCSV(); });
    expect(alert()).toHaveBeenCalledExactlyOnceWith('I file non sono stati creati. I tuoi dati non sono cambiati. Riprova.');
});

describe('importing a shared file', () => {
    it('reads the chosen file once, then lets the same file be chosen again', async () => {
        let finish!: () => void;
        fixture.importShare.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
        const { result } = renderHook(() => useTransfersUnderTest());
        const first = picked();
        const second = picked();
        let importing!: Promise<void>;
        act(() => { importing = result.current.handleImportFile(first); });
        expect(result.current.importingData).toBe(true);
        await vi.waitFor(() => expect(fixture.importShare).toHaveBeenCalledOnce());
        await act(async () => { await result.current.handleImportFile(second); });
        await act(async () => { finish(); await importing; });
        expect(fixture.importShare).toHaveBeenCalledExactlyOnceWith(first.target.files![0], fixture.state.saveUserData);
        expect(result.current.importingData).toBe(false);
        expect(first.target.value).toBe('');
    });

    it('is ready for another try after a failure', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        fixture.importShare.mockRejectedValueOnce(new Error('x'));
        const { result } = renderHook(() => useTransfersUnderTest());
        const event = picked();
        await act(async () => { await result.current.handleImportFile(event); });
        expect(result.current.importingData).toBe(false);
        expect(event.target.value).toBe('');
        await act(async () => { await result.current.handleImportFile(picked()); });
        expect(fixture.importShare).toHaveBeenCalledTimes(2);
    });

    it('does nothing without a file, when disabled or after the session has ended', async () => {
        const enabled = renderHook(() => useTransfersUnderTest()).result;
        const disabled = renderHook(() => useTransfersUnderTest(false)).result;
        await act(async () => {
            await enabled.current.handleImportFile({ target: { files: [] } } as unknown as ChangeEvent<HTMLInputElement>);
            await disabled.current.handleImportFile(picked());
            fixture.current = false;
            await enabled.current.handleImportFile(picked());
        });
        expect(fixture.importShare).not.toHaveBeenCalled();
    });
});

describe('share export feedback', () => {
    it('tells how much was exported, or that it failed', async () => {
        const { result } = renderHook(() => useTransfersUnderTest());
        await act(async () => { await result.current.handleExportShare({ exportLibrary: ['e'] }); });
        expect(fixture.exportShare).toHaveBeenCalledExactlyOnceWith(fixture.state.userData, { exportLibrary: ['e'] });
        expect(alert()).toHaveBeenLastCalledWith('Esportati con successo: 1 cicli, 2 schede, 3 esercizi.');
        vi.spyOn(console, 'error').mockImplementation(() => {});
        fixture.exportShare.mockRejectedValueOnce(new Error('x'));
        await act(async () => { await result.current.handleExportShare(); });
        expect(alert()).toHaveBeenLastCalledWith('Il file non è stato creato. I tuoi dati non sono cambiati. Riprova.');
    });

    it.each(['success', 'failure'] as const)(
        'does not display %s feedback of a previous session in a replaced one', async outcome => {
            let settle!: () => void;
            fixture.exportShare.mockImplementationOnce(() => new Promise((resolve, reject) => {
                settle = () => outcome === 'success'
                    ? resolve({ cyclesCount: 1, routinesCount: 2, libraryCount: 3 })
                    : reject(new Error('old session export failed'));
            }));
            const { result } = renderHook(() => useTransfersUnderTest());
            let exporting!: Promise<void>;
            act(() => { exporting = result.current.handleExportShare(); });
            await vi.waitFor(() => expect(fixture.exportShare).toHaveBeenCalledOnce());
            fixture.current = false;
            await act(async () => { settle(); await exporting; });
            expect(useDialogStore.getState().showAlert).not.toHaveBeenCalled();
        },
    );
});

describe('guest JSON backup', () => {
    it('refuses to export before the archive is loaded', async () => {
        fixture.state.userData = null;
        fixture.state.dataOwner = null;
        const { result } = renderHook(() => useTransfersUnderTest());
        await act(async () => { await result.current.handleExportBackup(); });
        expect(useDialogStore.getState().showAlert).toHaveBeenCalledWith(expect.stringContaining('si stanno ancora caricando'));
        expect(fixture.collectSnapshot).not.toHaveBeenCalled();
    });

    it('refuses in-memory data that belongs to another owner', async () => {
        fixture.state.dataOwner = 'user:other';
        const { result } = renderHook(() => useTransfersUnderTest());
        await act(async () => { await result.current.handleExportBackup(); });
        expect(useDialogStore.getState().showAlert).toHaveBeenCalledWith(expect.stringContaining('Il file non è stato creato'));
        expect(fixture.collectSnapshot).not.toHaveBeenCalled();
    });

    it('still exports the readable copy, with its device drafts, after a failed save', async () => {
        fixture.flush.mockRejectedValueOnce(new Error('quota'));
        const recovery = { device: { ['draft:measurement:writer:' + 'a'.repeat(32)]: '{"__draftWriter":1}' } };
        fixture.collectSnapshot.mockResolvedValueOnce({ data: fixture.state.userData, coverage, recovery });
        const { result } = renderHook(() => useTransfersUnderTest());
        await act(async () => { await result.current.handleExportBackup(); });
        expect(fixture.exportBackup).toHaveBeenCalledExactlyOnceWith(fixture.state.userData, coverage, recovery);
    });

    it('reports an unreadable archive instead of offering an empty backup', async () => {
        fixture.collectSnapshot.mockRejectedValueOnce(new Error('Ciphertext non leggibile'));
        const { result } = renderHook(() => useTransfersUnderTest());
        await act(async () => { await result.current.handleExportBackup(); });
        expect(fixture.exportBackup).not.toHaveBeenCalled();
        expect(useDialogStore.getState().showAlert).toHaveBeenCalledWith('Il backup non è stato creato. I tuoi dati non sono cambiati. Riapri TheLogBook e riprova.');
    });

    it('does not download a snapshot collected for a session that has ended', async () => {
        fixture.collectSnapshot.mockImplementationOnce(async (data: UserData) => {
            fixture.current = false;
            return { data, coverage, recovery: { device: {} } };
        });
        const { result } = renderHook(() => useTransfersUnderTest());
        await act(async () => { await result.current.handleExportBackup(); });
        expect(fixture.exportBackup).not.toHaveBeenCalled();
        expect(useDialogStore.getState().showAlert).not.toHaveBeenCalled();
    });

    it('starts one export at a time and says when the download did not start', async () => {
        fixture.exportBackup.mockResolvedValueOnce(false);
        const { result } = renderHook(() => useTransfersUnderTest());
        await act(async () => { await Promise.all([result.current.handleExportBackup(), result.current.handlePrepareBackup()]); });
        expect(fixture.exportBackup).toHaveBeenCalledOnce();
        expect(fixture.prepareUrl).not.toHaveBeenCalled();
        expect(alert()).toHaveBeenCalledExactlyOnceWith('Il file non è stato scaricato. Se non hai annullato tu, riprova.');
        expect(result.current.exportingData).toBe(false);
    });

    it('keeps one prepared download and frees it when replaced, released or left', async () => {
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        fixture.prepareUrl.mockReturnValueOnce('blob:1').mockReturnValueOnce('blob:2').mockReturnValueOnce('blob:3');
        const { result, unmount } = renderHook(() => useTransfersUnderTest());
        await act(async () => { await result.current.handlePrepareBackup(); });
        expect(result.current.preparedBackupUrl).toBe('blob:1');
        await act(async () => { await result.current.handlePrepareBackup(); });
        expect(revoke.mock.calls).toEqual([['blob:1']]);
        act(() => result.current.releasePreparedBackup());
        expect(result.current.preparedBackupUrl).toBeNull();
        await act(async () => { await result.current.handlePrepareBackup(); });
        unmount();
        expect(revoke.mock.calls).toEqual([['blob:1'], ['blob:2'], ['blob:3']]);
    });

    it('frees a download prepared while the session was ending', async () => {
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        fixture.prepareUrl.mockImplementationOnce(() => { fixture.current = false; return 'blob:late'; });
        const { result } = renderHook(() => useTransfersUnderTest());
        await act(async () => { await result.current.handlePrepareBackup(); });
        expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:late');
        expect(result.current.preparedBackupUrl).toBeNull();
        expect(alert()).not.toHaveBeenCalled();
    });
});
