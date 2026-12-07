import { useRef } from 'react';
import { useAuth } from './useAuth';
import { useArchiveTransfers } from './useArchiveTransfers';
import { useDialogStore } from '../store/useDialogStore';
import { captureSession, isCurrentSession } from '../lib/sync/session';
import { collectDeviceBackupSnapshot, hasDeviceRecoveryBackupSource } from '../lib/db/deviceBackupSnapshot';
import type { UserData } from '../types';

async function collectGuestSnapshot(fallback: UserData, includeCloud: boolean) {
    if (includeCloud || captureSession().owner !== 'guest') {
        throw new Error('Il backup della modalità locale non può accedere a un account.');
    }
    return collectDeviceBackupSnapshot(fallback);
}

export function useGuestAccountActions() {
    const { isGuest, currentUser, logout } = useAuth();
    const showConfirm = useDialogStore(state => state.showConfirm);
    const showAlert = useDialogStore(state => state.showAlert);
    const deleting = useRef(false);
    const handleLogout = async () => {
        if (!isGuest || currentUser) return;
        const session = captureSession();
        if (session.owner === 'guest' && isCurrentSession(session)) await logout({ mode: 'normal' });
    };
    const handleDeleteAccount = async () => {
        if (!isGuest || currentUser || deleting.current) return;
        const session = captureSession();
        if (session.owner !== 'guest' || !isCurrentSession(session)) return;
        deleting.current = true;
        try {
            if (!(await showConfirm('Eliminare permanentemente i dati ospite di questo dispositivo?'))) return;
            if (isCurrentSession(session)) await logout({ mode: 'force' });
        } catch (error) {
            if (isCurrentSession(session)) await showAlert(error instanceof Error ? error.message : 'Cancellazione non riuscita.');
        } finally {
            deleting.current = false;
        }
    };
    return { handleLogout, handleDeleteAccount };
}

export function useGuestSettings() {
    const account = useGuestAccountActions();
    const transfers = useArchiveTransfers({
        currentUser: null, isGuest: true,
        collectSnapshot: collectGuestSnapshot, hasDeviceRecoveryBackupSource,
    });
    return { ...account, ...transfers };
}
