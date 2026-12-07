import type { useAuth } from './useAuth';
import { useArchiveTransfers } from './useArchiveTransfers';
import { collectBackupSnapshot, hasDeviceRecoveryBackupSource } from '../lib/db/backupSnapshot';

// The retained legacy account fixture is the only composition that supplies
// a Firestore cloud reader. Public guest settings supply device-only reads.
type TransferAuth = Pick<ReturnType<typeof useAuth>, 'currentUser' | 'isGuest'>;
export function useSettingsTransfers(auth: TransferAuth) {
    return useArchiveTransfers({
        ...auth, collectSnapshot: collectBackupSnapshot, hasDeviceRecoveryBackupSource,
    });
}
