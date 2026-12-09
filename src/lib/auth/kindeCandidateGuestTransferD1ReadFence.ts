import { KindeCandidateBoundaryError } from './kindeCandidateClient';
import { isGuestKindeTransferHealthConsentClear } from '../sync/guestKindeSourceCiphertext';

/**
 * Fence every request, including pages started inside the transport.
 * Once this read has observed a loss of guest consent it cannot resume.
 */
export function createGuestKindeD1ReadFence(stillCurrent: () => boolean, send: typeof fetch) {
    let guestConsentLost = false;
    const current = () => {
        guestConsentLost ||= !isGuestKindeTransferHealthConsentClear();
        return stillCurrent() && !guestConsentLost;
    };
    const guardedSend: typeof fetch = async (input, init) => {
        if (!current()) throw new KindeCandidateBoundaryError();
        return send(input, init);
    };
    const guestConsentLostWhileCurrent = () => guestConsentLost && stillCurrent();
    const throwIfGuestConsentLost = () => {
        if (guestConsentLostWhileCurrent()) {
            throw new Error('Consenso salute ospite revocato o non leggibile: trasferimento bloccato.');
        }
    };
    return { current, send: guardedSend, guestConsentLostWhileCurrent, throwIfGuestConsentLost };
}
