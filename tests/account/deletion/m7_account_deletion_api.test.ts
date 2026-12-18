import { describe, expect, it, vi } from 'vitest';
import { routeCandidateFirstPartyApi } from '../../../cloudflare/first-party-api-candidate.mjs';

const origin = 'https://thelogbook.me';

describe('Retired Hosting HTTP routes and Kinde private deletion ingress', () => {
  it.each(['/api/account-deletion', '/api/account-deletion-cron', '/api/health-consent', '/api/health-data-erasure'])(
    'does not forward the former Hosting route %s to either private Worker', async path => {
      const kinde = vi.fn();
      const d1 = vi.fn();
      const env = { APP_ORIGIN: origin, KINDE_HTTP: { fetch: kinde }, D1_API: { fetch: d1 } };
      for (const method of ['GET', 'POST']) {
        const response = await routeCandidateFirstPartyApi(
          new Request(origin + path, { method, headers: { origin } }), env,
        );
        expect(response.status).toBe(404);
        expect(response.headers.get('cache-control')).toContain('no-store');
      }
      expect(kinde).not.toHaveBeenCalled();
      expect(d1).not.toHaveBeenCalled();
    },
  );

  it('can only forward receipt status through the Kinde private service binding', async () => {
    const kinde = vi.fn(async (_request: Request) => new Response(null, {
      status: 404, headers: { 'cache-control': 'no-store' },
    }));
    const d1 = vi.fn();
    const response = await routeCandidateFirstPartyApi(
      new Request(origin + '/api/auth/kinde/deletion/status'),
      { APP_ORIGIN: origin, KINDE_HTTP: { fetch: kinde }, D1_API: { fetch: d1 } },
    );
    expect(response.status).toBe(404);
    expect(kinde).toHaveBeenCalledTimes(1);
    expect(d1).not.toHaveBeenCalled();
    expect(new URL(kinde.mock.calls[0][0].url).pathname).toBe('/api/auth/kinde/deletion/status');
  });
});
