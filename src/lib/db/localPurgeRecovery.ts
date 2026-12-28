import { isLocalPurgeIncomplete } from '../sync/localPurgeFence';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { readBrowserValueStrict } from '../sync/browserStorage';
import { resumeInterruptedTransferredGuestCopyRetirement } from '../auth/kindeCandidateGuestTransferredCopyRetirement';
import { purgeGuestLocalData } from './guestLocalPurge';

/** Recover only an authorized, interrupted guest purge, not a retired fence,
 * under the same lifecycle lock and handoff guards as logout. An account purge
 * is resumed only by the operation that authorized it: sign-out, withdrawal,
 * renewed device or account deletion. */
export async function resumeInterruptedGuestPurge(): Promise<void> {
    if (!isLocalPurgeIncomplete('guest')) return;
    await withGuestLifecycleLock(async () => {
        if (!isLocalPurgeIncomplete('guest')) return;
        // A crash during transferred-copy retirement leaves the same guest
        // fence, but ordinary logout purge would delete mode keys and is
        // blocked by the still-present transfer intent.
        if (readBrowserValueStrict('logbook:v2:guest:kinde-transfer-intent') !== null) {
            await resumeInterruptedTransferredGuestCopyRetirement();
            return;
        }
        await purgeGuestLocalData();
    });
}
