import { createRemoteJWKSet, jwtVerify } from 'jose';
import { validKindeIssuer } from '../auth/kinde-owner-id.mjs';
import { createKindeErasureKeyring } from './kinde-erasure-keyring.mjs';
import { boundedKindeManagementJson } from './kinde-management-json.mjs';

const MANAGEMENT_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.kinde\.com$/;
const TOKEN_SCOPE = 'read:users delete:users';
const MAX_TOKEN_RESPONSE_BYTES = 8192;

function exactManagementScopes(scope) {
  const values = typeof scope === 'string' ? scope.split(/\s+/).filter(Boolean) : [];
  return values.length === 2 && ['read:users', 'delete:users'].every(value => values.includes(value));
}

async function scopedManagementToken({ issuer, clientId, clientSecret, fetchImpl, keySet }) {
  const request = new Request(issuer + '/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId,
      client_secret: clientSecret, audience: issuer + '/api', scope: TOKEN_SCOPE }),
    cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(5000),
  });
  let response;
  try { response = await fetchImpl(request); } catch { throw new Error('kinde-erasure-provider-token-unavailable'); }
  try {
    const token = await boundedKindeManagementJson(response, MAX_TOKEN_RESPONSE_BYTES, request.signal);
    // RFC 6749 token types are case-insensitive: Kinde may return "bearer".
    if (typeof token?.token_type !== 'string' || token.token_type.toLowerCase() !== 'bearer'
      || !Number.isSafeInteger(token.expires_in)
      || token.expires_in < 60 || typeof token.access_token !== 'string' || token.access_token.length > 8192
      || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token.access_token)) {
      throw new Error('invalid-token');
    }
    // Kinde documents the granted permissions in the signed Management
    // JWT. The token response's optional scope field alone is not proof.
    // Use the Management API audience (/api), not its REST path (/api/v1).
    const audience = issuer + '/api';
    const keys = keySet ?? createRemoteJWKSet(new URL(issuer + '/.well-known/jwks'), {
      timeoutDuration: 3000, cooldownDuration: 30000, cacheMaxAge: 600000,
    });
    const { payload } = await jwtVerify(token.access_token, keys, {
      issuer, audience, algorithms: ['RS256'], clockTolerance: 5,
    });
    const now = Math.floor(Date.now() / 1000);
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (payload.azp !== clientId || audiences.length !== 1 || audiences[0] !== audience
      || !Array.isArray(payload.gty) || payload.gty.length !== 1 || payload.gty[0] !== 'client_credentials'
      || payload.org_code !== undefined || !exactManagementScopes(payload.scope)
      // Kinde may leave this optional field empty; the signed claim above decides.
      || (Object.hasOwn(token, 'scope') && token.scope !== '' && !exactManagementScopes(token.scope))
      || !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp)
      || payload.iat > now + 5 || payload.exp <= now || payload.exp <= payload.iat
      || request.signal.aborted) throw new Error('invalid-token');
    return token.access_token;
  } catch { throw new Error('kinde-erasure-provider-token-unavailable'); }
}

/**
 * Build the Management dependency without contacting Kinde. Credential exchange is
 * lazy: the runner must first prove app erasure and claim the owner's lease.
 * The scheduled entry point additionally requires two independent opt-ins,
 * kept as Worker variables outside the repository manifest.
 * @param {any} env
 * @param {typeof fetch} [fetchImpl]
 * @param {((header: import('jose').JWSHeaderParameters, token: import('jose').FlattenedJWSInput) => Promise<CryptoKey | Uint8Array>) | undefined} [keySet]
 */
export async function createKindeErasureProviderRuntime(env, fetchImpl = fetch, keySet) {
  const issuer = env?.KINDE_ISSUER;
  const clientId = env?.KINDE_MANAGEMENT_CLIENT_ID;
  const clientSecret = env?.KINDE_MANAGEMENT_CLIENT_SECRET;
  if (!validKindeIssuer(issuer) || !MANAGEMENT_HOST.test(new URL(issuer).hostname)
    || typeof fetchImpl !== 'function'
    || typeof clientId !== 'string' || clientId.length < 1 || clientId.length > 256
    || !/^[A-Za-z0-9._~-]+$/.test(clientId)
    || typeof clientSecret !== 'string' || clientSecret.length < 16 || clientSecret.length > 1024
    || typeof env?.KINDE_ERASURE_KEY_B64 !== 'string') {
    throw new Error('kinde-erasure-provider-config-unavailable');
  }
  let codec;
  try { codec = await createKindeErasureKeyring(issuer, env, false); }
  catch { throw new Error('kinde-erasure-provider-config-unavailable'); }
  return { issuer, codec, fetchImpl,
    accessToken: () => scopedManagementToken({ issuer, clientId, clientSecret, fetchImpl, keySet }) };
}
