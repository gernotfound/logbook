import {
    KindeCandidateBoundaryError,
    readKindeCandidateJson,
} from './kindeCandidateClient';
import {
    reserveKindeGuestTransferIntent,
    revalidateKindeGuestTransferIntent,
} from './kindeCandidateGuestTransferIntent';
import type { KindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import equal from 'fast-deep-equal';
import {
    inspectKindeGuestTransferReservation,
    type KindeGuestTransferIntent,
} from './kindeCandidateGuestTransferIntent';

const OAUTH_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const OAUTH_FIELDS = [
    'audience', 'client_id', 'code_challenge', 'code_challenge_method',
    'nonce', 'redirect_uri', 'response_type', 'scope', 'state',
];

function verifyAuthorizationUrl(raw: unknown, issuerOrigin: string, appOrigin: string,
    mode: 'login' | 'register'): string {
    if (typeof raw !== 'string' || raw.length > 4096) throw new KindeCandidateBoundaryError();
    let issuer: URL;
    let app: URL;
    let destination: URL;
    try {
        issuer = new URL(issuerOrigin);
        app = new URL(appOrigin);
        destination = new URL(raw);
    } catch { throw new KindeCandidateBoundaryError(); }
    if (issuer.protocol !== 'https:' || issuer.origin !== issuerOrigin || issuer.port
        || issuer.username || issuer.password || issuer.pathname !== '/' || issuer.search || issuer.hash
        || app.protocol !== 'https:' || app.origin !== appOrigin || app.port
        || app.username || app.password || app.pathname !== '/' || app.search || app.hash
        || destination.origin !== issuerOrigin || destination.pathname !== '/oauth2/auth'
        || destination.username || destination.password || destination.port || destination.hash) {
        throw new KindeCandidateBoundaryError();
    }

    const params = destination.searchParams;
    const expected = mode === 'register' ? [...OAUTH_FIELDS, 'prompt'] : OAUTH_FIELDS;
    if ([...params.keys()].length !== expected.length
        || expected.some(name => params.getAll(name).length !== 1)
        || params.get('response_type') !== 'code'
        || params.get('redirect_uri') !== appOrigin + '/api/auth/kinde/callback'
        || params.get('code_challenge_method') !== 'S256'
        || params.get('scope') !== 'openid email profile'
        || (mode === 'register' && params.get('prompt') !== 'create')
        || (mode === 'login' && params.has('prompt'))
        || !params.get('client_id') || !params.get('audience')
        || !OAUTH_TOKEN.test(params.get('state') ?? '')
        || !OAUTH_TOKEN.test(params.get('nonce') ?? '')
        || !OAUTH_TOKEN.test(params.get('code_challenge') ?? '')) {
        throw new KindeCandidateBoundaryError();
    }
    return destination.href;
}

/**
 * Request a fresh, server-side OAuth state for the ORIGINAL guest intent.
 * This only returns a pinned Kinde authorization URL: it never changes the
 * local reservation, grants account rights or accepts a D1 receipt.
 */
async function requestKindeGuestAuthorizationUrl({
    intent, issuerOrigin, stillCurrent, send, appOrigin,
}: {
    intent: KindeGuestTransferIntent;
    issuerOrigin: string;
    stillCurrent: () => boolean;
    send: typeof fetch;
    appOrigin: string;
}): Promise<string> {
    let issuer: URL;
    let app: URL;
    try {
        issuer = new URL(issuerOrigin);
        app = new URL(appOrigin);
    } catch { throw new KindeCandidateBoundaryError(); }
    if (issuer.protocol !== 'https:' || issuer.origin !== issuerOrigin
        || issuer.port || issuer.username || issuer.password
        || issuer.pathname !== '/' || issuer.search || issuer.hash
        || app.protocol !== 'https:' || app.origin !== appOrigin || app.port
        || app.username || app.password || app.pathname !== '/' || app.search || app.hash
        || !stillCurrent()) throw new KindeCandidateBoundaryError();

    const signal = AbortSignal.timeout(5000);
    let response: Response;
    try {
        response = await send(
            intent.mode === 'register' ? '/api/auth/kinde/register' : '/api/auth/kinde/start', {
                method: 'POST', credentials: 'same-origin', mode: 'same-origin',
                redirect: 'error', cache: 'no-store',
                headers: {
                    Accept: 'application/json',
                    'X-Logbook-Guest-Transfer-Intent': intent.id,
                },
                signal,
            },
        );
    } catch { throw new KindeCandidateBoundaryError(); }
    if (!stillCurrent() || signal.aborted || response.status !== 200 || response.redirected
        || response.headers.has('location')
        || ['opaque', 'opaqueredirect', 'error'].includes(response.type)) {
        throw new KindeCandidateBoundaryError(response.status);
    }
    const payload = await readKindeCandidateJson(response, signal);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)
        || Object.keys(payload).length !== 1 || !Object.hasOwn(payload, 'authorizationUrl')) {
        throw new KindeCandidateBoundaryError();
    }
    return verifyAuthorizationUrl(
        (payload as Record<string, unknown>).authorizationUrl,
        issuerOrigin, appOrigin, intent.mode,
    );
}

