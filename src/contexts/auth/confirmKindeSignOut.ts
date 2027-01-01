import { accountCopyProof, inspectAccountCopy } from '../../lib/auth/kindeSignOut';
import { useDialogStore } from '../../store/useDialogStore';

export type KindeSignOutChoice = { copyProof: string } | 'keep' | null;

/** Asks only when leaving costs something. Null: the person stays signed in. */
export async function confirmKindeSignOut(uid: string, stillCurrent: () => boolean): Promise<KindeSignOutChoice> {
    const copyProof = await accountCopyProof(uid, stillCurrent);
    const { transferring, workout, unsaved } = await inspectAccountCopy(uid, stillCurrent);
    if (!stillCurrent() || copyProof !== await accountCopyProof(uid, stillCurrent)) return null;
    const { showConfirm } = useDialogStore.getState();
    if (transferring) {
        return await showConfirm('Il trasferimento del diario nell’account non risulta finito. Uscendo non viene eliminato nulla: per completarlo dovrai accedere di nuovo da questo dispositivo, con l’account creato per questo diario. Fino ad allora il diario si può solo rileggere. Non usare l’account su altri dispositivi prima di averlo completato, o il trasferimento potrebbe non riuscire più.\n\nVuoi uscire?') ? 'keep' : null;
    }
    if (!workout && !unsaved) return { copyProof };
    const lost = workout && unsaved ? 'un allenamento e altre modifiche non ancora salvati'
        : workout ? 'un allenamento non ancora salvato' : 'modifiche non ancora salvate';
    return await showConfirm(`Su questo dispositivo ci sono ${lost} online. Se esci vengono eliminati e non si possono recuperare.\n\nPer conservarli scegli Annulla, torna al diario e completa il salvataggio.\n\nVuoi uscire ed eliminarli?`) ? { copyProof } : null;
}
