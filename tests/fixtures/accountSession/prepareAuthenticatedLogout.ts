import { auth } from '../accountReplica/accountClient';
import { useAppStore } from '../../../src/store/useAppStore';
import { useDialogStore } from '../../../src/store/useDialogStore';
import { captureSession, isCurrentSession, userOwner } from '../../../src/lib/sync/session';
import { classifySyncFailure } from '../../../src/lib/sync/syncFailure';
import { SyncTimeoutError } from '../../../src/lib/db/db_core';

const LOGOUT_SYNC_CHECK_TIMEOUT_MS = 5000;

// The provider keeps the lifecycle lock, owner/delete gates and the only
// secureLogOut call. This preflight cannot purge an archive or sign out.
export async function prepareAuthenticatedLogout(
    initialUid: string | undefined,
    setSyncing: ReturnType<typeof useAppStore.getState>['setSyncing'],
): Promise<boolean | null> {
    // The preflight belongs to the account which initiated logout.
    if (!initialUid || auth.currentUser?.uid !== initialUid) return null;
    const session = captureSession();
    if (session.owner !== userOwner(initialUid) || !isCurrentSession(session)) return null;
    // UID equality alone is insufficient: a pending cloud wait or confirmation
    // can finish after sign-out and sign-in to the SAME account. That older
    // request must not authorize discarding the new session's local data.
    const stillCurrent = () => auth.currentUser?.uid === initialUid && isCurrentSession(session);
    let discardUnsynced = false;
    setSyncing(true);
    // Documenti's write queue is separate from the durable IndexedDB journal.
    // Refresh the latter after any async boundary that can change this decision.
    const readDurablePending = async (): Promise<boolean | null> => {
        try {
            const { readLocal } = await import('../../../src/lib/sync/localRepository');
            const envelope = await readLocal(userOwner(initialUid));
            if (!stillCurrent()) return null;
            if (envelope?.cloudIntegrityFence) {
                await useDialogStore.getState().showAlert('Logout sospeso: lo snapshot cloud non è ancora verificato. La copia locale è preservata; riconnetti e completa il recupero prima di uscire.');
                return null;
            }
            return (envelope?.pending.length ?? 0) > 0;
        } catch {
            if (stillCurrent()) {
                await useDialogStore.getState().showAlert('Non posso verificare i dati locali prima del logout. Archivio preservato: riprova dopo aver riaperto TheLogBook.');
            }
            return null;
        }
    };
    let durablePending = await readDurablePending();
    if (durablePending === null || !stillCurrent()) {
        if (stillCurrent()) setSyncing(false);
        return null;
    }
    const state = useAppStore.getState();
    let isSafe = state.syncHealth === 'synced' && !state.localWorkout && !state.userData?.pendingConflicts && !durablePending;
    let pendingWriteStatus: 'local-pending' | 'rejected' | 'failed' | null = null;

    if (!isSafe) {
        try {
            const { waitForPendingWrites } = await import('../localDocumentStore');
            const { getDb } = await import('../accountReplica/accountClient');

            const timeoutPromise = new Promise((_, reject) => setTimeout(
                () => reject(new SyncTimeoutError('Controllo sincronizzazione logout scaduto')),
                LOGOUT_SYNC_CHECK_TIMEOUT_MS
            ));
            await Promise.race([waitForPendingWrites(getDb()), timeoutPromise]);
        } catch (error) {
            const failure = classifySyncFailure(error);
            pendingWriteStatus = failure.status;
            if (failure.status !== 'local-pending') {
                console.warn('Controllo scritture pendenti durante logout fallito:', error);
            }
        }

        if (!stillCurrent()) return null;

        const refreshedPending = await readDurablePending();
        if (refreshedPending === null || !stillCurrent()) {
            if (stillCurrent()) setSyncing(false);
            return null;
        }
        durablePending = refreshedPending;
        const finalState = useAppStore.getState();
        isSafe = finalState.syncHealth === 'synced' && !finalState.localWorkout && !finalState.userData?.pendingConflicts && !durablePending && pendingWriteStatus === null;
    }
    if (!stillCurrent()) return null;
    setSyncing(false);

    if (!isSafe) {
        const finalState = useAppStore.getState();
        let reason: 'conflict' | 'offline' | 'rejected' | 'failed' = 'offline';

        if (finalState.userData?.pendingConflicts) {
            reason = 'conflict';
        } else if (finalState.syncHealth === 'rejected' || pendingWriteStatus === 'rejected') {
            reason = 'rejected';
        } else if (finalState.syncHealth === 'failed' || pendingWriteStatus === 'failed') {
            reason = 'failed';
        }

        const action = await useDialogStore.getState().showUnsyncedDataLogout(reason);

        if (!stillCurrent()) return null;

        if (action === 'export') {
            try {
                const { Exporter } = await import('../../../src/lib/export');
                if (!stillCurrent()) return null;
                const currentState = useAppStore.getState().userData;
                if (!currentState) throw new Error('Nessuna copia corrente in memoria.');
                Exporter.exportEmergencyJSON(currentState);
            } catch {
                // Failed browser download must never escalate into logout or
                // leave the user without an actionable recovery message.
                if (stillCurrent()) {
                    await useDialogStore.getState().showAlert(
                        'Esportazione non riuscita. Il logout è stato annullato e i dati sono preservati. Riprova il backup.'
                    );
                }
            }
            return null;
        }

        if (action === 'cancel' || action === 'wait') {
            return null;
        } else if (action === 'safe-exit') {
            // A new edit can reach IndexedDB while the dialog is visible.
            const latestPending = await readDurablePending();
            if (latestPending !== false || pendingWriteStatus !== null || !stillCurrent()) return null;
            const finalCheck = useAppStore.getState();
            if (finalCheck.syncHealth !== 'synced' || finalCheck.localWorkout || finalCheck.userData?.pendingConflicts) {
                return null;
            }
        } else if (action === 'force-exit') {
            discardUnsynced = true;
        } else {
            return null;
        }
    }
    return stillCurrent() ? discardUnsynced : null;
}
