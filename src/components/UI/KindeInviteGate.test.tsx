import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { verified } from './KindeAccountEntryTestFixture';
import { readKindeCandidateIdentity } from '../../lib/auth/kindeCandidateIdentity';
import { submitKindeHostedSignIn } from '../../lib/auth/kindeCandidateClient';
import { KindeAccountEntry } from './KindeAccountEntry';

const ENTERED = 'logbook_invite_entered';

/** Only the invite endpoint uses the network: the shared fixture answers the
 * session observation as signed-out. */
function backend(invite: () => Response) {
    const send = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => invite());
    vi.stubGlobal('fetch', send);
    return { inviteCalls: () => send.mock.calls.filter(([url]) => String(url) === '/api/auth/invite') };
}
const enter = async (code: string) => {
    if (!screen.queryByLabelText('Codice invito')) {
        fireEvent.click(await screen.findByRole('button', { name: 'Crea un account' }));
    }
    fireEvent.change(await screen.findByLabelText('Codice invito'), { target: { value: code } });
    fireEvent.click(screen.getByRole('button', { name: 'Continua' }));
};

beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, '', '/');
});

describe('invite code', () => {
    it('asks for the code only to register, never to sign in or use the guest mode', async () => {
        let status = 403;
        const { inviteCalls } = backend(() => new Response(null, { status }));
        render(<KindeAccountEntry identityOnly onLocalGuest={vi.fn()} />);
        await screen.findByRole('button', { name: 'Accedi al tuo account' });
        expect(screen.queryByLabelText('Codice invito')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Crea un account' }));
        expect(screen.getByLabelText('Codice invito')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Crea account' })).toBeNull();
        expect(screen.getByRole('button', { name: /Continua senza account/ })).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Informativa sulla privacy' })).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Termini e condizioni' })).toBeTruthy();

        await enter('sbagliato');
        expect((await screen.findByRole('alert')).textContent).toContain('Codice non valido');
        expect(localStorage.getItem(ENTERED)).toBeNull();

        status = 204;
        await enter('ABCD-EFGH-JKMN');
        await screen.findByRole('button', { name: 'Crea account' });
        expect(screen.getByRole('button', { name: /Continua senza account/ })).toBeTruthy();
        expect(new Headers(inviteCalls().at(-1)?.[1]?.headers).get('x-logbook-invite-code')).toBe('ABCD-EFGH-JKMN');
        expect(localStorage.getItem(ENTERED)).toBe('true');
    });

    it('sends the code once however many times it is submitted at the same moment', async () => {
        const { inviteCalls } = backend(() => new Response(null, { status: 403 }));
        render(<KindeAccountEntry identityOnly />);
        fireEvent.click(await screen.findByRole('button', { name: 'Crea un account' }));
        const field = screen.getByLabelText<HTMLInputElement>('Codice invito');
        fireEvent.change(field, { target: { value: 'ABCD-EFGH-JKMN' } });
        act(() => { for (let press = 0; press < 20; press++) field.form?.requestSubmit(); });
        await screen.findByRole('alert');
        expect(inviteCalls()).toHaveLength(1);

        await enter('ABCD-EFGH-JKMP');
        await waitFor(() => expect(inviteCalls()).toHaveLength(2));
    });

    it.each([[429, 'Troppi tentativi'], [503, 'Controlla la connessione']])(
        'does not call a %i answer an invalid code', async (status, text) => {
            backend(() => new Response(null, { status }));
            render(<KindeAccountEntry identityOnly />);
            await enter('ABCD-EFGH-JKMN');
            expect((await screen.findByRole('alert')).textContent).toContain(text);
        });

    it('never sends characters that cannot belong to a code', async () => {
        const { inviteCalls } = backend(() => new Response(null, { status: 204 }));
        render(<KindeAccountEntry identityOnly />);
        await enter('codice è');
        expect((await screen.findByRole('alert')).textContent).toContain('Codice non valido');
        expect(inviteCalls()).toHaveLength(0);
    });

    it('asks again after a server refusal and removes the reason from the address', async () => {
        localStorage.setItem(ENTERED, 'true');
        window.history.replaceState(null, '', '/?invito=non-associato&tab=training');
        backend(() => new Response(null, { status: 204 }));
        render(<KindeAccountEntry identityOnly />);
        expect((await screen.findByRole('alert')).textContent).toContain('non esiste ancora un account TheLogBook');
        await waitFor(() => expect(window.location.search).toBe('?tab=training'));
        expect(localStorage.getItem(ENTERED)).toBeNull();
        await enter('ABCD-EFGH-JKMN');
        const login = await screen.findByRole('button', { name: 'Accedi al tuo account' });
        // Both buttons are on screen: only signing in completes the refused identity.
        expect(screen.getByText(/^Codice accettato/)).toBeTruthy();
        fireEvent.click(login);
        expect(submitKindeHostedSignIn).toHaveBeenLastCalledWith(document, expect.any(Function), 'login');
    });

    it.each([
        ['richiesto', /Il codice non è più valido su questo dispositivo/],
        ['altro', null],
    ])('explains only the refusals it knows: %s', async (reason, message) => {
        window.history.replaceState(null, '', '/?invito=' + reason);
        backend(() => new Response(null, { status: 204 }));
        render(<KindeAccountEntry identityOnly />);
        if (message) expect((await screen.findByRole('alert')).textContent).toMatch(message);
        else {
            await screen.findByRole('button', { name: 'Accedi al tuo account' });
            expect(screen.queryByRole('alert')).toBeNull();
        }
    });

    it('lets a person refused with the wrong credentials choose other ones', async () => {
        window.history.replaceState(null, '', '/?invito=non-associato');
        render(<KindeAccountEntry identityOnly />);
        expect((await screen.findByRole('alert')).textContent).toContain('Se hai già un account');
        fireEvent.click(screen.getByRole('button', { name: 'Torna indietro' }));
        fireEvent.click(screen.getByRole('button', { name: 'Accedi al tuo account' }));
        expect(submitKindeHostedSignIn).toHaveBeenLastCalledWith(document, expect.any(Function), 'other-account');
    });

    it('offline: a device without a code can still enter as guest', async () => {
        vi.spyOn(document, 'cookie', 'get').mockReturnValue('');
        vi.mocked(readKindeCandidateIdentity).mockRejectedValue(new TypeError('offline'));
        render(<KindeAccountEntry identityOnly onLocalGuest={vi.fn()} />);
        await screen.findByRole('button', { name: /Continua senza account/ });
    });

    it('does not ask a code to a verified session', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        render(<KindeAccountEntry identityOnly />);
        await screen.findByText(/Sessione Kinde verificata/);
        expect(screen.queryByLabelText('Codice invito')).toBeNull();
    });
});
