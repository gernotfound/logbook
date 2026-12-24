import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AuthContext, type AuthContextType } from './AuthContextDef';
import { GUEST_KEY, useGuestLogin } from './auth/useGuestLogin';
import { logoutActiveGuestSession } from './auth/logoutActiveGuestSession';
import { purgeGuestLocalData } from '../lib/db/guestLocalPurge';
import { assertNoOrphanedGuestKindeHandoff } from '../lib/auth/guestKindeLifecycleSafety';
import { useAppStore } from '../store/useAppStore';
import { useDialogStore } from '../store/useDialogStore';
import {
    GUEST_REVOCATION_KEY, GUEST_SESSION_KEY, invalidateSession, isActiveGuestSession,
} from '../lib/sync/session';
import { readBrowserValueStrict } from '../lib/sync/browserStorage';
import { cancelLocalVaultReadiness } from '../lib/sync/secureArchiveUnlockFlow';
import { lockVault } from '../lib/sync/secureArchiveSession';

function readActiveLocalGuest(): boolean {
    return readBrowserValueStrict(GUEST_KEY) === 'true'
        && readBrowserValueStrict(GUEST_REVOCATION_KEY) === null
        && isActiveGuestSession();
}

/**
 * This provider manages only the device-scoped guest. The authenticated P4
 * account realm is handled separately by KindeAccountSessionProvider.
 */
export function GuestOnlyAuthProvider({ children }: { children: ReactNode }) {
    const [initialGuest] = useState(readActiveLocalGuest);
    const [isGuest, setIsGuest] = useState(initialGuest);
    const isGuestRef = useRef(initialGuest);
    const authRunRef = useRef(0);
    const logoutBusy = useRef(false);
    const setUserData = useAppStore(state => state.setUserData);
    const setSaveError = useAppStore(state => state.setSaveError);

    useEffect(() => {
        const reconcile = () => {
            if (!isGuestRef.current || isActiveGuestSession()) return;
            // A remote tab's revocation cannot promote an old realm's snapshot
            // into a newly activated guest generation.
            authRunRef.current += 1;
            cancelLocalVaultReadiness('guest');
            useDialogStore.getState().cancelAll();
            lockVault('guest');
            invalidateSession();
            isGuestRef.current = false;
            setIsGuest(false);
            useAppStore.getState().resetStore();
        };
        const onStorage = (event: StorageEvent) => {
            // Storage.clear() notifies other tabs with key=null; the guest's
            // session proof may have disappeared without a per-key event.
            if (event.key === null || [GUEST_KEY, GUEST_SESSION_KEY, GUEST_REVOCATION_KEY].includes(event.key)) {
                reconcile();
            }
        };
        const onVisible = () => {
            if (document.visibilityState === 'visible') reconcile();
        };
        window.addEventListener('storage', onStorage);
        window.addEventListener('focus', reconcile);
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            authRunRef.current += 1;
            window.removeEventListener('storage', onStorage);
            window.removeEventListener('focus', reconcile);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, []);

    const loginAsGuest = useGuestLogin({
        authRunRef, isGuestRef, setIsGuest,
        setUserData, setSaveError,
        purgeGuest: purgeGuestLocalData,
        guardGuestActivation: assertNoOrphanedGuestKindeHandoff,
    });

    const logout = useCallback(async (options?: { mode: 'normal' | 'force'; skipConfirm?: boolean }) => {
        if (logoutBusy.current) return;
        logoutBusy.current = true;
        try {
            if (isGuestRef.current && !isActiveGuestSession()) {
                // Do not purge an archive revoked or replaced by another tab.
                authRunRef.current += 1;
                cancelLocalVaultReadiness('guest');
                lockVault('guest');
                invalidateSession();
                useDialogStore.getState().cancelAll();
                isGuestRef.current = false;
                setIsGuest(false);
                useAppStore.getState().resetStore();
                return;
            }
            if (!isActiveGuestSession()) return;
            await logoutActiveGuestSession({
                skipConfirm: options?.skipConfirm,
                isGuestRef, setIsGuest,
                purgeGuest: purgeGuestLocalData,
            });
        } finally {
            logoutBusy.current = false;
        }
    }, []);

    const value = useMemo<AuthContextType>(() => ({ isGuest, loginAsGuest, logout }), [isGuest, loginAsGuest, logout]);

    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
