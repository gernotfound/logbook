import { beforeEach, describe, expect, it, vi } from 'vitest';

const admin = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  verifyToken: vi.fn(),
}));

vi.mock('../../../server/accountDeletion/firebaseAdmin', () => ({
  adminAuth: () => ({ verifyIdToken: admin.verifyIdToken }),
  adminAppCheck: () => ({ verifyToken: admin.verifyToken }),
}));

import {
  RequestAuthError,
  verifyDeletionRequester,
  verifyHealthConsentRequester,
  requireVerifiedHealthConsentWrite,
  verifyStatusAppCheck,
} from '../../../server/accountDeletion/httpAuth';

function requesterRequest(): Request {
  return new Request('https://backend.example/api/account-deletion', {
    headers: {
      authorization: 'Bearer id-token',
      'x-firebase-appcheck': 'limited-use-app-check',
    },
  });
}

describe('M7 App Check replay protection for account deletion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    admin.verifyIdToken.mockResolvedValue({
      uid: 'user-a',
      email_verified: true,
      auth_time: Math.floor(Date.now() / 1000),
    });
    admin.verifyToken.mockResolvedValue({ alreadyConsumed: false });
  });

  it('verifies revocation and consumes a limited-use App Check token', async () => {
    await expect(verifyDeletionRequester(requesterRequest())).resolves.toEqual({ uid: 'user-a' });
    expect(admin.verifyIdToken).toHaveBeenCalledWith('id-token', true);
    expect(admin.verifyToken).toHaveBeenCalledWith('limited-use-app-check', { consume: true });
    expect(admin.verifyToken.mock.invocationCallOrder[0])
      .toBeLessThan(admin.verifyIdToken.mock.invocationCallOrder[0]);
  });

  it('verifies identity and exposes the email claim for action-specific consent authorization', async () => {
    const verified = await verifyHealthConsentRequester(requesterRequest());
    expect(verified).toEqual({ uid: 'user-a', emailVerified: true });
    expect(() => requireVerifiedHealthConsentWrite(verified)).not.toThrow();
    admin.verifyIdToken.mockResolvedValueOnce({
      uid: 'user-a', email_verified: false,
      auth_time: Math.floor(Date.now() / 1000),
    });
    const unverified = await verifyHealthConsentRequester(requesterRequest());
    expect(unverified).toEqual({ uid: 'user-a', emailVerified: false });
    expect(() => requireVerifiedHealthConsentWrite(unverified)).toThrow(RequestAuthError);
    expect(() => requireVerifiedHealthConsentWrite(unverified)).toThrow('Indirizzo email non verificato.');
    expect(admin.verifyIdToken).toHaveBeenCalledWith('id-token', true);
    expect(admin.verifyToken).toHaveBeenCalledWith('limited-use-app-check', { consume: true });
  });

  it('fails closed for missing email claims while preserving consent withdrawal and account deletion rights', async () => {
    admin.verifyIdToken.mockResolvedValue({
      uid: 'user-a', auth_time: Math.floor(Date.now() / 1000),
    });
    const identity = await verifyHealthConsentRequester(requesterRequest());
    expect(identity.emailVerified).toBe(false);
    expect(() => requireVerifiedHealthConsentWrite(identity)).toThrow(RequestAuthError);
    await expect(verifyHealthConsentRequester(requesterRequest())).resolves.toEqual({ uid: 'user-a', emailVerified: false });
    await expect(verifyDeletionRequester(requesterRequest())).resolves.toEqual({ uid: 'user-a' });
  });

  it('denies missing App Check headers before revocation-checked Firebase Auth reads', async () => {
    const missingAttestation = new Request('https://backend.example/api/health-data-erasure', {
      headers: { authorization: 'Bearer valid-id-token' },
    });
    await expect(verifyHealthConsentRequester(missingAttestation)).rejects.toMatchObject({
      name: 'RequestAuthError', status: 403,
    });
    await expect(verifyHealthConsentRequester(missingAttestation)).rejects.toMatchObject({
      name: 'RequestAuthError', status: 403,
    });
    await expect(verifyDeletionRequester(missingAttestation)).rejects.toMatchObject({
      name: 'RequestAuthError', status: 403,
    });
    expect(admin.verifyIdToken).not.toHaveBeenCalled();
    expect(admin.verifyToken).not.toHaveBeenCalled();
  });

  it('rejects an already consumed App Check token before consulting Auth', async () => {
    admin.verifyToken.mockResolvedValueOnce({ alreadyConsumed: true });
    await expect(verifyDeletionRequester(requesterRequest())).rejects.toMatchObject({
      name: 'RequestAuthError',
      status: 403,
    });
    expect(admin.verifyIdToken).not.toHaveBeenCalled();
  });

  it('rejects a failed App Check verification without consuming Firebase Auth reads', async () => {
    admin.verifyToken.mockRejectedValueOnce(new Error('invalid limited-use attestation'));
    await expect(verifyHealthConsentRequester(requesterRequest())).rejects.toMatchObject({
      name: 'RequestAuthError',
      status: 403,
    });
    expect(admin.verifyIdToken).not.toHaveBeenCalled();
  });

  it('still verifies revocation after a valid App Check token and never leaks Auth errors', async () => {
    admin.verifyIdToken.mockRejectedValueOnce(new Error('sensitive firebase auth detail'));
    await expect(verifyHealthConsentRequester(requesterRequest())).rejects.toMatchObject({
      name: 'RequestAuthError',
      status: 401,
      message: 'Sessione non valida o revocata. Effettua nuovamente il login.',
    });
    expect(admin.verifyToken).toHaveBeenCalledExactlyOnceWith('limited-use-app-check', { consume: true });
    expect(admin.verifyIdToken).toHaveBeenCalledExactlyOnceWith('id-token', true);
    expect(admin.verifyToken.mock.invocationCallOrder[0])
      .toBeLessThan(admin.verifyIdToken.mock.invocationCallOrder[0]);
  });

  it('uses the same one-time verification for status/recovery calls without Firebase Auth', async () => {
    await expect(verifyStatusAppCheck(new Request('https://backend.example/status', {
      headers: { 'x-firebase-appcheck': 'limited-use-status-token' },
    }))).resolves.toBeUndefined();
    expect(admin.verifyToken).toHaveBeenCalledWith('limited-use-status-token', { consume: true });
    expect(admin.verifyIdToken).not.toHaveBeenCalled();
  });

  it('fails closed when the App Check verifier is unavailable', async () => {
    admin.verifyToken.mockRejectedValueOnce(new Error('upstream unavailable'));
    await expect(verifyStatusAppCheck(new Request('https://backend.example/status', {
      headers: { 'x-firebase-appcheck': 'limited-use-status-token' },
    }))).rejects.toBeInstanceOf(RequestAuthError);
  });

  it('allows consent status/withdraw rights without recent login but only with a non-revoked owner', async () => {
    admin.verifyIdToken.mockResolvedValueOnce({
      uid: 'user-a',
      auth_time: Math.floor(Date.now() / 1000) - 86_400,
    });
    const status = await verifyHealthConsentRequester(requesterRequest());
    expect(status).toEqual({ uid: 'user-a', emailVerified: false });
    expect(() => requireVerifiedHealthConsentWrite(status)).toThrow('Indirizzo email non verificato.');
    expect(admin.verifyIdToken).toHaveBeenCalledWith('id-token', true);
    expect(admin.verifyToken).toHaveBeenCalledWith('limited-use-app-check', { consume: true });
  });

  it('rejects stale authentication for the destructive deletion request even with valid one-time App Check', async () => {
    admin.verifyIdToken.mockResolvedValueOnce({
      uid: 'user-a',
      auth_time: Math.floor(Date.now() / 1000) - 301,
    });
    await expect(verifyDeletionRequester(requesterRequest())).rejects.toMatchObject({
      name: 'RequestAuthError',
      status: 401,
    });
  });
});
