import { intentFromRow } from '../jobs/kinde-erasure-intent.mjs';
import { requireIndependentAccountErasureDenial } from '../recovery/account-erasure-denials.mjs';

export const DELETION_STATUS_PATH = '/api/auth/kinde/deletion/status';
const RECEIPT_COOKIE = '__Host-logbook_delete_receipt';
const TOKEN = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const MAX_DELETION_RECEIPTS = 16;
const encoder = new TextEncoder();

function response(status, body, binding = null) {
  return Response.json(body, { status, headers: {
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow',
    ...(binding === null ? {} : { 'x-logbook-deletion-receipt-binding': binding }),
  } });
}

function canonicalReceiptToken(token) {
  if (!TOKEN.test(token)) return false;
  try {
    const raw = atob(token.replaceAll('-', '+').replaceAll('_', '/') + '=');
    const encoded = btoa(raw).replaceAll('+', '-').replaceAll('/', '_');
    const unpadded = encoded.endsWith('==') ? encoded.slice(0, -2)
      : encoded.endsWith('=') ? encoded.slice(0, -1) : encoded;
    return raw.length === 32 && unpadded === token;
  } catch { return false; }
}

function receiptTokens(request) {
  const header = request.headers.get('cookie');
  if (!header || header.length > 4096) return null;
  const matches = header.split(';').map(cookie => cookie.trim())
    .filter(cookie => cookie.startsWith(RECEIPT_COOKIE + '='));
  if (matches.length !== 1) return null;
  const tokens = matches[0].slice(RECEIPT_COOKIE.length + 1).split('.');
  if (tokens.length < 1 || tokens.length > MAX_DELETION_RECEIPTS
    || tokens.some(token => !canonicalReceiptToken(token))
    || new Set(tokens).size !== tokens.length) return null;
  return tokens;
}

async function receiptHashOf(token) {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(token));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The session is intentionally NOT an authorization for this read: it is
 * already revoked when the deletion is accepted. Only a browser-held 256-bit
 * capability, hashed at rest, selects the immutable manual intent. Completion
 * additionally needs the independent Recovery denial and terminal SQL proof.
 * This read never advances a job, opens Recovery, or purges device storage.
 */
export async function readKindeDeletionStatus(request, db, recoveryDb, expectedGeneration) {
  const tokens = receiptTokens(request);
  if (!tokens) return response(404, { error: 'deletion-receipt-not-found' });
  if (!db || !recoveryDb || db === recoveryDb
    || !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 1) {
    return response(503, { error: 'deletion-status-unavailable' });
  }
  try {
    const binding = request.headers.get('x-logbook-deletion-receipt-binding');
    const hashes = [];
    for (const token of tokens) hashes.push(await receiptHashOf(token));
    let receiptHash = null;
    if (binding === null) {
      // A later abandoned start must not hide an earlier accepted receipt.
      for (const hash of hashes) {
        const found = await db.withSession('first-primary').prepare(
          'SELECT 1 AS matched FROM kinde_account_erasure_intents WHERE receipt_hash = ? AND reauthenticated_at_ms IS NOT NULL'
        ).bind(hash).first();
        if (found?.matched === 1) { receiptHash = hash; break; }
      }
      if (receiptHash === null) receiptHash = hashes[0];
    } else {
      receiptHash = hashes.find(hash => hash === binding) ?? null;
    }
    if (receiptHash === null) return response(404, { error: 'deletion-receipt-not-found' });
    const row = await db.withSession('first-primary').prepare(`
      SELECT i.*, p.status AS principal_status, p.auth_epoch AS principal_epoch,
        r.uid AS accepted_uid, r.receipt_hash AS accepted_receipt,
        c.completed_at_ms, EXISTS (
          SELECT 1 FROM kinde_erasure_targets t WHERE t.uid = i.uid
        ) AS target_remaining
      FROM kinde_account_erasure_intents i
      JOIN auth_principals p ON p.uid = i.uid
      LEFT JOIN kinde_account_erasure_requests r ON r.uid = i.uid
      LEFT JOIN kinde_account_erasure_completions c ON c.uid = i.uid
      WHERE i.receipt_hash = ? AND i.reauthenticated_at_ms IS NOT NULL
    `).bind(receiptHash).first();
    if (!row) return response(404, { error: 'deletion-receipt-not-found' });
    const intent = intentFromRow(row);
    if (!intent || intent.receiptHash !== receiptHash) throw new Error('invalid-intent');
    const receipt = receiptHash.slice(0, 16);
    if (row.accepted_uid === null) {
      if (row.completed_at_ms !== null || row.principal_status !== 'active'
        || row.principal_epoch !== intent.authEpoch) throw new Error('invalid-unaccepted');
      return response(200, { state: 'recorded', receipt });
    }
    if (row.accepted_uid !== intent.uid || row.accepted_receipt !== receiptHash
      || row.principal_epoch !== intent.authEpoch + 1) throw new Error('invalid-acceptance');
    await requireIndependentAccountErasureDenial(recoveryDb, intent, expectedGeneration);
    if (row.completed_at_ms === null) {
      if (row.principal_status !== 'disabled' || row.target_remaining !== 1) {
        throw new Error('invalid-progress');
      }
      return response(200, { state: 'processing', receipt });
    }
    if (!Number.isSafeInteger(row.completed_at_ms) || row.completed_at_ms <= 0
      || row.principal_status !== 'deleted' || row.target_remaining !== 0) {
      throw new Error('invalid-completion');
    }
    return response(200, { state: 'complete', receipt, completedAtMs: row.completed_at_ms }, binding);
  } catch { return response(503, { error: 'deletion-status-unavailable' }); }
}
