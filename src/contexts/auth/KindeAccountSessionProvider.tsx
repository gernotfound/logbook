import { type ReactNode } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { useKindeAccountSession } from './useKindeAccountSession';
import { KindeAccountSessionContext, type KindeAccountMode } from './kindeAccountSessionContext';

/** One observer for either view; selecting the account flow is not a grant.
 * Its fitness realm still needs verified consent, owner, vault and replica. */
export function KindeAccountSessionProvider({ children, mode = 'identity' }: {
    children: ReactNode; mode?: KindeAccountMode;
}) {
    const { isGuest } = useAuth();
    const identityOnly = mode === 'identity';
    const session = useKindeAccountSession({
        guestArchivePresent: isGuest,
        identityOnly,
        candidatePreparationEnabled: !identityOnly,
        candidateLifecycleEnabled: !identityOnly,
        candidateActivityEnabled: !identityOnly,
    });
    return (
        <KindeAccountSessionContext.Provider value={{ ...session, mode }}>
            {children}
        </KindeAccountSessionContext.Provider>
    );
}
