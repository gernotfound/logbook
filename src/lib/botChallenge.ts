/**
 * Cloudflare can ask a browser to prove it is not an automated program before
 * an account request reaches the server. A fetch cannot show that check, so the
 * app runs it with Turnstile, which gives the browser a clearance cookie, and
 * then repeats the request once. The challenged request never reached the
 * server, so repeating it cannot duplicate a write.
 *
 * Turnstile is loaded only when a response asks for the check. A device already
 * in guest mode sends no account request, so it never loads it.
 */
const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const SITE_KEY = '0x4AAAAAAG-aoPUQhrgDEsRp'; // Public identifier, not a secret.
const LOAD_TIMEOUT_MS = 15_000;
const SILENT_TIMEOUT_MS = 30_000;
const INTERACTIVE_TIMEOUT_MS = 120_000;
const REPEAT_TIMEOUT_MS = 15_000;
const repeatedResponses = new WeakMap<Response, { first: AbortSignal; retry: AbortSignal }>();

/** Match body reading to the fetch attempt that returned this response. */
export function botResponseSignal(response: Response, first: AbortSignal): AbortSignal {
  const attempt = repeatedResponses.get(response);
  return attempt?.first === first ? attempt.retry : first;
}

function retrySignal(first: AbortSignal): AbortSignal {
  first.throwIfAborted();
  const canceled = new AbortController();
  const signal = AbortSignal.any([AbortSignal.timeout(REPEAT_TIMEOUT_MS), canceled.signal]);
  const cancel = () => {
    // The first timer belongs to the challenged attempt. Explicit
    // cancellation still belongs to the caller, including body reads.
    if (!(first.reason instanceof DOMException && first.reason.name === 'TimeoutError')) canceled.abort(first.reason);
  };
  first.addEventListener('abort', cancel, { once: true });
  signal.addEventListener('abort', () => first.removeEventListener('abort', cancel), { once: true });
  return signal;
}

interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string | undefined;
  remove(widgetId: string): void;
}

const turnstile = () => (window as Window & { turnstile?: TurnstileApi }).turnstile;

let pendingCheck: Promise<void> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  const ready = turnstile();
  if (ready) return Promise.resolve(ready);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const finish = () => {
      clearTimeout(timer);
      const api = turnstile();
      if (api) { resolve(api); return; }
      // Leave no broken tag behind: the next request can try again.
      script.remove();
      reject(new Error('Security check unavailable'));
    };
    const timer = setTimeout(finish, LOAD_TIMEOUT_MS);
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = finish;
    script.onerror = finish;
    document.head.append(script);
  });
}

async function runCheck(): Promise<void> {
  const api = await loadTurnstile();
  const panel = document.createElement('section');
  panel.className = 'bot-challenge';
  panel.setAttribute('aria-label', 'Verifica di sicurezza');
  const message = document.createElement('p');
  message.textContent = 'Conferma di non essere un programma automatico.';
  message.hidden = true;
  const widget = document.createElement('div');
  panel.append(message, widget);
  document.body.append(panel);
  let widgetId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => { reject(new Error('Security check not completed')); };
      timer = setTimeout(fail, SILENT_TIMEOUT_MS);
      widgetId = api.render(widget, {
        sitekey: SITE_KEY,
        action: 'account',
        language: 'it',
        appearance: 'interaction-only',
        callback: () => { resolve(); },
        retry: 'never',
        'before-interactive-callback': () => {
          message.hidden = false;
          clearTimeout(timer);
          timer = setTimeout(fail, INTERACTIVE_TIMEOUT_MS);
        },
        'error-callback': fail,
        'unsupported-callback': fail,
      });
    });
  } finally {
    clearTimeout(timer);
    if (widgetId) api.remove(widgetId);
    panel.remove();
  }
}

/** Parallel requests share one check. */
function passCheck(): Promise<void> {
  pendingCheck ??= runCheck().finally(() => { pendingCheck = null; });
  return pendingCheck;
}

const isChallenge = (response: Response) => response.headers.get('cf-mitigated') === 'challenge';

/** Stop waiting when the caller's own time limit ends; the check goes on. */
function untilAborted(work: Promise<void>, signal?: AbortSignal | null): Promise<void> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const stop = () => { reject(new Error('Request expired during the security check')); };
    if (signal.aborted) { stop(); return; }
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => { signal.removeEventListener('abort', stop); });
  });
}

export function withBotChallenge(send: typeof fetch, check: () => Promise<void> = passCheck): typeof fetch {
  return async (input, init) => {
    const again = input instanceof Request ? input.clone() : input;
    const response = await send(input, init);
    if (!isChallenge(response)) return response;
    void response.body?.cancel().catch(() => {});
    let repeated: Response;
    try {
      const signal = init?.signal;
      const passed = check();
      // The expired request cannot be revived. Its owner already retries when
      // the connection returns, and a passed check means exactly that.
      void passed.then(() => { if (signal?.aborted) window.dispatchEvent(new Event('online')); }, () => {});
      await untilAborted(passed, signal);
      // The check takes seconds on a phone and used up the time of the first
      // request, which never reached the server: the repeated one has its own.
      const retry = signal ? retrySignal(signal) : null;
      repeated = await send(again, retry ? { ...init, signal: retry } : init);
      if (signal && retry) repeatedResponses.set(repeated, { first: signal, retry });
    } catch (error) {
      throw new TypeError('Security check not completed', { cause: error });
    }
    // A refusal by the check is not an answer from the server. Report it like a
    // missing connection, so nobody reads it as a revoked session or a bad code.
    if (isChallenge(repeated)) throw new TypeError('Security check not completed');
    return repeated;
  };
}

export function installBotChallenge(): void {
  window.fetch = withBotChallenge(window.fetch.bind(window));
}
