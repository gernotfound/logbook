/** A single provider owns the realm's authenticated identity source.
 *
 * The local owner is a storage namespace, NOT an authentication claim.
 * A Kinde implementation must be installed only after the legacy Firebase
 * provider is retired and must independently enforce its cookie/session
 * continuity before permitting any account vault or cloud operations.
 */
export type AuthenticatedIdentityReader = () => { readonly uid: unknown } | null;

export function createAuthenticatedIdentitySource() {
    let reader: AuthenticatedIdentityReader | null = null;
    let legacyRecoveryReader: ((uid: string) => boolean) | null = null;
    let leases = 0;

    const install = (
        next: AuthenticatedIdentityReader,
        retiredGuestRecovery?: (uid: string) => boolean,
    ): (() => void) => {
        const recovery = retiredGuestRecovery ?? null;
        if (typeof next !== 'function' || (recovery !== null && typeof recovery !== 'function')
            || (reader !== null && (reader !== next || legacyRecoveryReader !== recovery))) {
            throw new Error('Provider di identità già associato alla sessione corrente');
        }
        reader = next;
        legacyRecoveryReader = recovery;
        leases += 1;
        let disposed = false;
        return () => {
            if (disposed) return;
            disposed = true;
            // Two mounts of the same provider may coexist during React
            // transitions. One cleanup must not revoke the other mount's
            // active reader; a stale disposer cannot remove a replacement.
            if (reader !== next) return;
            leases -= 1;
            if (leases === 0) {
                reader = null;
                legacyRecoveryReader = null;
            }
        };
    };

    const readUid = (): string | null => {
        if (reader === null) return null;
        const identity = reader();
        if (identity === null) return null;
        if (!identity || typeof identity.uid !== 'string'
            || identity.uid.length === 0 || identity.uid.includes('/')) {
            throw new Error('Identità autenticata non valida');
        }
        return identity.uid;
    };

    // A persisted owner hint is not a session: the caller may consider it
    // only when an explicit provider has accepted responsibility for Auth.
    const hasReader = (): boolean => reader !== null;

    // The historic guest-to-Firebase handoff is not an identity source.
    // Only the mounted legacy provider may supply its strict recovery reader.
    // Kinde and guest must never adopt that marker as an account owner.
    const hasRetiredGuestRecovery = (uid: string): boolean =>
        legacyRecoveryReader !== null && readUid() === uid && legacyRecoveryReader(uid);

    return { install, readUid, hasReader, hasRetiredGuestRecovery };
}

export const authenticatedIdentitySource = createAuthenticatedIdentitySource();

/**
 * Checks only whether a registered provider still names the same storage owner.
 * This is NOT a session grant or permission to ACK: callers must also fence the
 * captured session, consent revision and cloud operation separately.
 */
export function matchesAuthenticatedOwner(
    owner: string,
    readUid: () => string | null = authenticatedIdentitySource.readUid,
): boolean {
    if (!owner.startsWith('user:') || owner.length === 5) return false;
    try { return readUid() === owner.slice(5); }
    catch { return false; }
}
