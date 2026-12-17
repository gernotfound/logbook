import { type ReactNode } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { useKindeAccountSession } from './useKindeAccountSession';
import { KindeAccountSessionContext, type KindeAccountMode } from './kindeAccountSessionContext';

/** One observer for either view; selecting the account flow is not a grant.
 * P4 fitness requires a verified session, consent, owner and a ready vault,
 * not a replica registration. */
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
