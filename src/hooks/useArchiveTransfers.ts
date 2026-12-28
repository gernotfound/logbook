import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { UserData } from '../types';
import { useAppStore } from '../store/useAppStore';
import { useDialogStore } from '../store/useDialogStore';
import { captureSession, isCurrentSession } from '../lib/sync/session';
import type { BackupCoverage } from '../lib/backup';

type ArchiveSnapshot = {
    data: UserData;
    coverage: BackupCoverage;
    recovery: { device: Record<string, string> };
};

export function useArchiveTransfers({ collectSnapshot, enabled }: {
    enabled: boolean;
    collectSnapshot: (fallback: UserData) => Promise<ArchiveSnapshot>;
}) {
    // Bulk import is the sole snapshot-save boundary in the settings UI.
    const saveUserData = useAppStore(state => state.saveUserData);
    const showAlert = useDialogStore(state => state.showAlert);

    const [importingData, setImportingData] = useState(false);
    const importBusy = useRef(false);
    const exportBusy = useRef(false);
    const [exportingData, setExportingData] = useState(false);
    const [preparedBackupUrl, setPreparedBackupUrl] = useState<string | null>(null);
    const preparedUrlRef = useRef<string | null>(null);
    useEffect(() => () => {
        if (preparedUrlRef.current) URL.revokeObjectURL(preparedUrlRef.current);
    }, []);
    const releasePreparedBackup = () => {
        if (preparedUrlRef.current) URL.revokeObjectURL(preparedUrlRef.current);
        preparedUrlRef.current = null;
        setPreparedBackupUrl(null);
    };
    const handleExportCSV = async () => {
        if (!enabled) return;
        const session = captureSession();
        if (!isCurrentSession(session)) return;
        const state = useAppStore.getState();
        const userData = state.userData;
        if (!userData || state.dataOwner !== session.owner) return;
        try {
            const { Exporter } = await import('../lib/export');
            if (!isCurrentSession(session)) return;
            await Exporter.exportToCSV(userData.history || [], userData.nutrition || {}, userData.library || []);
        } catch (error) {
            console.error('Errore esportazione CSV:', error);
            if (isCurrentSession(session)) await showAlert('I file non sono stati creati. I tuoi dati non sono cambiati. Riprova.');
        }
    };

    const handleExportShare = async (options?: { exportLibrary?: boolean | string[], exportRoutines?: boolean | string[], exportTrainingCycles?: boolean | string[] }) => {
        if (!enabled) return;
        const session = captureSession();
        if (!isCurrentSession(session)) return;
        const state = useAppStore.getState();
        const userData = state.userData;
        if (!userData || state.dataOwner !== session.owner) return;
        try {
            const { Exporter } = await import('../lib/export');
            if (!isCurrentSession(session)) return;
            const result = await Exporter.exportShareJson(userData, options);
            if (result && isCurrentSession(session)) {
                await showAlert(`Esportati con successo: ${result.cyclesCount} cicli, ${result.routinesCount} schede, ${result.libraryCount} esercizi.`);
            }
        } catch (error) {
            console.error('Errore esportazione condivisione:', error);
            if (isCurrentSession(session)) await showAlert('Il file non è stato creato. I tuoi dati non sono cambiati. Riprova.');
        }
    };

    const performBackupExport = async (prepareDownload: boolean) => {
        if (exportBusy.current) return;
        if (!enabled) return;
        const session = captureSession();
        if (!isCurrentSession(session)) return;
        const state = useAppStore.getState();
        if (state.userData !== null && state.dataOwner !== session.owner) {
            await showAlert('Il file non è stato creato. Riapri TheLogBook e riprova.');
            return;
        }
        const stateData = state.userData;
        if (!stateData) {
            await showAlert('I dati si stanno ancora caricando. Attendi qualche secondo e riprova.');
            return;
        }
        releasePreparedBackup();
        exportBusy.current = true;
        setExportingData(true);
        try {
            try { await useAppStore.getState().flushPendingSyncs(); }
            catch { /* A failed save must not prevent exporting the readable copy. */ }
            if (!isCurrentSession(session)) throw new Error('Sessione cambiata.');
            const snapshot = await collectSnapshot(stateData);
            if (!isCurrentSession(session)) throw new Error('Sessione cambiata.');
            const { Exporter } = await import('../lib/export');
            // Module loading is asynchronous: recheck ownership before constructing any download.
            if (!isCurrentSession(session)) throw new Error('Sessione cambiata durante la preparazione del backup.');
            if (prepareDownload) {
                const url = Exporter.prepareBackupJsonUrl(snapshot.data, snapshot.coverage, snapshot.recovery);
                // The blob URL stays available until the user clicks the real
                // download link or leaves the page. No picker is invoked after await.
                if (!isCurrentSession(session)) {
                    URL.revokeObjectURL(url);
                    throw new Error('Sessione cambiata durante la preparazione del backup.');
                }
                preparedUrlRef.current = url;
                setPreparedBackupUrl(url);
            } else {
                const saved = await Exporter.exportBackupJson(snapshot.data, snapshot.coverage, snapshot.recovery);
                if (!saved && isCurrentSession(session)) await showAlert('Il file non è stato scaricato. Se non hai annullato tu, riprova.');
            }
        } catch (error) {
            console.error('Backup non riuscito:', error);
            if (isCurrentSession(session)) void showAlert('Il backup non è stato creato. I tuoi dati non sono cambiati. Riapri TheLogBook e riprova.');
        } finally {
            exportBusy.current = false;
            setExportingData(false);
        }
    };

    const handleExportBackup = () => performBackupExport(false);
    const handlePrepareBackup = () => performBackupExport(true);

    const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file || importBusy.current) return;
        if (!enabled) return;
        const session = captureSession();
        if (!isCurrentSession(session)) return;
        importBusy.current = true;
        setImportingData(true);
        try {
            const { Exporter } = await import('../lib/export');
            if (!isCurrentSession(session)) return;
            await Exporter.importShareJson(file, saveUserData);
        } catch (error) {
            console.error("Import error:", error);
        } finally {
            importBusy.current = false;
            setImportingData(false);
            if (e.target) {
                e.target.value = '';
            }
        }
    };


    return {
        importingData, exportingData, preparedBackupUrl, releasePreparedBackup,
        handleExportCSV, handleExportShare, handleExportBackup, handlePrepareBackup,
        handleImportFile,
    };
}
