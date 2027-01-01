import { createKindePrincipalProvisioner, KindePrincipalProvisionError } from './kinde-principal-provisioner.mjs';
import { hashSessionSecret, readSessionCookie, SESSION_COOKIE } from './session-gate.mjs';
import { issueVerifiedSession } from './session-issuer.mjs';
import { createKindeDeletionReauthVerifier } from './kinde-login-proof.mjs';
import { consumeKindeDeletionAttempt, saveKindeDeletionAttempt } from './kinde-deletion-attempts.mjs';
import { CALLBACK_FAILURE_PHASE_HEADER, isCallbackFailurePhase } from './kinde-callback-failure.mjs';
import { inviteIsOpen, requestInviteHash } from './invite-codes.mjs';
import { isKindeEntryShortcut, readKindeEntryShortcut } from './kinde-entry-navigation.mjs';

const START_PATH = '/api/auth/kinde/start';
const REGISTER_PATH = '/api/auth/kinde/register';
const CALLBACK_PATH = '/api/auth/kinde/callback';
const DELETION_START_PATH = '/api/auth/kinde/deletion/start';
const DELETION_CALLBACK_PATH = '/api/auth/kinde/deletion/callback';
const REQUESTED_SCOPES = Object.freeze(['openid', 'email', 'profile']);
const OAUTH_COOKIE = '__Host-logbook_oauth';
const OAUTH_CLAIM_COOKIE = '__Host-logbook_oauth_claim';
const DELETION_BROWSER_COOKIE = '__Host-logbook_delete_oauth';
const DELETION_RECEIPT_COOKIE = '__Host-logbook_delete_receipt';
const STATE_LIFETIME_MS = 10 * 60 * 1000;
const CLAIM_LIFETIME_MS = 10 * 60 * 1000;
const MAX_OAUTH_CLAIMS = 8;
const TOKEN_BODY_LIMIT = 16384;
const LOGIN_TOKEN_EXCHANGE_TIMEOUT_MS = 10_000;
const MAX_PROVIDER_JSON_CHUNKS = 256;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const GUEST_TRANSFER_ID = /^[a-f0-9]{32}$/;
const GUEST_TRANSFER_HASH = /^[a-f0-9]{64}$/;
// Versioned domain separation rejects previously issued guest-bound sessions
// which did not prove a new LogBook principal on registration.
export const GUEST_REGISTRATION_HASH_CONTEXT = 'TheLogBook:CF03:new-principal-guest:v2:';
const CODE = /^[\x21-\x7E]{1,2048}$/;

class KindeOAuthError extends Error {
  constructor() {
    super('kinde-oauth-unavailable');
    this.name = 'KindeOAuthError';
  }
}

