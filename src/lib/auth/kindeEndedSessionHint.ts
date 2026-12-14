import { readBrowserValueStrict, writeBrowserValue } from '../sync/browserStorage';

// This device-only hint carries no owner or credential and is never an
// account authorization. It is scoped to the exact ended browser witness.
export const KINDE_ENDED_SESSION_HINT = 'logbook:kinde:ended-session:v1';

async function endedDigest(csrf: string): Promise<string> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(csrf)) throw new Error('invalid-ended-session-witness');
    const bytes = new TextEncoder().encode('thelogbook:ended-session:v1:' + csrf);
    try {
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
    } finally { bytes.fill(0); }
}

// Call only after conditional server logout and fresh identity denial.
export async function rememberKindeEndedSession(csrf: string, stillCurrent: () => boolean): Promise<void> {
    try {
        if (!stillCurrent()) return;
        const digest = await endedDigest(csrf);
        if (stillCurrent()) writeBrowserValue(KINDE_ENDED_SESSION_HINT, digest);
    } catch {
        // The server revocation remains authoritative. If local storage is
        // unavailable, no hint can permit offline guest entry for this cookie.
    }
}

export async function matchesKindeEndedSession(csrf: string, stillCurrent: () => boolean): Promise<boolean> {
    try {
        if (!stillCurrent()) return false;
        const stored = readBrowserValueStrict(KINDE_ENDED_SESSION_HINT);
        if (stored === null || !/^[a-f0-9]{64}$/.test(stored)) return false;
        const digest = await endedDigest(csrf);
        return stillCurrent() && stored === digest
            && readBrowserValueStrict(KINDE_ENDED_SESSION_HINT) === stored;
    } catch { return false; }
}
