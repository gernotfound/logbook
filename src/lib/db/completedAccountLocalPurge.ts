import { purgeOwnerLocalData } from './ownerLocalPurge';
import { assertPurgeIdentitySafe } from './ownerPurgeIdentityFence';

/** Only a verified server-complete account deletion may use this boundary. */
export async function purgeCompletedAccountLocalData(owner: string) {
    if (!owner.startsWith('user:')) throw new Error('La finalizzazione richiede un owner account.');
    const assertOwnerStillInactive = () => {
        // A new account or guest session can become active while this owner
        // waits for its vault lock. Never remove shared drafts for that session.
        assertPurgeIdentitySafe(owner, false);
    };
    return purgeOwnerLocalData(owner, false, {
        preflight: async () => { assertOwnerStillInactive(); },
        // Runs even when resuming an already-fenced, interrupted purge.
        afterFence: async () => { assertOwnerStillInactive(); },
        assertStillSafe: assertOwnerStillInactive,
    });
}

