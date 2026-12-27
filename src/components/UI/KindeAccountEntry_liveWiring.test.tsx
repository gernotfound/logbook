import type { ReactNode } from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, defaultAuthContext } from '../../contexts/AuthContextDef';
import { KindeAccountSessionProvider } from '../../contexts/auth/KindeAccountSessionProvider';
import { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { readKindeCandidateIdentity } from '../../lib/auth/kindeCandidateIdentity';
import { KindeCandidateBoundaryError, observePinnedKindeFitnessAccess, readKindeCandidateAccess } from '../../lib/auth/kindeCandidateClient';
import { acceptKindeCandidateInitialConsent } from '../../lib/auth/kindeCandidateConsent';
import { deviceKey, WORKOUT_GRANT_NAME } from '../../lib/sync/deviceStorageKeys';
import { verified, required, confirmed, B, browserWitness, REPLACEMENT_CSRF } from './KindeAccountEntryTestFixture';
import type { KindeDiaryEntryFailure } from './KindeCandidateFitnessPanel';
import { readDiaryRoute, type KindeDiaryNavigation } from '../../lib/reloadNavigation';
import { KindeAccountEntry } from './KindeAccountEntry';

vi.mock('../../lib/auth/kindeCandidateIdentity', () => ({
    readKindeCandidateIdentity: vi.fn(),
}));
vi.mock(import('../../lib/auth/kindeCandidateClient'), async importOriginal => ({
    ...await importOriginal(),
    readKindeCandidateAccess: vi.fn(),
    observePinnedKindeFitnessAccess: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateConsent', () => ({
    acceptKindeCandidateInitialConsent: vi.fn(), acceptKindeCandidateLegalUpdate: vi.fn(),
}));
const deletionNavigation = vi.hoisted(() => ({ prepare: vi.fn(), isCurrent: vi.fn(), request: vi.fn() }));
vi.mock('../../lib/sync/reloadBarrier', () => ({
    prepareForReload: deletionNavigation.prepare,
    isReloadSessionCurrent: deletionNavigation.isCurrent,
}));
vi.mock(import('../../lib/auth/kindeCandidateAccountDeletion'), async importOriginal => ({
    ...await importOriginal(),
    requestKindeCandidateAccountDeletion: deletionNavigation.request,
}));
const managementFixture = vi.hoisted(() => ({ visible: false }));
vi.mock('./KindeCandidateFitnessPanel', () => ({
    KindeCandidateFitnessPanel: ({ management, autoOpenDiary, initialEntryFailure, startupTab, initialNavigation, onNavigationChange, onPauseAutoOpen }: {
        management: { account: ReactNode; privacy: ReactNode; data: ReactNode };
        autoOpenDiary?: boolean; initialEntryFailure?: KindeDiaryEntryFailure; startupTab?: string | null;
        initialNavigation?: KindeDiaryNavigation;
        onNavigationChange?: (navigation: KindeDiaryNavigation) => void;
        onPauseAutoOpen?: (failure?: KindeDiaryEntryFailure) => void;
    }) => (
        <div data-testid="verified-fitness-realm-entry" data-auto-open={String(autoOpenDiary)}
            data-entry-failure={initialEntryFailure ?? ''} data-startup-tab={initialNavigation?.section ?? startupTab ?? ''}
            data-nutrition-tab={initialNavigation?.nutritionTab ?? ''}>
            <button type="button" onClick={() => onNavigationChange?.({ section: 'nutrition',
                nutritionTab: 'archive', lastDiaryTab: 'archive', trainingTab: 'session', dataTab: 'measurements', settings: null })}>Seleziona nutrizione</button>
            <button type="button" onClick={() => onPauseAutoOpen?.('archive')}>Simula archivio non verificato</button>
            {managementFixture.visible ? <>{management.account}{management.privacy}{management.data}</> : null}
        </div>
    ),
}));
vi.mock('../Training/KindeWorkoutSession', () => ({
    KindeWorkoutSession: ({ onRetry }: { onRetry: () => void }) =>
        <button type="button" onClick={onRetry}>Riprova allenamento</button>,
}));
vi.mock('./KindeCandidateWithdrawalPanel', () => ({
    KindeCandidateWithdrawalPanel: () => <div data-testid="candidate-withdrawal" />,
}));
vi.mock('./KindeCandidateShareImportPanel', () => ({
    KindeCandidateShareImportPanel: () => null,
}));

function renderAccount(isGuest = false) {
    return render(
        <AuthContext.Provider value={{ ...defaultAuthContext, isGuest }}>
            <KindeAccountSessionProvider mode="fitness">
                <KindeAccountEntry candidateMode="fitness" candidateActivityEnabled candidateLifecycleEnabled />
            </KindeAccountSessionProvider>
        </AuthContext.Provider>,
    );
}

// The device already accepted an invite code; KindeInviteGate.test.tsx covers it.
beforeEach(() => {
    localStorage.setItem('logbook_invite_entered', 'true');
    sessionStorage.clear();
});

describe('shared Kinde session → candidate account entry', () => {
    it('keeps the default public provider identity-only without a consent or fitness probe', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        render(
            <AuthContext.Provider value={defaultAuthContext}>
                <KindeAccountSessionProvider>
                    <KindeAccountEntry identityOnly />
                </KindeAccountSessionProvider>
            </AuthContext.Provider>,
        );
        await waitFor(() => expect(readKindeCandidateIdentity).toHaveBeenCalledTimes(1));
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
        expect(acceptKindeCandidateInitialConsent).not.toHaveBeenCalled();
        expect(screen.queryByText('Cancellazione account')).toBeNull();
        expect(screen.queryByTestId('verified-fitness-realm-entry')).toBeNull();
    });

    it('keeps the signed-out login controls and the single app heading contract', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'signed-out' });
        renderAccount();
        await screen.findByRole('button', { name: 'Accedi al tuo account' });
        const card = screen.getByRole('main');
        expect(card.id).toBe('auth-kinde-entry');
        expect(card.classList.contains('auth-login-card')).toBe(true);
        expect(card.classList.contains('ui-login-box-1')).toBe(true);
        expect(card.classList.contains('auth-login-card--signed-out')).toBe(true);
        expect(screen.getByRole('heading', { level: 2, name: 'Il tuo diario fitness' })).toBeDefined();
        expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
        await import('./KindeCandidateAccountDeletionPanel');
        await act(async () => {});
        expect(screen.queryByText(/cancellazione/i)).toBeNull();
    });

    it('offers receipt recovery only after a deletion requested from this browser, without a session or automatic request', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'signed-out' });
        const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
            state: 'processing', receipt: 'ab12ab12ab12ab12',
        }, { headers: { 'cache-control': 'no-store' } }));
        vi.stubGlobal('fetch', send);
        try {
            vi.spyOn(document, 'cookie', 'get').mockReturnValue('');
            vi.spyOn(navigator.locks, 'request').mockImplementation((async (_name: string, run: () => unknown) => run()) as never);
            localStorage.setItem('logbook:kinde-account-deletion:v1', JSON.stringify({
                uid: 'k_' + 'A'.repeat(43), receiptBinding: 'ab12'.repeat(16),
            }));
            renderAccount();
            fireEvent.click(await screen.findByText('Stato della cancellazione', { exact: true }));
            expect(send).not.toHaveBeenCalled();
            expect(screen.queryByRole('button', { name: /Conferma la tua identità per cancellare/ })).toBeNull();
            fireEvent.click(screen.getByRole('button', { name: 'Verifica la ricevuta di cancellazione' }));
            await screen.findByText(/La cancellazione dell’account è in corso/);
            expect(send).toHaveBeenCalledOnce();
            expect(send).toHaveBeenCalledWith('/api/auth/kinde/deletion/status', expect.objectContaining({ method: 'GET' }));
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('reads identity and consent exactly once, then requires explicit legal choices', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(required);
        vi.mocked(acceptKindeCandidateInitialConsent).mockResolvedValue(confirmed);
        renderAccount();
        const submit = await screen.findByRole('button', { name: 'Conferma consenso' });
        expect(screen.getByRole('heading', { level: 2, name: 'Il tuo account' })).toBeDefined();
        expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
        const card = screen.getByRole('main');
        expect(card.id).toBe('auth-kinde-entry');
        expect(card.classList.contains('auth-login-card')).toBe(true);
        expect(card.classList.contains('ui-login-box-1')).toBe(true);
        expect(card.classList.contains('auth-login-card--signed-out')).toBe(false);
        expect(submit).toHaveProperty('disabled', true);
        expect(readKindeCandidateIdentity).toHaveBeenCalledTimes(1);
        expect(readKindeCandidateAccess).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('verified-fitness-realm-entry')).toBeNull();

        // Resolve the real lazy guest gate and the existing fitness-panel test
        // double before the consent transition; keep the IndexedDB probe real.
        await import('./KindeCandidateGuestImportProgressGate');
        await import('./KindeCandidateFitnessPanel');
        for (const checkbox of screen.getAllByRole('checkbox')) fireEvent.click(checkbox);
        await act(async () => { fireEvent.click(submit); });
        await screen.findByTestId('verified-fitness-realm-entry');
        expect(screen.getByRole('main').getAttribute('data-fitness-ready')).toBe('true');
        expect(acceptKindeCandidateInitialConsent).toHaveBeenCalledTimes(1);
        expect(readKindeCandidateIdentity).toHaveBeenCalledTimes(1);
    });

    it('keeps only the same-owner recovery route across a foreground session refresh and clears it on account changes', async () => {
        const firstIdentity = { ...verified, principal: { ...verified.principal, healthConsentRevision: 1 } };
        const firstCsrf = browserWitness.csrf;
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(firstIdentity);
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
        render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled autoOpenDiary />);
        const first = await screen.findByTestId('verified-fitness-realm-entry');
        expect(first.getAttribute('data-auto-open')).toBe('true');
        fireEvent.click(screen.getByRole('button', { name: 'Simula archivio non verificato' }));
        expect(first.getAttribute('data-auto-open')).toBe('false');
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        const refreshed = await screen.findByTestId('verified-fitness-realm-entry');
        expect(refreshed).not.toBe(first);
        expect(refreshed.getAttribute('data-entry-failure')).toBe('archive');
        expect(refreshed.getAttribute('data-auto-open')).toBe('false');

        browserWitness.csrf = REPLACEMENT_CSRF;
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            ...firstIdentity, principal: { ...firstIdentity.principal, uid: B },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({
            ...confirmed, principal: { ...confirmed.principal, uid: B },
        });
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        await waitFor(() => expect(screen.getByTestId('verified-fitness-realm-entry').getAttribute('data-auto-open')).toBe('true'));
        expect(screen.getByTestId('verified-fitness-realm-entry').getAttribute('data-entry-failure')).toBe('');

        browserWitness.csrf = firstCsrf;
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(firstIdentity);
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        expect((await screen.findByTestId('verified-fitness-realm-entry')).getAttribute('data-entry-failure')).toBe('');
        expect(screen.getByTestId('verified-fitness-realm-entry').getAttribute('data-auto-open')).toBe('true');
    });

    it('reopens a failed diary when the workout asks to retry its save', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'email-verified', principal: { ...confirmed.principal, emailVerified: true } });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
        render(
            <AuthContext.Provider value={defaultAuthContext}>
                <KindeAccountSessionProvider mode="fitness">
                    <KindeAccountEntry candidateMode="fitness" candidateActivityEnabled candidateLifecycleEnabled autoOpenDiary />
                </KindeAccountSessionProvider>
            </AuthContext.Provider>,
        );
        await screen.findByTestId('verified-fitness-realm-entry');
        fireEvent.click(screen.getByRole('button', { name: 'Simula archivio non verificato' }));
        expect(screen.getByTestId('verified-fitness-realm-entry').dataset).toMatchObject({ autoOpen: 'false', entryFailure: 'archive' });
        await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Riprova allenamento' })); });
        expect((await screen.findByTestId('verified-fitness-realm-entry')).dataset).toMatchObject({ autoOpen: 'true', entryFailure: '' });
    });

    it('uses a neutral loading surface and restores only the same-owner navigation after a trusted foreground check', async () => {
        const firstIdentity = { ...verified, principal: { ...verified.principal, healthConsentRevision: 1 } };
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(firstIdentity);
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
        render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled autoOpenDiary />);
        const first = await screen.findByTestId('verified-fitness-realm-entry');
        fireEvent.click(screen.getByRole('button', { name: 'Seleziona nutrizione' }));

        const continuity = { ...confirmed, sessionDeadline: {
            observedAtMs: Date.now(), expiresAtMs: Date.now() + 60_000,
            requestWallMs: Date.now(), requestMonotonicMs: performance.now(),
        } };
        let finish!: (access: typeof continuity) => void;
        vi.mocked(observePinnedKindeFitnessAccess).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        expect(screen.getByRole('status', { name: 'Caricamento del diario' })).toBeDefined();
        expect(screen.queryByText('Verifica della sessione…')).toBeNull();
        expect(screen.queryByTestId('verified-fitness-realm-entry')).toBeNull();
        await act(async () => { finish(continuity); });
        const refreshed = await screen.findByTestId('verified-fitness-realm-entry');
        expect(observePinnedKindeFitnessAccess).toHaveBeenCalledTimes(1);
        expect(readKindeCandidateIdentity).toHaveBeenCalledTimes(1);
        expect(readKindeCandidateAccess).toHaveBeenCalledTimes(1);
        expect(refreshed).not.toBe(first);
        expect(refreshed.getAttribute('data-startup-tab')).toBe('nutrition');
        expect(refreshed.getAttribute('data-nutrition-tab')).toBe('archive');

        browserWitness.csrf = REPLACEMENT_CSRF;
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            ...firstIdentity, principal: { ...firstIdentity.principal, uid: B },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({
            ...confirmed, principal: { ...confirmed.principal, uid: B },
        });
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        const replacement = await screen.findByTestId('verified-fitness-realm-entry');
        expect(replacement.getAttribute('data-startup-tab')).toBe('');
        expect(replacement.getAttribute('data-nutrition-tab')).toBe('');
    });

    it('reopens the page left before a reload for the same account only, unless a shortcut asks for another', async () => {
        const identity = { ...verified, principal: { ...verified.principal, healthConsentRevision: 1 } };
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(identity);
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
        const load = (startupTab?: string) => render(
            <KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled autoOpenDiary startupTab={startupTab} />);
        const page = async () => (await screen.findByTestId('verified-fitness-realm-entry')).dataset;
        const first = load();
        expect(await page()).toMatchObject({ startupTab: '' });
        fireEvent.click(screen.getByRole('button', { name: 'Seleziona nutrizione' }));
        first.unmount();

        const reloaded = load();
        expect(await page()).toMatchObject({ startupTab: 'nutrition', nutritionTab: 'archive' });
        reloaded.unmount();

        const shortcut = load('training');
        expect(await page()).toMatchObject({ startupTab: 'training', nutritionTab: '' });
        fireEvent.click(screen.getByRole('button', { name: 'Seleziona nutrizione' }));
        shortcut.unmount();

        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'signed-out' });
        const signedOut = load();
        await screen.findByRole('button', { name: 'Accedi al tuo account' });
        // The page is forgotten just after the login screen is committed.
        await waitFor(() => expect(readDiaryRoute()).toBeNull());
        signedOut.unmount();
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(identity);
        const again = load();
        expect(await page()).toMatchObject({ startupTab: '' });
        fireEvent.click(screen.getByRole('button', { name: 'Seleziona nutrizione' }));
        again.unmount();

        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ ...identity, principal: { ...identity.principal, uid: B } });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({ ...confirmed, principal: { ...confirmed.principal, uid: B } });
        load();
        expect(await page()).toMatchObject({ startupTab: '', nutritionTab: '' });
    });

    it('ignores the rewritten workout permission and follows a relevant change with a trusted session observation', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            ...verified, principal: { ...verified.principal, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
        render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled autoOpenDiary />);
        const first = await screen.findByTestId('verified-fitness-realm-entry');
        await act(async () => {
            window.dispatchEvent(new StorageEvent('storage', { key: deviceKey(WORKOUT_GRANT_NAME, 'user:k_' + 'A'.repeat(43)) }));
        });
        expect(screen.getByTestId('verified-fitness-realm-entry')).toBe(first);
        expect(observePinnedKindeFitnessAccess).not.toHaveBeenCalled();
        vi.mocked(observePinnedKindeFitnessAccess).mockResolvedValueOnce({ kind: 'signed-out' });
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'signed-out' });
        await act(async () => {
            window.dispatchEvent(new StorageEvent('storage', { key: 'logbook_is_guest', newValue: 'true' }));
        });
        await screen.findByRole('button', { name: 'Accedi al tuo account' });
        expect(screen.queryByTestId('verified-fitness-realm-entry')).toBeNull();
        expect(observePinnedKindeFitnessAccess).toHaveBeenCalledOnce();
    });

    it('coalesces overlapping foreground events, but rechecks storage changes occurring during the read', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            ...verified, principal: { ...verified.principal, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
        const { result } = renderHook(() => useKindeAccountSession({
            guestArchivePresent: false, identityOnly: false, candidatePreparationEnabled: true, candidateLifecycleEnabled: true,
        }));
        await waitFor(() => expect(result.current.view.phase).toBe('consent-confirmed'));
        const access = { ...confirmed, sessionDeadline: {
            observedAtMs: Date.now(), expiresAtMs: Date.now() + 60_000,
            requestWallMs: Date.now(), requestMonotonicMs: performance.now(),
        } };
        let finish!: (value: typeof access) => void;
        vi.mocked(observePinnedKindeFitnessAccess)
            .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
            .mockResolvedValue(access);
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        expect(result.current.view.phase).toBe('checking');
        await act(async () => {
            document.dispatchEvent(new Event('visibilitychange'));
            window.dispatchEvent(new Event('focus'));
            window.dispatchEvent(new StorageEvent('storage', { key: deviceKey(WORKOUT_GRANT_NAME, 'user:k_' + 'A'.repeat(43)) }));
        });
        expect(observePinnedKindeFitnessAccess).toHaveBeenCalledTimes(1);
        await act(async () => {
            window.dispatchEvent(new StorageEvent('storage', { key: null }));
            window.dispatchEvent(new Event('focus'));
            finish(access);
        });
        await waitFor(() => expect(result.current.view.phase).toBe('consent-confirmed'));
        expect(observePinnedKindeFitnessAccess).toHaveBeenCalledTimes(2);
        expect(readKindeCandidateIdentity).toHaveBeenCalledOnce();
    });

    it('queues a distinct background return during a quiet proof without duplicating notifications', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            ...verified, principal: { ...verified.principal, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
        const { result } = renderHook(() => useKindeAccountSession({
            guestArchivePresent: false, identityOnly: false, candidatePreparationEnabled: true, candidateLifecycleEnabled: true,
        }));
        await waitFor(() => expect(result.current.view.phase).toBe('consent-confirmed'));
        const original = result.current.view;
        let finish!: (retained: boolean) => void;
        const verify = vi.fn<() => Promise<boolean>>()
            .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
            .mockResolvedValue(true);
        const unregister = result.current.registerForegroundContinuity({
            view: original, retain: () => true, verify,
        });
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
        try {
            await act(async () => { window.dispatchEvent(new Event('focus')); });
            expect(verify).toHaveBeenCalledTimes(1);
            await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
            expect(verify).toHaveBeenCalledTimes(1);
            visibility.mockReturnValue('hidden');
            await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
            visibility.mockReturnValue('visible');
            await act(async () => {
                document.dispatchEvent(new Event('visibilitychange'));
                window.dispatchEvent(new Event('focus'));
            });
            expect(verify).toHaveBeenCalledTimes(1);
            await act(async () => { finish(true); });
            await waitFor(() => expect(verify).toHaveBeenCalledTimes(2));
            expect(result.current.view).toBe(original);
            expect(readKindeCandidateIdentity).toHaveBeenCalledOnce();
        } finally { visibility.mockRestore(); unregister(); }
    });

    it('does not revalidate a same-cookie offline focus until connectivity returns', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            ...verified, principal: { ...verified.principal, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
        const { result } = renderHook(() => useKindeAccountSession({
            guestArchivePresent: false, identityOnly: false, candidatePreparationEnabled: true, candidateLifecycleEnabled: true,
        }));
        await waitFor(() => expect(result.current.view.phase).toBe('consent-confirmed'));
        const original = result.current.view;
        const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
        try {
            await act(async () => { window.dispatchEvent(new Event('focus')); });
            expect(result.current.view).toBe(original);
            expect(observePinnedKindeFitnessAccess).not.toHaveBeenCalled();
            online.mockReturnValue(true);
            vi.mocked(observePinnedKindeFitnessAccess).mockResolvedValue({ ...confirmed, sessionDeadline: {
                observedAtMs: Date.now(), expiresAtMs: Date.now() + 60_000,
                requestWallMs: Date.now(), requestMonotonicMs: performance.now(),
            } });
            await act(async () => { window.dispatchEvent(new Event('online')); });
            expect(observePinnedKindeFitnessAccess).toHaveBeenCalledOnce();
            expect(result.current.view.phase).toBe('consent-confirmed');
            expect(result.current.view).not.toBe(original);
        } finally { online.mockRestore(); }
    });

    it('stops on a rate-limited foreground proof without issuing a second identity or consent read', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            ...verified, principal: { ...verified.principal, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
        render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled autoOpenDiary />);
        await screen.findByTestId('verified-fitness-realm-entry');
        vi.mocked(observePinnedKindeFitnessAccess).mockRejectedValueOnce(new KindeCandidateBoundaryError(429));
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        await screen.findByText(/Troppe verifiche della sessione/);
        expect(screen.queryByTestId('verified-fitness-realm-entry')).toBeNull();
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        expect(observePinnedKindeFitnessAccess).toHaveBeenCalledTimes(1);
        expect(readKindeCandidateIdentity).toHaveBeenCalledTimes(1);
        expect(readKindeCandidateAccess).toHaveBeenCalledTimes(1);
    });

    it('does not retain an editor when foreground revalidation loses the session', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            ...verified, principal: { ...verified.principal, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
        render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled autoOpenDiary />);
        await screen.findByTestId('verified-fitness-realm-entry');
        vi.mocked(observePinnedKindeFitnessAccess).mockResolvedValueOnce({ kind: 'signed-out' });
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'signed-out' });
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        await screen.findByRole('button', { name: 'Accedi al tuo account' });
        expect(screen.queryByTestId('verified-fitness-realm-entry')).toBeNull();
        expect(screen.queryByRole('status', { name: 'Caricamento del diario' })).toBeNull();
    });

    it('never collects new health consent for a fitness candidate without the withdrawal capability', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(required);
        render(<KindeAccountEntry candidateMode="fitness" />);
        await screen.findByRole('alert');
        expect(screen.getByText(/revoca e diritti non abilitati/)).toBeDefined();
        expect(screen.queryByRole('button', { name: 'Conferma consenso' })).toBeNull();
        expect(acceptKindeCandidateInitialConsent).not.toHaveBeenCalled();
    });

    it('fails closed without the second lifecycle opt-in on both fitness entry paths', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            ...verified, principal: { ...verified.principal, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
        const shared = render(
            <AuthContext.Provider value={defaultAuthContext}>
                <KindeAccountSessionProvider mode="fitness">
                    <KindeAccountEntry candidateMode="fitness" />
                </KindeAccountSessionProvider>
            </AuthContext.Provider>,
        );
        await screen.findByRole('alert');
        expect(screen.getByText(/gestione della revoca e dei diritti non abilitata/)).toBeDefined();
        expect(screen.queryByTestId('verified-fitness-realm-entry')).toBeNull();
        expect(screen.queryByTestId('candidate-withdrawal')).toBeNull();
        shared.unmount();

        render(<KindeAccountEntry candidateMode="fitness" />);
        await screen.findByRole('alert');
        expect(screen.queryByTestId('verified-fitness-realm-entry')).toBeNull();
        expect(screen.queryByTestId('candidate-withdrawal')).toBeNull();
        expect(screen.getByRole('main').getAttribute('data-fitness-ready')).toBeNull();
    });

    it('keeps withdrawal available with explicit lifecycle opt-in in shared and standalone fitness', async () => {
        managementFixture.visible = true;
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            ...verified, principal: { ...verified.principal, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
        try {
            const shared = render(
                <AuthContext.Provider value={defaultAuthContext}>
                    <KindeAccountSessionProvider mode="fitness">
                        <KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled />
                    </KindeAccountSessionProvider>
                </AuthContext.Provider>,
            );
            await screen.findByTestId('verified-fitness-realm-entry');
            await screen.findByTestId('candidate-withdrawal');
            shared.unmount();

            render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled />);
            await screen.findByTestId('verified-fitness-realm-entry');
            await screen.findByTestId('candidate-withdrawal');
        } finally {
            managementFixture.visible = false;
        }
    });

    it('checks archive durability before sending a deletion request and again before OAuth navigation', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            ...verified, principal: { ...verified.principal, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
        const { result } = renderHook(() => useKindeAccountSession({
            guestArchivePresent: false, identityOnly: false,
            candidatePreparationEnabled: true, candidateLifecycleEnabled: true,
        }));
        await waitFor(() => expect(result.current.view.phase).toBe('consent-confirmed'));

        deletionNavigation.prepare.mockRejectedValueOnce(new Error('archive unreadable'));
        await expect(result.current.startCandidateAccountDeletion(true)).rejects.toThrow('archive unreadable');
        expect(deletionNavigation.request).not.toHaveBeenCalled();

        deletionNavigation.prepare.mockClear().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('write in progress'));
        deletionNavigation.isCurrent.mockReturnValue(true);
        deletionNavigation.request.mockResolvedValue({
            authorizationUrl: 'https://thelogbook.kinde.com/oauth2/auth', receiptBinding: 'a'.repeat(64),
        });
        await expect(result.current.startCandidateAccountDeletion(true)).rejects.toThrow('write in progress');
        expect(deletionNavigation.prepare).toHaveBeenCalledTimes(2);
        expect(deletionNavigation.request).toHaveBeenCalledOnce();
    });

    it('never requests account identity, consent or fitness while a local guest owns the device', async () => {
        renderAccount(true);
        await screen.findByText(/archivio ospite/);
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        expect(readKindeCandidateIdentity).not.toHaveBeenCalled();
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
        expect(acceptKindeCandidateInitialConsent).not.toHaveBeenCalled();
        expect(screen.queryByTestId('verified-fitness-realm-entry')).toBeNull();
    });

    it('does not show health data when the independent D1 gate rejects consent status', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        vi.mocked(readKindeCandidateAccess).mockRejectedValue(new Error('recovery sealed'));
        renderAccount();
        await screen.findByRole('button', { name: 'Riprova la verifica' });
        expect(screen.queryByRole('button', { name: 'Conferma consenso' })).toBeNull();
        expect(screen.queryByTestId('verified-fitness-realm-entry')).toBeNull();
        expect(acceptKindeCandidateInitialConsent).not.toHaveBeenCalled();
        await waitFor(() => expect(readKindeCandidateIdentity).toHaveBeenCalledTimes(1));
    });

    it('does not unlock the archive from verified identity alone', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(required);
        renderAccount();
        await screen.findByRole('button', { name: 'Conferma consenso' });
        expect(screen.queryByTestId('verified-fitness-realm-entry')).toBeNull();
    });
});
