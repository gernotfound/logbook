const MAX_RESPONSE_CHUNKS = 256;

// The outbound Request's timeout must also bound body consumption: a fetch
// adapter can return headers before the stream finishes, and cancellation may
// itself never settle. An incomplete response cannot prove provider erasure.
export async function boundedKindeManagementJson(response, maxBytes, signal) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0
    || !(signal instanceof AbortSignal)) return null;
  const length = response?.headers?.get('content-length');
  if (!(response instanceof Response) || response.status !== 200 || response.redirected
    || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
    || !response.body || signal.aborted
    || (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes))) {
    if (response?.body) void response.body.cancel().catch(() => {});
    return null;
  }

  const reader = response.body.getReader();
  let complete = false;
  let received = 0;
  const chunks = [];
  const onAbort = () => abortRead(null);
  let abortRead;
  const aborted = new Promise(resolve => { abortRead = resolve; });
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    for (let count = 0; count <= MAX_RESPONSE_CHUNKS; count += 1) {
      const next = await Promise.race([reader.read(), aborted]);
      if (!next || signal.aborted) return null;
      if (next.done) {
        complete = true;
        const bytes = new Uint8Array(received);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      }
      // The final read may observe EOF, never a 257th payload chunk.
      if (count === MAX_RESPONSE_CHUNKS) return null;
      if (!(next.value instanceof Uint8Array)) return null;
      received += next.value.byteLength;
      if (received > maxBytes) return null;
      chunks.push(next.value);
    }
    return null;
  } catch { return null; }
  finally {
    signal.removeEventListener('abort', onAbort);
    if (!complete) void reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch { /* An aborted read can remain pending. */ }
  }
}
