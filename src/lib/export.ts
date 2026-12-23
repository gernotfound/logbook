import { useDialogStore } from '../store/useDialogStore';
import { useAppStore } from '../store/useAppStore';
import { getLocalDateString } from './utils/date';
import { createBackup, createShareBackup, decodeShareImport, prepareShareImport, type BackupCoverage } from './backup';
import { captureSession, isCurrentSession } from './sync/session';
import { readLocal } from './sync/localRepository';
import equal from 'fast-deep-equal';
import type { Exercise, ExportShareOptions, NutritionDay, UserData, WorkoutSession, SyncResult } from '../types';
import { buildShareExportData, DEFAULT_SHARE_OPTIONS } from './shareExport';
export { buildShareExportData } from './shareExport';
import { buildCsvFiles } from './csvExport';

const MAX_SHARE_FILE_BYTES = 64 * 1024 * 1024;

// A browser can consume the blob URL after the click handler has returned.
// Both the regular and emergency download paths must share the same cleanup.
function triggerAnchorDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    try {
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.style.visibility = 'hidden';
        document.body.appendChild(link);
        try {
            link.click();
        } finally {
            link.remove();
        }
    } catch (error) {
        URL.revokeObjectURL(url);
        throw error;
    }
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const Exporter = {
    exportEmergencyJSON(userData: UserData): void {
        const session = captureSession();
        const state = useAppStore.getState();
        // An asynchronous dialog caller may hold an old owner's snapshot.
        // Never label those bytes with the newly active owner's identity.
        if (!isCurrentSession(session) || state.dataOwner !== session.owner || state.userData !== userData) {
            throw new Error('Proprietario o sessione cambiati: esportazione annullata.');
        }
        const payload = {
            ...createBackup(userData, session.owner, { scope: 'device', months: [] }),
            reason: 'logout-with-unsynced-data',
        };

        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        triggerAnchorDownload(blob, `logbook_emergency_backup_${getLocalDateString()}.json`);
    },

    async exportToCSV(
        history: WorkoutSession[],
        nutrition: Record<string, NutritionDay>,
        library: Array<Pick<Exercise, 'id' | 'name'>> = [],
    ) {
        const outputs = buildCsvFiles(history, nutrition, library);
        if (!history.length) {
            await useDialogStore.getState().showAlert('Nessun allenamento da esportare.');
        }
        for (const [filename, content] of outputs) {
            const saved = await this.downloadFile(filename, content, 'text/csv;charset=utf-8;');
            if (saved === false) return false;
        }
        return true;
    },

    async downloadFile(filename: string, content: string, type: string = "text/csv;charset=utf-8;") {
        const prefix = type.includes("csv") ? "\uFEFF" : "";
        const blob = new Blob([prefix + content], { type });

        if (typeof window !== 'undefined' && 'showSaveFilePicker' in window) {
            let pickerSucceeded = false;
            try {
                const handle = await (window as any).showSaveFilePicker({
                    suggestedName: filename,
                    types: [{
                        description: type.includes("json") ? 'JSON File' : 'CSV File',
                        accept: type.includes("json") ? { 'application/json': ['.json'] } : { 'text/csv': ['.csv'] },
                    }],
                });
                pickerSucceeded = true;
                const writable = await handle.createWritable();
                await writable.write(blob);
                await writable.close();
                return true;
            } catch (err: any) {
                if (err.name === 'AbortError') {
                    return false;
                }
                // A picker error may justify the anchor fallback. Once a file
                // handle was selected, write/close errors must not start a
                // second, potentially misleading download.
                if (!pickerSucceeded && (err.name === 'SecurityError' || err.name === 'TypeError')) {
                    console.warn("showSaveFilePicker bloccato, uso fallback nativo:", err);
                } else {
                    console.error("Esportazione fallita:", err);
                    void useDialogStore.getState().showAlert("Esportazione fallita, riprova.");
                    return false;
                }
            }
        }

        triggerAnchorDownload(blob, filename);
        return true;
    },

    async exportShareJson(
        userData: UserData,
        options: ExportShareOptions = DEFAULT_SHARE_OPTIONS
    ): Promise<{ libraryCount: number; routinesCount: number; cyclesCount: number } | undefined> {
        const shareData = buildShareExportData(userData, options);
        const payload = createShareBackup(shareData);

        const content = JSON.stringify(payload, null, 2);
        if (await this.downloadFile("logbook_condivisione.json", content, 'application/json') === false) return;

        return {
            libraryCount: shareData.library.length,
            routinesCount: shareData.routines.length,
            cyclesCount: shareData.trainingCycles.length
        };
    },

    prepareBackupJsonUrl(userData: UserData, currentUser: { uid: string } | null, coverage?: BackupCoverage, recovery?: unknown): string {
        const payload = createBackup(userData, currentUser ? 'user:' + currentUser.uid : 'guest', coverage, recovery);
        return URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    },

    async exportBackupJson(userData: UserData, currentUser: { uid: string } | null, coverage?: BackupCoverage, recovery?: unknown): Promise<boolean> {
        const payload = createBackup(userData, currentUser ? 'user:' + currentUser.uid : 'guest', coverage, recovery);
        return this.downloadFile("logbook_backup.json", JSON.stringify(payload, null, 2), 'application/json');
    },

    async importShareJson(
        file: File,
        saveUserData: (
            update: (previous: UserData | null) => UserData,
            options?: { expectedRevision?: number },
        ) => Promise<SyncResult>,
    ) {
        const session = captureSession();
        const assertCurrent = () => {
            if (!isCurrentSession(session)) throw new Error('Sessione cambiata: importazione annullata.');
        };
        try {
            if (file.size > MAX_SHARE_FILE_BYTES) throw new Error('File di condivisione troppo grande.');
            const parsed: unknown = JSON.parse(await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result));
                reader.onerror = () => reject(new Error('Impossibile leggere il file.'));
                reader.onabort = () => reject(new Error('Lettura del file annullata.'));
                reader.readAsText(file);
            }));
            assertCurrent();
            const shared = decodeShareImport(parsed);
            const durableEnvelope = await readLocal(session.owner);
            assertCurrent();
            if (!durableEnvelope) throw new Error('Dati locali non ancora disponibili.');
            const storeSnapshot = structuredClone(useAppStore.getState().userData);
            if (!storeSnapshot || !equal(storeSnapshot, durableEnvelope.data)) {
                throw new Error('I dati locali stanno ancora cambiando. Attendi il salvataggio e ripeti l’importazione.');
            }
            const snapshot = structuredClone(durableEnvelope.data);
            const expectedRevision = durableEnvelope.revision;
            const prepared = prepareShareImport(snapshot, shared);
            const summary = 'Dopo l’importazione avrai ' + (prepared.data.library?.length ?? 0) + ' esercizi, ' +
                (prepared.data.routines?.length ?? 0) + ' schede e ' + (prepared.data.trainingCycles?.length ?? 0) + ' pianificazioni.\n' +
                prepared.collisions + ' elementi già presenti con contenuto diverso: saranno conservati i tuoi.\nProcedere?';
            if (!(await useDialogStore.getState().showConfirm(summary, 'Anteprima importazione'))) return;
            assertCurrent();
            const latestEnvelope = await readLocal(session.owner);
            assertCurrent();
            if (!latestEnvelope || latestEnvelope.revision !== expectedRevision) {
                throw new Error('I dati sono cambiati durante l’anteprima. Ripeti l’importazione.');
            }
            const saveResult = await saveUserData(previous => {
                assertCurrent();
                if (!equal(previous, snapshot)) throw new Error('I dati sono cambiati durante l’anteprima. Ripeti l’importazione.');
                return prepared.data;
            }, { expectedRevision });
            assertCurrent();
            // A resolved Promise does not prove that a local commit succeeded:
            // update-required and other fail-closed boundaries return SyncResult
            // without throwing.
            if (!saveResult.ok && saveResult.status !== 'local-pending') {
                throw new Error('Importazione non confermata: il salvataggio è stato bloccato. Riprova dopo aver risolto il problema.', { cause: saveResult.error });
            }
            void useDialogStore.getState().showAlert(saveResult.status === 'local-pending'
                ? 'Importazione salvata sul dispositivo. Sincronizzazione cloud in attesa.'
                : 'Importazione completata.');
        } catch (error) {
            if (isCurrentSession(session)) void useDialogStore.getState().showAlert(error instanceof Error ? error.message : "Errore durante l'importazione.");
            throw error;
        }
    }
};
