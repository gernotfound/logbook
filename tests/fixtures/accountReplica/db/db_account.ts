import { purgeOwnerLocalData } from '../../../../src/lib/db/ownerLocalPurge';
import { assertPurgeIdentitySafe } from '../../../../src/lib/db/ownerPurgeIdentityFence';
import {
    assertOrdinaryPurgeAllowed, assertNoOutdatedConsentJournal,
    CloudIntegrityBlockedError, UnsyncedLogoutError,
} from './ordinaryAccountLocalPurge';
export { purgeAllLocalUserData } from './ordinaryAccountLocalPurge';
export { purgeCompletedAccountLocalData } from '../../../../src/lib/db/completedAccountLocalPurge';

/** Sign-out and purge share one owner lock, with a persistent writer fence. */
export async function logoutAndPurgeAccount(
    owner: string,
    signOutAccount: () => Promise<void>,
    discardUnsynced = false,
    verifyCurrentDrafts?: () => Promise<void>,
): Promise<void> {
    if (!owner.startsWith('user:')) throw new Error('Logout autenticato: proprietario non valido');
    return purgeOwnerLocalData(owner, false, {
        preflight: async () => {
            assertOrdinaryPurgeAllowed(owner);
            if (!discardUnsynced) await verifyCurrentDrafts?.();
            await assertNoOutdatedConsentJournal(owner);
            // Force-exit does not authorize discarding acknowledged data absent from cloud.
            const { readLocal } = await import('../../../../src/lib/sync/localRepository');
            const envelope = await readLocal(owner);
            if (envelope?.cloudIntegrityFence) throw new CloudIntegrityBlockedError();
            if (!discardUnsynced) {
                if (envelope?.pending.length) throw new UnsyncedLogoutError();
            }
            assertOrdinaryPurgeAllowed(owner);
        },
        afterFence: async () => {
            await signOutAccount();
            assertPurgeIdentitySafe(owner, false);
        },
        assertStillSafe: () => assertPurgeIdentitySafe(owner, false),
    });
}
