// Private service-binding preflight for the future narrowly admitted fitness
// ingress. This path is not a public API and cannot install an auth session.
import { CANDIDATE_PILOT_RECHECK_HEADER, PUBLIC_FITNESS_ATTESTATION_PATH, PUBLIC_FITNESS_RECHECK_VALUE, requiresCandidatePilotAdmission } from '../api-route-policy.mjs';
import { fetchPrivateAuthGate } from '../auth/private-auth-gate-response.mjs';

const AUTH_GATE = 'https://auth-gate.internal';

// The retired owner-only settings no longer admit anyone. If one is still
// configured, someone expected a narrower access: deny instead of ignoring it.
function retiredPilotConfigured(env) {
  return env?.CF07_PILOT_ACCESS !== undefined || env?.CF07_PILOT_OWNER_SHA256 !== undefined;
}

function publicAdmissionConfigured(env) {
  return env?.CF07_PUBLIC_FITNESS_ACCESS === 'enabled' && !retiredPilotConfigured(env);
}

// Any stamp other than v2 is refused, even if a rollout is incomplete.
// Explicit configuration also fences unstamped calls.
export function candidateAdmissionMode(request, env, route) {
  if (!requiresCandidatePilotAdmission(route)) return null;
  const stamp = request.headers.get(CANDIDATE_PILOT_RECHECK_HEADER);
  if (stamp === null && env?.CF07_PUBLIC_FITNESS_ACCESS === undefined && !retiredPilotConfigured(env)) return null;
  if (!publicAdmissionConfigured(env) || (stamp !== null && stamp !== PUBLIC_FITNESS_RECHECK_VALUE)) {
    throw new Error('public-admission-unavailable');
  }
  return PUBLIC_FITNESS_RECHECK_VALUE;
}

// Preserve quota denial across private rechecks; it must never become an ACK.
export class PilotAdmissionRateLimitedError extends Error {
  constructor() {
    super('pilot-rate-limited');
    this.name = 'PilotAdmissionRateLimitedError';
  }
}

function pilotHeaders(request, env, route) {
  return new Headers({
    origin: env.API_ORIGIN,
    'x-original-method': 'POST',
    'x-original-route': route,
    cookie: request.headers.get('cookie') ?? '',
    'x-csrf-token': request.headers.get('x-csrf-token') ?? '',
  });
}

/**
 * A preflight is not a lasting grant. Every stamped candidate request must
 * repeat the owner/session/Recovery proof at the sensitive operation boundary
 * and before returning an ACK or a key. Legacy private fixture calls without
 * a stamp remain testable while all real fitness ingress is hard-404; an
 * explicitly configured Worker cannot bypass this check even unstamped.
 * No trusted state is inferred from the stamp itself.
 */
export async function requireCandidatePilotOperation(request, env, route) {
  if (candidateAdmissionMode(request, env, route) === null) return;
  if (request.signal.aborted || !env?.AUTH_GATE || typeof env.AUTH_GATE.fetch !== 'function') {
    throw new Error('pilot-unavailable');
  }
  const result = await fetchPrivateAuthGate(env.AUTH_GATE,
    new Request(AUTH_GATE + PUBLIC_FITNESS_ATTESTATION_PATH, { method: 'POST', headers: pilotHeaders(request, env, route), signal: request.signal }),
    { allowEmptyPilotAttestation: true });
  if (request.signal.aborted) throw new Error('pilot-denied');
  if (result.status === 429) throw new PilotAdmissionRateLimitedError();
  if (result.status !== 204) throw new Error('pilot-denied');
}


function denied(status) {
  return Response.json({ error: status === 401 || status === 403 ? 'unauthorized' : 'pilot-unavailable' }, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

/**
 * No caller-supplied UID, signature or permit is accepted. AuthGate reads the
 * session, legal scope and Recovery again on the independent D1 bindings.
 * This is a preflight only: a future enabled worker must still revalidate
 * consent, owner and pilot admission at its actual mutation boundary.
 */
export async function attestCandidatePilot(request, env) {
  let url;
  try { url = new URL(request.url); } catch { return denied(404); }
  if (url.pathname !== PUBLIC_FITNESS_ATTESTATION_PATH) return denied(404);
  if (!publicAdmissionConfigured(env)) return denied(503);
  if (request.method !== 'POST') return denied(405);
  if (url.search || url.hash || request.body !== null || request.bodyUsed) return denied(400);
  if (!env?.API_ORIGIN || url.origin !== env.API_ORIGIN
    || request.headers.get('origin') !== env.API_ORIGIN
    || (request.headers.has('sec-fetch-site')
      && request.headers.get('sec-fetch-site') !== 'same-origin')) return denied(403);
  const target = request.headers.get('x-original-route');
  if (!requiresCandidatePilotAdmission(target)) return denied(404);
  if (!env.AUTH_GATE || typeof env.AUTH_GATE.fetch !== 'function') return denied(503);
  if (request.signal.aborted) return denied(503);

  // The trusted ingress sets x-original-route from its reviewed policy; never
  // forward browser-authored metadata, bearer credentials or arbitrary headers.
  const headers = pilotHeaders(request, env, target);
  let result;
  try {
    result = await fetchPrivateAuthGate(env.AUTH_GATE,
      new Request(AUTH_GATE + PUBLIC_FITNESS_ATTESTATION_PATH, { method: 'POST', headers, signal: request.signal }),
      { allowEmptyPilotAttestation: true });
  } catch { return denied(503); }
  // A cancelled preflight must not become a 204 even when AuthGate completes
  // at the same instant as a browser disconnect.
  if (request.signal.aborted) return denied(503);
  if (result.status === 204) {
    return new Response(null, { status: 204, headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    } });
  }
  return denied([401, 403, 429].includes(result.status) ? result.status : 503);
}
