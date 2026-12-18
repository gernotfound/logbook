import { vi } from 'vitest';

export interface TestAccountUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  emailVerified: boolean;
  providerData: Array<{ providerId: string }>;
  getIdToken: (forceRefresh?: boolean) => Promise<string>;
  getIdTokenResult: (forceRefresh?: boolean) => Promise<{ token: string; authTime: string }>;
}

export type User = TestAccountUser;

export interface UserCredential {
  user: TestAccountUser;
  providerId: string;
  operationType: 'signIn';
}

function createUser(options: { email?: string; verified?: boolean; providerId?: 'password' | 'google.com' } = {}): TestAccountUser {
  return {
    uid: 'test-user-id',
    email: options.email ?? 'test@example.com',
    displayName: 'Test User',
    emailVerified: options.verified ?? true,
    providerData: [{ providerId: options.providerId ?? 'password' }],
    getIdToken: vi.fn(async (_forceRefresh?: boolean) => 'test-id-token'),
    getIdTokenResult: vi.fn(async (_forceRefresh?: boolean) => ({ token: 'test-id-token', authTime: new Date().toISOString() })),
  };
}

const listeners = new Set<(user: TestAccountUser | null) => void>();

export const auth = {
  currentUser: createUser() as TestAccountUser | null,
  languageCode: 'it',
  authStateReady: vi.fn(async () => undefined),
  signOut: (_session?: { currentUser: TestAccountUser | null }) => Promise.resolve(),
};

function signIn(options: { email?: string; verified?: boolean; providerId?: 'password' | 'google.com' } = {}): UserCredential {
  const user = createUser(options);
  auth.currentUser = user;
  for (const listener of listeners) listener(user);
  return { user, providerId: options.providerId ?? 'password', operationType: 'signIn' };
}

export function resetTestAccountSession(): void {
  listeners.clear();
  auth.currentUser = createUser();
}

export class GoogleAuthProvider {
  setCustomParameters = vi.fn();
}

export const EmailAuthProvider = {
  credential: vi.fn((email: string, password: string) => ({ email, password })),
};

export const provider = new GoogleAuthProvider();

export function getAuth() {
  return auth;
}

export function initializeAuth(_app?: unknown, _options?: unknown) {
  return auth;
}

export const signInWithPopup = vi.fn(async (..._args: unknown[]) => signIn({ providerId: 'google.com' }));

export const signInWithRedirect = vi.fn((..._args: unknown[]) => undefined);

export const signInWithEmailAndPassword = vi.fn(async (_session: unknown, email = 'test@example.com', _password?: string) => signIn({ email }));

export const createUserWithEmailAndPassword = vi.fn(async (_session: unknown, email = 'test@example.com', _password?: string) => signIn({ email, verified: false }));

export const reauthenticateWithCredential = vi.fn().mockResolvedValue(undefined);
export const reauthenticateWithPopup = vi.fn().mockResolvedValue(undefined);
export const reauthenticateWithRedirect = vi.fn().mockResolvedValue(undefined);
export const reload = vi.fn().mockResolvedValue(undefined);
export const sendEmailVerification = vi.fn().mockResolvedValue(undefined);
export const validatePassword = vi.fn().mockResolvedValue({
  isValid: true,
  meetsMinPasswordLength: true,
  meetsMaxPasswordLength: true,
  containsLowercaseLetter: true,
  containsUppercaseLetter: true,
  containsNumericCharacter: true,
  containsNonAlphanumericCharacter: true,
  passwordPolicy: { customStrengthOptions: { minPasswordLength: 8, maxPasswordLength: 4096 } },
});
export const getRedirectResult = vi.fn().mockResolvedValue(null);

export const signOut = vi.fn(async (session: { currentUser: TestAccountUser | null } = auth) => {
  session.currentUser = null;
  for (const listener of listeners) listener(null);
});
auth.signOut = signOut;

export const onAuthStateChanged = vi.fn((
  session: { currentUser: TestAccountUser | null },
  callback: (user: TestAccountUser | null) => void,
) => {
  listeners.add(callback);
  callback(session.currentUser);
  return () => { listeners.delete(callback); };
});

export const setPersistence = vi.fn().mockResolvedValue(undefined);
export const browserLocalPersistence = {};
export const browserPopupRedirectResolver = { name: 'browser-popup-redirect-resolver' };
export const indexedDBLocalPersistence = {};
