import { existsSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({
  verifyStatusAppCheck: vi.fn(),
  readAuthorizedDeletionJob: vi.fn(),
  progressAndReadStatus: vi.fn(),
}));

vi.mock('../../../server/accountDeletion/httpAuth', () => ({
  RequestAuthError: class RequestAuthError extends Error {
    constructor(message: string, readonly status: number = 401) { super(message); }
  },
  verifyStatusAppCheck: boundary.verifyStatusAppCheck,
  verifyDeletionRequester: vi.fn(),
}));
vi.mock('../../../server/accountDeletion/jobStore', () => ({
  validateUid: (value: unknown) => {
    if (typeof value !== 'string' || value.length === 0 || value.length > 128 || value.includes('/')) {
      throw new Error('Invalid UID');
    }
    return value;
  },
  validateReceipt: (value: unknown) => {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(value)) {
      throw new Error('Invalid receipt');
    }
    return value;
  },
  readAuthorizedDeletionJob: boundary.readAuthorizedDeletionJob,
  createOrRefreshDeletionJob: vi.fn(),
  readDeletionStatus: vi.fn(),
}));
vi.mock('../../../server/accountDeletion/runner', () => ({
  progressAndReadStatus: boundary.progressAndReadStatus,
  processAccountDeletion: vi.fn(),
}));

import { GET } from '../../../api/account-deletion';
import { RequestAuthError } from '../../../server/accountDeletion/httpAuth';

const RECEIPT = 'R'.repeat(43);
const DEVICE_PROOF = 'D'.repeat(43);
const request = (receipt?: string, includeRetiredDevice = false) => new Request('https://backend.example/api/account-deletion', {
  method: 'GET',
  headers: {
    origin: 'https://thelogbook.web.app',
    'x-account-deletion-uid': 'synthetic-owner',
    ...(includeRetiredDevice ? { 'x-account-deletion-device': DEVICE_PROOF } : {}),
    ...(receipt === undefined ? {} : { 'x-account-deletion-receipt': receipt }),
  },
});

describe('retired Firebase device recovery cannot bypass receipt-only deletion status', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    boundary.verifyStatusAppCheck.mockResolvedValue(undefined);
    boundary.readAuthorizedDeletionJob.mockResolvedValue(null);
    boundary.progressAndReadStatus.mockResolvedValue(null);
  });

  it('does not ship the retired Vercel endpoint or the old device credential issuer', () => {
    expect(existsSync('api/account-deletion-device.ts')).toBe(false);
    expect(existsSync('server/accountDeletion/deviceRecovery.ts')).toBe(false);
    expect(existsSync('src/lib/deletionDeviceRecovery.ts')).toBe(false);
  });

  it('rejects a former device recovery header without a durable deletion receipt', async () => {
    const response = await GET(request(undefined, true));
    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(boundary.verifyStatusAppCheck).not.toHaveBeenCalled();
    expect(boundary.readAuthorizedDeletionJob).not.toHaveBeenCalled();
    expect(boundary.progressAndReadStatus).not.toHaveBeenCalled();
  });

  it('rejects a malformed receipt even if the old device credential is well formed', async () => {
    const response = await GET(request('invalid', true));
    expect(response.status).toBe(400);
    expect(boundary.verifyStatusAppCheck).not.toHaveBeenCalled();
    expect(boundary.readAuthorizedDeletionJob).not.toHaveBeenCalled();
  });

  it('rejects a retired device credential even alongside a syntactically valid receipt', async () => {
    const response = await GET(request(RECEIPT, true));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Credenziale di recupero dispositivo non più supportata.' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(boundary.verifyStatusAppCheck).not.toHaveBeenCalled();
    expect(boundary.readAuthorizedDeletionJob).not.toHaveBeenCalled();
    expect(boundary.progressAndReadStatus).not.toHaveBeenCalled();
  });

  it('does not report a deleted owner without an authorized receipt-backed job', async () => {
    const response = await GET(request(RECEIPT));
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: 'Cancellazione non trovata.' });
    expect(boundary.verifyStatusAppCheck).toHaveBeenCalledTimes(1);
    expect(boundary.readAuthorizedDeletionJob).toHaveBeenCalledWith('synthetic-owner', RECEIPT);
    expect(boundary.progressAndReadStatus).not.toHaveBeenCalled();
  });

  it('cannot bypass App Check through the remaining receipt-only recovery path', async () => {
    boundary.verifyStatusAppCheck.mockRejectedValueOnce(new RequestAuthError('App Check invalid.', 403));
    const response = await GET(request(RECEIPT));
    expect(response.status).toBe(403);
    expect(boundary.readAuthorizedDeletionJob).not.toHaveBeenCalled();
    expect(boundary.progressAndReadStatus).not.toHaveBeenCalled();
  });

  it('returns only the actual in-progress job state after successful receipt validation', async () => {
    boundary.readAuthorizedDeletionJob.mockResolvedValueOnce({ uid: 'synthetic-owner', status: 'requested' });
    boundary.progressAndReadStatus.mockResolvedValueOnce({ uid: 'synthetic-owner', status: 'deleting', attempts: 1 });
    const response = await GET(request(RECEIPT));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ uid: 'synthetic-owner', status: 'deleting' });
    expect(boundary.progressAndReadStatus).toHaveBeenCalledTimes(1);
  });
});
