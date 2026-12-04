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

type GuestMigrationStatus = 'idle' | 'pending' | 'failed';
type GuestLogoutDependencies = {
    skipConfirm?: boolean;
    isGuestRef: RefObject<boolean>;
    setIsGuest: Dispatch<SetStateAction<boolean>>;
    setGuestMigrationStatus: Dispatch<SetStateAction<GuestMigrationStatus>>;
    purgeGuest: () => Promise<unknown>;
};

/**
 * Guest logout is independent of the account identity provider. The initial
 * guest generation is captured before confirmation; a cross-tab replacement
 * must fail the same lock-protected check before revocation or deletion.
 * The caller provides the purge operation, not an OAuth/Firebase session.
 */
export async function logoutActiveGuestSession({
    skipConfirm, isGuestRef, setIsGuest, setGuestMigrationStatus, purgeGuest,
}: GuestLogoutDependencies): Promise<void> {
    if (!isActiveGuestSession()) return;
    try {
        assertNoPendingKindeGuestTransferForLifecycle();
    } catch (error) {
        if (error instanceof GuestKindeTransferFrozenError) {
            await useDialogStore.getState().showAlert(
                'Trasferimento ospite in corso. Per preservare i dati, riprendi o annulla in sicurezza il trasferimento prima di uscire.',
            );
            return;
        }
        throw error;
    }
    const requestedSession = captureSession();
    if (!skipConfirm) {
        const confirmed = await useDialogStore.getState().showConfirm(
            "Sei in modalità locale. Se esci, i tuoi dati su questo dispositivo andranno persi definitivamente e non potranno essere recuperati.\n\nSei sicuro di voler continuare?"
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
        setGuestMigrationStatus('idle');
        useAppStore.getState().resetStore({ force: true });
        return { purgeError };
    })).then(
        result => ({ ok: true as const, result }),
        error => ({ ok: false as const, error: error as unknown }),
    );
    if (!purgeOutcome.ok) {
        await useDialogStore.getState().showAlert(
            purgeOutcome.error instanceof GuestKindeTransferFrozenError
                ? 'Trasferimento ospite in corso. Riprendilo o annullalo in sicurezza prima di uscire; nessun dato è stato cancellato.'
                : 'Impossibile coordinare la chiusura della modalità locale. Nessuna nuova cancellazione viene avviata senza la protezione tra schede.'
        );
        return;
    }
    if (purgeOutcome.result.purgeError) {
        await useDialogStore.getState().showAlert(
            'Uscita dalla modalità locale, ma pulizia del dispositivo incompleta. I dati rimasti non sono accessibili dalla vecchia sessione; riprova dopo aver riaperto LogBook.'
        );
    }
}
