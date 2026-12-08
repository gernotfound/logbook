import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAppCheck, adminAuth } from './firebaseAdmin.js';

const MAX_AUTH_AGE_SECONDS = 5 * 60;
const MAX_CLOCK_SKEW_SECONDS = 60;

export class RequestAuthError extends Error {
  constructor(message: string, public readonly status: 401 | 403 = 401) {
    super(message);
    this.name = 'RequestAuthError';
  }
}

function bearerToken(request: Request): string {
  const authorization = request.headers.get('authorization') ?? '';
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match?.[1]) throw new RequestAuthError('Token di autenticazione mancante.');
  return match[1];
}

function appCheckToken(request: Request): string {
  const token = request.headers.get('x-firebase-appcheck');
  if (!token) throw new RequestAuthError('Verifica App Check mancante.', 403);
  return token;
}

async function verifyConsumableAppCheck(request: Request): Promise<void> {
  let result: Awaited<ReturnType<ReturnType<typeof adminAppCheck>['verifyToken']>>;
  try {
    result = await adminAppCheck().verifyToken(appCheckToken(request), { consume: true });
  } catch (error) {
    if (error instanceof RequestAuthError) throw error;
    throw new RequestAuthError('Verifica App Check non valida.', 403);
  }
  if (result.alreadyConsumed) {
    throw new RequestAuthError('Verifica App Check già utilizzata. Riprova la richiesta.', 403);
  }
}

async function verifyAuthenticatedRequester(request: Request): Promise<DecodedIdToken> {
  const idToken = bearerToken(request);
  // A missing App Check header must not trigger a revocation-checked Auth
  // lookup. Validate both cheap request preconditions before either Admin call.
  appCheckToken(request);
  // Reject forged, expired or replayed App Check attestations before the
  // revocation-checked Firebase Auth lookup. A consumed token is intentionally
  // never reused even when Auth subsequently denies the request.
  await verifyConsumableAppCheck(request);
  try {
    return await adminAuth().verifyIdToken(idToken, true);
  } catch (error) {
    if (error instanceof RequestAuthError) throw error;
    throw new RequestAuthError('Sessione non valida o revocata. Effettua nuovamente il login.');
  }
}

// A rights/status read must not require recent Auth (unlike the destructive
// POST), but must still consume App Check and verify the non-revoked owner.
export async function verifyHealthErasureStatusRequester(request: Request): Promise<{ uid: string }> {
  const decoded = await verifyAuthenticatedRequester(request);
  return { uid: decoded.uid };
}

// Verify once with a consumable App Check token; return the verified-email claim
// for action-specific authorization without consuming a second token.
export async function verifyHealthConsentRequester(request: Request): Promise<{ uid: string; emailVerified: boolean }> {
  const decoded = await verifyAuthenticatedRequester(request);
  return { uid: decoded.uid, emailVerified: decoded.email_verified === true };
}

// Initial acceptance/reacceptance permits new fitness processing and requires a
// verified address. Reading consent state and withdrawing it remain accessible
// to the authenticated owner even if their email can no longer be verified.
export function requireVerifiedHealthConsentWrite(identity: { emailVerified: boolean }): void {
  if (!identity.emailVerified) {
    throw new RequestAuthError('Indirizzo email non verificato.', 403);
  }
}

export async function verifyDeletionRequester(request: Request): Promise<{ uid: string }> {
  const decoded = await verifyAuthenticatedRequester(request);

  const now = Math.floor(Date.now() / 1000);
  const authenticatedAt = Number(decoded.auth_time);
  if (!Number.isFinite(authenticatedAt)
    || authenticatedAt > now + MAX_CLOCK_SKEW_SECONDS
    || now - authenticatedAt > MAX_AUTH_AGE_SECONDS) {
    throw new RequestAuthError('Autenticazione troppo vecchia. Effettua nuovamente il login.');
  }

  return { uid: decoded.uid };
}

export async function verifyStatusAppCheck(request: Request): Promise<void> {
  await verifyConsumableAppCheck(request);
}
