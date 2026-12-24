import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, vi } from 'vitest';
import type { ReactNode } from 'react';
import { registerKindeSessionEntryCases } from './kindeSessionEntryCases';
import { registerKindeSessionEpochCases } from './kindeSessionEpochCases';

vi.mock('../../../src/hooks/usePWAInstall', () => ({
    usePWAInstall: vi.fn(() => ({
        isInstallable: false, isIOSInstallable: false, isStandalone: false,
        promptInstall: vi.fn(async () => {}),
    })),
}));

vi.mock('../../../src/lib/db/guestLocalPurge', () => ({ purgeGuestLocalData: vi.fn(async () => {}) }));
vi.mock('../../../src/lib/auth/kindeCandidateIdentity', () => ({
    readKindeCandidateIdentity: vi.fn(),
}));
vi.mock('../../../src/lib/auth/kindeCandidateClient', async importOriginal => ({
    ...await importOriginal<typeof import('../../../src/lib/auth/kindeCandidateClient')>(),
    readKindeCandidateAccess: vi.fn(),
    observePinnedKindeFitnessAccess: vi.fn(),
    revokeKindeCandidateSession: vi.fn(async () => {}),
    submitKindeHostedSignIn: vi.fn(),
}));

import { GuestOnlyAuthProvider } from '../../../src/contexts/GuestOnlyAuthProvider';
import { KindeAccountSessionProvider } from '../../../src/contexts/auth/KindeAccountSessionProvider';
import { useKindeAccountSession } from '../../../src/contexts/auth/useKindeAccountSession';
import { useSharedKindeAccountSession } from '../../../src/contexts/auth/kindeAccountSessionContext';
import { KindeAccountEntry } from '../../../src/components/UI/KindeAccountEntry';
import { readKindeCandidateIdentity } from '../../../src/lib/auth/kindeCandidateIdentity';
import {
    observePinnedKindeFitnessAccess, readKindeCandidateAccess, revokeKindeCandidateSession, submitKindeHostedSignIn,
} from '../../../src/lib/auth/kindeCandidateClient';
import { activateGuestSession, GUEST_SESSION_KEY } from '../../../src/lib/sync/session';
import { useAuth } from '../../../src/hooks/useAuth';
import { usePWAInstall } from '../../../src/hooks/usePWAInstall';

const uid = 'k_' + 'A'.repeat(43);
const readyPrincipal = { uid, fenceEpoch: 1, healthConsentRevision: 1, emailVerified: true };
const verified = {
    kind: 'email-verified' as const,
    principal: { uid, fenceEpoch: 1, healthConsentRevision: 0, emailVerified: true },
};
let csrf = 'A'.repeat(43);
const host = ({ children }: { children: ReactNode }) => (
    <GuestOnlyAuthProvider>
        <KindeAccountSessionProvider>{children}</KindeAccountSessionProvider>
    </GuestOnlyAuthProvider>
);

function Observer() {
    const session = useSharedKindeAccountSession();
    const { isGuest } = useAuth();
    return <output data-testid="kinde-presence">{[
        session?.view.phase ?? 'missing', isGuest ? 'local-guest' : 'not-guest',
    ].join('|')}</output>;
}

beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('logbook_invite_entered', 'true');
    csrf = 'A'.repeat(43);
    vi.spyOn(document, 'cookie', 'get').mockImplementation(() => '__Host-logbook_csrf=' + csrf);
    vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'signed-out' });
    vi.mocked(usePWAInstall).mockReturnValue({
        isInstallable: false, isIOSInstallable: false, isStandalone: false,
        promptInstall: vi.fn(async () => {}),
    });
    vi.mocked(readKindeCandidateAccess).mockReset();
    vi.mocked(observePinnedKindeFitnessAccess).mockResolvedValue({ kind: 'changed' });
    vi.mocked(revokeKindeCandidateSession).mockResolvedValue();
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.resetAllMocks();
});

function createKindeSessionContext() {
    return {
        uid, readyPrincipal, verified, host, Observer,
        readKindeCandidateIdentity, readKindeCandidateAccess,
        revokeKindeCandidateSession, submitKindeHostedSignIn,
        usePWAInstall, KindeAccountEntry,
        useKindeAccountSession,
        activateGuestSession, GUEST_SESSION_KEY,
        setCsrf: (value: string) => { csrf = value; },
    };
}
export type KindeSessionContext = ReturnType<typeof createKindeSessionContext>;

describe('React Kinde session boundary never promotes identity into fitness', () => {
    const context = createKindeSessionContext();
    registerKindeSessionEntryCases(context);
    registerKindeSessionEpochCases(context);
});
