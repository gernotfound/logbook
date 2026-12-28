import { readBrowserValueStrict } from './browserStorage';
import { stableStorageKeyInventory } from './stableStorageKeyInventory';
import { UserMessageError } from '../userMessage';

// Shared, deny-only reservation: localStorage is not an atomic cross-tab lock
// and cannot authorize completion, the owner switch or deleting the guest.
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

export class GuestKindeTransferFrozenError extends UserMessageError {
    constructor() {
        super('Modifica non salvata: stai creando un account. Concludi o annulla la registrazione, poi riprova.');
        this.name = 'GuestKindeTransferFrozenError';
    }
}

/** Even a malformed or expired reservation must fail closed until explicit cancellation. */
export function assertGuestTransferDeviceWriteAllowed(owner: string): void {
    if (owner === 'guest' && readBrowserValueStrict(GUEST_TRANSFER_INTENT) !== null) {
        throw new GuestKindeTransferFrozenError();
    }
}

/** Something on the device still has to be finished: it would not reach the account. */
export class GuestTransferUnfinishedError extends UserMessageError {
    constructor() {
        super('Hai un allenamento o una bozza ancora aperti. Torna al diario, concludili o eliminali, poi riprova. Non è stato cancellato nulla.');
        this.name = 'GuestTransferUnfinishedError';
    }
}

/** The account may already hold the data, so going back is no longer possible. */
export class GuestTransferStartedError extends UserMessageError {
    constructor() {
        super('Il trasferimento era già partito, quindi non si può più annullare: riprendilo per completarlo.');
        this.name = 'GuestTransferStartedError';
    }
}

/** The encrypted account copy can only be withdrawn from that same account. */
export class GuestTransferSignInRequiredError extends UserMessageError {
    constructor() {
        super('Per annullare la registrazione devi prima accedere all’account creato con questo diario. Se il trasferimento era già partito, potrai solo completarlo.');
        this.name = 'GuestTransferSignInRequiredError';
    }
}

/**
 * Device-only drafts, timer and workout witnesses are outside the UserData
 * snapshot. Reject unknown or unmerged copies rather than silently dropping
 * them. An inventory can detect observable races but is no atomic snapshot:
 * this read-only check never permits the owner switch or a guest purge.
 */
export function assertNoGuestDeviceRecoveryCopies(): void {
    const keys = stableStorageKeyInventory('Copie dispositivo ospite cambiate durante la verifica.');
    for (const key of keys) {
        if (!key.startsWith(GUEST_DEVICE_PREFIX)) continue;
        const suffix = key.slice(GUEST_DEVICE_PREFIX.length);
        if (suffix.startsWith('sealed:') || suffix === 'workout'
            || suffix === 'timer' || suffix === 'draft_exercise'
            || suffix === 'draft_routine' || suffix === 'history-editor-context'
            || suffix.startsWith('draft:')) {
            throw new GuestTransferUnfinishedError();
        }
    }
}
