import { D1_NOW_MS } from '../sql/d1-time.mjs';

export const INVITE_PATH = '/api/auth/invite';
export const INVITE_HEADER = 'x-logbook-invite-code';
export const INVITE_COOKIE = '__Host-logbook_invite';
// Crockford Base32: no I, L, O or U, so a code survives being read aloud.
export const INVITE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE = /^[0-9A-HJKMNP-TV-Z]{12}$/;
const COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

/** Accept what a person may type: lower case, spaces, dashes, O/I/L.
 * @param {unknown} value */
export function normalizeInviteCode(value) {
  if (typeof value !== 'string' || value.length > 40) return null;
  const code = value.toUpperCase().replace(/[\s-]/g, '').replaceAll('O', '0').replace(/[IL]/g, '1');
  return CODE.test(code) ? code : null;
}

/** @param {string} code Normalized code. */
export async function inviteCodeHash(code) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('thelogbook:invite-code:v1:' + code));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The host-only cookie holds the code itself, so a revocation is effective at
 * the next server check without a second credential to track.
 * @param {Request} request */
export async function requestInviteHash(request) {
  const header = request.headers.get('cookie');
  if (!header || header.length > 4096) return null;
  const values = header.split(';').map(value => value.trim())
    .filter(value => value.startsWith(INVITE_COOKIE + '='));
  const code = values.length === 1 ? values[0].slice(INVITE_COOKIE.length + 1) : '';
  return CODE.test(code) ? inviteCodeHash(code) : null;
}

/** @param {any} db @param {string | null} hash */
export async function inviteIsOpen(db, hash) {
  if (hash === null) return false;
  const row = await db.withSession('first-primary').prepare(`
    SELECT 1 AS open FROM invite_codes WHERE code_hash = ? AND revoked_at_ms IS NULL
      AND (uid IS NULL OR EXISTS (
        SELECT 1 FROM auth_principals p WHERE p.uid = invite_codes.uid AND p.status != 'deleted'))
  `).bind(hash).first();
  return row?.open === 1;
}

/**
 * Opens the entry page. A linked code still works, so its owner can enter on
 * another device; accountAcceptsInvite then admits only that account.
 * @param {any} db @param {Request} request
 * @returns {Promise<string | null>} Set-Cookie value, or null for an unusable code.
 */
export async function enterInvite(db, request) {
  const code = normalizeInviteCode(request.headers.get(INVITE_HEADER));
  if (code === null) return null;
  const hash = await inviteCodeHash(code);
  if (!await inviteIsOpen(db, hash)) return null;
  const marked = await db.withSession('first-primary').prepare(`
    UPDATE invite_codes SET first_entered_at_ms = ${D1_NOW_MS}
    WHERE code_hash = ? AND first_entered_at_ms IS NULL AND revoked_at_ms IS NULL
  `).bind(hash).run();
  if (marked?.success !== true) throw new Error('invite-unavailable');
  return INVITE_COOKIE + '=' + code + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + COOKIE_MAX_AGE_SECONDS;
}

/**
 * First statement of the admission transaction. It links the code only when it
 * is free and the account has none; an account already admitted needs no write.
 * @param {any} session @param {string} uid @param {string | null} hash
 */
export function linkInviteStatement(session, uid, hash) {
  return session.prepare(`
    UPDATE invite_codes SET uid = ?, linked_at_ms = ${D1_NOW_MS}
    WHERE code_hash = ? AND uid IS NULL AND revoked_at_ms IS NULL
      AND NOT EXISTS (SELECT 1 FROM invite_codes WHERE uid = ?)
      AND NOT EXISTS (SELECT 1 FROM auth_principals WHERE uid = ? AND status != 'active')
  `).bind(uid, hash, uid, uid);
}

/**
 * Final check on every sign-in, also for an account admitted long ago: the
 * account has its code, and the code shown by this browser is still valid and
 * not someone else's. A free code is accepted, without being spent, so that a
 * person who lost theirs can come back with a new one.
 * @param {any} session @param {string} uid @param {string | null} hash
 */
export async function accountAcceptsInvite(session, uid, hash) {
  const row = await session.prepare(`
    SELECT 1 AS accepted FROM invite_codes own JOIN invite_codes shown ON shown.code_hash = ?
    WHERE own.uid = ? AND shown.revoked_at_ms IS NULL AND (shown.uid IS NULL OR shown.uid = own.uid)
  `).bind(hash, uid).first();
  return row?.accepted === 1;
}
