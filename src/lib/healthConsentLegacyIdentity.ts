import type { LegacyAuthenticatedPrincipal } from './auth/legacyAuthenticatedPrincipal';
import type { ServerStatus } from './healthConsentTransportContract';

type LegacyConsentRequest = (user: LegacyAuthenticatedPrincipal, method: 'GET' | 'POST', body?: unknown) => Promise<ServerStatus>;
type LegacyConsentLoader = () => Promise<LegacyConsentRequest>;

// Legacy consent has a synchronous Auth boundary, but the guest and Kinde
// shells must not initialize Firebase merely by importing consent policy.
// Only the mounted legacy AuthProvider may supply this reader.
let reader: (() => LegacyAuthenticatedPrincipal | null) | null = null;
let transportLoader: LegacyConsentLoader | null = null;
let transportEpoch = 0;
let leases = 0;
const stamps = new WeakMap<LegacyAuthenticatedPrincipal, number>();
let nextStamp = 0;

export function installLegacyHealthConsentIdentity(
  next: () => LegacyAuthenticatedPrincipal | null, loadTransport?: LegacyConsentLoader,
): () => void {
  const loader = loadTransport ?? null;
  if (reader !== null && (reader !== next || transportLoader !== loader)) {
    throw new Error('Sessione consenso legacy già associata.');
  }
  if (reader === null) transportEpoch += 1;
  reader = next;
  transportLoader = loader;
  leases += 1;
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    if (reader !== next) return;
    leases -= 1;
    if (leases === 0) {
      reader = null;
      transportLoader = null;
      transportEpoch += 1;
    }
  };
}

// The transport is also a provider-owned capability, not a dynamic Firebase
// import in the shared guest/Kinde consent policy.
export async function loadLegacyHealthConsentTransport(): Promise<LegacyConsentRequest> {
  const loader = transportLoader;
  const epoch = transportEpoch;
  if (!loader) throw new Error('Trasporto consenso legacy non disponibile.');
  const request = await loader();
  if (transportLoader !== loader || transportEpoch !== epoch || typeof request !== 'function') {
    throw new Error('Sessione consenso legacy cambiata.');
  }
  return request;
}

// Absence of a mounted provider is never an authenticated consent grant.
export function readLegacyHealthConsentUser(): LegacyAuthenticatedPrincipal | null {
  return reader?.() ?? null;
}

// Keep only a numeric identity witness in long-lived consent caches. A
// Firebase LegacyAuthenticatedPrincipal (which may retain credential state) must not be held there.
export function legacyHealthConsentUserStamp(user: LegacyAuthenticatedPrincipal): number {
  const existing = stamps.get(user);
  if (existing !== undefined) return existing;
  if (!Number.isSafeInteger(nextStamp + 1)) throw new Error('Generazione identità esaurita.');
  const stamp = ++nextStamp;
  stamps.set(user, stamp);
  return stamp;
}
