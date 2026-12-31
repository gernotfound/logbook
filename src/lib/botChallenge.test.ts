import { afterEach, describe, expect, it, vi } from 'vitest';
import { withBotChallenge } from './botChallenge';

const challenge = () => new Response('<html></html>', { status: 403, headers: { 'cf-mitigated': 'challenge' } });

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
  Reflect.deleteProperty(window, 'turnstile');
});

describe('withBotChallenge', () => {
  it('passes every other response through without a check', async () => {
    const check = vi.fn(async () => {});
    const refusal = new Response(null, { status: 403 });
    const send = vi.fn(async () => refusal);
    await expect(withBotChallenge(send, check)('/api/auth/invite')).resolves.toBe(refusal);
    expect(check).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
  });

  it('repeats the identical request once after a passed check', async () => {
    const check = vi.fn(async () => {});
    const saved = new Response('{}', { status: 200 });
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(challenge()).mockResolvedValueOnce(saved);
    const init = { method: 'POST', body: '{"a":1}' };
    await expect(withBotChallenge(send, check)('/v1/sync/online/commit', init)).resolves.toBe(saved);
    expect(check).toHaveBeenCalledOnce();
    expect(send.mock.calls).toEqual([['/v1/sync/online/commit', init], ['/v1/sync/online/commit', init]]);
  });

  it('reports an unavailable check as a connection failure, never as a server refusal', async () => {
    const send = vi.fn(async () => challenge());
    await expect(withBotChallenge(send, async () => { throw new Error('blocked'); })('/api/auth/session'))
      .rejects.toBeInstanceOf(TypeError);
    expect(send).toHaveBeenCalledOnce();
    await expect(withBotChallenge(send, async () => {})('/api/auth/session')).rejects.toBeInstanceOf(TypeError);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('releases an expired request at once and announces a later passed check', async () => {
    const online = vi.fn();
    window.addEventListener('online', online);
    const limit = new AbortController();
    let pass = () => {};
    const check = () => new Promise<void>(resolve => { pass = resolve; });
    const send = vi.fn(async () => challenge());
    const request = withBotChallenge(send, check)('/api/auth/session', { signal: limit.signal });
    const outcome = expect(request).rejects.toBeInstanceOf(TypeError);
    await vi.waitFor(() => { expect(send).toHaveBeenCalledOnce(); });
    await Promise.resolve();
    limit.abort();
    await outcome;
    expect(online).not.toHaveBeenCalled();
    pass();
    await vi.waitFor(() => { expect(online).toHaveBeenCalledOnce(); });
    expect(send).toHaveBeenCalledOnce();
    window.removeEventListener('online', online);
  });

  it('gives the repeated request its own time when the check used up the first one', async () => {
    const limit = new AbortController();
    const saved = new Response('{}', { status: 200 });
    let answer: (response: Response) => void = () => {};
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(challenge())
      .mockImplementationOnce((_, init) => new Promise((resolve, reject) => {
        answer = resolve;
        init?.signal?.addEventListener('abort', () => { reject(new Error('aborted')); });
      }));
    const request = withBotChallenge(send, async () => {})('/v1/consent/status', { method: 'POST', signal: limit.signal });
    await vi.waitFor(() => { expect(send).toHaveBeenCalledTimes(2); });
    limit.abort(new DOMException('First deadline', 'TimeoutError'));
    answer(saved);
    await expect(request).resolves.toBe(saved);
    expect(send.mock.calls[1]?.[1]).toMatchObject({ method: 'POST', signal: expect.any(AbortSignal) });
  });

  it('cancels the repeated request when the caller explicitly aborts it', async () => {
    const caller = new AbortController();
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(challenge())
      .mockImplementationOnce((_, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }));
    const result = withBotChallenge(send, async () => {})('/api/auth/session', { signal: caller.signal });
    const outcome = expect(result).rejects.toBeInstanceOf(TypeError);
    await vi.waitFor(() => { expect(send).toHaveBeenCalledTimes(2); });
    caller.abort();
    await outcome;
  });

  it('shares one widget between parallel requests and removes it', async () => {
    const remove = vi.fn();
    const options: Record<string, () => void>[] = [];
    Object.assign(window, { turnstile: {
      render: (_: HTMLElement, value: Record<string, () => void>) => { options.push(value); return 'w1'; }, remove,
    } });
    const seen = new Set<string>();
    const send = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (seen.has(path)) return new Response(null, { status: 204 });
      seen.add(path);
      return challenge();
    });
    const guarded = withBotChallenge(send);
    const requests = Promise.all([guarded('/v1/a'), guarded('/v1/b')]);
    await vi.waitFor(() => { expect(options).toHaveLength(1); });
    const message = document.querySelector<HTMLElement>('.bot-challenge p');
    expect(message?.hidden).toBe(true);
    options[0]['before-interactive-callback']();
    expect(message?.hidden).toBe(false);
    options[0].callback();
    expect((await requests).map(response => response.status)).toEqual([204, 204]);
    expect(remove).toHaveBeenCalledExactlyOnceWith('w1');
    expect(document.querySelector('.bot-challenge')).toBeNull();
  });

  it('lets a later request try again when the script does not load', async () => {
    const guarded = withBotChallenge(vi.fn(async () => challenge()));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const request = guarded('/v1/a');
      const outcome = expect(request).rejects.toBeInstanceOf(TypeError);
      await vi.waitFor(() => { expect(document.head.querySelectorAll('script')).toHaveLength(1); });
      document.head.querySelector('script')?.dispatchEvent(new Event('error'));
      await outcome;
      expect(document.head.querySelector('script')).toBeNull();
    }
  });
});
