import { afterEach, vi } from 'vitest';
import { readKindeCandidateAccess } from './kindeCandidateClient';

export const A = 'k_' + 'A'.repeat(43);
export const B = 'k_' + 'B'.repeat(43);
export const session = (uid = A, epoch = 1, consent = 0) => ({
    authenticated: true, uid, emailVerified: true,
    fenceEpoch: epoch, healthConsentRevision: consent,
});
export const status = (state: string, revision: number, epoch = 1, uid = A) => ({
    uid, status: state, revision, fenceEpoch: epoch,
    ...(state === 'active' ? {
        acceptedAt: '2026-11-14T10:00:00.000Z',
        observedAtMs: Date.parse('2026-11-14T10:00:00.000Z'),
        privacyVersion: '1.3.11-draft.1', termsVersion: '1.2.7-draft.1',
    } : {}),
});
export const reply = (payload: unknown, statusCode = 200) => new Response(JSON.stringify(payload), {
    status: statusCode,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' },
});
export const responses = (...items: Response[]) => vi.fn<typeof fetch>()
    .mockImplementation(async () => {
        const result = items.shift();
        if (!result) throw new Error('unexpected HTTP call');
        return result;
    });
export const cookie = () => '__Host-logbook_csrf=' + 'A'.repeat(43);
export const read = (send: typeof fetch, stillCurrent = () => true) =>
    readKindeCandidateAccess({ send, stillCurrent, browserCookies: cookie });

export function registerKindeCandidateClientTestCleanup() {
    afterEach(() => {
        document.querySelectorAll('form[action$="/api/auth/kinde/start"]').forEach(form => form.remove());
        vi.restoreAllMocks();
    });
}
