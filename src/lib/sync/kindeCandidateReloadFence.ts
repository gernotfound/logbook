/**
 * The Kinde fitness candidate owns an encrypted archive independent of the
 * legacy Zustand session. A PWA update must not treat a live candidate realm
 * as an empty login screen merely because the legacy identity reader is null.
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

const reloadBlocked = () => new Error(
    'Archivio account in verifica: aggiornamento sospeso. I dati locali sono conservati.',
);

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
        await guard.verifyDurable();
        if (!isKindeCandidateReloadCurrent(expectedEpoch)) throw reloadBlocked();
    }
    if (!isKindeCandidateReloadCurrent(expectedEpoch)) throw reloadBlocked();
    return expectedEpoch;
}
