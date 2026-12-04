import { readBrowserValueStrict } from './browserStorage';
import { stableStorageKeyInventory } from './stableStorageKeyInventory';

// Shared, deny-only reservation: localStorage is not an atomic cross-tab lock
// and cannot authorize completion, account cutover or deleting the guest.
const GUEST_TRANSFER_INTENT = 'logbook:v2:guest:kinde-transfer-intent';
const GUEST_DEVICE_PREFIX = 'logbook:v2:guest:';

/** A new guest generation or destructive logout cannot retire the only
 * provenance of an in-progress account escrow. A malformed reservation is
 * pending, not empty. Call while holding the guest lifecycle Web Lock. */
export function assertNoPendingKindeGuestTransferForLifecycle(): void {
    if (readBrowserValueStrict(GUEST_TRANSFER_INTENT) !== null) {
        throw new GuestKindeTransferFrozenError();
    }
}

export class GuestKindeTransferFrozenError extends Error {
    constructor() {
        super('Trasferimento ospite in corso: modifica non salvata. Annulla il passaggio prima di modificare i dati.');
        this.name = 'GuestKindeTransferFrozenError';
    }
}

/** Even a malformed or expired reservation must fail closed until explicit cancellation. */
export function assertGuestTransferDeviceWriteAllowed(owner: string): void {
    if (owner === 'guest' && readBrowserValueStrict(GUEST_TRANSFER_INTENT) !== null) {
        throw new GuestKindeTransferFrozenError();
    }
}

/**
 * Device-only drafts, timer and workout witnesses are outside the UserData
 * snapshot. Reject unknown or unmerged copies rather than silently dropping
 * them. An inventory can detect observable races but is no atomic snapshot:
 * this read-only check never permits cutover or guest purge.
 */
export function assertNoGuestDeviceRecoveryCopies(): void {
    const keys = stableStorageKeyInventory('Copie dispositivo ospite cambiate durante la verifica.');
    for (const key of keys) {
        if (!key.startsWith(GUEST_DEVICE_PREFIX)) continue;
        const suffix = key.slice(GUEST_DEVICE_PREFIX.length);
        if (suffix.startsWith('sealed:') || suffix === 'workout'
            || suffix === 'timer' || suffix === 'draft_exercise'
            || suffix === 'draft_routine' || suffix === 'history-editor-context'
            || suffix.startsWith('draft:') || suffix.startsWith('workout-intent:')) {
            throw new Error('Archivio ospite con bozze o recuperi ancora da gestire: nessun trasferimento.');
        }
    }
}
