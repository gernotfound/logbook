import { purgeOwnerLocalData } from './ownerLocalPurge';
import { assertPurgeIdentitySafe } from './ownerPurgeIdentityFence';

/**
 * Device-only finalization after the CALLER proved trusted server completion.
 * The check is repeated while holding the owner lock and between deletions,
 * so a changed guest or account session cannot lose another owner's data.
 */
export async function purgeCompletedAccountLocalData(owner: string): Promise<void> {
    if (!owner.startsWith('user:')) throw new Error('La finalizzazione richiede un owner account.');
    const assertOwnerStillInactive = () => {
        assertPurgeIdentitySafe(owner, false);
    };
    return purgeOwnerLocalData(owner, false, {
        preflight: async () => { assertOwnerStillInactive(); },
        afterFence: async () => { assertOwnerStillInactive(); },
        assertStillSafe: assertOwnerStillInactive,
    });
}
