import { validKindeIssuer } from '../auth/kinde-owner-id.mjs';
import { createKindeErasureTargetCodec } from './kinde-erasure-target.mjs';

const MANAGEMENT_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.kinde\.com$/;
const TOKEN_SCOPE = 'read:users delete:users';
const MAX_TOKEN_RESPONSE_BYTES = 8192;

async function scopedManagementToken({ issuer, clientId, clientSecret, fetchImpl }) {
  const request = new Request(issuer + '/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId,
      client_secret: clientSecret, audience: issuer + '/api', scope: TOKEN_SCOPE }),
    cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(5000),
  });
  let response;
  try { response = await fetchImpl(request); } catch { throw new Error('kinde-erasure-provider-token-unavailable'); }
  if (response.status !== 200 || response.redirected
    || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
    || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error('kinde-erasure-provider-token-unavailable');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let json = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_TOKEN_RESPONSE_BYTES) throw new Error('invalid-token-size');
      json += decoder.decode(value, { stream: true });
    }
    const token = JSON.parse(json + decoder.decode());
    // Kinde's token endpoint returns the requested scope subset. An M2M
    // credential with extra authority must not enter the deletion worker.
    const scopes = typeof token?.scope === 'string' ? token.scope.split(/\s+/).filter(Boolean) : [];
    if (token?.token_type !== 'Bearer' || !Number.isSafeInteger(token.expires_in)
      || token.expires_in < 60 || scopes.length !== 2
      || !['read:users', 'delete:users'].every(scope => scopes.includes(scope))
      || typeof token.access_token !== 'string' || token.access_token.length > 8192
      || !/^[A-Za-z0-9._~-]+$/.test(token.access_token)) throw new Error('invalid-token');
    return token.access_token;
  } catch { throw new Error('kinde-erasure-provider-token-unavailable'); }
  finally { await reader.cancel().catch(() => {}); }
}

/**
 * Build an entirely dormant Management dependency. Credential exchange is
 * lazy: the runner must first prove app erasure and claim the owner's lease.
 * The scheduled entry point additionally requires two independent opt-ins;
 * neither is present in the Production manifest.
 * @param {any} env
 * @param {typeof fetch} [fetchImpl]
 */
export async function createKindeErasureProviderRuntime(env, fetchImpl = fetch) {
  const issuer = env?.KINDE_ISSUER;
  const clientId = env?.KINDE_MANAGEMENT_CLIENT_ID;
  const clientSecret = env?.KINDE_MANAGEMENT_CLIENT_SECRET;
  const rawKey = env?.KINDE_ERASURE_KEY_B64;
  if (!validKindeIssuer(issuer) || !MANAGEMENT_HOST.test(new URL(issuer).hostname)
    || typeof fetchImpl !== 'function'
    || typeof clientId !== 'string' || clientId.length < 1 || clientId.length > 256
    || !/^[A-Za-z0-9._~-]+$/.test(clientId)
    || typeof clientSecret !== 'string' || clientSecret.length < 16 || clientSecret.length > 1024
    || typeof rawKey !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(rawKey)) {
    throw new Error('kinde-erasure-provider-config-unavailable');
  }
  const bytes = Uint8Array.from(atob(rawKey), char => char.charCodeAt(0));
  if (bytes.length !== 32 || btoa(String.fromCharCode(...bytes)) !== rawKey) {
    bytes.fill(0);
    throw new Error('kinde-erasure-provider-config-unavailable');
  }
  let codec;
  try {
    const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['decrypt']);
    codec = createKindeErasureTargetCodec({ issuer, keyId: env.KINDE_ERASURE_KEY_ID, key });
  } catch { throw new Error('kinde-erasure-provider-config-unavailable'); }
  finally { bytes.fill(0); }
  return { issuer, codec, fetchImpl,
    accessToken: () => scopedManagementToken({ issuer, clientId, clientSecret, fetchImpl }) };
}
