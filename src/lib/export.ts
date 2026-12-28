import { useDialogStore } from '../store/useDialogStore';
import { useAppStore } from '../store/useAppStore';
import { createBackup, createShareBackup, decodeShareImport, prepareShareImport, type BackupCoverage } from './backup';
import { captureSession, isCurrentSession } from './sync/session';
import { readLocal } from './sync/localRepository';
import equal from 'fast-deep-equal';
import type { Exercise, ExportShareOptions, NutritionDay, UserData, WorkoutSession, SyncResult } from '../types';
import { buildShareExportData, DEFAULT_SHARE_OPTIONS } from './shareExport';
export { buildShareExportData } from './shareExport';
import { buildCsvFiles } from './csvExport';
import {
    IMPORT_CHANGED_MEANWHILE, IMPORT_UNCERTAIN, readingShareFile, SHARE_FILE_TOO_LARGE, UserMessageError, userMessage,
} from './userMessage';

const MAX_SHARE_FILE_BYTES = 64 * 1024 * 1024;

const STILL_SAVING = 'Il diario sta ancora salvando: nessun dato è stato importato. Attendi qualche secondo e riprova.';

// A browser can consume the blob URL after the click handler has returned.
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
                    void useDialogStore.getState().showAlert('Il file non è stato creato. I tuoi dati non sono cambiati. Riprova.');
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

    prepareBackupJsonUrl(userData: UserData, coverage?: BackupCoverage, recovery?: unknown): string {
        const payload = createBackup(userData, 'guest', coverage, recovery);
        return URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    },

    async exportBackupJson(userData: UserData, coverage?: BackupCoverage, recovery?: unknown): Promise<boolean> {
        const payload = createBackup(userData, 'guest', coverage, recovery);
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
            if (file.size > MAX_SHARE_FILE_BYTES) throw new UserMessageError(SHARE_FILE_TOO_LARGE);
            const text = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result));
                reader.onerror = () => reject(new UserMessageError('Non è stato possibile leggere il file. I tuoi dati non sono cambiati. Sceglilo di nuovo.'));
                reader.onabort = () => reject(new UserMessageError('La lettura del file è stata interrotta. I tuoi dati non sono cambiati. Sceglilo di nuovo.'));
                reader.readAsText(file);
            });
            assertCurrent();
            const shared = readingShareFile(() => decodeShareImport(JSON.parse(text)));
            const durableEnvelope = await readLocal(session.owner);
            assertCurrent();
            if (!durableEnvelope) throw new UserMessageError(STILL_SAVING);
            const storeSnapshot = structuredClone(useAppStore.getState().userData);
            if (!storeSnapshot || !equal(storeSnapshot, durableEnvelope.data)) {
                throw new UserMessageError(STILL_SAVING);
            }
            const snapshot = structuredClone(durableEnvelope.data);
            const expectedRevision = durableEnvelope.revision;
            const prepared = readingShareFile(() => prepareShareImport(snapshot, shared));
            const summary = 'Dopo l’importazione avrai ' + (prepared.data.library?.length ?? 0) + ' esercizi, ' +
                (prepared.data.routines?.length ?? 0) + ' schede e ' + (prepared.data.trainingCycles?.length ?? 0) + ' pianificazioni.\n' +
                prepared.collisions + ' elementi già presenti con contenuto diverso: saranno conservati i tuoi.\nProcedere?';
            if (!(await useDialogStore.getState().showConfirm(summary, 'Anteprima importazione'))) return;
            assertCurrent();
            const latestEnvelope = await readLocal(session.owner);
            assertCurrent();
            if (!latestEnvelope || latestEnvelope.revision !== expectedRevision) {
                throw new UserMessageError(IMPORT_CHANGED_MEANWHILE);
            }
            const saveResult = await saveUserData(previous => {
                assertCurrent();
                if (!equal(previous, snapshot)) throw new UserMessageError(IMPORT_CHANGED_MEANWHILE);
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
                ? 'L’importazione non è ancora confermata, perché non è stato possibile verificare il consenso ai dati sulla salute. Riapri TheLogBook e controlla le schede prima di ripeterla.'
                : 'Importazione completata.');
        } catch (error) {
            if (isCurrentSession(session)) void useDialogStore.getState().showAlert(userMessage(error, IMPORT_UNCERTAIN));
            throw error;
        }
    }
};
