import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  ensureAppCheckProvider,
  initAppCheck,
  isAppCheckFallbackOffline,
  isAppCheckActive,
  getAppCheckStatus,
  getAppCheckToken,
  getLimitedUseAppCheckToken,
  AppCheckLimitedUseTokenError,
  resetAppCheckStateForTesting
} from '../fixtures/firebaseReplica/appCheck';
import * as appCheckSdk from 'firebase/app-check';

describe('AppCheck Initialization & Fallback Behavior', () => {
  const dummyApp: any = { name: '[DEFAULT]', options: {} };

  beforeEach(() => {
    vi.clearAllMocks();
    resetAppCheckStateForTesting();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns disabled fallback when site key is missing', async () => {
    const result = await initAppCheck(dummyApp, { siteKey: '' });

    expect(result.success).toBe(false);
    expect(result.disabled).toBe(true);
    expect(result.appCheck).toBeNull();
    expect(result.isFallbackOffline).toBe(true);
    expect(result.phase).toBe('disabled');
    expect(result.providerInitialized).toBe(false);
    expect(result.tokenAvailable).toBe(false);
    expect(isAppCheckFallbackOffline()).toBe(true);
    expect(isAppCheckActive()).toBe(false);
    expect(result.reason).toBe('Site key not configured');
  });

  it('returns disabled fallback when site key is only whitespace', async () => {
    const result = await initAppCheck(dummyApp, { siteKey: '   ' });

    expect(result.success).toBe(false);
    expect(result.disabled).toBe(true);
    expect(result.appCheck).toBeNull();
    expect(result.isFallbackOffline).toBe(true);
    expect(result.phase).toBe('disabled');
  });

  it('initializes the provider synchronously before token acquisition', () => {
    const mockAppCheckInstance = { app: dummyApp };
    vi.spyOn(appCheckSdk, 'initializeAppCheck').mockReturnValue(mockAppCheckInstance as any);

    const result = ensureAppCheckProvider(dummyApp, { siteKey: 'enterprise-site-key' });

    expect(result.phase).toBe('provider-ready');
    expect(result.providerInitialized).toBe(true);
    expect(result.tokenAvailable).toBe(false);
    expect(result.success).toBe(false);
    expect(appCheckSdk.initializeAppCheck).toHaveBeenCalledOnce();
    expect(isAppCheckActive()).toBe(false);
  });

  it('initializes successfully only after a token is available', async () => {
    const mockAppCheckInstance = { app: dummyApp };
    vi.spyOn(appCheckSdk, 'initializeAppCheck').mockReturnValue(mockAppCheckInstance as any);
    vi.spyOn(appCheckSdk, 'getToken').mockResolvedValue({
      token: 'valid-test-app-check-token'
    });

    const result = await initAppCheck(dummyApp, { siteKey: 'enterprise-site-key' });

    expect(result.success).toBe(true);
    expect(result.disabled).toBe(false);
    expect(result.appCheck).toBe(mockAppCheckInstance);
    expect(result.isFallbackOffline).toBe(false);
    expect(result.phase).toBe('token-ready');
    expect(result.providerInitialized).toBe(true);
    expect(result.tokenAvailable).toBe(true);
    expect(isAppCheckActive()).toBe(true);
    expect(isAppCheckFallbackOffline()).toBe(false);

    const status = getAppCheckStatus();
    expect(status.initialized).toBe(true);
    expect(status.providerInitialized).toBe(true);
    expect(status.hasToken).toBe(true);
    expect(status.tokenAvailable).toBe(true);
    expect(status.tokenError).toBeNull();
    expect(status.phase).toBe('token-ready');
    expect(status.provider).toBe('ReCaptchaEnterpriseProvider');

    const token = await getAppCheckToken();
    expect(token).toBe('valid-test-app-check-token');
  });

  it('does not report App Check healthy when the provider exists but initial token acquisition fails', async () => {
    const mockAppCheckInstance = { app: dummyApp };
    vi.spyOn(appCheckSdk, 'initializeAppCheck').mockReturnValue(mockAppCheckInstance as any);
    vi.spyOn(appCheckSdk, 'getToken').mockRejectedValue(new Error('token unavailable'));

    const result = await initAppCheck(dummyApp, { siteKey: 'enterprise-site-key' });

    expect(result.success).toBe(false);
    expect(result.providerInitialized).toBe(true);
    expect(result.tokenAvailable).toBe(false);
    expect(result.phase).toBe('token-error');
    expect(result.isFallbackOffline).toBe(true);
    expect(result.tokenError).toContain('token unavailable');
    expect(isAppCheckActive()).toBe(false);

    const status = getAppCheckStatus();
    expect(status.providerInitialized).toBe(true);
    expect(status.tokenAvailable).toBe(false);
    expect(status.tokenError).toContain('token unavailable');
    expect(status.phase).toBe('token-error');
  });

  it('retries token acquisition without reinitializing the provider after a transient failure', async () => {
    const mockAppCheckInstance = { app: dummyApp };
    vi.spyOn(appCheckSdk, 'initializeAppCheck').mockReturnValue(mockAppCheckInstance as any);
    vi.spyOn(appCheckSdk, 'getToken')
      .mockRejectedValueOnce(new Error('temporary token failure'))
      .mockResolvedValueOnce({ token: 'recovered-token' });

    const first = await initAppCheck(dummyApp, { siteKey: 'enterprise-site-key' });
    const second = await initAppCheck(dummyApp, { siteKey: 'enterprise-site-key' });

    expect(first.phase).toBe('token-error');
    expect(second.phase).toBe('token-ready');
    expect(second.success).toBe(true);
    expect(second.tokenAvailable).toBe(true);
    expect(appCheckSdk.initializeAppCheck).toHaveBeenCalledOnce();
    expect(appCheckSdk.getToken).toHaveBeenCalledTimes(2);
    expect(isAppCheckActive()).toBe(true);
  });

  it('delegates token freshness to the Firebase SDK on every readiness check', async () => {
    const mockAppCheckInstance = { app: dummyApp };
    vi.spyOn(appCheckSdk, 'initializeAppCheck').mockReturnValue(mockAppCheckInstance as any);
    vi.spyOn(appCheckSdk, 'getToken')
      .mockResolvedValueOnce({ token: 'first-token' })
      .mockResolvedValueOnce({ token: 'sdk-refreshed-token' });

    const first = await initAppCheck(dummyApp, { siteKey: 'enterprise-site-key' });
    const second = await initAppCheck(dummyApp, { siteKey: 'enterprise-site-key' });

    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(second.phase).toBe('token-ready');
    expect(second.tokenAvailable).toBe(true);
    expect(appCheckSdk.getToken).toHaveBeenCalledTimes(2);
  });

  it('marks token acquisition network failures retryable but structural provider states terminal', async () => {
    const mockAppCheckInstance = { app: dummyApp };
    vi.spyOn(appCheckSdk, 'initializeAppCheck').mockReturnValue(mockAppCheckInstance as any);
    vi.spyOn(appCheckSdk, 'getToken').mockRejectedValueOnce(
      Object.assign(new Error('network unavailable'), { code: 'appCheck/fetch-network-error' }),
    );

    const transient = await initAppCheck(dummyApp, { siteKey: 'enterprise-site-key' });
    expect(transient.phase).toBe('token-error');
    expect(transient.retryable).toBe(true);

    resetAppCheckStateForTesting();
    const originalCrypto = window.crypto;
    Object.defineProperty(window, 'crypto', { value: undefined, configurable: true });
    try {
      const unsupported = await initAppCheck(dummyApp, { siteKey: 'enterprise-site-key' });
      expect(unsupported.phase).toBe('unsupported');
      expect(unsupported.retryable).toBe(false);
    } finally {
      Object.defineProperty(window, 'crypto', { value: originalCrypto, configurable: true });
    }
  });

  it('preserves limited-use Firebase diagnostics without poisoning standard token readiness', async () => {
    const mockAppCheckInstance = { app: dummyApp };
    vi.spyOn(appCheckSdk, 'initializeAppCheck').mockReturnValue(mockAppCheckInstance as any);
    vi.spyOn(appCheckSdk, 'getToken').mockResolvedValue({
      token: 'standard-token',
    });
    const firebaseError = Object.assign(new Error('reCAPTCHA assessment failed'), {
      code: 'appCheck/recaptcha-error',
      status: 403,
    });
    vi.spyOn(appCheckSdk, 'getLimitedUseToken').mockRejectedValueOnce(firebaseError);

    await initAppCheck(dummyApp, { siteKey: 'enterprise-site-key' });

    let failure: unknown;
    try {
      await getLimitedUseAppCheckToken();
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(AppCheckLimitedUseTokenError);
    expect(failure).toMatchObject({
      code: 'app-check-limited-use-unavailable',
      firebaseCode: 'appCheck/recaptcha-error',
      status: 403,
      retryable: false,
      cause: firebaseError,
    });

    const status = getAppCheckStatus();
    expect(status.phase).toBe('token-ready');
    expect(status.tokenAvailable).toBe(true);
    expect(isAppCheckActive()).toBe(true);
  });

  it('classifies Firebase initial App Check throttling as retryable', async () => {
    const mockAppCheckInstance = { app: dummyApp };
    vi.spyOn(appCheckSdk, 'initializeAppCheck').mockReturnValue(mockAppCheckInstance as any);
    const firebaseError = Object.assign(new Error('initial throttle'), { code: 'appCheck/initial-throttle' });
    vi.spyOn(appCheckSdk, 'getToken').mockRejectedValueOnce(firebaseError);

    const result = await initAppCheck(dummyApp, { siteKey: 'enterprise-site-key' });

    expect(result.phase).toBe('token-error');
    expect(result.retryable).toBe(true);
    expect(result.error).toBe(firebaseError);
  });

  it('fails closed after a reCAPTCHA assessment quota 429 and recovers only after a fresh valid SDK token', async () => {
    const mockAppCheckInstance = { app: dummyApp };
    vi.spyOn(appCheckSdk, 'initializeAppCheck').mockReturnValue(mockAppCheckInstance as any);
    const expiredQuota = Object.assign(new Error('RESOURCE_EXHAUSTED: assessment quota exceeded'), { status: 429 });
    const getToken = vi.spyOn(appCheckSdk, 'getToken')
      .mockRejectedValueOnce(expiredQuota)
      .mockResolvedValueOnce({ token: 'recovered-after-quota-reset' });

    const blocked = await initAppCheck(dummyApp, { siteKey: 'enterprise-site-key' });
    expect(blocked.phase).toBe('token-error');
    expect(blocked.tokenAvailable).toBe(false);
    expect(blocked.success).toBe(false);
    expect(blocked.retryable).toBe(true);
    expect(isAppCheckFallbackOffline()).toBe(true);

    const recovered = await initAppCheck(dummyApp, { siteKey: 'enterprise-site-key' });
    expect(recovered.success).toBe(true);
    expect(recovered.phase).toBe('token-ready');
    expect(recovered.tokenAvailable).toBe(true);
    expect(isAppCheckFallbackOffline()).toBe(false);
    expect(getToken).toHaveBeenCalledTimes(2);
  });

  it('activates fallback offline mode when site key is provided but environment is unsupported', async () => {
    const originalCrypto = window.crypto;
    Object.defineProperty(window, 'crypto', { value: undefined, configurable: true });
    try {
      const result = await initAppCheck(dummyApp, { siteKey: 'enterprise-site-key' });

      expect(result.success).toBe(false);
      expect(result.disabled).toBe(false);
      expect(result.appCheck).toBeNull();
      expect(result.isFallbackOffline).toBe(true);
      expect(result.phase).toBe('unsupported');
      expect(isAppCheckFallbackOffline()).toBe(true);
      expect(isAppCheckActive()).toBe(false);
    } finally {
      Object.defineProperty(window, 'crypto', { value: originalCrypto, configurable: true });
    }
  });

  it('handles SDK initialization throw gracefully by enabling fallback offline mode', async () => {
    vi.spyOn(appCheckSdk, 'initializeAppCheck').mockImplementation(() => {
      throw new Error('Firebase AppCheck initialization failed');
    });

    const result = await initAppCheck(dummyApp, { siteKey: 'enterprise-site-key' });

    expect(result.success).toBe(false);
    expect(result.disabled).toBe(false);
    expect(result.isFallbackOffline).toBe(true);
    expect(result.phase).toBe('error');
    expect(isAppCheckFallbackOffline()).toBe(true);
    expect(result.reason).toContain('Firebase AppCheck initialization failed');
  });

  it('treats a missing limited-use provider as terminal, including while offline', async () => {
    const previousOnline = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    try {
      await expect(getLimitedUseAppCheckToken()).rejects.toMatchObject({
        code: 'app-check-limited-use-unavailable',
        firebaseCode: 'appcheck/provider-unavailable',
        retryable: false,
      });
    } finally {
      if (previousOnline) Object.defineProperty(navigator, 'onLine', previousOnline);
      else Reflect.deleteProperty(navigator, 'onLine');
    }
  });

  it('distinguishes limited-use transport outages from rejected assessments and empty tokens', async () => {
    vi.spyOn(appCheckSdk, 'initializeAppCheck').mockReturnValue({ app: dummyApp } as any);
    vi.spyOn(appCheckSdk, 'getToken').mockResolvedValue({ token: 'standard-token' });
    const limitedUse = vi.spyOn(appCheckSdk, 'getLimitedUseToken');
    await initAppCheck(dummyApp, { siteKey: 'enterprise-site-key' });

    for (const [sdkError, retryable] of [
      [Object.assign(new Error('network issue'), { code: 'appCheck/fetch-network-error' }), true],
      [Object.assign(new Error('rate limited'), { status: 429 }), true],
      [Object.assign(new Error('server unavailable'), { status: 503 }), true],
      [Object.assign(new Error('assessment rejected'), { code: 'appCheck/recaptcha-error', status: 403 }), false],
      [Object.assign(new Error('empty token'), { code: 'appcheck/empty-token' }), false],
    ] as const) {
      limitedUse.mockRejectedValueOnce(sdkError);
      await expect(getLimitedUseAppCheckToken()).rejects.toMatchObject({
        code: 'app-check-limited-use-unavailable',
        retryable,
        cause: sdkError,
      });
    }
    expect(limitedUse).toHaveBeenCalledTimes(5);
    expect(getAppCheckStatus().phase).toBe('token-ready');
  });

  it('getAppCheckToken returns null when App Check is not initialized', async () => {
    const tokenWithoutInit = await getAppCheckToken();
    expect(tokenWithoutInit).toBeNull();
  });
});