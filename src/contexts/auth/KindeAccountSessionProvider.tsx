import { type ReactNode } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { useKindeAccountSession } from './useKindeAccountSession';
import { KindeAccountSessionContext, type KindeAccountMode } from './kindeAccountSessionContext';

/** One observer for either view; selecting the account flow is not a grant.
 * Its fitness realm still needs verified consent, owner, vault and replica. */
export function KindeAccountSessionProvider({
    children, mode = 'identity', guestTransferIssuerOrigin,
}: {
    children: ReactNode; mode?: KindeAccountMode; guestTransferIssuerOrigin?: string;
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
        <KindeAccountSessionContext.Provider value={{
            ...session, mode, guestTransferIssuerOrigin: identityOnly ? undefined : guestTransferIssuerOrigin,
        }}>
            {children}
        </KindeAccountSessionContext.Provider>
    );
}
