import { readBrowserValueStrict } from '../sync/browserStorage';
import { GUEST_REVOCATION_KEY } from '../sync/session';

/**
 * Never erase an owner archive while an active guest generation may own shared
 * device state. This guard is repeated under the storage lock and after
 * asynchronous purge operations. Unreadable storage must fail closed.
 */
export function assertPurgeIdentitySafe(owner: string, resuming: boolean): void {
    const guestActive = readBrowserValueStrict('logbook_is_guest') === 'true';
    const competingIdentity = owner === 'guest'
        ? resuming && guestActive && readBrowserValueStrict(GUEST_REVOCATION_KEY) === null
        : guestActive;
    if (competingIdentity) {
        throw new Error('Un altro account o una sessione ospite è diventata attiva. La pulizia locale resta sospesa.');
    }
}