function noStoreHeaders() {
  return new Headers({
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
}

// The public gateway uses the same fixed diagnostic vocabulary for HTML navigation errors.

function denied(status = 400, phase = null) {
  const headers = noStoreHeaders();
  headers.set('Content-Type', 'application/json; charset=utf-8');
  const payload = { error: 'authentication-unavailable' };
  if (status === 503 && isCallbackFailurePhase(phase)) {
    payload.phase = phase;
    headers.set(CALLBACK_FAILURE_PHASE_HEADER, phase);
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

/** Only a fixed reason reaches the app, which then asks for a code again.
 * @param {string} appOrigin @param {'richiesto' | 'non-associato'} reason */
function inviteRedirect(appOrigin, reason) {
  const headers = noStoreHeaders();
  headers.set('Location', appOrigin + '/?invito=' + reason);
  return new Response(null, { status: 303, headers });
}

function randomSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function digestHex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

function canonicalToken(value) {
  if (typeof value !== 'string' || !TOKEN.test(value)) return false;
  try {
    const decoded = atob(value.replaceAll('-', '+').replaceAll('_', '/') + '=');
    return decoded.length === 32
      && btoa(decoded).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') === value;
  } catch { return false; }
}

function browserCookie(header, name = OAUTH_COOKIE) {
  if (typeof header !== 'string' || header.length > 4096) return null;
  const cookies = header.split(';').map(value => value.trim())
    .filter(value => value.startsWith(name + '='));
  if (cookies.length !== 1) return null;
  const value = cookies[0].slice(name.length + 1);
  return canonicalToken(value) ? value : null;
}

function oauthClaimBundles(header) {
  if (header == null || header === '') return [];
  if (typeof header !== 'string' || header.length > 4096) return null;
  const cookies = header.split(';').map(value => value.trim())
    .filter(value => value.startsWith(OAUTH_CLAIM_COOKIE + '='));
  if (cookies.length === 0) return [];
  if (cookies.length !== 1) return null;
  const tokens = cookies[0].slice(OAUTH_CLAIM_COOKIE.length + 1).split('.');
  if (tokens.length < 3 || tokens.length > MAX_OAUTH_CLAIMS * 3 || tokens.length % 3 !== 0
    || tokens.some(token => !canonicalToken(token))
    || new Set(tokens).size !== tokens.length) return null;
  const bundles = [];
  for (let index = 0; index < tokens.length; index += 3) {
    bundles.push({ claim: tokens[index], session: tokens[index + 1], csrf: tokens[index + 2] });
  }
  return bundles;
}

function cookieToken(setCookie, name) {
  if (typeof setCookie !== 'string' || !setCookie.startsWith(name + '=')) return null;
  const token = setCookie.slice(name.length + 1).split(';')[0];
  return canonicalToken(token) ? token : null;
}

function sessionSetCookies(sessionToken, csrfToken) {
  return [
    SESSION_COOKIE + '=' + sessionToken +
      '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + (7 * 24 * 60 * 60),
    '__Host-logbook_csrf=' + csrfToken +
      '; Path=/; Secure; SameSite=Lax; Max-Age=' + (7 * 24 * 60 * 60),
  ];
}

const MAX_DELETION_RECEIPTS = 16;

/** Previous deletion receipts stay in the same HttpOnly cookie so a later
 * request cannot hide an earlier accepted capability. A malformed cookie
 * fails closed instead of dropping those tokens. */
function deletionReceiptTokens(header) {
  if (header == null || header === '') return [];
  if (typeof header !== 'string' || header.length > 4096) return null;
  const cookies = header.split(';').map(value => value.trim())
    .filter(value => value.startsWith(DELETION_RECEIPT_COOKIE + '='));
  if (cookies.length === 0) return [];
  if (cookies.length !== 1) return null;
  const tokens = cookies[0].slice(DELETION_RECEIPT_COOKIE.length + 1).split('.');
  if (tokens.length < 1 || tokens.length > MAX_DELETION_RECEIPTS
    || tokens.some(token => !canonicalToken(token))
    || new Set(tokens).size !== tokens.length) return null;
  return tokens;
}

function requireConfiguration(config, callbackPath = CALLBACK_PATH) {
  const { issuer, clientId, clientSecret, apiAudience, appOrigin } = config ?? {};
  if (typeof issuer !== 'string' || typeof clientId !== 'string'
    || typeof clientSecret !== 'string' || typeof apiAudience !== 'string'
    || typeof appOrigin !== 'string'
    || clientId.length < 8 || clientId.length > 256 || /\s/.test(clientId)
    || clientSecret.length < 12 || clientSecret.length > 1024
    || !apiAudience || apiAudience.length > 512 || /\s/.test(apiAudience)) {
    throw new TypeError('invalid-kinde-oauth-configuration');
  }
  let provider; let application;
  try {
    provider = new URL(issuer);
    application = new URL(appOrigin);
  } catch { throw new TypeError('invalid-kinde-oauth-configuration'); }
  if (provider.protocol !== 'https:' || application.protocol !== 'https:'
    || provider.origin !== issuer || application.origin !== appOrigin
    || provider.username || provider.password || application.username || application.password
    || provider.port || application.port) {
    throw new TypeError('invalid-kinde-oauth-configuration');
  }
  const redirectUri = appOrigin + callbackPath;
  return { issuer, clientId, clientSecret, apiAudience, appOrigin, redirectUri };
}

function requestUrl(request, origin, path, method) {
  if (!(request instanceof Request) || request.method !== method || request.body !== null) return null;
  const url = new URL(request.url);
  return url.origin === origin && url.pathname === path && !url.hash ? url : null;
}

function allowedReturnedScope(value) {
  if (value === null) return true;
  const scopes = value.split(' ');
  // Kinde can echo the granted scopes in the authorization redirect.
  // Accept the exact requested set in any order, but not a narrower,
  // broader, duplicated or malformed grant.
  return scopes.length === REQUESTED_SCOPES.length
    && new Set(scopes).size === REQUESTED_SCOPES.length
    && scopes.every(scope => REQUESTED_SCOPES.includes(scope));
}

function callbackParameters(url, allowEntryShortcut = false) {
  const allowed = new Set(['state', 'code', 'scope', 'error', 'error_description']);
  for (const [key] of url.searchParams) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) return null;
  }
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  const error = url.searchParams.get('error');
  const [secret, shortcut, ...extra] = (state ?? '').split('.');
  if (!canonicalToken(secret) || extra.length !== 0
    || (shortcut !== undefined && (!allowEntryShortcut || !isKindeEntryShortcut(shortcut)))
    || !allowedReturnedScope(url.searchParams.get('scope'))
    || (!!code === !!error) ||
    (code !== null && !CODE.test(code)) ||
    (error !== null && (!/^[a-z_]{1,64}$/.test(error)
      || (url.searchParams.get('error_description') ?? '').length > 512))) {
    return null;
  }
  return { state, code, error, shortcut: shortcut ?? null };
}

export async function boundedProviderJson(response, signal) {
  if (!(response instanceof Response) || !response.ok
    || response.redirected
    || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')
    || !(signal instanceof AbortSignal) || signal.aborted) {
    throw new KindeOAuthError();
  }
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > TOKEN_BODY_LIMIT)) {
    throw new KindeOAuthError();
  }
  if (!response.body) throw new KindeOAuthError();
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  let rejectAbort;
  const aborted = new Promise((_, reject) => { rejectAbort = reject; });
  const onAbort = () => rejectAbort(new KindeOAuthError());
  signal.addEventListener('abort', onAbort, { once: true });
  let completed = false;
  try {
    if (signal.aborted) throw new KindeOAuthError();
    // One extra read detects EOF after exactly MAX_PROVIDER_JSON_CHUNKS data chunks.
    // The extra read cannot admit more payload data and remains abort-bounded.
    for (let count = 0; count <= MAX_PROVIDER_JSON_CHUNKS; count += 1) {
      const { value, done } = await Promise.race([reader.read(), aborted]);
      if (signal.aborted) throw new KindeOAuthError();
      if (done) { completed = true; break; }
      if (count === MAX_PROVIDER_JSON_CHUNKS) throw new KindeOAuthError();
      length += value.byteLength;
      if (length > TOKEN_BODY_LIMIT) throw new KindeOAuthError();
      chunks.push(value);
    }
    if (!completed) throw new KindeOAuthError();
  } catch {
    throw new KindeOAuthError();
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (!completed) void reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch { /* An aborted read may still be pending. */ }
  }
  const bytes = new Uint8Array(length);
  let position = 0;
  for (const chunk of chunks) { bytes.set(chunk, position); position += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new KindeOAuthError(); }
}

