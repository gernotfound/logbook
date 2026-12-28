import { inspectAccountCopy } from '../../lib/auth/kindeSignOut';
import { useDialogStore } from '../../store/useDialogStore';

/** Asks only when leaving costs something. Null: the person stays signed in. */
export async function confirmKindeSignOut(uid: string, stillCurrent: () => boolean): Promise<'remove' | 'keep' | null> {
    const { transferring, workout, unsaved } = await inspectAccountCopy(uid, stillCurrent);
    if (!stillCurrent()) return null;
    const { showConfirm } = useDialogStore.getState();
    if (transferring) {
        return await showConfirm('Il trasferimento del diario nell’account non risulta finito. Se esci ora potresti non riuscire più a completarlo, e il diario di questo dispositivo si potrebbe solo rileggere. Uscendo non viene eliminato nulla.\n\nVuoi uscire?') ? 'keep' : null;
    }
    if (!workout && !unsaved) return 'remove';
    const lost = workout && unsaved ? 'un allenamento e altre modifiche non ancora salvati'
        : workout ? 'un allenamento non ancora salvato' : 'modifiche non ancora salvate';
    return await showConfirm(`Su questo dispositivo ci sono ${lost} online. Se esci vengono eliminati e non si possono recuperare.\n\nPer conservarli scegli Annulla, torna al diario e completa il salvataggio.\n\nVuoi uscire ed eliminarli?`) ? 'remove' : null;
}
