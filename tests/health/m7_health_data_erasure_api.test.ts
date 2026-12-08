import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ verifyHealthErasureStatusRequester: vi.fn() }));
const erasure = vi.hoisted(() => ({
  processHealthDataErasure: vi.fn(),
  readHealthDataErasureStatus: vi.fn(),
  HealthDataErasureConflict: class HealthDataErasureConflict extends Error {},
}));

vi.mock('../../server/accountDeletion/httpAuth', () => ({
  ...auth,
  RequestAuthError: class RequestAuthError extends Error {
    constructor(message: string, public status: number = 401) { super(message); }
  },
}));
vi.mock('../../server/healthConsent/erasure', () => erasure);

import { GET, POST, OPTIONS } from '../../api/health-data-erasure';

const request = (method: string, origin = 'https://thelogbook.web.app') =>
  new Request('https://backend.example/api/health-data-erasure', {
    method, headers: { origin },
  });

describe('Firebase health-erasure legacy receipt API', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    auth.verifyHealthErasureStatusRequester.mockResolvedValue({ uid: 'owner-A' });
    erasure.processHealthDataErasure.mockResolvedValue('complete');
    erasure.readHealthDataErasureStatus.mockResolvedValue({
      status: 'complete', complete: true, localPurgeAuthorized: true,
    });
  });

  it.each([
    { label: 'empty POST', input: request('POST') },
    { label: 'query-selector POST', input: new Request('https://backend.example/api/health-data-erasure?uid=other', {
      method: 'POST', headers: { origin: 'https://thelogbook.web.app' },
    }) },
    { label: 'payload POST', input: new Request('https://backend.example/api/health-data-erasure', {
      method: 'POST', headers: { origin: 'https://thelogbook.web.app' }, body: '{"action":"purge"}',
    }) },
  ])('retired $label returns 405 before identity, storage or job work', async ({ input }) => {
    const response = await POST(input);
    expect(response.status).toBe(405);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('allow')).toBe('GET, OPTIONS');
    expect(await response.json()).toEqual({ error: 'Metodo non disponibile.' });
    expect(auth.verifyHealthErasureStatusRequester).not.toHaveBeenCalled();
    expect(erasure.readHealthDataErasureStatus).not.toHaveBeenCalled();
    expect(erasure.processHealthDataErasure).not.toHaveBeenCalled();
  });

  it('rejects a stalled POST stream without reading it or enqueuing any job', async () => {
    const input = new Request('https://backend.example/api/health-data-erasure', {
      method: 'POST',
      headers: { origin: 'https://thelogbook.web.app' },
      body: new ReadableStream<Uint8Array>({ start() {} }),
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
    const response = await POST(input);
    expect(response.status).toBe(405);
    expect(erasure.readHealthDataErasureStatus).not.toHaveBeenCalled();
    expect(erasure.processHealthDataErasure).not.toHaveBeenCalled();
    await input.body?.cancel();
  });

  it('reads a server-complete receipt but never infers completion from a stale local status', async () => {
    const response = await GET(request('GET'));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: 'complete', complete: true, localPurgeAuthorized: true,
    });
    expect(erasure.readHealthDataErasureStatus).toHaveBeenCalledTimes(2);
    expect(erasure.processHealthDataErasure).not.toHaveBeenCalled();
    expect(auth.verifyHealthErasureStatusRequester).toHaveBeenCalledTimes(1);
  });

  it('denies a complete response without current trusted purge authorization', async () => {
    erasure.readHealthDataErasureStatus.mockResolvedValue({
      status: 'complete', complete: true, localPurgeAuthorized: false,
    });
    const response = await GET(request('GET'));
    expect(response.status).toBe(409);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toHaveProperty('error');
    expect(erasure.processHealthDataErasure).not.toHaveBeenCalled();
  });

  it('rejects a receipt that disappears between GET reads rather than returning an invented success', async () => {
    erasure.readHealthDataErasureStatus
      .mockResolvedValueOnce({ status: 'deleting', complete: false, localPurgeAuthorized: false })
      .mockResolvedValueOnce(null);
    erasure.processHealthDataErasure.mockResolvedValueOnce('pending');
    const response = await GET(request('GET'));
    expect(response.status).toBe(409);
    expect(erasure.readHealthDataErasureStatus).toHaveBeenCalledTimes(2);
    expect(erasure.processHealthDataErasure).toHaveBeenCalledWith('owner-A', expect.any(Number));
  });

  it('returns not-requested when no durable job exists and does not create one', async () => {
    erasure.readHealthDataErasureStatus.mockResolvedValueOnce(null);
    const response = await GET(request('GET'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'not-requested', complete: false });
    expect(erasure.processHealthDataErasure).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'failed', retryable: false, expectedProcess: false },
    { status: 'failed', retryable: true, expectedProcess: true },
    { status: 'deleting', retryable: undefined, expectedProcess: true },
  ])('preserves pending or failed state and retries only authorized jobs: $status $retryable', async ({
    status, retryable, expectedProcess,
  }) => {
    erasure.readHealthDataErasureStatus.mockResolvedValue({
      status, complete: false, localPurgeAuthorized: false,
      ...(retryable === undefined ? {} : { retryable }),
    });
    const response = await GET(request('GET'));
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ status, complete: false });
    expect(erasure.processHealthDataErasure).toHaveBeenCalledTimes(expectedProcess ? 1 : 0);
  });

  it('does not disclose internal worker errors or assert erasure completion', async () => {
    erasure.readHealthDataErasureStatus.mockResolvedValue({
      status: 'deleting', complete: false, localPurgeAuthorized: false,
    });
    erasure.processHealthDataErasure.mockRejectedValueOnce(new Error('provider-internal-private'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await GET(request('GET'));
      expect(response.status).toBe(503);
      expect(JSON.stringify(await response.json())).not.toContain('provider-internal-private');
    } finally { log.mockRestore(); }
  });

  it('derives the GET owner from trusted identity, never from a caller-selected UID', async () => {
    const response = await GET(new Request('https://backend.example/api/health-data-erasure?uid=victim', {
      headers: { origin: 'https://thelogbook.web.app' },
    }));
    expect(response.status).toBe(200);
    expect(erasure.readHealthDataErasureStatus).toHaveBeenCalledWith('owner-A');
    expect(auth.verifyHealthErasureStatusRequester).toHaveBeenCalledOnce();
  });

  it('denies invalid or unavailable session proof before touching any receipt', async () => {
    auth.verifyHealthErasureStatusRequester.mockRejectedValueOnce(new Error('invalid session'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await GET(request('GET'));
      expect(response.status).toBe(503);
      expect(erasure.readHealthDataErasureStatus).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it('rejects disallowed origins on every method before touching status or job', async () => {
    for (const [method, handler] of [['POST', POST], ['GET', GET], ['OPTIONS', OPTIONS]] as const) {
      const response = await handler(request(method, 'https://attacker.example'));
      expect(response.status).toBe(403);
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect(auth.verifyHealthErasureStatusRequester).not.toHaveBeenCalled();
    expect(erasure.readHealthDataErasureStatus).not.toHaveBeenCalled();
    expect(erasure.processHealthDataErasure).not.toHaveBeenCalled();
  });

  it('advertises only the permitted read-only methods with exact-origin CORS', async () => {
    const response = await OPTIONS(request('OPTIONS'));
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://thelogbook.web.app');
    expect(response.headers.get('access-control-allow-methods')).toBe('GET, OPTIONS');
    expect(response.headers.get('access-control-allow-headers')).toContain('x-firebase-appcheck');
    expect(erasure.readHealthDataErasureStatus).not.toHaveBeenCalled();
  });
});
