import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { deriveKindeOwnerId, validKindeIssuer, validKindeSubject } from './kinde-owner-id.mjs';
import { D1_NOW_MS } from '../sql/d1-time.mjs';

export const KINDE_DELETION_WEBHOOK_PATH = '/api/auth/kinde/deletion/event';
export const MAX_KINDE_WEBHOOK_BYTES = 32 * 1024;
const MAX_KINDE_WEBHOOK_CHUNKS = 256;
const BODY_READ_IDLE_TIMEOUT_MS = 2_000;
const BODY_READ_TIMEOUT_MS = 15_000;
const MAX_EVENT_AGE_MS = 40 * 60 * 60 * 1000;
const FUTURE_TOLERANCE_MS = 30_000;
const ID = /^event_[A-Za-z0-9_-]{1,128}$/;
const SIGNED_JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.kinde\.com$/;

function response(status) {
  return Response.json(status === 200 ? { ok: true } : { error: 'kinde-event-unavailable' }, {
    status, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow' },
  });
}

function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isSafeInteger(ms) && new Date(ms).toISOString() === value ? ms : null;
}

async function boundedToken(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/jwt'
    || request.headers.has('cookie') || request.headers.has('authorization') || !request.body) return null;
  const length = request.headers.get('content-length');
  if (length !== null && (!/^[0-9]+$/.test(length) || Number(length) > MAX_KINDE_WEBHOOK_BYTES)) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let content = '';
  let size = 0;
  let finished = false;
  let totalTimer;
  const timedOut = Symbol('webhook-body-timeout');
  const totalDeadline = new Promise(resolve => {
    totalTimer = setTimeout(() => resolve(timedOut), BODY_READ_TIMEOUT_MS);
  });
  try {
    for (let chunks = 0; chunks <= MAX_KINDE_WEBHOOK_CHUNKS; chunks += 1) {
      let idleTimer;
      const idleDeadline = new Promise(resolve => {
        idleTimer = setTimeout(() => resolve(timedOut), BODY_READ_IDLE_TIMEOUT_MS);
      });
      let next;
      try {
        next = await Promise.race([reader.read(), idleDeadline, totalDeadline]);
      } finally { clearTimeout(idleTimer); }
      if (next === timedOut) return { status: 503 };
      const { done, value } = next;
      if (done) { finished = true; break; }
      if (chunks === MAX_KINDE_WEBHOOK_CHUNKS) return { status: 400 };
      size += value.byteLength;
      if (size > MAX_KINDE_WEBHOOK_BYTES) return { status: 400 };
      try { content += decoder.decode(value, { stream: true }); }
      catch { return { status: 400 }; }
    }
    if (!finished) return { status: 400 };
    try { content += decoder.decode(); }
    catch { return { status: 400 }; }
    return content.length <= MAX_KINDE_WEBHOOK_BYTES && SIGNED_JWT.test(content)
      ? { token: content } : { status: 400 };
  } catch { return { status: 503 }; }
  finally {
    clearTimeout(totalTimer);
    // A malicious stream can refuse cancellation; never wait for its promise.
    if (!finished) void reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch { /* A timed-out read may still be pending. */ }
  }
}

/**
 * Kinde's signed user.deleted event is independent of the Management DELETE
 * HTTP response. The immutable receipt holds only an event ID and a digest:
 * no raw signed payload, provider subject or user profile survives ingestion.
 * A valid event alone never finishes erasure: the scheduled runner must also
 * verify current owner/Recovery fences, app cleanup, lease and GET absence.
 * @param {Request} request
 * @param {any} db
 * @param {string} issuer
 * @param {((header: import('jose').JWSHeaderParameters, token: import('jose').FlattenedJWSInput) => Promise<CryptoKey | Uint8Array>) | undefined} [keySet]
 */
