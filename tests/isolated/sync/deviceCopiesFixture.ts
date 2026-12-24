import { readStableDeviceRecovery } from '../../../src/lib/backupDeviceSnapshot';
import type { OnlineDraftLedger } from '../../../src/lib/sync/onlineDraftAttempt';
import { observeArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';

/** Reads what this device really holds, with the vault already unlocked by the test. */
export async function deviceCopies(owner: string) {
    const envelope = (await observeArchiveRecord(owner))?.value as { draftAttempts?: OnlineDraftLedger; pending?: unknown } | undefined;
    return { envelope: envelope ?? {}, recovery: readStableDeviceRecovery(owner, 1) };
}
