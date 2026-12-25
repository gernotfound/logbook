import { afterEach, describe, expect, it, vi } from 'vitest';
import { readKindeCandidateDeletionReceipt, requestKindeCandidateAccountDeletion } from './kindeCandidateAccountDeletion';

const csrf = 'A'.repeat(43);
const receipt = 'ab12ab12ab12ab12';
const binding = receipt.repeat(4);
const json = (body: Record<string, unknown>, status = 200) =>
    Response.json(body, { status, headers: {
        'cache-control': 'no-store',
        ...(Object.hasOwn(body, 'authorizationUrl') && { 'x-logbook-deletion-receipt-binding': binding }),
    } });

function authorization() {
    const url = new URL('https://thelogbook.kinde.com/oauth2/auth');
    url.search = new URLSearchParams({
        response_type: 'code', client_id: 'synthetic-client-id',
        redirect_uri: 'https://thelogbook.me/api/auth/kinde/deletion/callback',
        scope: 'openid email profile', audience: 'https://thelogbook.kinde.com/api',
        state: 'A'.repeat(43), nonce: 'Q'.repeat(42) + 'A',
        code_challenge: 'Y'.repeat(42) + 'A', code_challenge_method: 'S256',
        prompt: 'login', max_age: '0',
    }).toString();
    return url;
}

function request(send: typeof fetch, cookie = () => '__Host-logbook_csrf=' + csrf) {
    return requestKindeCandidateAccountDeletion({
        expectedCsrfToken: csrf, stillCurrent: () => true, browserCookies: cookie, send,
    });
}

afterEach(() => vi.unstubAllGlobals());

