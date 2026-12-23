import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { verified } from './KindeAccountEntryTestFixture';
import { readKindeCandidateIdentity } from '../../lib/auth/kindeCandidateIdentity';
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
    fireEvent.change(await screen.findByLabelText('Codice invito'), { target: { value: code } });
    fireEvent.click(screen.getByRole('button', { name: 'Continua' }));
};

beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, '', '/');
});

describe('invite page', () => {
    it('hides login, registration and guest entry until the server accepts the code', async () => {
        let status = 403;
        const { inviteCalls } = backend(() => new Response(null, { status }));
        render(<KindeAccountEntry identityOnly onLocalGuest={vi.fn()} />);
        await screen.findByRole('heading', { name: 'Accesso su invito' });
        for (const name of ['Accedi', 'Registrati', /Continua senza account/]) {
            expect(screen.queryByRole('button', { name })).toBeNull();
        }
        expect(screen.getByRole('link', { name: 'Informativa sulla privacy' })).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Termini e condizioni' })).toBeTruthy();

        await enter('sbagliato');
        expect((await screen.findByRole('alert')).textContent).toContain('Codice non valido');
        expect(localStorage.getItem(ENTERED)).toBeNull();

        status = 204;
        await enter('ABCD-EFGH-JKMN');
        await screen.findByRole('button', { name: 'Registrati' });
        expect(screen.getByRole('button', { name: /Continua senza account/ })).toBeTruthy();
        expect(new Headers(inviteCalls().at(-1)?.[1]?.headers).get('x-logbook-invite-code')).toBe('ABCD-EFGH-JKMN');
        expect(localStorage.getItem(ENTERED)).toBe('true');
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
        expect((await screen.findByRole('alert')).textContent).toContain('non è collegato all’account scelto');
        await waitFor(() => expect(window.location.search).toBe('?tab=training'));
        expect(localStorage.getItem(ENTERED)).toBeNull();
    });

    it('offline: a new device cannot enter as guest, a device already admitted can', async () => {
        vi.spyOn(document, 'cookie', 'get').mockReturnValue('');
        vi.mocked(readKindeCandidateIdentity).mockRejectedValue(new TypeError('offline'));
        const first = render(<KindeAccountEntry identityOnly onLocalGuest={vi.fn()} />);
        await screen.findByText('Serve una connessione per inserire il codice invito.');
        expect(screen.queryByRole('button', { name: /Continua senza account/ })).toBeNull();
        first.unmount();
        localStorage.setItem(ENTERED, 'true');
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
