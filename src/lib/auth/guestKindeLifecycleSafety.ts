import { get } from 'idb-keyval';
import { readBrowserValueStrict } from '../sync/browserStorage';
import { readLocal } from '../sync/localArchiveBootstrap';
import {
    assertNoPendingKindeGuestTransferForLifecycle, GuestKindeTransferFrozenError,
} from '../sync/guestKindeTransferMutationFence';
import {
    GUEST_REVOCATION_KEY, captureSession,
    isActiveGuestSession, isCurrentSession,
} from '../sync/session';

/**
 * Deny-only lifecycle guard, called inside the guest Web Lock before a new
 * generation, revocation or destructive purge. A caller could have lost the
 * non-secret reservation while an encrypted guest handoff is still durable.
 * Never equate that missing localStorage key with an empty guest archive.
 */
export async function assertNoOrphanedGuestKindeHandoff(): Promise<void> {
    assertNoPendingKindeGuestTransferForLifecycle();
    const active = isActiveGuestSession();
    const snapshot = active ? captureSession() : null;
    const revocation = readBrowserValueStrict(GUEST_REVOCATION_KEY);
    const raw = await get<unknown>('logbook:v2:guest');

    if (active) {
        if (!snapshot || !isCurrentSession(snapshot)) {
            throw new GuestKindeTransferFrozenError();
        }
        if (raw !== undefined) {
            // The currently active owner can authenticate the sealed marker.
            // Malformed ciphertext or a locked vault must fail closed.
            const guest = await readLocal('guest');
            if (!guest || guest.guestKindeHandoff) {
                throw new GuestKindeTransferFrozenError();
            }
        }
        if (!isCurrentSession(snapshot)) throw new GuestKindeTransferFrozenError();
    } else if (revocation === null && raw !== undefined) {
        // A guest archive without a current session and without a deliberate
        // revocation is NOT empty, even if a non-secret generation key was
        // lost during a crash or removed by another tab. Preserve it until
        // its provenance can be reconciled before any fresh guest login.
        throw new GuestKindeTransferFrozenError();
    }
    assertNoPendingKindeGuestTransferForLifecycle();
}