describe('Kinde account deletion browser boundary', () => {
    it('sends an empty CSRF-bound request and accepts only the dedicated Kinde navigation', async () => {
        vi.stubGlobal('window', { location: { origin: 'https://thelogbook.me' } });
        const url = authorization();
        const send = vi.fn<typeof fetch>().mockResolvedValue(json({ authorizationUrl: url.href }));
        await expect(request(send)).resolves.toEqual({ authorizationUrl: url.href, receiptBinding: binding });
        expect(send).toHaveBeenCalledWith('/api/auth/kinde/deletion/start', expect.objectContaining({
            method: 'POST', credentials: 'same-origin', redirect: 'error',
            headers: { Accept: 'application/json', 'X-CSRF-Token': csrf },
        }));
        expect(send.mock.calls[0]?.[1]?.body).toBeUndefined();
    });

    it('requires a valid binding before handing the browser an authorization URL', async () => {
        vi.stubGlobal('window', { location: { origin: 'https://thelogbook.me' } });
        const response = json({ authorizationUrl: authorization().href });
        response.headers.delete('x-logbook-deletion-receipt-binding');
        await expect(request(async () => response)).rejects.toThrow();
    });

    it('rejects a foreign issuer, an altered callback and duplicate navigation parameters', async () => {
        vi.stubGlobal('window', { location: { origin: 'https://thelogbook.me' } });
        const own = authorization();
        const foreign = new URL(own.href);
        foreign.hostname = 'other.example';
        const altered = new URL(own.href);
        altered.searchParams.set('redirect_uri', 'https://thelogbook.me/api/auth/kinde/callback');
        const duplicate = new URL(own.href);
        duplicate.searchParams.append('prompt', 'none');
        for (const url of [foreign, altered, duplicate]) {
            await expect(request(async () => json({ authorizationUrl: url.href }))).rejects.toThrow();
        }
    });

    it('rejects missing, duplicate, extra and corrupted reauthentication proofs before navigation', async () => {
        vi.stubGlobal('window', { location: { origin: 'https://thelogbook.me' } });
        const own = authorization();
        const invalid: URL[] = [];
        for (const field of [
            'client_id', 'scope', 'audience', 'state', 'nonce',
            'code_challenge', 'code_challenge_method', 'prompt', 'max_age',
        ]) {
            const missing = new URL(own.href);
            missing.searchParams.delete(field);
            invalid.push(missing);
        }
        for (const field of ['state', 'nonce', 'code_challenge', 'client_id', 'audience']) {
            const duplicated = new URL(own.href);
            duplicated.searchParams.append(field, duplicated.searchParams.get(field)!);
            invalid.push(duplicated);
        }
        const extra = new URL(own.href);
        extra.searchParams.set('login_hint', 'other@invalid.example');
        invalid.push(extra);
        for (const [field, value] of [
            ['state', 'B'.repeat(43)],
            ['nonce', 'abc'],
            ['code_challenge', 'A'.repeat(44)],
            ['scope', 'openid email'],
            ['client_id', 'short'],
            ['audience', ''],
            ['prompt', 'none'],
            ['code_challenge_method', 'plain'],
            ['max_age', '600'],
        ]) {
            const mutated = new URL(own.href);
            mutated.searchParams.set(field, value);
            invalid.push(mutated);
        }
        const port = new URL(own.href);
        port.port = '8443';
        invalid.push(port);
        for (const url of invalid) {
            await expect(request(async () => json({ authorizationUrl: url.href }))).rejects.toThrow();
        }
        await expect(request(async () => json({ authorizationUrl: '/oauth2/auth' }))).rejects.toThrow();
        await expect(request(async () => json({ authorizationUrl: 'https://thelogbook.kinde.com/' + 'a'.repeat(4096) })))
            .rejects.toThrow();
    });

    it.each<[string, (url: URL) => void]>([
        ['another page of the issuer', url => { url.pathname = '/oauth2/logout'; }],
        ['a fragment', url => { url.hash = 'altro'; }],
        ['a user name', url => { url.username = 'altro'; }],
        ['a password', url => { url.password = 'altro'; }],
        ['a client with a space', url => { url.searchParams.set('client_id', 'synthetic client-id'); }],
        ['a client too long', url => { url.searchParams.set('client_id', 'a'.repeat(257)); }],
        ['an audience with a space', url => { url.searchParams.set('audience', 'https://thelogbook.kinde.com/ api'); }],
        ['an audience too long', url => { url.searchParams.set('audience', 'a'.repeat(513)); }],
        ['another response type', url => { url.searchParams.set('response_type', 'token'); }],
    ])('never opens an authorization address with %s', async (_name, change) => {
        vi.stubGlobal('window', { location: { origin: 'https://thelogbook.me' } });
        const url = authorization();
        change(url);
        await expect(request(async () => json({ authorizationUrl: url.href }))).rejects.toThrow();
    });

    it('accepts the authorization only as the exact answer of the server', async () => {
        vi.stubGlobal('window', { location: { origin: 'https://thelogbook.me' } });
        const body = { authorizationUrl: authorization().href };
        await expect(request(async () => json(body, 202))).rejects.toMatchObject({ status: 202 });
        await expect(request(async () => json({ ...body, altro: true }))).rejects.toThrow();
        const redirected = json(body);
        Object.defineProperty(redirected, 'redirected', { value: true });
        await expect(request(async () => redirected)).rejects.toThrow();
        const list = Response.json([], { headers: { 'cache-control': 'no-store', 'x-logbook-deletion-receipt-binding': binding } });
        await expect(request(async () => list)).rejects.toThrow();
    });

    it('discards an authorization response if the browser leaves the observed session', async () => {
        let cookie = '__Host-logbook_csrf=' + csrf;
        const result = request(async () => {
            cookie = '';
            return json({ authorizationUrl: authorization().href });
        }, () => cookie);
        await expect(result).rejects.toThrow();
    });

    it('takes the end of the deletion only for the attempt of this device', async () => {
        const body = { state: 'complete', receipt, completedAtMs: 42 };
        const answer = (header: string | null, change = {}) => async () => Response.json({ ...body, ...change }, {
            headers: { 'cache-control': 'no-store', ...(header && { 'x-logbook-deletion-receipt-binding': header }) } });
        await expect(readKindeCandidateDeletionReceipt(answer(binding), binding)).resolves.toEqual(body);
        await expect(readKindeCandidateDeletionReceipt(answer(null), binding)).rejects.toThrow();
        await expect(readKindeCandidateDeletionReceipt(answer('f'.repeat(64)), binding)).rejects.toThrow();
        await expect(readKindeCandidateDeletionReceipt(answer(binding, { receipt: 'f'.repeat(16) }), binding)).rejects.toThrow();
        await expect(readKindeCandidateDeletionReceipt(answer(binding, { completedAtMs: 0 }), binding)).rejects.toThrow();
        await expect(readKindeCandidateDeletionReceipt(answer(binding, { completedAtMs: 1.5 }), binding)).rejects.toThrow();
    });

    it('reads each server state without deriving completion from missing or malformed proof', async () => {
        for (const state of ['recorded', 'processing', 'complete']) {
            const body = state === 'complete' ? { state, receipt, completedAtMs: 42 } : { state, receipt };
            await expect(readKindeCandidateDeletionReceipt(async () => json(body))).resolves.toEqual(body);
        }
        await expect(readKindeCandidateDeletionReceipt(async () => json({ error: 'deletion-receipt-not-found' }, 404)))
            .resolves.toEqual({ state: 'not-found' });
        await expect(readKindeCandidateDeletionReceipt(async () => json({ state: 'complete', receipt }))).rejects.toThrow();
        await expect(readKindeCandidateDeletionReceipt(async () => json({ state: 'complete', receipt, completedAtMs: 42 }, 503)))
            .rejects.toThrow();
        await expect(readKindeCandidateDeletionReceipt(async () => json({ error: 'not-found' }, 404))).rejects.toThrow();
    });
});
