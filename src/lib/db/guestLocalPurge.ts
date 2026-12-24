import { readBrowserValueStrict } from '../sync/browserStorage';
import { isLocalPurgePending } from '../sync/localPurgeFence';
import { assertNoPendingKindeGuestTransferForLifecycle } from '../sync/guestKindeTransferMutationFence';
import { assertNoOrphanedGuestKindeHandoff } from '../auth/guestKindeLifecycleSafety';
import { purgeOwnerLocalData } from './ownerLocalPurge';
import { assertPurgeIdentitySafe } from './ownerPurgeIdentityFence';

const GUEST = 'guest';

/**
 * The guest's physical purge is independent of any account identity SDK.
 * The same owner fences are checked under the vault lock;
 * an interrupted purge resumes without requiring ciphertext already removed.
 */
export function purgeGuestLocalData(): Promise<void> {
    if (isLocalPurgePending(GUEST)) {
        return purgeOwnerLocalData(GUEST, true, {
            preflight: async () => { await assertNoOrphanedGuestKindeHandoff(); },
            afterFence: async () => {
                assertNoPendingKindeGuestTransferForLifecycle();
                assertPurgeIdentitySafe(GUEST, true);
            },
            assertStillSafe: () => {
                assertNoPendingKindeGuestTransferForLifecycle();
                assertPurgeIdentitySafe(GUEST, true);
            },
        });
    }
    return purgeOwnerLocalData(GUEST, false, {
        preflight: async () => {
            await assertNoOrphanedGuestKindeHandoff();
            assertPurgeIdentitySafe(GUEST, false);
            // A pending withdrawal is the only durable evidence of a decision
            // that cannot be discarded with an ordinary guest logout.
            const consent = readBrowserValueStrict('logbook:v2:guest:health-consent-withdrawal');
            if (consent !== null && consent !== 'withdrawn') {
                throw new Error('La revoca o la nuova accettazione dei dati salute non è ancora riconciliata. Per non perdere la richiesta, completa la verifica prima di uscire.');
            }
        },
        afterFence: async () => {
            await assertNoOrphanedGuestKindeHandoff();
            assertPurgeIdentitySafe(GUEST, false);
        },
        assertStillSafe: () => {
            assertNoPendingKindeGuestTransferForLifecycle();
            assertPurgeIdentitySafe(GUEST, false);
        },
    });
}
