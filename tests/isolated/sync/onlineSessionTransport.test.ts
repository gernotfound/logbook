import { describe, expect, it, vi } from 'vitest';
import { createOnlineSessionTransport } from '../../../src/lib/sync/onlineSessionTransport';
import { OnlineDeliveryUnavailableError, ONLINE_SESSION_PAGE_RESPONSE_BYTES } from '../../../src/lib/sync/onlineSessionLocal';

const query = { after: null, expectedRevision: null, expectedRecoveryGeneration: 2 };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
describe('online session HTTP transport', () => {
    it('sends only the pinned query over the same-origin authenticated boundary', async () => {
        const send = vi.fn<typeof fetch>(async () => json({ revision: 1 }));
        expect(await createOnlineSessionTransport(send).page(query, 'current-csrf')).toEqual({ revision: 1 });
        expect(send).toHaveBeenCalledWith('/v1/sync/online/page', expect.objectContaining({
            method: 'POST', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store',
            redirect: 'error', body: JSON.stringify(query),
            headers: expect.objectContaining({ 'X-CSRF-Token': 'current-csrf' }),
        }));
        await expect(createOnlineSessionTransport(send).page(query, '')).rejects.toThrow();
        expect(send).toHaveBeenCalledTimes(1);
    });
    it('rejects failures, cacheable or non-JSON responses and oversized declared pages', async () => {
        const send = vi.fn<typeof fetch>()
            .mockResolvedValueOnce(json({ error: 'unauthorized' }, 403))
            .mockResolvedValueOnce(new Response('{}', { headers: { 'Content-Type': 'application/json' } }))
            .mockResolvedValueOnce(new Response('<html>', { headers: { 'Cache-Control': 'no-store' } }))
            .mockResolvedValueOnce(new Response('{}', { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': String(ONLINE_SESSION_PAGE_RESPONSE_BYTES + 1) } }));
        const transport = createOnlineSessionTransport(send);
        for (let i = 0; i < 4; i++) await expect(transport.page(query, 'csrf')).rejects.toThrow();
    });
});

it('distinguishes delivery uncertainty from terminal denial or malformed response', async () => {
    const send = vi.fn<typeof fetch>()
        .mockRejectedValueOnce(Error('network'))
        .mockResolvedValueOnce(json({ error: 'unavailable' }, 503))
        .mockResolvedValueOnce(json({ error: 'unauthorized' }, 401))
        .mockResolvedValueOnce(new Response('{}', { headers: { 'Content-Type': 'application/json' } }));
    const transport = createOnlineSessionTransport(send);
    await expect(transport.page(query, 'csrf')).rejects.toBeInstanceOf(OnlineDeliveryUnavailableError);
    await expect(transport.page(query, 'csrf')).rejects.toMatchObject({ name: 'OnlineDeliveryUnavailableError', status: 503 });
    await expect(transport.page(query, 'csrf')).rejects.toMatchObject({ name: 'KindeCandidateBoundaryError', status: 401 });
    await expect(transport.page(query, 'csrf')).rejects.not.toBeInstanceOf(OnlineDeliveryUnavailableError);
});

it('treats a truncated confirmation as uncertainty and a cacheable body as a refusal', async () => {
    const truncated = new Response('{', {
        status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
    const cacheable = new Response('{}', { headers: { 'Content-Type': 'application/json' } });
    const send = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(truncated)
        .mockResolvedValueOnce(cacheable);
    const transport = createOnlineSessionTransport(send);
    await expect(transport.commit({} as never, 'csrf')).rejects.toBeInstanceOf(OnlineDeliveryUnavailableError);
    await expect(transport.page(query, 'csrf')).rejects.toMatchObject({ name: 'KindeCandidateBoundaryError' });
});
