import equal from 'fast-deep-equal';
import {
    inspectKindeGuestTransferReservation, cancelKindeGuestTransferIntent,
    abandonKindeGuestTransferIntentExplicitly,
} from './kindeCandidateGuestTransferIntent';
import {
    inspectStagedKindeGuestHandoff, retireStagedKindeGuestHandoffExplicitly,
} from './kindeCandidateGuestTransferHandoff';
import { retireKindeGuestAccountEscrowExplicitly } from './kindeCandidateGuestTransferAccountEscrow';

/**
 * Explicit recoverable rollback: account escrow first, guest IDB marker
 * second, non-secret reservation last. Each phase can be retried after a
 * crash. An already imported account rejects rollback; neither D1 nor guest
 * business data are removed by this action.
 */
export async function cancelKindeGuestTransferSafely({
    intentId, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    intentId: string;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<void> {
    const reservation = inspectKindeGuestTransferReservation();
    if (reservation.kind === 'absent' || reservation.intent.id !== intentId
        || !stillCurrent()) {
        throw new Error('Prenotazione ospite non verificabile: dati conservati.');
    }
    const original = reservation.intent;
    const staged = await inspectStagedKindeGuestHandoff(stillCurrent);
    if (!stillCurrent()) throw new Error('Operazione interrotta: dati conservati.');
    if (staged.kind === 'staged') {
        if (original.mode !== 'register' || staged.record.intentId !== intentId
            || !equal(original.source, {
                guestGeneration: staged.record.guestGeneration,
                sourceRevision: staged.record.sourceRevision,
                vaultEpoch: staged.record.vaultEpoch,
                guestConsentMarker: staged.record.guestConsentMarker,
            })) {
            throw new Error('Testimone ospite non corrispondente: nessun annullamento.');
        }
        await retireKindeGuestAccountEscrowExplicitly({
            intentId, stillCurrent, send, browserCookies,
        });
        if (!stillCurrent()) throw new Error('Recupero interrotto: dati conservati.');
        await retireStagedKindeGuestHandoffExplicitly(intentId, stillCurrent);
    }
    const after = await inspectStagedKindeGuestHandoff(stillCurrent);
    const latest = inspectKindeGuestTransferReservation();
    if (!stillCurrent() || after.kind !== 'absent' || latest.kind === 'absent'
        || !equal(latest.intent, original)) {
        throw new Error('Stato del trasferimento cambiato: prenotazione preservata.');
    }
    if (latest.kind === 'own-tab') await cancelKindeGuestTransferIntent(intentId);
    else await abandonKindeGuestTransferIntentExplicitly(intentId, stillCurrent);
}
