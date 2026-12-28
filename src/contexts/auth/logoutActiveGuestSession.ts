import type { Dispatch, RefObject, SetStateAction } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { useDialogStore } from '../../store/useDialogStore';
import { GUEST_KEY } from '../../lib/sync/sessionKeys';
import {
    captureSession, GUEST_SESSION_KEY, isActiveGuestSession,
    isCurrentSession, revokeGuestSession,
} from '../../lib/sync/session';
import { withGuestLifecycleLock } from '../../lib/sync/guestLifecycleLock';
import { removeBrowserValue } from '../../lib/sync/browserStorage';
import { assertNoPendingKindeGuestTransferForLifecycle, GuestKindeTransferFrozenError } from '../../lib/sync/guestKindeTransferMutationFence';
import { assertNoOrphanedGuestKindeHandoff } from '../../lib/auth/guestKindeLifecycleSafety';

type GuestLogoutDependencies = {
    skipConfirm?: boolean;
    isGuestRef: RefObject<boolean>;
    setIsGuest: Dispatch<SetStateAction<boolean>>;
    purgeGuest: () => Promise<unknown>;
};

/**
 * Guest logout is independent of the account identity provider. The initial
 * guest generation is captured before confirmation; a cross-tab replacement
 * must fail the same lock-protected check before revocation or deletion.
 * The caller provides the purge operation.
 */
export async function logoutActiveGuestSession({
    skipConfirm, isGuestRef, setIsGuest, purgeGuest,
}: GuestLogoutDependencies): Promise<void> {
    if (!isActiveGuestSession()) return;
    try {
        assertNoPendingKindeGuestTransferForLifecycle();
    } catch (error) {
        if (error instanceof GuestKindeTransferFrozenError) {
            await useDialogStore.getState().showAlert(
                'Stai creando un account. Concludi o annulla la registrazione prima di uscire. Non è stato cancellato nulla.',
            );
            return;
        }
        throw error;
    }
    const requestedSession = captureSession();
    if (!skipConfirm) {
        const confirmed = await useDialogStore.getState().showConfirm(
            "Stai usando TheLogBook senza account. Se esci, il diario di questo dispositivo viene eliminato e non potrai recuperarlo.\n\nVuoi uscire?"
        );
        if (!confirmed) return;
    }

    const purgeOutcome = await Promise.resolve().then(() => withGuestLifecycleLock(async () => {
        // A new guest generation may have replaced the one that confirmed.
        if (!isCurrentSession(requestedSession)) return { purgeError: undefined };
        // Recheck AFTER the confirmation and inside the same cross-tab lock
        // used by reservation and escrow staging. Never revoke first.
        await assertNoOrphanedGuestKindeHandoff();
        revokeGuestSession();
        useDialogStore.getState().cancelAll();
        useAppStore.getState().cancelPendingSyncs();
        let purgeError: unknown;
        try {
            await purgeGuest();
            removeBrowserValue(GUEST_KEY);
            removeBrowserValue(GUEST_SESSION_KEY);
        } catch (error) {
            purgeError = error;
        }
        isGuestRef.current = false;
        setIsGuest(false);
        useAppStore.getState().resetStore();
        return { purgeError };
    })).then(
        result => ({ ok: true as const, result }),
        error => ({ ok: false as const, error: error as unknown }),
    );
    if (!purgeOutcome.ok) {
        await useDialogStore.getState().showAlert(
            purgeOutcome.error instanceof GuestKindeTransferFrozenError
                ? 'Stai creando un account. Concludi o annulla la registrazione prima di uscire. Non è stato cancellato nulla.'
                : 'L’uscita non è riuscita e i dati non sono stati cancellati. Chiudi le altre schede di TheLogBook e riprova.'
        );
        return;
    }
    if (purgeOutcome.result.purgeError) {
        await useDialogStore.getState().showAlert(
            'Sei uscito, ma una parte dei dati è ancora su questo dispositivo. Riapri TheLogBook e riprova.'
        );
    }
}
