import { useDialogStore } from '../../store/useDialogStore';
import { INPUT_NOT_CANCELLED } from '../../lib/userMessage';

/**
 * «Annulla» drops what was typed. With `keep`, or once the session has changed,
 * the device copy stays. The editor always closes: a refused removal must not
 * trap the person in a form that can neither be saved nor left.
 */
export function leaveAccountEditor({ draft, isCurrent }: {
    draft: { discard: () => void; close: () => void };
    isCurrent: () => boolean;
}, keep = false) {
    if (keep || !isCurrent()) { draft.close(); return; }
    try { draft.discard(); }
    catch {
        draft.close();
        void useDialogStore.getState().showAlert(INPUT_NOT_CANCELLED);
    }
}
