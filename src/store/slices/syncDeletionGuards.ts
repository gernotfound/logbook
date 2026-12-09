import { captureSession } from '../../lib/sync/session';
import { findPendingAccountDeletion, isAccountDeletionPending } from '../../lib/sync/accountGate';

export function relevantDeletionPending(): boolean {
    let guestOptIn = false;
    try { guestOptIn = localStorage.getItem('logbook_is_guest') === 'true'; }
    catch { /* Fail closed below when the owner cannot be resolved as an authenticated user. */ }
    if (guestOptIn) return false;

    const owner = captureSession().owner;
    if (owner.startsWith('user:')) return isAccountDeletionPending(owner);
    try {
        return findPendingAccountDeletion() !== null;
    } catch {
        // A present-but-corrupt deletion marker is not proof that no deletion
        // is in progress. Keep destructive resets blocked until recovery.
        return true;
    }
}

/**
 * The pending-deletion marker protects a recovery view only if it belongs to
 * the owner of the data actually displayed. A different owner's receipt must
 * not keep their previous account's data visible across an auth-less reset.
 */
export function shouldPreserveDeletionRecoveryView(dataOwner: string | null): boolean {
    if (!dataOwner?.startsWith('user:')) return false;
    try {
        if (localStorage.getItem('logbook_is_guest') === 'true') return false;
        const currentOwner = captureSession().owner;
        if (currentOwner !== 'guest' && currentOwner !== dataOwner) return false;
    } catch {
        // If ownership storage is unreadable, preserve this owner's view only
        // when its deletion marker cannot be ruled out.
    }
    return isAccountDeletionPending(dataOwner);
}
