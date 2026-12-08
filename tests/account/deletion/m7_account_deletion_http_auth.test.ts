import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    readKindeCandidateDeletionReceipt,
    requestKindeCandidateAccountDeletion,
} from '../../../src/lib/auth/kindeCandidateAccountDeletion';

const CSRF = 'A'.repeat(43);
const receipt = 'ab12ab12ab12ab12';
const binding = receipt.repeat(4);
const json = (body: Record<string, unknown>, status = 200) =>
    Response.json(body, { status, headers: {
        'cache-control': 'no-store',
        ...(Object.hasOwn(body, 'authorizationUrl') && { 'x-logbook-deletion-receipt-binding': binding }),
    } });

function authorizationUrl(): string {
    const url = new URL('https://thelogbook.kinde.com/oauth2/auth');
    url.search = new URLSearchParams({
        response_type: 'code',
        client_id: 'synthetic-client-id',
        redirect_uri: 'https://thelogbook.me/api/auth/kinde/deletion/callback',
        scope: 'openid email profile',
        audience: 'https://thelogbook.kinde.com/api',
        state: 'A'.repeat(43),
        nonce: 'Q'.repeat(42) + 'A',
        code_challenge: 'Y'.repeat(42) + 'A',
        code_challenge_method: 'S256',
        prompt: 'login',
        max_age: '0',
    }).toString();
    return url.href;
}

function requestDeletion(send: typeof fetch, browserCookies: () => string = () => '__Host-logbook_csrf=' + CSRF,
    stillCurrent: () => boolean = () => true, expectedCsrfToken = CSRF) {
    return requestKindeCandidateAccountDeletion({
        send, browserCookies, stillCurrent, expectedCsrfToken,
    });
}

afterEach(() => vi.unstubAllGlobals());

describe('M7 HTTP authorization: Kinde account deletion, not Firebase Admin', () => {
    it('requires the current same-origin CSRF proof before any network request', async () => {
        const send = vi.fn<typeof fetch>();
        await expect(requestDeletion(send, () => '')).rejects.toThrow();
        await expect(requestDeletion(send, () => '__Host-logbook_csrf=' + CSRF, () => false))
            .rejects.toThrow();
        await expect(requestDeletion(send, () => '__Host-logbook_csrf=' + CSRF, () => true, 'B'.repeat(43)))
            .rejects.toThrow();
        await expect(requestDeletion(send, () =>
            '__Host-logbook_csrf=' + CSRF + '; __Host-logbook_csrf=' + CSRF))
            .rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
    });

    it('starts only the dedicated one-use Kinde reauthentication flow', async () => {
        vi.stubGlobal('window', { location: { origin: 'https://thelogbook.me' } });
        const url = authorizationUrl();
        const send = vi.fn<typeof fetch>().mockResolvedValue(json({ authorizationUrl: url }));
        await expect(requestDeletion(send)).resolves.toEqual({ authorizationUrl: url, receiptBinding: binding });
        expect(send).toHaveBeenCalledExactlyOnceWith(
            '/api/auth/kinde/deletion/start',
            expect.objectContaining({
                method: 'POST', credentials: 'same-origin', mode: 'same-origin',
                redirect: 'error', cache: 'no-store',
                headers: { Accept: 'application/json', 'X-CSRF-Token': CSRF },
            }),
        );
        expect(send.mock.calls[0]?.[1]?.body).toBeUndefined();
        const target = new URL(url);
        expect(target.searchParams.get('max_age')).toBe('0');
        expect(target.searchParams.get('prompt')).toBe('login');
        expect(target.searchParams.get('code_challenge_method')).toBe('S256');
    });

    it('rejects denied responses, extra fields and altered OAuth origin or freshness', async () => {
        vi.stubGlobal('window', { location: { origin: 'https://thelogbook.me' } });
        for (const status of [401, 403, 429, 503]) {
            await expect(requestDeletion(async () => json({ error: 'unavailable' }, status)))
                .rejects.toThrow();
        }
        await expect(requestDeletion(async () => json({
            authorizationUrl: authorizationUrl(), unexpected: 'extra',
        }))).rejects.toThrow();
        for (const [field, value] of [
            ['prompt', 'none'],
            ['max_age', '600'],
            ['code_challenge_method', 'plain'],
            ['redirect_uri', 'https://other.invalid/callback'],
        ]) {
            const modified = new URL(authorizationUrl());
            modified.searchParams.set(field, value);
            await expect(requestDeletion(async () => json({ authorizationUrl: modified.href })))
                .rejects.toThrow();
        }
        const foreign = new URL(authorizationUrl());
        foreign.hostname = 'other.invalid';
        await expect(requestDeletion(async () => json({ authorizationUrl: foreign.href })))
            .rejects.toThrow();
    });

    it('never promotes an in-flight reply after the browser session has changed', async () => {
        vi.stubGlobal('window', { location: { origin: 'https://thelogbook.me' } });
        let cookies = '__Host-logbook_csrf=' + CSRF;
        let current = true;
        await expect(requestDeletion(async () => {
            cookies = '__Host-logbook_csrf=' + 'B'.repeat(43);
            return json({ authorizationUrl: authorizationUrl() });
        }, () => cookies)).rejects.toThrow();
        cookies = '__Host-logbook_csrf=' + CSRF;
        await expect(requestDeletion(async () => {
            current = false;
            return json({ authorizationUrl: authorizationUrl() });
        }, () => cookies, () => current)).rejects.toThrow();
    });

    it('accepts only actual receipt states and never invents completion from absence', async () => {
        await expect(readKindeCandidateDeletionReceipt(async () =>
            json({ error: 'deletion-receipt-not-found' }, 404)))
            .resolves.toEqual({ state: 'not-found' });
        for (const state of ['recorded', 'processing'] as const) {
            await expect(readKindeCandidateDeletionReceipt(async () => json({ state, receipt })))
                .resolves.toEqual({ state, receipt });
        }
        await expect(readKindeCandidateDeletionReceipt(async () =>
            json({ state: 'complete', receipt, completedAtMs: 125 })))
            .resolves.toEqual({ state: 'complete', receipt, completedAtMs: 125 });
        for (const [body, status] of [
            [{ state: 'complete', receipt }, 200],
            [{ state: 'complete', receipt, completedAtMs: -1 }, 200],
            [{ state: 'complete', receipt, completedAtMs: 125 }, 503],
            [{ state: 'processing', receipt, completedAtMs: 125 }, 200],
            [{ error: 'not-found' }, 404],
            [{ state: 'complete', receipt: 'wrong', completedAtMs: 125 }, 200],
        ] as const) {
            await expect(readKindeCandidateDeletionReceipt(async () => json(body, status)))
                .rejects.toThrow();
        }
    });
});
