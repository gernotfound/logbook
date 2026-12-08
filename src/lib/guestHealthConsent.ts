import { readBrowserValueStrict, writeBrowserValue } from './sync/browserStorage';
import { isActiveGuestSession } from './sync/session';

const guestMarker = 'logbook:v2:guest:health-consent-withdrawal';

export type GuestHealthConsentStatus = 'active' | 'withdrawn' | 'error';

export function getGuestHealthConsentStatus(): GuestHealthConsentStatus {
    try {
        const value = readBrowserValueStrict(guestMarker);
        if (value === null) return 'active';
        if (value === 'withdrawn') return 'withdrawn';
        return 'error';
    } catch {
        return 'error';
    }
}

export function markGuestHealthConsentWithdrawn(): void {
    writeBrowserValue(guestMarker, 'withdrawn');
}

/**
 * A consent marker is not a session credential. All local guest write
 * boundaries must check the same live, realm-bound generation before editing.
 * No account identity reader or remote consent transport participates here.
 */
export function isGuestHealthConsentWritable(): boolean {
    return isActiveGuestSession() && getGuestHealthConsentStatus() === 'active';
}
