import { describe, expect, it, vi } from 'vitest';
import consentWorker from '../../cloudflare/api/consent-worker.mjs';

const origin = 'https://thelogbook.me';

describe('Kinde/D1 consent boundary after retirement of Hosting consent Function', () => {
  it('refuses the old path before touching auth or storage', async () => {
    const read = vi.fn();
    const auth = vi.fn();
    const response = await consentWorker.fetch(
      new Request(origin + '/api/health-consent', { method: 'POST', headers: { origin } }),
      { API_ORIGIN: origin, DB: { prepare: read }, AUTH_GATE: { fetch: auth } },
    );
    expect(response.status).toBe(404);
    expect(read).not.toHaveBeenCalled();
    expect(auth).not.toHaveBeenCalled();
  });

  it('requires a POST on the private consent status path', async () => {
    const read = vi.fn();
    const auth = vi.fn();
    const response = await consentWorker.fetch(new Request(origin + '/v1/consent/status'), {
      API_ORIGIN: origin, DB: { prepare: read }, AUTH_GATE: { fetch: auth },
    });
    expect(response.status).toBe(404);
    expect(read).not.toHaveBeenCalled();
    expect(auth).not.toHaveBeenCalled();
  });

  it('never invents active consent when the trusted identity gate is absent', async () => {
    const read = vi.fn();
    const response = await consentWorker.fetch(new Request(origin + '/v1/consent/status', {
      method: 'POST', headers: { origin },
    }), {
      API_ORIGIN: origin, DB: { prepare: read }, AUTH_GATE: null,
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toHaveProperty('error', 'unavailable');
    expect(read).not.toHaveBeenCalled();
  });
});
