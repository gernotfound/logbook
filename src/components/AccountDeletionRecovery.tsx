import { useEffect } from 'react';
import { DB } from '../lib/db';
import { resumeAccountDeletion, type AccountDeletionCompletionContext } from '../lib/db/db_account';
import { listPendingAccountDeletions } from '../lib/sync/accountGate';
import { useDialogStore } from '../store/useDialogStore';
import { useAppStore } from '../store/useAppStore';
import { RecoveryDiagnosticTracker } from '../lib/deletionRecoveryDiagnostics';

const UNKNOWN_RECOVERY_MESSAGE =
    'Impossibile verificare ora la cancellazione account. La copia locale resta conservata; il controllo verrà ripetuto automaticamente.';

/** Only durable local receipts can authorize a Firebase deletion readback.
 * The retired device registry must never be treated as an alternate purge proof.
 */
export function AccountDeletionRecovery() {
    useEffect(() => {
        let disposed = false;
        const reconciliation = { active: false };
        const diagnostics = new RecoveryDiagnosticTracker();
        const lastAlertAt = new Map<string, number>();

        const completionContext: AccountDeletionCompletionContext = {
            purgeAllLocalUserData: owner => DB.purgeCompletedAccountLocalData(owner),
            resetStore: () => useAppStore.getState().resetStore(),
        };
        const showPending = (message: string, category: string) => {
            const now = Date.now();
            if (now - (lastAlertAt.get(category) ?? -Infinity) < 60_000) return;
            lastAlertAt.set(category, now);
            if (!disposed) void useDialogStore.getState().showAlert(message).catch(() => undefined);
        };

        const reconcile = async () => {
            if (disposed || reconciliation.active) return;
            if (typeof navigator !== 'undefined' && !navigator.onLine) return;

            reconciliation.active = true;
            let pendingDeletion = false;
            try {
                const snapshot = listPendingAccountDeletions();
                pendingDeletion = snapshot.markers.length > 0 || snapshot.corrupt.length > 0;
                if (!pendingDeletion) {
                    diagnostics.recordSuccess('pending-deletion');
                    return;
                }
                // The domain reader advances all owners independently and never
                // converts a missing/expired receipt into authorization to purge.
                const outcome = await resumeAccountDeletion(completionContext);
                diagnostics.recordSuccess('pending-deletion');
                if (outcome?.status === 'complete') diagnostics.recordSuccess('local-finalization');
                if (outcome?.status === 'pending') showPending(outcome.message, 'pending-deletion');
            } catch (error) {
                const failure = diagnostics.recordFailure('pending-deletion', error, summary => {
                    console.warn('Diagnostica tecnica recupero account:', summary);
                });
                const message = error instanceof Error && pendingDeletion
                    ? error.message : UNKNOWN_RECOVERY_MESSAGE;
                showPending(message, failure.operation === 'local-finalization' ? 'local-finalization-error' : 'pending-deletion-error');
            } finally {
                reconciliation.active = false;
            }
        };

        void reconcile();
        const handleOnline = () => { void reconcile(); };
        const handleFocus = () => { void reconcile(); };
        const handleVisibility = () => {
            if (document.visibilityState === 'visible') void reconcile();
        };
        window.addEventListener('online', handleOnline);
        window.addEventListener('focus', handleFocus);
        document.addEventListener('visibilitychange', handleVisibility);
        return () => {
            disposed = true;
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('focus', handleFocus);
            document.removeEventListener('visibilitychange', handleVisibility);
        };
    }, []);

    return null;
}
