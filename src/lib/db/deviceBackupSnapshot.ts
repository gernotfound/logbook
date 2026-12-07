import { captureSession, isCurrentSession } from '../sync/session';
import { readLocal } from '../sync/localRepository';
import { readStableDeviceRecovery } from '../backupDeviceSnapshot';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import type { BackupCoverage } from '../backup';

export { hasDeviceRecoveryBackupSource } from '../backupDeviceSnapshot';

export async function collectDeviceBackupSnapshot(fallback: UserData) {
    const session = captureSession();
    const assertCurrent = () => {
        if (!isCurrentSession(session)) throw new Error('Sessione cambiata durante il backup.');
    };
    const envelope = await readLocal(session.owner);
    assertCurrent();
    // The strict inventory guards observable cross-tab witness changes even
    // when no durable envelope exists on this device.
    const device = readStableDeviceRecovery(session.owner);
    assertCurrent();
    const coverage: BackupCoverage = { scope: 'device', months: envelope?.completeMonths ?? [] };
    return {
        owner: session.owner,
        data: UserDataSchema.parse(envelope?.data ?? fallback) as unknown as UserData,
        coverage,
        recovery: { envelope, device, cloudDocuments: {} },
    };
}
