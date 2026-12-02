import equal from 'fast-deep-equal';
import type { UserData } from '../../types';
import { readLocal } from '../sync/localArchiveBootstrap';
import { readDeviceValueStrict } from '../sync/deviceStorage';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { isReloadSessionCurrent, prepareForReload } from '../sync/reloadBarrier';
import { captureSession, isActiveGuestSession, isCurrentSession } from '../sync/session';
import { readVaultControl, requireUnlockedLocalKey } from '../sync/secureArchiveSession';

/**
 * Read-only candidate source for an EXPLICIT future guest→Kinde transfer.
 * This is not a transfer receipt or an account grant. The caller must pin and
 * recheck the original guest generation/revision during its eventual atomic
 * account write, then obtain a real D1 receipt before considering any cleanup.
 */
export type KindeGuestTransferSource = {
    kind: 'source-observed';
    witness: {
        guestGeneration: string;
        sourceRevision: number;
        vaultEpoch: string;
    };
    // Guest legal consent is deliberately excluded. Kinde requires a distinct
    // trusted acceptance and never inherits permission from this snapshot.
    data: UserData;
};

export async function inspectKindeGuestTransferSource(
    stillCurrent: () => boolean = () => true,
): Promise<KindeGuestTransferSource> {
    const session = captureSession();
    const current = () => {
        try {
            return stillCurrent() && session.owner === 'guest'
                && typeof session.guestSessionId === 'string' && session.guestSessionId.length > 0
                && isActiveGuestSession() && isCurrentSession(session);
        } catch { return false; }
    };
    if (!current()) throw new Error('Generazione ospite non verificata: archivio preservato.');

    // Reconcile every open editor and the synchronous workout device witness
    // before observing a source for an OAuth navigation.
    const reloaded = await prepareForReload();
    if (!current() || !isReloadSessionCurrent(reloaded)
        || reloaded.owner !== session.owner || reloaded.guestSessionId !== session.guestSessionId) {
        throw new Error('Archivio ospite cambiato durante la preparazione: nessun trasferimento.');
    }

    return withGuestLifecycleLock<KindeGuestTransferSource>(async () => {
        if (!current()) throw new Error('Generazione ospite sostituita.');
        const key = requireUnlockedLocalKey('guest');
        const vault = readVaultControl('guest');
        if (!vault || vault.phase !== 'active') throw new Error('Archivio ospite non disponibile.');
        const first = await readLocal('guest');
        if (!current() || requireUnlockedLocalKey('guest') !== key || !first) {
            throw new Error('Archivio ospite non verificabile: dati conservati.');
        }
        // The account writer cannot silently reinterpret an unfinished device
        // workout or an unacknowledged causal intent as an ordinary business row.
        if (readDeviceValueStrict('workout', 'guest') !== null || first.data.activeWorkout
            || first.pending.length > 0 || first.replica !== null
            || first.cloudflareDelivery || first.cloudflareReplicaClaim
            || first.cloudflareReplicaRetirement || first.cloudIntegrityFence) {
            throw new Error('Archivio con allenamento o operazioni da recuperare: trasferimento sospeso.');
        }
        const data = structuredClone(first.data);
        delete data.legalConsent;
        const second = await readLocal('guest');
        if (!current() || requireUnlockedLocalKey('guest') !== key
            || !equal(first, second) || !equal(vault, readVaultControl('guest'))) {
            throw new Error('Archivio ospite modificato durante la lettura: riprovare.');
        }
        return {
            kind: 'source-observed',
            witness: {
                guestGeneration: session.guestSessionId!,
                sourceRevision: first.revision,
                vaultEpoch: vault.epoch,
            },
            data,
        };
    });
}
