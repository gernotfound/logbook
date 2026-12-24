import { INVITE_COOKIE, inviteCodeHash } from '../../cloudflare/auth/invite-codes.mjs';

/** @param {import('node:sqlite').DatabaseSync} sqlite @param {string} code */
export async function seedInvite(sqlite, code) {
  sqlite.prepare('INSERT INTO invite_codes(code_hash, code_suffix, created_at_ms) VALUES (?, ?, 1) ON CONFLICT DO NOTHING')
    .run(await inviteCodeHash(code), code.slice(8));
}

/** A browser that already accepted an invite code. An explicit invite cookie in
 * the request always wins, so refusals are tested without this shortcut.
 * @param {Request} request @param {string} code */
export function withInvite(request, code) {
  const cookie = request.headers.get('cookie') ?? '';
  if (!/\/api\/auth\/kinde\/(?:start|register|callback)$/.test(new URL(request.url).pathname)
    || cookie.includes(INVITE_COOKIE)) return request;
  const headers = new Headers(request.headers);
  headers.set('cookie', [cookie, INVITE_COOKIE + '=' + code].filter(Boolean).join('; '));
  return new Request(request, { headers });
}
