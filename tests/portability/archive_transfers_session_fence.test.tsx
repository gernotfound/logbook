import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserData } from '../../src/types';

const fixture = vi.hoisted(() => ({
    collectSnapshot: vi.fn(),
    exportBackup: vi.fn(),
    exportShare: vi.fn(),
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
        prepareBackupJsonUrl: vi.fn(),
    },
}));

import { useArchiveTransfers } from '../../src/hooks/useArchiveTransfers';
import { useDialogStore } from '../../src/store/useDialogStore';
import { UserDataSchema } from '../../src/lib/schema';

const empty = () => UserDataSchema.parse({}) as UserData;
const coverage = { scope: 'device', months: [] };
const useTransfersUnderTest = () => useArchiveTransfers({ enabled: true, collectSnapshot: fixture.collectSnapshot });

beforeEach(() => {
    vi.clearAllMocks();
    fixture.state.userData = empty();
    fixture.state.dataOwner = 'guest';
    fixture.current = true;
    fixture.flush.mockResolvedValue(undefined);
    fixture.collectSnapshot.mockReset().mockImplementation(async (data: UserData) => ({ data, coverage, recovery: { device: {} } }));
    fixture.exportBackup.mockReset().mockResolvedValue(true);
    fixture.exportShare.mockReset().mockResolvedValue({ cyclesCount: 1, routinesCount: 2, libraryCount: 3 });
});

describe('share export feedback', () => {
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
        expect(useDialogStore.getState().showAlert).toHaveBeenCalledWith(expect.stringContaining('non sono ancora disponibili'));
        expect(fixture.collectSnapshot).not.toHaveBeenCalled();
    });

    it('refuses in-memory data that belongs to another owner', async () => {
        fixture.state.dataOwner = 'user:other';
        const { result } = renderHook(() => useTransfersUnderTest());
        await act(async () => { await result.current.handleExportBackup(); });
        expect(useDialogStore.getState().showAlert).toHaveBeenCalledWith(expect.stringContaining('sessione diversa'));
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
        expect(useDialogStore.getState().showAlert).toHaveBeenCalledWith('Ciphertext non leggibile');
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
});