async function tokenResponse(response, signal) {
  const tokens = await boundedProviderJson(response, signal);
  if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens)
    || typeof tokens.access_token !== 'string' || typeof tokens.id_token !== 'string'
    || tokens.access_token.length > 8192 || tokens.id_token.length > 8192) {
    throw new KindeOAuthError();
  }
  return { accessToken: tokens.access_token, idToken: tokens.id_token };
}

async function requireProviderAuthenticationTime(config, fetchImpl) {
  const signal = AbortSignal.timeout(5000);
  const response = await fetchImpl(config.issuer + '/.well-known/openid-configuration', {
    method: 'GET', redirect: 'manual', cache: 'no-store', signal,
    headers: { Accept: 'application/json' },
  });
  const discovery = await boundedProviderJson(response, signal);
  // Kinde Free may honor max_age without advertising MFA/PHR step-up. Its
  // discovery must still advertise all three authentication claims: when
  // step-up is disabled entirely, auth_time may instead mean token issuance.
  const claims = discovery?.claims_supported;
  const hasTime = Array.isArray(claims) && claims.includes('auth_time');
  const stepUp = Array.isArray(discovery?.acr_values_supported)
    && discovery.acr_values_supported.some(value => value === 'mfa' || value === 'phr');
  const hasFreePlanAssurance = Array.isArray(claims)
    && claims.includes('acr') && claims.includes('amr');
  if (discovery?.issuer !== config.issuer || !hasTime || (!stepUp && !hasFreePlanAssurance)) {
    throw new KindeOAuthError();
  }
}

function authorizeUrl(config, { state, nonce, codeChallenge }, prompt) {
  const authorize = new URL(config.issuer + '/oauth2/auth');
  for (const [name, value] of Object.entries({
    response_type: 'code', client_id: config.clientId,
    redirect_uri: config.redirectUri, scope: REQUESTED_SCOPES.join(' '),
    audience: config.apiAudience, state, nonce,
    code_challenge: codeChallenge, code_challenge_method: 'S256',
  })) authorize.searchParams.set(name, value);
  authorize.searchParams.set('prompt', prompt);
  return authorize;
}

async function pkceChallenge(verifier) {
  const challenge = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(challenge)))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function exchangeCode(fetchImpl, config, code, verifier, signal) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code', code,
    redirect_uri: config.redirectUri, client_id: config.clientId,
    client_secret: config.clientSecret, code_verifier: verifier,
  });
  // Workers supports manual redirect handling. tokenResponse rejects 3xx
  // without forwarding the client secret to a redirect destination.
  return fetchImpl(config.issuer + '/oauth2/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body, redirect: 'manual', signal,
  });
}

/**
 * Called through the private Kinde Worker behind the public first-party
 * OAuth-only gateway. The HTTP adapter enforces perimeter limits and never
 * accepts caller-supplied issuer, redirect URI, owner, nonce or verifier.
 * D1 is the atomic replay authority; a host-only browser cookie binds state.
 *
 * rateLimit uses a server-derived key; it does not provide a global
 * Free-tier abuse quota or replace edge protections.
 */
/**
 * @param {{ issuer: string, clientId: string, clientSecret: string, apiAudience: string, appOrigin: string }} configuration
 * @param {{ rateLimit?: (request: Request) => Promise<boolean>, fetchImpl?: typeof fetch,
 * keySet?: (header: import('jose').JWSHeaderParameters, token: import('jose').FlattenedJWSInput) => Promise<CryptoKey | Uint8Array>,
 * ensureErasureTarget?: (db: any, owner: {uid: string, subject: string, authEpoch: number}) => Promise<void>,
 * requireAccountAccess?: (uid: string) => Promise<void>,
 * requireRecoveryReady?: () => Promise<number | null> }} [dependencies]
 */