/**
 * Explicit restart of an interrupted registration using the SAME existing
 * guest intent. Callers must also verify the original guest generation,
 * staged handoff (if any), vault and ciphertext before the navigation.
 *
 * It issues a fresh OAuth state/nonce/PKCE, never a new guest reservation.
 * The Worker admits only the original immutable uid↔intent binding after
 * independently verified Kinde login. A lost session cannot be reattached
 * without a successful fresh callback.
 */
export async function requestOriginalKindeGuestRegistrationOAuth({
    intent, issuerOrigin, stillCurrent,
    send = fetch, appOrigin = window.location.origin,
}: {
    intent: KindeGuestTransferIntent;
    issuerOrigin: string;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    appOrigin?: string;
}): Promise<string> {
    if (intent.mode !== 'register' || !stillCurrent()) {
        throw new KindeCandidateBoundaryError();
    }
    const check = () => {
        const saved = inspectKindeGuestTransferReservation();
        return stillCurrent() && saved.kind !== 'absent'
            && saved.intent.mode === 'register'
            && equal(saved.intent, intent);
    };
    if (!check()) throw new KindeCandidateBoundaryError();
    const authorizationUrl = await requestKindeGuestAuthorizationUrl({
        intent, issuerOrigin, stillCurrent: check, send, appOrigin,
    });
    if (!check()) throw new KindeCandidateBoundaryError();
    return authorizationUrl;
}

/**
 * Candidate-only explicit guest OAuth start. A normal HTML form cannot carry
 * the reservation header, so this path obtains the first-party 200 JSON and
 * its HttpOnly OAuth cookie before navigating to the pinned Kinde issuer.
 * Failure leaves the owner-neutral intent intact for explicit recovery and
 * never converts a Kinde login into a fitness grant or a guest-data ACK.
 */
export async function beginKindeGuestTransferOAuth({
    source, mode, issuerOrigin, stillCurrent,
    send = fetch,
    navigate = url => window.location.assign(url),
    appOrigin = window.location.origin,
}: {
    source: KindeGuestTransferSource;
    mode: 'login' | 'register';
    issuerOrigin: string;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    navigate?: (url: string) => void;
    appOrigin?: string;
}): Promise<void> {
    // Reject invalid static configuration before creating a durable reservation.
    let issuer: URL;
    let app: URL;
    try {
        issuer = new URL(issuerOrigin);
        app = new URL(appOrigin);
    } catch { throw new KindeCandidateBoundaryError(); }
    if (issuer.protocol !== 'https:' || issuer.origin !== issuerOrigin
        || issuer.port || issuer.username || issuer.password
        || issuer.pathname !== '/' || issuer.search || issuer.hash
        || app.protocol !== 'https:' || app.origin !== appOrigin || app.port
        || app.username || app.password || app.pathname !== '/' || app.search || app.hash) {
        throw new KindeCandidateBoundaryError();
    }
    if (!stillCurrent()) throw new KindeCandidateBoundaryError();
    const intent = await reserveKindeGuestTransferIntent(source, mode, stillCurrent);
    await revalidateKindeGuestTransferIntent(intent, source, stillCurrent);

    const authorizationUrl = await requestKindeGuestAuthorizationUrl({
        intent, issuerOrigin, stillCurrent, send, appOrigin,
    });
    await revalidateKindeGuestTransferIntent(intent, source, stillCurrent);
    if (!stillCurrent()) throw new KindeCandidateBoundaryError();
    navigate(authorizationUrl);
}
