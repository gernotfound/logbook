import { describe, expect, it, vi } from 'vitest';
import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
} from './kindeCandidateClient';
import type { KindeGuestTransferIntent } from './kindeCandidateGuestTransferIntent';
import { assertGuestTransferSessionWitness } from './kindeCandidateGuestTransferPreflight';

const uid = 'k_' + 'A'.repeat(43);
const csrf = 'A'.repeat(43);
const replacementCsrf = 'Q'.repeat(42) + 'A';
const intent: KindeGuestTransferIntent = {
    version: 1, id: 'a'.repeat(32), mode: 'register', startedAt: Date.now(),
    source: {
        guestGeneration: 'b'.repeat(32), sourceRevision: 1,
        vaultEpoch: 'c'.repeat(32), guestConsentMarker: null,
    },
};
const principal = { uid, fenceEpoch: 1, healthConsentRevision: 0 };
const responseHeaders = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const confirmed = JSON.stringify({ status: 'matched', uid, fenceEpoch: 1 });

describe('Kinde guest OAuth reservation: final browser session fence', () => {
    it('accepts a content-bound reservation observation only while the same cookie remains current', async () => {
        let cookies = '__Host-logbook_csrf=' + csrf;
        const fence = captureKindeCandidateSessionFence({
            stillCurrent: () => true, browserCookies: () => cookies,
        });
        const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(confirmed, {
            status: 200, headers: responseHeaders,
        }));
        await expect(assertGuestTransferSessionWitness(intent, principal, fence, send)).resolves.toBeUndefined();
        expect(send).toHaveBeenCalledOnce();
        expect(send.mock.calls[0][0]).toBe('/api/auth/kinde/transfer/status');
        expect(send.mock.calls[0][1]).toMatchObject({
            method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
            headers: { 'X-CSRF-Token': csrf, 'X-Logbook-Guest-Transfer-Intent': intent.id },
        });
        cookies = '__Host-logbook_csrf=' + replacementCsrf;
        expect(fence.stillCurrent()).toBe(false);
    });

    it('rejects a matching status if the Kinde cookie rotates during streaming body read', async () => {
        let cookies = '__Host-logbook_csrf=' + csrf;
        const fence = captureKindeCandidateSessionFence({
            stillCurrent: () => true, browserCookies: () => cookies,
        });
        let beginRead!: () => void;
        const reading = new Promise<void>(resolve => { beginRead = resolve; });
        let controller!: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({
            start(active) { controller = active; },
            pull() { beginRead(); },
        }, { highWaterMark: 0 });
        const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(stream, {
            status: 200, headers: responseHeaders,
        }));
        const request = assertGuestTransferSessionWitness(intent, principal, fence, send);
        // highWaterMark=0 ensures the pull witness occurs when the JSON reader
        // actually requests bytes, after the initial response/session check.
        await reading;
        cookies = '__Host-logbook_csrf=' + replacementCsrf;
        controller.enqueue(new TextEncoder().encode(confirmed));
        controller.close();
        await expect(request).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(send).toHaveBeenCalledOnce();
    });
});
