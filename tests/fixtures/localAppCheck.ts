import { vi } from 'vitest';

export type AppCheck = Record<string, never>;
export interface AppCheckTokenResult { token: string }

export const initializeAppCheck = vi.fn((_app?: unknown, _options?: unknown) => ({}));
export class ReCaptchaEnterpriseProvider {
  constructor(readonly siteKey: string) {}
}
export const getToken = vi.fn().mockResolvedValue({ token: 'mock-token' });
export const getLimitedUseToken = vi.fn().mockResolvedValue({ token: 'mock-limited-use-token' });
export const isSupported = vi.fn().mockResolvedValue(true);
