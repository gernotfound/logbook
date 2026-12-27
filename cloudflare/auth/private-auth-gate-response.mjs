// A private service binding is trusted for routing, not for unbounded
// response times or memory. A failed authorization must never become a grant.
const TOTAL_MS = 10_000;
const IDLE_MS = 2_000;
const MAX_BYTES = 4_096;
const MAX_CHUNKS = 256;

/**
 * Bound the entire private AuthGate exchange, including headers and JSON body.
 * Preserve non-2xx statuses for each caller's existing error contract.
 * @param {{fetch(request: Request): Promise<Response>}} service
 * @param {Request} request
 * @param {{ allowEmptyPilotAttestation?: boolean }} [options]
 * @returns {Promise<{status: number, claims: any, recoveryGeneration?: number}>}
 */
export async function fetchPrivateAuthGate(service, request, { allowEmptyPilotAttestation = false } = {}) {
  if (request.signal.aborted) throw new Error('auth-gate-unavailable');
  const controller = new AbortController();
  const timedOut = Symbol('auth-gate-timeout');
  const disconnected = Symbol('auth-gate-disconnected');
  // The service and stream reader may ignore AbortSignal. Race the caller's
  // disconnect independently so no abandoned exchange can complete a grant.
  let onDisconnect;
  const disconnectDeadline = new Promise(resolve => {
    onDisconnect = () => { controller.abort(); resolve(disconnected); };
  });
  request.signal.addEventListener('abort', onDisconnect, { once: true });
  if (request.signal.aborted) onDisconnect();
  let totalTimer;
  const totalDeadline = new Promise(resolve => {
    totalTimer = setTimeout(() => {
      controller.abort();
      resolve(timedOut);
    }, TOTAL_MS);
  });
  let response;
  let reader;
  let complete = false;
  try {
    if (request.signal.aborted) throw new Error('auth-gate-unavailable');
    response = await Promise.race([
      service.fetch(new Request(request, { signal: controller.signal })),
      totalDeadline,
      disconnectDeadline,
    ]);
    if (!(response instanceof Response) || controller.signal.aborted) {
      throw new Error('auth-gate-unavailable');
    }
    // An admission attestation deliberately has no claims or body. Accept its
    // exact 204 only for the explicit private admission exchange; never interpret
    // other 2xx, cookies or redirects as an authorization witness.
    if (allowEmptyPilotAttestation && response.status === 204) {
      const directives = response.headers.get('cache-control')?.toLowerCase().split(',') ?? [];
      if (response.body !== null || response.headers.has('set-cookie')
        || response.headers.has('location')
        || (response.headers.get('content-length') !== null
          && response.headers.get('content-length') !== '0')
        || !directives.some(value => value.trim() === 'no-store')) {
        throw new Error('auth-gate-invalid-pilot-attestation');
      }
      return { status: 204, claims: null };
    }
    // The internal authorization contract grants claims only on exact 200.
    // 201/202/206 are not interchangeable with a completed identity proof.
    if (response.status !== 200) {
      if (response.ok) throw new Error('auth-gate-unexpected-success-status');
      return { status: response.status, claims: null };
    }

    const declared = response.headers.get('content-length');
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BYTES)) {
      throw new Error('auth-gate-invalid-size');
    }
    if (!response.body) throw new Error('auth-gate-empty-body');
    reader = response.body.getReader();
    const parts = [];
    let size = 0;
    // The limit counts data chunks; the following EOF read is not a data chunk.
    for (let count = 0; count <= MAX_CHUNKS; count += 1) {
      let idleTimer;
      const idleDeadline = new Promise(resolve => {
        idleTimer = setTimeout(() => resolve(timedOut), IDLE_MS);
      });
      let next;
      try {
        next = await Promise.race([reader.read(), totalDeadline, idleDeadline, disconnectDeadline]);
      } finally {
        clearTimeout(idleTimer);
      }
      if (!next || typeof next !== 'object' || controller.signal.aborted || request.signal.aborted) {
        throw new Error('auth-gate-read-timeout');
      }
      if (next.done) {
        complete = true;
        break;
      }
      if (count === MAX_CHUNKS) throw new Error('auth-gate-too-many-chunks');
      if (!(next.value instanceof Uint8Array)) throw new Error('auth-gate-invalid-chunk');
      size += next.value.byteLength;
      if (size > MAX_BYTES) throw new Error('auth-gate-oversize');
      parts.push(next.value);
    }
    if (!complete) throw new Error('auth-gate-too-many-chunks');
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    const claims = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const generationHeader = response.headers.get('x-logbook-private-recovery-generation');
    if (generationHeader === null) return { status: response.status, claims };
    if (!/^[1-9][0-9]{0,14}$/.test(generationHeader)
      || !Number.isSafeInteger(Number(generationHeader))) {
      throw new Error('auth-gate-invalid-recovery-generation');
    }
    return { status: response.status, claims, recoveryGeneration: Number(generationHeader) };
  } finally {
    clearTimeout(totalTimer);
    request.signal.removeEventListener('abort', onDisconnect);
    if (reader) {
      if (!complete) void reader.cancel().catch(() => {});
      try { reader.releaseLock(); } catch { /* An interrupted read may still be pending. */ }
    } else if (response instanceof Response && response.body) {
      void response.body.cancel().catch(() => {});
    }
    controller.abort();
  }
}
