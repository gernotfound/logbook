import { isLocalPurgeIncomplete } from '../sync/localPurgeFence';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { purgeGuestLocalData } from './guestLocalPurge';
import { purgeOwnerLocalData } from './ownerLocalPurge';
import { assertPurgeIdentitySafe } from './ownerPurgeIdentityFence';

/** Recover only an authorized, interrupted purge, not a retired fence.
 * Guest recovery must use the same lifecycle lock and handoff guards as logout.
 * No cloud identity SDK is required to complete the local storage operation.
 */
export async function resumeInterruptedLocalPurge(owner: string): Promise<void> {
    if (!isLocalPurgeIncomplete(owner)) return;
    if (owner === 'guest') {
        await withGuestLifecycleLock(async () => {
            if (isLocalPurgeIncomplete(owner)) await purgeGuestLocalData();
        });
        return;
    }
    await purgeOwnerLocalData(owner, true, {
        preflight: async () => {},
        afterFence: async () => { assertPurgeIdentitySafe(owner, true); },
        assertStillSafe: () => assertPurgeIdentitySafe(owner, true),
    });
}
