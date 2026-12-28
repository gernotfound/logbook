import { UnreadableDeviceRecordError, type UnreadableDeviceCopy } from '../lib/sync/scopedDeviceRecord';
import { useDialogStore } from '../store/useDialogStore';

/**
 * An editor refused to open. When its copy can never be read again, says so and
 * lets the person drop it; `false` means another reason, still to be explained.
 */
export async function removeUnreadableInput(
    realm: { discardUnreadableDraft: (copy: UnreadableDeviceCopy) => Promise<void> },
    reason: unknown, isCurrent: () => boolean,
): Promise<boolean> {
    if (!(reason instanceof UnreadableDeviceRecordError)) return false;
    if (!isCurrent()) return true;
    const { showConfirm, showAlert } = useDialogStore.getState();
    const confirmed = await showConfirm(
        'Quello che avevi lasciato a metà non si può più leggere, quindi non si può riprendere. I dati già salvati nel diario non cambiano. Vuoi eliminare la copia rovinata?',
        'Copia non leggibile', { confirm: 'Elimina la copia', cancel: 'Non ora' });
    if (!confirmed || !isCurrent()) return true;
    try { await realm.discardUnreadableDraft(reason.copy); }
    catch { if (isCurrent()) await showAlert('La copia non è stata eliminata. Riprova.'); }
    return true;
}
