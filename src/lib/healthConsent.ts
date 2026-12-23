import {
    isGuestHealthConsentWritable, markGuestHealthConsentWithdrawn,
} from './guestHealthConsent';

export { getGuestHealthConsentStatus } from './guestHealthConsent';
export type { GuestHealthConsentStatus } from './guestHealthConsent';

const listeners = new Set<() => void>();
function notify() { for (const listener of listeners) listener(); }

export function subscribeHealthConsent(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function withdrawGuestHealthConsent(): void {
    markGuestHealthConsentWithdrawn();
    notify();
}

/** The device store belongs to the guest only: any other owner is never
 * granted a write, whatever its namespace looks like. */
export function isHealthConsentWritable(owner: string): boolean {
    return owner === 'guest' && isGuestHealthConsentWritable();
}

export function requireHealthConsentWritable(owner: string): void {
    if (!isHealthConsentWritable(owner)) throw new Error('Accesso fitness sospeso per revoca del consenso o stato non verificato.');
}

export function refreshHealthConsentFromStorage(): void {
    notify();
}
