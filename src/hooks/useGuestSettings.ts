import { useRef } from 'react';
import { useAuth } from './useAuth';
import { useArchiveTransfers } from './useArchiveTransfers';
import { useDialogStore } from '../store/useDialogStore';
import { captureSession, isCurrentSession } from '../lib/sync/session';
import { collectDeviceBackupSnapshot } from '../lib/db/deviceBackupSnapshot';
import { userMessage } from '../lib/userMessage';

export function useGuestAccountActions() {
    const { isGuest, logout } = useAuth();
    const showConfirm = useDialogStore(state => state.showConfirm);
    const showAlert = useDialogStore(state => state.showAlert);
    const deleting = useRef(false);
    const handleLogout = async () => {
        if (!isGuest) return;
        let session: ReturnType<typeof captureSession> | undefined;
        try {
            session = captureSession();
            if (session.owner === 'guest' && isCurrentSession(session)) await logout({ mode: 'normal' });
        } catch (error) {
            if (!session || isCurrentSession(session)) await showAlert(userMessage(error, 'L’uscita non è riuscita e i dati non sono stati cancellati. Riapri TheLogBook e riprova.'));
        }
    };
    const handleDeleteAccount = async () => {
        if (!isGuest || deleting.current) return;
        let session: ReturnType<typeof captureSession> | undefined;
        deleting.current = true;
        try {
            session = captureSession();
            if (session.owner !== 'guest' || !isCurrentSession(session)) return;
            if (!(await showConfirm('Eliminare il diario da questo dispositivo? Non esiste una copia online: non potrai recuperarlo.'))) return;
            if (isCurrentSession(session)) await logout({ mode: 'force' });
        } catch (error) {
            if (!session || isCurrentSession(session)) await showAlert(userMessage(error, 'L’eliminazione non è riuscita: i dati sono ancora su questo dispositivo. Riapri TheLogBook e riprova.'));
        } finally {
            deleting.current = false;
        }
    };
    return { handleLogout, handleDeleteAccount };
}

export function useGuestSettings() {
    const { isGuest } = useAuth();
    const account = useGuestAccountActions();
    const transfers = useArchiveTransfers({
        enabled: isGuest, collectSnapshot: collectDeviceBackupSnapshot,
    });
    return { ...account, ...transfers };
}
