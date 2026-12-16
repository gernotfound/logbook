import equal from 'fast-deep-equal';
import { get } from 'idb-keyval';
import { guestKindeAccountEscrowStorageKey } from '../sync/guestKindeAccountEscrowRecord';
import { userOwner } from '../sync/owner';
import { accountFitnessProtocol } from './accountFitnessProtocol';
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
        if (accountFitnessProtocol() === 4 && staged.source !== 'intact') {
            throw new Error('Copia ospite cambiata: il tentativo e le copie cifrate restano conservati.');
        }
        if (original.mode !== 'register' || staged.record.intentId !== intentId
            || !equal(original.source, {
                guestGeneration: staged.record.guestGeneration,
                sourceRevision: staged.record.sourceRevision,
                vaultEpoch: staged.record.vaultEpoch,
                guestConsentMarker: staged.record.guestConsentMarker,
            })) {
            throw new Error('Testimone ospite non corrispondente: nessun annullamento.');
        }
        // Before trusted account consent there may be a guest marker but no
        // destination escrow. A read-only ciphertext presence check allows
        // cancelling that incomplete phase without inventing account consent.
        // If another tab stages an escrow after this read, the guest marker
        // retirement below rechecks its absence under the shared Web Lock.
        // Existing ciphertext still requires authenticated account retirement.
        const escrowKey = guestKindeAccountEscrowStorageKey(userOwner(staged.record.targetUid));
        if (await get<unknown>(escrowKey) !== undefined) {
            if (!stillCurrent()) throw new Error('Recupero interrotto: dati conservati.');
            await retireKindeGuestAccountEscrowExplicitly({
                intentId, stillCurrent, send, browserCookies,
            });
        }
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
