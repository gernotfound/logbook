import { describe, expect, it, vi } from 'vitest';
import { readKindeDeletionStatus } from '../../../cloudflare/auth/kinde-deletion-status.mjs';

const url = 'https://thelogbook.me/api/auth/kinde/deletion/status';

describe('Kinde receipt status: retired device credentials cannot substitute the browser capability', () => {
  it.each([
    { title: 'missing receipt', cookie: null },
    { title: 'invalid format', cookie: '__Host-logbook_delete_receipt=not-valid' },
    { title: 'duplicate receipts', cookie: '__Host-logbook_delete_receipt=abc; __Host-logbook_delete_receipt=def' },
    { title: 'oversized cookie', cookie: 'a'.repeat(4097) },
  ])('does not read D1 for $title', async ({ cookie }) => {
    const db = { withSession: vi.fn() };
    const recovery = { withSession: vi.fn() };
    const headers: Record<string, string> = {
      'x-account-deletion-device': 'retired-device-credential',
      'x-account-deletion-uid': 'victim',
      'x-account-deletion-receipt': 'forged-receipt',
    };
    if (cookie) headers.cookie = cookie;
    const response = await readKindeDeletionStatus(new Request(url, { headers }), db, recovery, 1);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'deletion-receipt-not-found' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(db.withSession).not.toHaveBeenCalled();
    expect(recovery.withSession).not.toHaveBeenCalled();
  });
});
