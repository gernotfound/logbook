// Private service-binding preflight for the future narrowly admitted fitness
// ingress. This path is not a public API and cannot install an auth session.
import { CANDIDATE_PILOT_ATTESTATION_PATH, requiresCandidatePilotAdmission } from '../api-route-policy.mjs';
import { fetchPrivateAuthGate } from '../auth/private-auth-gate-response.mjs';

const AUTH_GATE = 'https://auth-gate.internal' + CANDIDATE_PILOT_ATTESTATION_PATH;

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
  if (url.pathname !== CANDIDATE_PILOT_ATTESTATION_PATH) return denied(404);
  if (request.method !== 'POST') return denied(405);
  if (url.search || url.hash || request.body !== null || request.bodyUsed) return denied(400);
  if (!env?.API_ORIGIN || url.origin !== env.API_ORIGIN
    || request.headers.get('origin') !== env.API_ORIGIN
    || (request.headers.has('sec-fetch-site')
      && request.headers.get('sec-fetch-site') !== 'same-origin')) return denied(403);
  const target = request.headers.get('x-original-route');
  if (!requiresCandidatePilotAdmission(target)) return denied(404);
  if (!env.AUTH_GATE || typeof env.AUTH_GATE.fetch !== 'function') return denied(503);

  // The trusted ingress sets x-original-route from its reviewed policy; never
  // forward browser-authored metadata, bearer credentials or arbitrary headers.
  const headers = new Headers({
    origin: env.API_ORIGIN,
    'x-original-method': 'POST',
    'x-original-route': target,
    cookie: request.headers.get('cookie') ?? '',
    'x-csrf-token': request.headers.get('x-csrf-token') ?? '',
  });
  let result;
  try {
    result = await fetchPrivateAuthGate(env.AUTH_GATE,
      new Request(AUTH_GATE, { method: 'POST', headers }),
      { allowEmptyPilotAttestation: true });
  } catch { return denied(503); }
  if (result.status === 204) {
    return new Response(null, { status: 204, headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    } });
  }
  return denied([401, 403, 429].includes(result.status) ? result.status : 503);
}
