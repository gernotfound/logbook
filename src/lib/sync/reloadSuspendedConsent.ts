import { safeHardReload } from './safeReload';
import { UnverifiedTabSnapshotError } from './reloadBarrier';
import { useDialogStore } from '../../store/useDialogStore';

export async function reloadSuspendedConsent(): Promise<void> {
    try {
        await safeHardReload();
    } catch (error) {
        if (!(error instanceof UnverifiedTabSnapshotError)) throw error;
        if (!(await useDialogStore.getState().showConfirm(
            'Alcune modifiche recenti potrebbero non essere salvate su questo dispositivo.\n\nSe ricarichi, potrebbero andare perse. I dati già salvati non vengono cancellati.\n\nVuoi ricaricare comunque?'
        ))) return;
        await safeHardReload(undefined, { discardUnverifiedInMemoryData: true });
    }
}
