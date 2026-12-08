import { trustedBackendUrl } from './backendApi';

// Read-only Firebase receipt transport. The caller rechecks owner/session,
// trusted completion and current consent before permitting a local purge.
export async function fetchHealthDataErasureReceipt(
  headers: { authorization: string; 'x-firebase-appcheck': string },
): Promise<unknown> {
  const response = await fetch(trustedBackendUrl('/api/health-data-erasure'), {
    method: 'GET', cache: 'no-store', signal: AbortSignal.timeout(12_000), headers,
  });
  if (!response.ok) {
    throw new Error('Non è stato possibile verificare la ricevuta della cancellazione cloud.');
  }
  return response.json();
}
