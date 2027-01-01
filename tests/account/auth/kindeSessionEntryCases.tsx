import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { KINDE_ENDED_SESSION_HINT, matchesKindeEndedSession, rememberKindeEndedSession } from '../../../src/lib/auth/kindeEndedSessionHint';
import { hasKindeSignOutRequest } from '../../../src/lib/auth/kindeSignOutRequest';
import { useDialogStore } from '../../../src/store/useDialogStore';
import { deviceKey, WORKOUT_GRANT_NAME } from '../../../src/lib/sync/deviceStorageKeys';
import type { KindeSessionContext } from './kinde_session_runtime_boundary.test';

export function registerKindeSessionEntryCases(ctx: KindeSessionContext): void {
    const { verified, host, Observer, readKindeCandidateIdentity, readKindeCandidateAccess, revokeKindeCandidateSession, submitKindeHostedSignIn, usePWAInstall, KindeAccountEntry, activateGuestSession, GUEST_SESSION_KEY } = ctx;

    it('offers a deferred PWA install gesture on the signed-out entry without granting fitness', async () => {
        const promptInstall = vi.fn(async () => {});
        vi.mocked(usePWAInstall).mockReturnValue({
            isInstallable: true, isIOSInstallable: false, isStandalone: false, promptInstall,
        });
        render(<KindeAccountEntry identityOnly />, { wrapper: host });
        fireEvent.click(await screen.findByRole('button', { name: 'Installa TheLogBook' }));
        expect(promptInstall).toHaveBeenCalledTimes(1);
        expect(readKindeCandidateIdentity).toHaveBeenCalledTimes(1);
    });
     it('shows the iOS installation instruction without a fake browser prompt', async () => {
        vi.mocked(usePWAInstall).mockReturnValue({
            isInstallable: false, isIOSInstallable: true, isStandalone: false,
            promptInstall: vi.fn(async () => {}),
        });
        render(<KindeAccountEntry identityOnly />, { wrapper: host });
        expect(await screen.findByText(/Aggiungi alla schermata Home/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Installa TheLogBook' })).toBeNull();
    });
    it('opens the legal documents over the entry and returns to the link, leaving a new tab to the browser', async () => {
        render(<KindeAccountEntry identityOnly />, { wrapper: host });
        await screen.findByRole('button', { name: 'Accedi al tuo account' });
        for (const name of ['Informativa sulla privacy', 'Termini e condizioni']) {
            const link = screen.getByRole('link', { name });
            expect(fireEvent.click(link)).toBe(false);
            const dialog = await screen.findByRole('dialog');
            expect(dialog.getAttribute('aria-modal')).toBe('true');
            fireEvent.click(within(dialog).getAllByRole('button', { name: /chiudi/i })[0]);
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
            expect(document.activeElement).toBe(link);
            const leave = (event: Event) => { expect(event.defaultPrevented).toBe(false); event.preventDefault(); };
            document.body.addEventListener('click', leave, { once: true });
            fireEvent.click(link, { ctrlKey: true });
            expect(screen.queryByRole('dialog')).toBeNull();
        }
    });
     it('reuses one live session observation between the runtime and the account entry', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        render(<><Observer /><KindeAccountEntry identityOnly /></>, { wrapper: host });
        await screen.findByText(/Sessione Kinde verificata/);
        expect(screen.getByTestId('kinde-presence').textContent)
            .toBe('identity-verified|not-guest');
        expect(readKindeCandidateIdentity).toHaveBeenCalledTimes(1);
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
        expect(submitKindeHostedSignIn).not.toHaveBeenCalled();
    });
     it('invalidates the shared identity on a replacement cookie without installing an account owner', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValueOnce(verified)
            .mockResolvedValue({ kind: 'signed-out' });
        render(<><Observer /><KindeAccountEntry identityOnly /></>, { wrapper: host });
        await screen.findByText(/Sessione Kinde verificata/);
        ctx.setCsrf('B'.repeat(42) + 'A');
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        await screen.findByRole('button', { name: 'Accedi al tuo account' });
        expect(screen.getByTestId('kinde-presence').textContent)
            .toBe('signed-out|not-guest');
        expect(readKindeCandidateIdentity).toHaveBeenCalledTimes(2);
    });
    it('drops the requested opening screen when another person signs in, not before', async () => {
        const consumed = vi.fn();
        vi.mocked(readKindeCandidateIdentity).mockResolvedValueOnce(verified)
            .mockResolvedValue({ ...verified, principal: { ...verified.principal, uid: 'f'.repeat(verified.principal.uid.length) } });
        render(<KindeAccountEntry identityOnly startupTab="nutrition" onStartupTabConsumed={consumed} />, { wrapper: host });
        await screen.findByText(/Sessione Kinde verificata/);
        expect(consumed).not.toHaveBeenCalled();
        ctx.setCsrf('B'.repeat(42) + 'A');
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        await waitFor(() => expect(consumed).toHaveBeenCalledOnce());
    });
     it('returns to sign-in when the server rejects an unchanged local cookie', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValueOnce(verified)
            .mockResolvedValue({ kind: 'signed-out' });
        render(<><Observer /><KindeAccountEntry identityOnly /></>, { wrapper: host });
        await screen.findByText(/Sessione Kinde verificata/);
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        await screen.findByText('La sessione è terminata. Accedi nuovamente per continuare.');
        expect(screen.getByTestId('kinde-presence').textContent)
            .toBe('signed-out|not-guest');
        expect(revokeKindeCandidateSession).not.toHaveBeenCalled();
    });
    it('keeps the signed-out entry when the press that starts the sign-in also returns the focus', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'signed-out' });
        render(<><Observer /><KindeAccountEntry identityOnly /></>, { wrapper: host });
        const button = await screen.findByRole('button', { name: 'Accedi al tuo account' });
        // The browser reports the focus between the press and the click.
        await act(async () => {
            window.dispatchEvent(new Event('blur'));
            window.dispatchEvent(new Event('focus'));
            window.dispatchEvent(new Event('online'));
        });
        expect(button.isConnected).toBe(true);
        expect(readKindeCandidateIdentity).toHaveBeenCalledTimes(1);
        fireEvent.click(button);
        expect(submitKindeHostedSignIn).toHaveBeenCalledTimes(1);

        // A session opened elsewhere replaces the cookie: that is still observed.
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        ctx.setCsrf('B'.repeat(42) + 'A');
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        await screen.findByText(/Sessione Kinde verificata/);
    });
    it('remembers only a confirmed logout witness, not a credential or a replacement session', async () => {
        vi.stubGlobal('crypto', webcrypto);
        localStorage.removeItem(KINDE_ENDED_SESSION_HINT);
        const csrf = 'A'.repeat(43);
        const { revokeKindeCandidateSession: revoke, KindeCandidateBoundaryError } = await vi.importActual<typeof import('../../../src/lib/auth/kindeCandidateClient')>('../../../src/lib/auth/kindeCandidateClient');
        const request = { expectedCsrfToken: csrf, stillCurrent: () => true, browserCookies: () => '__Host-logbook_csrf=' + csrf };
        const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
        const responses = (first: Response, second: Response) => vi.fn<typeof fetch>().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
        try {
            const lost = responses(reply({ status: 'signed-out' }), reply({ error: 'unavailable' }, 503));
            await expect(revoke({ ...request, send: lost })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(localStorage.getItem(KINDE_ENDED_SESSION_HINT)).toBeNull();
            const ok = responses(reply({ status: 'signed-out' }), reply({ error: 'unauthorized' }, 401));
            await expect(revoke({ ...request, send: ok })).resolves.toBeUndefined();
            const hint = localStorage.getItem(KINDE_ENDED_SESSION_HINT);
            expect(hint).toMatch(/^[a-f0-9]{64}$/);
            expect(hint).not.toContain(csrf);
            await expect(matchesKindeEndedSession(csrf, () => true)).resolves.toBe(true);
            await expect(matchesKindeEndedSession('B'.repeat(42) + 'A', () => true)).resolves.toBe(false);
            await expect(matchesKindeEndedSession(csrf, () => false)).resolves.toBe(false);
        } finally {
            localStorage.removeItem(KINDE_ENDED_SESSION_HINT);
            vi.unstubAllGlobals();
        }
    });

     it('allows only local guest entry after an observed logout when the identity service is unreachable', async () => {
        vi.stubGlobal('crypto', webcrypto);
        try {
            await rememberKindeEndedSession('A'.repeat(43), () => true);
            vi.mocked(readKindeCandidateIdentity).mockRejectedValue(new Error('offline'));
            const { unmount } = render(<KindeAccountEntry identityOnly onLocalGuest={vi.fn(async () => {})} />, { wrapper: host });
            await screen.findByRole('button', { name: /Continua senza account/ });
            expect(readKindeCandidateAccess).not.toHaveBeenCalled();
            unmount();
            ctx.setCsrf('B'.repeat(42) + 'A');
            render(<KindeAccountEntry identityOnly onLocalGuest={vi.fn(async () => {})} />, { wrapper: host });
            await screen.findByRole('button', { name: 'Riprova la verifica' });
            expect(screen.queryByRole('button', { name: /Continua senza account/ })).toBeNull();
        } finally { vi.unstubAllGlobals(); }
    });
     it('keeps the guest archive local and performs no Kinde request while the guest is active', async () => {
        localStorage.setItem('logbook_is_guest', 'true');
        localStorage.setItem(GUEST_SESSION_KEY, 'guest-runtime-session');
        activateGuestSession('guest-runtime-session');
        render(<Observer />, { wrapper: host });
        await waitFor(() => expect(screen.getByTestId('kinde-presence').textContent)
            .toBe('guest-blocked|local-guest'));
        expect(readKindeCandidateIdentity).not.toHaveBeenCalled();
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
    });
     it('uses one session revocation and then publishes only signed-out, never a fitness user', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValueOnce(verified)
            .mockResolvedValue({ kind: 'signed-out' });
        render(<><Observer /><KindeAccountEntry identityOnly /></>, { wrapper: host });
        await screen.findByText(/Sessione Kinde verificata/);
        fireEvent.click(screen.getByRole('button', { name: 'Esci' }));
        await screen.findByRole('button', { name: 'Accedi al tuo account' });
        expect(revokeKindeCandidateSession).toHaveBeenCalledTimes(1);
        expect(revokeKindeCandidateSession).toHaveBeenCalledWith(expect.objectContaining({
            expectedCsrfToken: 'A'.repeat(43),
            stillCurrent: expect.any(Function),
        }));
        expect(readKindeCandidateIdentity).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId('kinde-presence').textContent)
            .toBe('signed-out|not-guest');
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
    });
     it('blocks a second logout while the Kinde session revocation is still pending', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValueOnce(verified)
            .mockResolvedValue({ kind: 'signed-out' });
        let release!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        vi.mocked(revokeKindeCandidateSession).mockImplementationOnce(async () => {
            await pending;
        });
        render(<><Observer /><KindeAccountEntry identityOnly /></>, { wrapper: host });
        await screen.findByText(/Sessione Kinde verificata/);
        const button = screen.getByRole('button', { name: 'Esci' });
        fireEvent.click(button);
        try {
            await waitFor(() => expect(revokeKindeCandidateSession).toHaveBeenCalledTimes(1));
            expect((button as HTMLButtonElement).disabled).toBe(true);
            fireEvent.click(button);
            expect(revokeKindeCandidateSession).toHaveBeenCalledTimes(1);
            expect(screen.getByTestId('kinde-presence').textContent)
                .toBe('identity-verified|not-guest');
        } finally {
            release();
        }
        await screen.findByRole('button', { name: 'Accedi al tuo account' });
        expect(revokeKindeCandidateSession).toHaveBeenCalledTimes(1);
        expect(readKindeCandidateIdentity).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId('kinde-presence').textContent)
            .toBe('signed-out|not-guest');
    });
    it('ends the offline workout permission on sign-out even when the answer is lost', async () => {
        const key = deviceKey(WORKOUT_GRANT_NAME, 'user:k_' + 'A'.repeat(43));
        localStorage.setItem(key, '{}');
        vi.mocked(readKindeCandidateIdentity).mockResolvedValueOnce(verified);
        vi.mocked(revokeKindeCandidateSession).mockRejectedValueOnce(new Error('network'));
        render(<KindeAccountEntry identityOnly />, { wrapper: host });
        const button = await screen.findByRole('button', { name: 'Esci' });
        expect(localStorage.getItem(key)).toBe('{}');
        fireEvent.click(button);
        await waitFor(() => expect(revokeKindeCandidateSession).toHaveBeenCalledTimes(1));
        expect(localStorage.getItem(key)).toBeNull();
    });
    it('says that the copy has left the device after sign-out, not that the session expired', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValueOnce(verified).mockResolvedValue({ kind: 'signed-out' });
        render(<KindeAccountEntry identityOnly />, { wrapper: host });
        fireEvent.click(await screen.findByRole('button', { name: 'Esci' }));
        await screen.findByText('Sei uscito. I dati dell’account sono stati eliminati da questo dispositivo.');
        expect(screen.queryByText(/^La sessione è terminata/)).toBeNull();
        expect(hasKindeSignOutRequest()).toBe(false);
    });
    it('keeps the copy while the outcome is unknown and removes it at the next opening', async () => {
        const draft = 'logbook:v2:user:' + verified.principal.uid + ':sealed:draft:x';
        localStorage.setItem(draft, 'sealed');
        vi.spyOn(useDialogStore.getState(), 'showConfirm').mockResolvedValue(true);
        vi.mocked(readKindeCandidateIdentity).mockResolvedValueOnce(verified).mockResolvedValue({ kind: 'signed-out' });
        vi.mocked(revokeKindeCandidateSession).mockRejectedValueOnce(new Error('network'));
        const opened = render(<KindeAccountEntry identityOnly />, { wrapper: host });
        fireEvent.click(await screen.findByRole('button', { name: 'Esci' }));
        await screen.findByText(/L’uscita non è confermata/);
        expect(localStorage.getItem(draft)).toBe('sealed');
        opened.unmount();
        render(<KindeAccountEntry identityOnly />, { wrapper: host });
        await screen.findByText(/^Sei uscito\. I dati dell’account sono stati eliminati/);
        expect(localStorage.getItem(draft)).toBeNull();
    });
    it('keeps a copy written after sign-out was confirmed and the answer was lost', async () => {
        const draft = 'logbook:v2:user:' + verified.principal.uid + ':sealed:draft:x';
        vi.mocked(readKindeCandidateIdentity).mockResolvedValueOnce(verified).mockResolvedValue({ kind: 'signed-out' });
        vi.mocked(revokeKindeCandidateSession).mockRejectedValueOnce(new Error('network'));
        const opened = render(<KindeAccountEntry identityOnly />, { wrapper: host });
        fireEvent.click(await screen.findByRole('button', { name: 'Esci' }));
        await screen.findByText(/L’uscita non è confermata/);
        localStorage.setItem(draft, 'sealed');
        opened.unmount();
        render(<KindeAccountEntry identityOnly />, { wrapper: host });
        await screen.findByText(/i dati dell’account sono ancora su questo dispositivo/);
        expect(localStorage.getItem(draft)).toBe('sealed');
    });
    it('stays signed in when leaving with unsaved changes is not confirmed', async () => {
        const draft = 'logbook:v2:user:' + verified.principal.uid + ':sealed:draft:x';
        localStorage.setItem(draft, 'sealed');
        const confirm = vi.spyOn(useDialogStore.getState(), 'showConfirm').mockResolvedValue(false);
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        render(<><Observer /><KindeAccountEntry identityOnly /></>, { wrapper: host });
        fireEvent.click(await screen.findByRole('button', { name: 'Esci' }));
        await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining('modifiche non ancora salvate online')));
        expect(revokeKindeCandidateSession).not.toHaveBeenCalled();
        expect(localStorage.getItem(draft)).toBe('sealed');
        expect(screen.getByTestId('kinde-presence').textContent).toBe('identity-verified|not-guest');
    });
    it('removes nothing when a session simply ends', async () => {
        const draft = 'logbook:v2:user:' + verified.principal.uid + ':sealed:draft:x';
        localStorage.setItem(draft, 'sealed');
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'signed-out' });
        render(<KindeAccountEntry identityOnly />, { wrapper: host });
        await screen.findByText(/^La sessione è terminata/);
        expect(localStorage.getItem(draft)).toBe('sealed');
    });
}
