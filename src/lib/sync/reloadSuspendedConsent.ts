import { safeHardReload } from './safeReload';
import { UnverifiedTabSnapshotError } from './reloadBarrier';
import { useDialogStore } from '../../store/useDialogStore';

export async function reloadSuspendedConsent(): Promise<void> {
    try {
        await safeHardReload();
    } catch (error) {
        if (!(error instanceof UnverifiedTabSnapshotError)) throw error;
        if (!(await useDialogStore.getState().showConfirm(
            'Alcuni dati presenti solo in memoria non corrispondono all’archivio salvato. Non possiamo verificare che tutte le modifiche siano state conservate.\n\nSe continui, questi dati in memoria potrebbero andare persi; l’archivio salvato sul dispositivo e le modifiche ancora pendenti non verranno cancellati.\n\nVuoi ricaricare comunque?'
        ))) return;
        await safeHardReload(undefined, { discardUnverifiedInMemoryData: true });
    }
}
