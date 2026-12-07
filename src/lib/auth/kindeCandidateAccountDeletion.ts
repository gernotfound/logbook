import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError, readKindeCandidateJson,
} from './kindeCandidateClient';

const KINDE_ISSUER = 'https://thelogbook.kinde.com';
const RECEIPT_REFERENCE = /^[a-f0-9]{16}$/;
const OAUTH_PROOF = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const DELETION_OAUTH_FIELDS = [
    'response_type', 'client_id', 'redirect_uri', 'scope', 'audience',
    'state', 'nonce', 'code_challenge', 'code_challenge_method', 'prompt', 'max_age',
] as const;

export type KindeDeletionReceipt =
    | { state: 'not-found' }
    | { state: 'recorded' | 'processing'; receipt: string }
    | { state: 'complete'; receipt: string; completedAtMs: number };

function objectFields(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new KindeCandidateBoundaryError();
    return value as Record<string, unknown>;
}

export async function requestKindeCandidateAccountDeletion({
    stillCurrent, expectedCsrfToken, send = fetch, browserCookies = () => document.cookie,
}: {
    stillCurrent: () => boolean; expectedCsrfToken: string; send?: typeof fetch; browserCookies?: () => string;
}): Promise<string> {
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    if (fence.csrfToken !== expectedCsrfToken) throw new KindeCandidateBoundaryError();
    const signal = AbortSignal.timeout(5000);
    const response = await send('/api/auth/kinde/deletion/start', {
        method: 'POST', credentials: 'same-origin', mode: 'same-origin',
        cache: 'no-store', redirect: 'error', signal,
        headers: { Accept: 'application/json', 'X-CSRF-Token': fence.csrfToken },
    });
    if (response.status !== 200 || response.redirected) throw new KindeCandidateBoundaryError(response.status);
    const fields = objectFields(await readKindeCandidateJson(response, signal));
    if (!fence.stillCurrent() || signal.aborted || Object.keys(fields).length !== 1
        || typeof fields.authorizationUrl !== 'string' || fields.authorizationUrl.length > 4096) {
        throw new KindeCandidateBoundaryError();
    }

    let url: URL;
    try { url = new URL(fields.authorizationUrl); }
    catch { throw new KindeCandidateBoundaryError(); }
    const query = url.searchParams;
    // The trusted Worker issues exactly these fields after saving a one-use
    // deletion attempt. A link lacking state, nonce or PKCE is not that proof.
    if (url.origin !== KINDE_ISSUER || url.pathname !== '/oauth2/auth' || url.port
        || url.username || url.password || url.hash
        || [...query.keys()].length !== DELETION_OAUTH_FIELDS.length
        || DELETION_OAUTH_FIELDS.some(field => query.getAll(field).length !== 1)
        || query.get('response_type') !== 'code' || query.get('prompt') !== 'login'
        || query.get('max_age') !== '0' || query.get('code_challenge_method') !== 'S256'
        || query.get('redirect_uri') !== new URL('/api/auth/kinde/deletion/callback', window.location.origin).href
        || query.get('scope') !== 'openid email profile'
        || !OAUTH_PROOF.test(query.get('state') ?? '')
        || !OAUTH_PROOF.test(query.get('nonce') ?? '')
        || !OAUTH_PROOF.test(query.get('code_challenge') ?? '')
        || !query.get('client_id') || query.get('client_id')!.length < 8
        || query.get('client_id')!.length > 256 || /\s/.test(query.get('client_id')!)
        || !query.get('audience') || query.get('audience')!.length > 512
        || /\s/.test(query.get('audience')!)) {
        throw new KindeCandidateBoundaryError();
    }
    return url.href;
}

export async function readKindeCandidateDeletionReceipt(send: typeof fetch = fetch): Promise<KindeDeletionReceipt> {
    const signal = AbortSignal.timeout(5000);
    const response = await send('/api/auth/kinde/deletion/status', {
        method: 'GET', credentials: 'same-origin', mode: 'same-origin',
        cache: 'no-store', redirect: 'error', signal, headers: { Accept: 'application/json' },
    });
    if (response.redirected || (response.status !== 200 && response.status !== 404)) {
        throw new KindeCandidateBoundaryError(response.status);
    }
    const fields = objectFields(await readKindeCandidateJson(response, signal));
    const keys = Object.keys(fields).sort().join(',');
    if (response.status === 404 && keys === 'error' && fields.error === 'deletion-receipt-not-found') {
        return { state: 'not-found' };
    }
    if (response.status !== 200 || typeof fields.receipt !== 'string' || !RECEIPT_REFERENCE.test(fields.receipt)) {
        throw new KindeCandidateBoundaryError();
    }
    if (keys === 'receipt,state' && (fields.state === 'recorded' || fields.state === 'processing')) {
        return { state: fields.state, receipt: fields.receipt };
    }
    if (keys === 'completedAtMs,receipt,state' && fields.state === 'complete'
        && typeof fields.completedAtMs === 'number' && Number.isSafeInteger(fields.completedAtMs) && fields.completedAtMs > 0) {
        return { state: 'complete', receipt: fields.receipt, completedAtMs: fields.completedAtMs };
    }
    throw new KindeCandidateBoundaryError();
}