export async function acceptKindeDeletionWebhook(request, db, issuer, keySet) {
  if (!validKindeIssuer(issuer) || !HOST.test(new URL(issuer).hostname)
    || !db || typeof db.withSession !== 'function') return response(503);
  const result = await boundedToken(request);
  if (!result?.token) return response(result?.status ?? 400);
  const token = result.token;
  try {
    const keys = keySet ?? createRemoteJWKSet(new URL(issuer + '/.well-known/jwks'), {
      timeoutDuration: 3000, cooldownDuration: 30000, cacheMaxAge: 600000,
    });
    let payload;
    try {
      ({ payload } = await jwtVerify(token, keys, { algorithms: ['RS256'] }));
    } catch (error) {
      // A transient JWKS outage or signing-key rotation must be retried by
      // Kinde; a malformed or falsely signed token is rejected permanently.
      const keyUnavailable = error instanceof errors.JWKSTimeout
        || error instanceof errors.JWKSNoMatchingKey
        || error instanceof errors.JWKSInvalid
        || error instanceof errors.JWKSMultipleMatchingKeys
        || error instanceof TypeError;
      return response(keyUnavailable ? 503 : 400);
    }
    if (payload.type !== 'user.deleted' || !ID.test(payload.event_id)
      || !validKindeSubject(payload.data?.user?.id)) return response(400);
    const sent = instant(payload.timestamp);
    const occurred = instant(payload.event_timestamp);
    const now = Date.now();
    if (sent === null || occurred === null || sent < occurred
      || sent < now - MAX_EVENT_AGE_MS || sent > now + FUTURE_TOLERANCE_MS
      || occurred > now + FUTURE_TOLERANCE_MS) return response(400);
    const uid = await deriveKindeOwnerId(issuer, payload.data.user.id);
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(token))), byte => byte.toString(16).padStart(2, '0')).join('');
    const primary = db.withSession('first-primary');
    const existing = await primary.prepare(`
      SELECT uid, event_id, event_at_ms, jwt_sha256
      FROM kinde_account_erasure_provider_events WHERE uid = ? OR event_id = ?
    `).bind(uid, payload.event_id).first();
    // Kinde may sign a new delivery attempt for the same event. The signed,
    // stable event ID, owner and occurrence time are the idempotency identity;
    // keep the first JWT digest as the immutable provider receipt.
    if (existing) return response(existing.uid === uid && existing.event_id === payload.event_id
      && existing.event_at_ms === occurred ? 200 : 503);
    const eligible = await primary.prepare(`
      SELECT p.uid FROM kinde_account_erasure_provider_progress p
      JOIN kinde_account_erasure_requests r ON r.uid = p.uid
      JOIN auth_principals a ON a.uid = p.uid
      JOIN kinde_erasure_targets t ON t.uid = p.uid
      WHERE p.uid = ? AND p.present_at_ms IS NOT NULL AND p.delete_started_at_ms IS NOT NULL
        AND p.delete_started_at_ms <= ? AND a.status = 'disabled'
        AND a.auth_epoch = r.prior_auth_epoch + 1
        AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_completions c WHERE c.uid = p.uid)
    `).bind(uid, occurred).first();
    // Unrelated Kinde users and events predating our DELETE are ignored; this
    // endpoint never creates a decision, owner or disabled principal.
    if (!eligible) return response(200);
    try {
      await primary.prepare(`
        INSERT INTO kinde_account_erasure_provider_events
          (uid, event_id, event_at_ms, jwt_sha256, recorded_at_ms)
        SELECT p.uid, ?, ?, ?, ${D1_NOW_MS}
        FROM kinde_account_erasure_provider_progress p
        JOIN kinde_account_erasure_requests r ON r.uid = p.uid
        JOIN auth_principals a ON a.uid = p.uid
        JOIN kinde_erasure_targets t ON t.uid = p.uid
        WHERE p.uid = ? AND p.present_at_ms IS NOT NULL AND p.delete_started_at_ms <= ?
          AND a.status = 'disabled' AND a.auth_epoch = r.prior_auth_epoch + 1
          AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_completions c WHERE c.uid = p.uid)
          AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_provider_events e WHERE e.uid = p.uid)
      `).bind(payload.event_id, occurred, digest, uid, occurred).run();
    } catch {
      // D1 may have committed despite a lost reply; read the exact receipt.
    }
    const saved = await primary.prepare(`
      SELECT uid, event_id, event_at_ms, jwt_sha256
      FROM kinde_account_erasure_provider_events WHERE uid = ?
    `).bind(uid).first();
    return response(saved?.uid === uid && saved.event_id === payload.event_id
      && saved.event_at_ms === occurred && saved.jwt_sha256 === digest ? 200 : 503);
  } catch { return response(503); }
}