export function createKindeOAuthFlow(configuration, {
  rateLimit, fetchImpl = fetch, keySet, ensureErasureTarget = null, requireAccountAccess = null,
  requireRecoveryReady = null,
} = {}) {
  const config = requireConfiguration(configuration);
  if (typeof rateLimit !== 'function' || typeof fetchImpl !== 'function'
    || (requireAccountAccess !== null && typeof requireAccountAccess !== 'function')
    || (requireRecoveryReady !== null && typeof requireRecoveryReady !== 'function')) {
    throw new TypeError('invalid-kinde-oauth-dependencies');
  }
  const provision = createKindePrincipalProvisioner(
    config, keySet, ensureErasureTarget, requireAccountAccess,
  );

  async function recoveryGeneration() {
    const generation = requireRecoveryReady === null ? null : await requireRecoveryReady();
    if (generation !== null && (!Number.isSafeInteger(generation) || generation < 1)) {
      throw new KindeOAuthError();
    }
    return generation;
  }

  function stateDigest(state, generation) {
    // Bind outstanding attempts to the independent generation without storing
    // another column. An inert identity-only attempt cannot enter armed mode.
    return digestHex(generation === null ? state : 'TheLogBook:CF08:oauth-state:v1:' + generation + ':' + state);
  }

  async function start(db, request) {
    const url = requestUrl(request, config.appOrigin, START_PATH, 'POST')
      ?? requestUrl(request, config.appOrigin, REGISTER_PATH, 'POST');
    const shortcut = url ? readKindeEntryShortcut(url, request.headers.has('x-logbook-guest-transfer-intent')) : undefined;
    if (!url || shortcut === undefined || request.headers.get('origin') !== config.appOrigin
      || (request.headers.has('sec-fetch-site')
        && request.headers.get('sec-fetch-site') !== 'same-origin')) return denied(403);
    if (!db || typeof db.withSession !== 'function') return denied(503);
    const transferId = request.headers.get('x-logbook-guest-transfer-intent');
    if (transferId !== null && (url.pathname !== REGISTER_PATH
      || !GUEST_TRANSFER_ID.test(transferId)
      || request.headers.get('accept') !== 'application/json')) return denied(400);
    try {
      if (await rateLimit(request) !== true) return denied(429);
      // A login may belong to an existing account, known only after Kinde: the
      // callback refuses an identity without one unless it shows a free code.
      if (url.pathname === REGISTER_PATH && !await inviteIsOpen(db, await requestInviteHash(request))) {
        return transferId === null ? inviteRedirect(config.appOrigin, 'richiesto') : denied(403);
      }
      // The registry must be usable before sending someone to Kinde. The
      // callback will separately verify the signed owner and its denial.
      const generation = await recoveryGeneration();
      const now = Date.now();
      if (!Number.isSafeInteger(now) || now < 1 || now > Number.MAX_SAFE_INTEGER - STATE_LIFETIME_MS) {
        throw new KindeOAuthError();
      }
      // The digest covers the entire state, including the optional destination.
      // Each attempt retains its full random secret and independent browser binding.
      const state = randomSecret() + (shortcut === null ? '' : '.' + shortcut);
      const nonce = randomSecret();
      const verifier = randomSecret();
      // Reusing this host-only cookie allows concurrent tabs to finish separate
      // attempts without overwriting each other's browser binding.
      const browser = browserCookie(request.headers.get('cookie')) ?? randomSecret();
      const stateHash = await stateDigest(state, generation);
      const browserHash = await digestHex(browser);
      const guestTransferHash = transferId === null ? null
        : await digestHex(GUEST_REGISTRATION_HASH_CONTEXT + transferId);
      const codeChallenge = await pkceChallenge(verifier);
      const primary = db.withSession('first-primary');
      // A bounded, indexed sweep stops abandoned PKCE verifiers accumulating
      // under ordinary traffic without a full-table operation on login.
      const pruned = await primary.prepare(
        'DELETE FROM auth_oauth_attempts WHERE state_hash IN (SELECT state_hash FROM auth_oauth_attempts WHERE expires_at_ms <= ? ORDER BY expires_at_ms LIMIT 16)'
      ).bind(now).run();
      if (pruned?.success !== true || !Number.isSafeInteger(pruned.meta?.changes)
        || pruned.meta.changes < 0 || pruned.meta.changes > 16) throw new KindeOAuthError();
      const prunedClaims = await primary.prepare(
        'DELETE FROM auth_oauth_session_claims WHERE claim_hash IN (SELECT claim_hash FROM auth_oauth_session_claims WHERE expires_at_ms <= ? ORDER BY expires_at_ms LIMIT 16)'
      ).bind(now).run();
      if (prunedClaims?.success !== true || !Number.isSafeInteger(prunedClaims.meta?.changes)
        || prunedClaims.meta.changes < 0 || prunedClaims.meta.changes > 16) throw new KindeOAuthError();
      // Concurrent tabs can share a millisecond. A per-browser counter is the
      // publication order, including a login already claimed after consume.
      const started = await primary.prepare(`
        INSERT INTO auth_oauth_browser_starts (browser_hash, start_seq) VALUES (?, 1)
        ON CONFLICT(browser_hash) DO UPDATE SET start_seq = start_seq + 1
        RETURNING start_seq
      `).bind(browserHash).first();
      if (!started || !Number.isSafeInteger(started.start_seq) || started.start_seq < 1) {
        throw new KindeOAuthError();
      }
      const inserted = await primary.prepare(
        'INSERT INTO auth_oauth_attempts (state_hash, browser_hash, code_verifier, nonce, issued_at_ms, expires_at_ms, guest_transfer_hash, start_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).bind(stateHash, browserHash, verifier, nonce, now, now + STATE_LIFETIME_MS, guestTransferHash, started.start_seq).run();
      if (inserted?.success !== true || inserted.meta?.changes !== 1) throw new KindeOAuthError();
      // A seal between the first proof and the persisted attempt must never
      // yield a redirect. The unreturned PKCE attempt expires normally.
      if (await recoveryGeneration() !== generation) throw new KindeOAuthError();

      // Kinde keeps its own browser session after our logout. Without a fresh
      // sign-in, anyone using this browser could re-enter the closed account.
      const authorize = authorizeUrl(config, { state, nonce, codeChallenge },
        url.pathname === REGISTER_PATH ? 'create' : 'login');
      const headers = noStoreHeaders();
      headers.set('Location', authorize.href);
      headers.append('Set-Cookie', OAUTH_COOKIE + '=' + browser +
        '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600');
      if (guestTransferHash !== null) {
        // Explicit same-origin fetch obtains the hosted URL and sets the
        // browser-only OAuth cookie before the top-level navigation.
        headers.delete('Location');
        return Response.json({ authorizationUrl: authorize.href }, { status: 200, headers });
      }
      return new Response(null, { status: 303, headers });
    } catch {
      return denied(503);
    }
  }

  async function complete(db, request) {
    const url = requestUrl(request, config.appOrigin, CALLBACK_PATH, 'GET');
    if (!url || !db || typeof db.withSession !== 'function') return denied(403);
    const input = callbackParameters(url, true);
    const browser = browserCookie(request.headers.get('cookie'));
    if (!input || !browser) return denied(400);
    let phase = null;
    try {
      // Random-state floods with an existing browser binding must be
      // throttled before they consume D1 queries or remote token requests.
      if (await rateLimit(request) !== true) return denied(429);
      const generation = await recoveryGeneration();
      const stateHash = await stateDigest(input.state, generation);
      const browserHash = await digestHex(browser);
      // DELETE ... RETURNING is the sole consume operation. Only one
      // concurrent callback can receive a verifier; ambiguous results never
      // trigger exchange or issuance. An OAuth error also consumes its state.
      const saved = await db.withSession('first-primary').prepare(
        'DELETE FROM auth_oauth_attempts WHERE state_hash = ? AND browser_hash = ? AND expires_at_ms > ? RETURNING code_verifier, nonce, guest_transfer_hash, issued_at_ms, start_seq'
      ).bind(stateHash, browserHash, Date.now()).first();
      if (!saved || !canonicalToken(saved.code_verifier) || !canonicalToken(saved.nonce)
        || !Number.isSafeInteger(saved.issued_at_ms) || saved.issued_at_ms < 1
        || !Number.isSafeInteger(saved.start_seq) || saved.start_seq < 1
        || (saved.guest_transfer_hash !== null
          && (!GUEST_TRANSFER_HASH.test(saved.guest_transfer_hash) || input.shortcut !== null))) {
        return denied(400);
      }
      if (input.error !== null) return denied(401);
      // A stale callback must not consume a provider code after a Recovery
      // transition, even if its application state was already consumed.
      if (await recoveryGeneration() !== generation) throw new KindeOAuthError();
      // No automatic retry of an ambiguous code exchange: consumed state
      // requires a fresh login, not a second attempt with the same code.
      phase = 'token-transport';
      // A slow provider must have a bounded opportunity to return both headers
      // and body. Never resend an authorization code after an ambiguous failure.
      const tokenSignal = AbortSignal.timeout(LOGIN_TOKEN_EXCHANGE_TIMEOUT_MS);
      let tokens;
      try {
        const response = await exchangeCode(fetchImpl, config, input.code, saved.code_verifier, tokenSignal);
        phase = 'token-response';
        tokens = await tokenResponse(response, tokenSignal);
      } catch (error) {
        if (tokenSignal.aborted) phase = 'token-timeout';
        throw error;
      }
      phase = 'identity-input';
      let principal;
      try {
        // The server-bound guest hash was persisted only for a registration
        // start; the same callback may issue its import-bound session only
        // when this OAuth identity was first admitted to LogBook in D1.
        principal = await provision(db, tokens, saved.nonce,
          saved.guest_transfer_hash, await requestInviteHash(request));
      } catch (error) {
        if (error instanceof KindePrincipalProvisionError && error.phase === 'invite') {
          return inviteRedirect(config.appOrigin, 'non-associato');
        }
        if (error instanceof KindePrincipalProvisionError
          && isCallbackFailurePhase(error.phase)) {
          phase = error.phase;
        }
        throw error;
      }
      phase = 'session';
      // Denial may survive an application D1 rollback. No cookie may be
      // delivered without fresh Recovery proof on both sides of issuance.
      if (requireAccountAccess !== null) await requireAccountAccess(principal.uid);
      // A slower callback from an earlier tab must not replace the session a
      // later attempt already published for this browser.
      const publishedAt = Date.now();
      const claimed = await db.withSession('first-primary').prepare(`
        INSERT INTO auth_oauth_publications (
          browser_hash, start_seq, attempt_state_hash, published_at_ms
        ) VALUES (?, ?, ?, ?)
        ON CONFLICT(browser_hash) DO UPDATE SET
          start_seq = excluded.start_seq,
          attempt_state_hash = excluded.attempt_state_hash,
          published_at_ms = excluded.published_at_ms
        WHERE excluded.start_seq > auth_oauth_publications.start_seq
        RETURNING attempt_state_hash
      `).bind(browserHash, saved.start_seq, stateHash, publishedAt).first();
      const headers = noStoreHeaders();
      // Only a fixed destination bound to the consumed state can affect navigation.
      // The app must still read back identity, consent and archive readiness.
      headers.set('Location', config.appOrigin + (input.shortcut === null ? '/' : '/?tab=' + input.shortcut));
      if (!claimed || claimed.attempt_state_hash !== stateHash) {
        return new Response(null, { status: 303, headers });
      }
      const issued = await issueVerifiedSession(db, principal.uid, saved.guest_transfer_hash);
      if (!issued || !Array.isArray(issued.setCookies) || issued.setCookies.length !== 2) {
        throw new KindeOAuthError();
      }
      const sessionToken = cookieToken(issued.setCookies[0], SESSION_COOKIE);
      const csrfToken = cookieToken(issued.setCookies[1], '__Host-logbook_csrf');
      if (!sessionToken || !csrfToken) throw new KindeOAuthError();
      if (requireAccountAccess !== null) await requireAccountAccess(principal.uid);
      // Session cookies are issued only when the landing page claims this
      // publication. A delayed callback can refresh the claim cookie, never
      // the session cookies of a newer login.
      const previousClaims = oauthClaimBundles(request.headers.get('cookie'));
      if (previousClaims === null) throw new KindeOAuthError();
      const claim = randomSecret();
      const bundles = [{ claim, session: sessionToken, csrf: csrfToken },
        ...previousClaims.filter(bundle => bundle.claim !== claim)];
      if (bundles.length > MAX_OAUTH_CLAIMS) throw new KindeOAuthError();
      const claimHash = await digestHex(claim);
      const expiresAt = publishedAt + CLAIM_LIFETIME_MS;
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= publishedAt) throw new KindeOAuthError();
      const storedClaim = await db.withSession('first-primary').prepare(`
        INSERT INTO auth_oauth_session_claims (
          claim_hash, browser_hash, attempt_state_hash, uid, guest_transfer_hash,
          session_token_hash, csrf_token_hash, expires_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(claimHash, browserHash, stateHash, principal.uid, saved.guest_transfer_hash,
        await hashSessionSecret(sessionToken), await hashSessionSecret(csrfToken), expiresAt).run();
      if (storedClaim?.success !== true || storedClaim.meta?.changes !== 1) throw new KindeOAuthError();
      if (requireAccountAccess !== null) await requireAccountAccess(principal.uid);
      headers.append('Set-Cookie', OAUTH_CLAIM_COOKIE + '='
        + bundles.flatMap(bundle => [bundle.claim, bundle.session, bundle.csrf]).join('.')
        + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + (CLAIM_LIFETIME_MS / 1000));
      return new Response(null, { status: 303, headers });
    } catch {
      return denied(503, phase);
    }
  }

  async function claimSession(db, request) {
    if (!db || typeof db.withSession !== 'function') return null;
    const cookie = request.headers.get('cookie');
    const bundles = oauthClaimBundles(cookie);
    const browser = browserCookie(cookie);
    if (!bundles || !browser) return null;
    try {
      const browserHash = await digestHex(browser);
      const publication = await db.withSession('first-primary').prepare(
        'SELECT attempt_state_hash FROM auth_oauth_publications WHERE browser_hash = ?'
      ).bind(browserHash).first();
      if (!publication || typeof publication.attempt_state_hash !== 'string') return null;
      const now = Date.now();
      for (const bundle of bundles) {
        const claimHash = await digestHex(bundle.claim);
        // Concurrent tabs can present the same claim before either response
        // plants the session cookies. Both reads must receive those cookies.
        const saved = await db.withSession('first-primary').prepare(`
          SELECT uid, guest_transfer_hash FROM auth_oauth_session_claims
          WHERE claim_hash = ? AND browser_hash = ? AND attempt_state_hash = ? AND expires_at_ms > ?
            AND session_token_hash = ? AND csrf_token_hash = ?
        `).bind(claimHash, browserHash, publication.attempt_state_hash, now,
          await hashSessionSecret(bundle.session), await hashSessionSecret(bundle.csrf)).first();
        if (!saved || typeof saved.uid !== 'string' || saved.uid.length < 1) continue;
        if (saved.guest_transfer_hash !== null
          && (typeof saved.guest_transfer_hash !== 'string'
            || !GUEST_TRANSFER_HASH.test(saved.guest_transfer_hash))) {
          return null;
        }
        if (requireAccountAccess !== null) await requireAccountAccess(saved.uid);
        return sessionSetCookies(bundle.session, bundle.csrf);
      }
      // A delayed older callback can replace the claim cookie after a newer
      // login. The browser binding still names the current publication.
      // A live session cookie already belongs to that newer login. Logout
      // leaves the previous cookies in the browser, so a revoked leftover
      // must not block reclaiming the current publication.
      const existingSession = readSessionCookie(cookie);
      if (existingSession) {
        const live = await db.withSession('first-primary').prepare(
          'SELECT 1 AS live FROM auth_sessions WHERE token_hash = ? AND revoked_at_ms IS NULL'
        ).bind(await hashSessionSecret(existingSession)).first();
        if (live?.live === 1) return null;
      }
      // Keep the current claim until expiry. A lost Set-Cookie must be able
      // to reclaim the same publication; matching still requires the cookie
      // tokens, and a live session cookie already skips this fallback.
      const pending = await db.withSession('first-primary').prepare(`
        SELECT uid, guest_transfer_hash FROM auth_oauth_session_claims
        WHERE browser_hash = ? AND attempt_state_hash = ? AND expires_at_ms > ?
        ORDER BY expires_at_ms DESC LIMIT 1
      `).bind(browserHash, publication.attempt_state_hash, now).first();
      if (!pending || typeof pending.uid !== 'string' || pending.uid.length < 1) return null;
      if (pending.guest_transfer_hash !== null
        && (typeof pending.guest_transfer_hash !== 'string'
          || !GUEST_TRANSFER_HASH.test(pending.guest_transfer_hash))) {
        return null;
      }
      if (requireAccountAccess !== null) await requireAccountAccess(pending.uid);
      const issued = await issueVerifiedSession(db, pending.uid, pending.guest_transfer_hash);
      if (!issued || !Array.isArray(issued.setCookies) || issued.setCookies.length !== 2) {
        throw new KindeOAuthError();
      }
      if (requireAccountAccess !== null) await requireAccountAccess(pending.uid);
      return issued.setCookies;
    } catch {
      return null;
    }
  }

  return Object.freeze({ start, complete, claimSession });
}

/** Claim a published OAuth login without constructing the hosted flow. */
export async function claimKindeOAuthSession(db, request, requireAccountAccess = null) {
  const flow = createKindeOAuthFlow({
    issuer: 'https://claim.invalid', clientId: 'claim-client',
    clientSecret: 'claim-secret-value', apiAudience: 'claim-audience',
    appOrigin: 'https://claim.invalid',
  }, {
    rateLimit: async () => true,
    requireAccountAccess,
  });
  return flow.claimSession(db, request);
}

/**
 * Reauthentication for a confirmed deletion intent. The start
 * handler receives private Auth Gate claims for the enclosing POST. The
 * callback returns a proof to its server caller and never sets login cookies.
 * The caller must recheck session hash and epoch in the job write.
 * @param {Parameters<typeof createKindeOAuthFlow>[0]} configuration
 * @param {NonNullable<Parameters<typeof createKindeOAuthFlow>[1]> & {requireRecoveryReady: () => Promise<number | null>}} dependencies
 */
export function createKindeDeletionOAuthFlow(configuration, { rateLimit, fetchImpl, keySet, requireRecoveryReady }) {
  const config = requireConfiguration(configuration, DELETION_CALLBACK_PATH);
  if (typeof rateLimit !== 'function' || typeof fetchImpl !== 'function'
    || typeof requireRecoveryReady !== 'function') {
    throw new TypeError('invalid-kinde-oauth-dependencies');
  }
  const verify = createKindeDeletionReauthVerifier(config, keySet);

  function stateDigest(state, generation) {
    // Domain separation invalidates outstanding deletion attempts from any
    // previous generation (including attempts created before this fence).
    return digestHex('TheLogBook:CF08:deletion-oauth-state:v1:' + generation + ':' + state);
  }

  async function requireCurrentGeneration(generation) {
    if (!Number.isSafeInteger(generation) || generation < 1
      || await requireRecoveryReady() !== generation) throw new KindeOAuthError();
  }

  /**
   * @param {any} db @param {Request} request
   * @param {{authenticated: boolean, csrfVerified: boolean, rateGatePassed: boolean, uid: string,
   *  fenceEpoch: number, sessionHash: string}} claims
   * @param {number} generation Trusted Recovery pin captured by the HTTP boundary.
   */
  async function start(db, request, claims, generation) {
    const url = requestUrl(request, config.appOrigin, DELETION_START_PATH, 'POST');
    if (!url || url.search || request.headers.get('origin') !== config.appOrigin
      || (request.headers.has('sec-fetch-site') && request.headers.get('sec-fetch-site') !== 'same-origin')
      || claims?.authenticated !== true || claims.csrfVerified !== true
      || claims.rateGatePassed !== true) return denied(403);
    const cookie = request.headers.get('cookie');
    const session = browserCookie(cookie, SESSION_COOKIE);
    if (!session) return denied(403);
    try {
      if (await rateLimit(request) !== true) return denied(429);
      const sessionHash = await digestHex(session);
      if (sessionHash !== claims.sessionHash) return denied(403);
      await requireCurrentGeneration(generation);
      await requireProviderAuthenticationTime(config, fetchImpl);
      const state = randomSecret();
      const nonce = randomSecret();
      const verifier = randomSecret();
      // A fresh capability per attempt prevents an earlier owner or a second
      // browser tab from claiming the eventual deletion receipt. The same
      // random proof is bound to this OAuth state in the primary D1.
      const browser = randomSecret();
      const browserHash = await digestHex(browser);
      const previousReceipts = deletionReceiptTokens(cookie);
      if (previousReceipts === null) return denied(403);
      const receiptTokens = [browser, ...previousReceipts.filter(token => token !== browser)];
      if (receiptTokens.length > MAX_DELETION_RECEIPTS) return denied(503);
      const stateHash = await stateDigest(state, generation);
      await requireCurrentGeneration(generation);
      const saved = await saveKindeDeletionAttempt(db, {
        uid: claims.uid, authEpoch: claims.fenceEpoch, sessionHash, nonce, verifier,
        stateHash, browserHash,
      });
      if (!saved) return denied(403);
      const codeChallenge = await pkceChallenge(verifier);
      await requireCurrentGeneration(generation);
      const headers = noStoreHeaders();
      const authorize = authorizeUrl(config, { state, nonce, codeChallenge }, 'login');
      // Deletion also verifies auth_time, so it needs an explicit age limit.
      authorize.searchParams.set('max_age', '0');
      const authorizationUrl = authorize.href;
      headers.append('Set-Cookie', DELETION_BROWSER_COOKIE + '=' + browser +
        '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=300');
      // Stored before the provider redirect: a lost callback response cannot
      // strand the owner after their login session has been disabled.
      // Earlier receipt tokens remain after the newest one.
      headers.append('Set-Cookie', DELETION_RECEIPT_COOKIE + '=' + receiptTokens.join('.') +
        '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=3888000');
      // The cookie is the capability. Its digest only lets the PWA record
      // which authenticated local owner initiated this particular request.
      if (request.headers.get('accept') === 'application/json') {
        headers.set('x-logbook-deletion-receipt-binding', browserHash);
        return Response.json({ authorizationUrl }, { headers });
      }
      headers.set('Location', authorizationUrl);
      return new Response(null, { status: 303, headers });
    } catch { return denied(503); }
  }

  /** @param {any} db @param {Request} request @param {number} generation */
  async function complete(db, request, generation) {
    const url = requestUrl(request, config.appOrigin, DELETION_CALLBACK_PATH, 'GET');
    if (!url) return null;
    const input = callbackParameters(url);
    const cookie = request.headers.get('cookie');
    const browser = browserCookie(cookie, DELETION_BROWSER_COOKIE);
    const session = browserCookie(cookie, SESSION_COOKIE);
    if (!input || !browser || !session) return null;
    try {
      if (await rateLimit(request) !== true) return null;
      const sessionHash = await digestHex(session);
      const stateHash = await stateDigest(input.state, generation);
      const browserHash = await digestHex(browser);
      await requireCurrentGeneration(generation);
      const saved = await consumeKindeDeletionAttempt(db, { stateHash, browserHash, sessionHash });
      if (!saved || input.error !== null) return null;
      await requireProviderAuthenticationTime(config, fetchImpl);
      // Discovery and one-use SQL consumption can straddle a Recovery stop.
      await requireCurrentGeneration(generation);
      const tokenSignal = AbortSignal.timeout(5000);
      const response = await exchangeCode(fetchImpl, config, input.code, saved.verifier, tokenSignal);
      const tokens = await tokenResponse(response, tokenSignal);
      const proof = await verify({ ...tokens, expectedNonce: saved.nonce }, saved);
      await requireCurrentGeneration(generation);
      return { ...proof, authEpoch: saved.authEpoch, sessionHash,
        receiptHash: await digestHex(browser) };
    } catch { return null; }
  }

  return Object.freeze({ start, complete });
}
