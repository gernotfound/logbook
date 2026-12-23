import { GUEST_SESSION_KEY } from './sessionKeys';
import { readBrowserValueStrict, writeBrowserValue } from './browserStorage';

export { userOwner } from './owner';

export { GUEST_SESSION_KEY } from './sessionKeys';
export const GUEST_REVOCATION_KEY = 'logbook_guest_revoked_v1';

let epoch = 0;
// Realm-bound: a suspended old tab cannot adopt a newer guest login merely by
// reading its shared localStorage. Explicit login is the only reactivation path.
let realmGuestSessionId: string | null | undefined;
function currentRealmGuestId(): string | null {
    if (realmGuestSessionId === undefined) realmGuestSessionId = readBrowserValueStrict(GUEST_SESSION_KEY);
    return realmGuestSessionId;
}

export function activateGuestSession(id: string): void {
    realmGuestSessionId = id;
    invalidateSession();
}

export function revokeGuestSession(): void {
    // Durable revocation must precede purge and reach every same-origin tab.
    const random = crypto.getRandomValues(new Uint8Array(16));
    writeBrowserValue(GUEST_REVOCATION_KEY, Array.from(random, byte => byte.toString(16).padStart(2, '0')).join(''));
    invalidateSession();
}

export function isActiveGuestSession(): boolean {
    try {
        if (readBrowserValueStrict('logbook_is_guest') !== 'true'
            || readBrowserValueStrict(GUEST_REVOCATION_KEY) !== null) return false;
        // Neither an absent nor an empty generation proves guest ownership.
        const realmId = currentRealmGuestId();
        return Boolean(realmId) && realmId === readBrowserValueStrict(GUEST_SESSION_KEY);
    } catch {
        // A security boundary never interprets unreadable storage as permission.
        return false;
    }
}
/** This store holds the device-local guest only; accounts live in their own realm. */
export const storageOwner = (): string => 'guest';
const consentMarkerKey = (owner: string) => `logbook:v2:${owner}:health-consent-withdrawal`;
export type SessionSnapshot = {
    owner: string; epoch: number; guestSessionId?: string | null;
    consentMarker?: string | null;
};

export const captureSessionForOwner = (owner: string): SessionSnapshot => ({
    owner, epoch, guestSessionId: currentRealmGuestId(),
    consentMarker: readBrowserValueStrict(consentMarkerKey(owner)),
});
export const captureSession = (): SessionSnapshot => captureSessionForOwner(storageOwner());
export const isCurrentSession = (session: SessionSnapshot): boolean => {
    try {
        return session.epoch === epoch
            && session.owner === storageOwner()
            && session.guestSessionId === currentRealmGuestId() && isActiveGuestSession()
            && session.consentMarker === readBrowserValueStrict(consentMarkerKey(session.owner));
    } catch {
        return false;
    }
};
export function captureCurrentSessionCheck(): () => boolean {
    const session = captureSession();
    return () => isCurrentSession(session);
}

export const invalidateSession = () => { epoch += 1; };
