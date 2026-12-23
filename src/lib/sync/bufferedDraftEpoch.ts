import { readDeviceValueStrict, writeDeviceValue } from './deviceStorage';

export type BufferedDraftSnapshot = {
    value: string | null;
    /** Exact plaintext representation, not the underlying AEAD ciphertext. */
    raw: string | null;
};

class BufferedDraftConflictError extends Error {
    constructor() {
        super('Bozza modificata da un’altra scheda: copia corrente conservata.');
        this.name = 'BufferedDraftConflictError';
    }
}

/**
 * A single strict read returns both the user-facing value and the exact
 * document image the editor observed. Checking only the owner does not detect a different editor writing the same workout and field.
 */
export function readBufferedDraftSnapshot(name: string, owner: string): BufferedDraftSnapshot {
    const raw = readDeviceValueStrict(name, owner);
    return { value: raw, raw };
}

export function assertBufferedDraftUnchanged(name: string, owner: string, expectedRaw: string | null): void {
    if (readBufferedDraftSnapshot(name, owner).raw !== expectedRaw) {
        throw new BufferedDraftConflictError();
    }
}

/**
 * Conditional replacement/clear. The caller must carry forward the exact raw
 * image returned by the last successful write. A stale editor must not use a
 * fresh read to authorize overwriting a newer image it never observed.
 *
 * localStorage has no compare-and-swap primitive: this protects observable
 * interleavings, but simultaneous read-then-write across JS realms still
 * requires a distinct cross-tab serialization protocol.
 */
export function writeBufferedDraft(
    name: string, owner: string, value: string | null,
    expectedRaw?: string | null,
): string | null {
    const current = readBufferedDraftSnapshot(name, owner);
    if (expectedRaw !== undefined && current.raw !== expectedRaw) {
        throw new BufferedDraftConflictError();
    }
    writeDeviceValue(name, value, owner);
    return value;
}
