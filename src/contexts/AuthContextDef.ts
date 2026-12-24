import { createContext } from 'react';

type LogoutOptions = { mode: 'normal' | 'force'; skipConfirm?: boolean };

/** Device-local guest session. Kinde accounts have their own session context. */
export interface AuthContextType {
    isGuest: boolean;
    loginAsGuest: (stillCurrent?: () => boolean) => Promise<void>;
    logout: (options?: LogoutOptions) => Promise<void>;
}

export const defaultAuthContext: AuthContextType = {
    isGuest: false,
    loginAsGuest: async () => {},
    logout: async () => {},
};

export const AuthContext = createContext<AuthContextType>(defaultAuthContext);
