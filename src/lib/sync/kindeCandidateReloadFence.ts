import { UserMessageError } from '../userMessage';

/**
 * The Kinde fitness realm owns an encrypted archive independent of the
 * guest Zustand session. A PWA update must not treat a live account realm
 * as an empty login screen merely because the guest identity reader is null.
 *
 * The registry is document-local; it never grants an owner, restores keys or
 * persists a permission. Every open realm supplies its own trusted session,
 * vault and IndexedDB readback checks. Losing any proof fails the reload.
 */
export type KindeCandidateReloadGuard = {
    current: () => boolean;
    verifyDurable: () => Promise<void>;
};

const guards = new Set<KindeCandidateReloadGuard>();
let epoch = 0;

/** The realm is saving, closing or reopening: the same check can pass once it
 * settles. An unreadable archive is never reported with this error. */
export class KindeCandidateReloadUnsettledError extends UserMessageError {
    constructor() {
        super('TheLogBook sta controllando i tuoi dati. Attendi qualche secondo, poi riprova ad aggiornare.');
        this.name = 'KindeCandidateReloadUnsettledError';
    }
}
const reloadBlocked = () => new KindeCandidateReloadUnsettledError();

export function registerKindeCandidateReloadGuard(guard: KindeCandidateReloadGuard): () => void {
    if (!guard.current()) throw reloadBlocked();
    guards.add(guard);
    epoch += 1;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        guards.delete(guard);
        epoch += 1;
    };
}

export function isKindeCandidateReloadCurrent(expectedEpoch: number | undefined): boolean {
    if (expectedEpoch === undefined && guards.size !== 0) return false;
    if (expectedEpoch !== undefined && expectedEpoch !== epoch) return false;
    for (const guard of guards) {
        try {
            if (!guard.current()) return false;
        } catch { return false; }
    }
    return true;
}

export function assertNoOpenKindeCandidateRealmForSynchronousReload(): void {
    // The forced-update barrier is synchronous, so it cannot attest an
    // IndexedDB readback. A live Kinde realm must use the async PWA barrier.
    if (guards.size !== 0) throw reloadBlocked();
}

export async function verifyKindeCandidateReload(): Promise<number> {
    const expectedEpoch = epoch;
    for (const guard of guards) {
        if (!isKindeCandidateReloadCurrent(expectedEpoch)) throw reloadBlocked();
        try {
            await guard.verifyDurable();
        } catch (error) {
            // A realm closed under its own readback rejects it generically.
            // Only a realm that is still current proves a storage failure.
            if (!isKindeCandidateReloadCurrent(expectedEpoch)) throw reloadBlocked();
            throw error;
        }
        if (!isKindeCandidateReloadCurrent(expectedEpoch)) throw reloadBlocked();
    }
    if (!isKindeCandidateReloadCurrent(expectedEpoch)) throw reloadBlocked();
    return expectedEpoch;
}
