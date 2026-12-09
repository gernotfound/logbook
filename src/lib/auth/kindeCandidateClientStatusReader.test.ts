import { describe, expect, it } from 'vitest';
import { KindeCandidateBoundaryError, readKindeCandidateJson } from './kindeCandidateClient';
import { session, reply, registerKindeCandidateClientTestCleanup } from './kindeCandidateClientFixture';

registerKindeCandidateClientTestCleanup();

describe('Kinde bounded status-response reader', () => {
    it('rejects a valid HTTP response with a stalled body after cancellation', async () => {
        const deadline = new AbortController();
        let cancelled = false;
        const response = new Response(new ReadableStream<Uint8Array>({
            start(stream) { stream.enqueue(new TextEncoder().encode('{"authenticated":')); },
            cancel() { cancelled = true; },
        }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
        const pending = readKindeCandidateJson(response, deadline.signal);
        deadline.abort(new DOMException('body deadline', 'TimeoutError'));
        await expect(pending).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(cancelled).toBe(true);
    });

    it('rejects already-aborted responses even with complete JSON', async () => {
        const deadline = new AbortController();
        deadline.abort();
        await expect(readKindeCandidateJson(reply(session()), deadline.signal))
            .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
    });

    it('accepts 16 JSON chunks followed by EOF, but rejects a 17th empty or nonempty chunk', async () => {
        const payload = session();
        const body = new TextEncoder().encode(JSON.stringify(payload));
        const response = (extra?: Uint8Array) => {
            let cancelled = false;
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    for (let index = 0; index < 16; index += 1) {
                        controller.enqueue(body.slice(
                            Math.floor(index * body.byteLength / 16),
                            Math.floor((index + 1) * body.byteLength / 16),
                        ));
                    }
                    if (extra === undefined) controller.close();
                    else controller.enqueue(extra);
                },
                cancel() { cancelled = true; },
            });
            return {
                result: new Response(stream, {
                    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
                }),
                wasCancelled: () => cancelled,
            };
        };

        const exact = response();
        await expect(readKindeCandidateJson(exact.result)).resolves.toEqual(payload);
        for (const extra of [new Uint8Array(0), new TextEncoder().encode(' ')]) {
            const overflow = response(extra);
            await expect(readKindeCandidateJson(overflow.result))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(overflow.wasCancelled()).toBe(true);
        }
    });

    it('reads a complete fragmented JSON response without relaxing body validation', async () => {
        const body = new TextEncoder().encode(JSON.stringify(session()));
        const response = new Response(new ReadableStream<Uint8Array>({
            start(stream) {
                stream.enqueue(body.slice(0, 20));
                stream.enqueue(body.slice(20));
                stream.close();
            },
        }), { headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'private, no-store',
        } });
        await expect(readKindeCandidateJson(response)).resolves.toEqual(session());
    });
});
