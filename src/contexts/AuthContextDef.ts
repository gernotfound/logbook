import { createContext, type ComponentType } from 'react';
import type { LegacyAuthenticatedPrincipal } from '../lib/auth/legacyAuthenticatedPrincipal';

type LogoutOptions = { mode: 'normal' | 'force'; skipConfirm?: boolean };
type GuestMigrationStatus = 'idle' | 'pending' | 'failed';
export type GuestMigrationPolicy = 'merge' | 'skip';
export type EmailVerificationRefreshResult = 'verified' | 'pending' | 'stale';
export type EmailVerificationSendResult = 'sent' | 'already-verified' | 'stale';

export interface AuthContextType {
    currentUser: LegacyAuthenticatedPrincipal | null;
    loading: boolean;
    isGuest: boolean;
    guestMigrationStatus: GuestMigrationStatus;
    legacyGuestMigrationRecovery: ComponentType<{
        isGuest: boolean;
        retryGuestMigration: (policy?: GuestMigrationPolicy) => Promise<void>;
    }> | null;
    emailVerificationRequired: boolean;
    login: (guestPolicy?: GuestMigrationPolicy) => Promise<void>;
    loginAsGuest: (stillCurrent?: () => boolean) => Promise<void>;
    linkGoogleAccount: (guestPolicy?: GuestMigrationPolicy) => Promise<void>;
    retryGuestMigration: (policy?: GuestMigrationPolicy) => Promise<void>;
    logout: (options?: LogoutOptions) => Promise<void>;
    loginWithEmail: (email: string, pass: string, guestPolicy?: GuestMigrationPolicy) => Promise<void>;
    registerWithEmail: (email: string, pass: string, guestPolicy?: GuestMigrationPolicy, isRequestCurrent?: () => boolean) => Promise<void>;
    resendEmailVerification: () => Promise<EmailVerificationSendResult>;
    refreshEmailVerification: () => Promise<EmailVerificationRefreshResult>;
    continueUnverifiedLocally: () => Promise<void>;
}

export const defaultAuthContext: AuthContextType = {
    currentUser: null,
    loading: false,
    isGuest: false,
    guestMigrationStatus: 'idle',
    legacyGuestMigrationRecovery: null,
    emailVerificationRequired: false,
    login: async () => {},
    loginAsGuest: async () => {},
    linkGoogleAccount: async () => {},
    retryGuestMigration: async () => {},
    logout: async () => {},
    loginWithEmail: async () => {},
    registerWithEmail: async () => {},
    resendEmailVerification: async () => 'stale',
    refreshEmailVerification: async () => 'stale',
    continueUnverifiedLocally: async () => {}
};

export const AuthContext = createContext<AuthContextType>(defaultAuthContext);
