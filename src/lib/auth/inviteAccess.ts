import { readBrowserValueStrict, removeBrowserValue, writeBrowserValue } from '../sync/browserStorage';

// Presentation hint only: it skips the code request on a device that already
// passed it. The server checks its own HttpOnly cookie before a registration
// and creates no account without a free code. A login never asks for one.
const INVITE_ENTERED_KEY = 'logbook_invite_entered';
const REFUSAL_PARAM = 'invito';

export type InviteRefusal = 'richiesto' | 'non-associato';
export type InviteResult = 'accepted' | 'rejected' | 'rate-limited' | 'unavailable';

/** Reason of a server refusal carried by its fixed redirect to the app. */
export function readInviteRefusal(): InviteRefusal | null {
    const value = new URLSearchParams(window.location.search).get(REFUSAL_PARAM);
    return value === 'richiesto' || value === 'non-associato' ? value : null;
}

export function hasEnteredInvite(): boolean {
    try { return readBrowserValueStrict(INVITE_ENTERED_KEY) === 'true'; }
    catch { return false; }
}

/** The refused device must ask again; a reload must not repeat the message. */
export function consumeInviteRefusal(): void {
    try { removeBrowserValue(INVITE_ENTERED_KEY); }
    catch { /* The server still refuses the sign-in. */ }
    const url = new URL(window.location.href);
    url.searchParams.delete(REFUSAL_PARAM);
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}

export async function submitInviteCode(code: string, send: typeof fetch = fetch): Promise<InviteResult> {
    // Header values must be ASCII; anything else cannot be a code.
    if (!/^[\x20-\x7E]{1,40}$/.test(code)) return 'rejected';
    try {
        const response = await send('/api/auth/invite', {
            method: 'POST', credentials: 'same-origin', mode: 'same-origin',
            redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
            headers: { 'X-Logbook-Invite-Code': code },
        });
        if (response.status === 403) return 'rejected';
        if (response.status === 429) return 'rate-limited';
        if (response.status !== 204) return 'unavailable';
    } catch { return 'unavailable'; }
    try { writeBrowserValue(INVITE_ENTERED_KEY, 'true'); }
    catch { /* The page asks again after a reload. */ }
    return 'accepted';
}
