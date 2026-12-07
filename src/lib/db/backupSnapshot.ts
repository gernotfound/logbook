import { captureSession, isCurrentSession } from '../sync/session';
import type { UserData } from '../../types';
import { collectDeviceBackupSnapshot } from './deviceBackupSnapshot';

export { hasDeviceRecoveryBackupSource } from './deviceBackupSnapshot';

export async function collectBackupSnapshot(fallback: UserData, includeCloud: boolean, consistencyAttempt = 0, accountKey?: Uint8Array) {
    if (!includeCloud) return collectDeviceBackupSnapshot(fallback);
    const session = captureSession();
    if (session.owner === 'guest') throw new Error('Un archivio guest non ha una copia cloud.');
    const { collectBackupSnapshot: collectLegacySnapshot } = await import('./backupSnapshotLegacy');
    // Importing the legacy reader yields: A→B→A cannot rebind the export.
    if (!isCurrentSession(session)) throw new Error('Sessione cambiata durante il backup.');
    return collectLegacySnapshot(fallback, true, consistencyAttempt, accountKey);
}
