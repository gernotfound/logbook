import type { SyncResult } from '../../types';
import { captureSession, isCurrentSession } from './session';
import { evaluateGuestJournal } from './guestJournalStatus';
import { classifySyncFailure } from './syncFailure';

type LegacyWriter = (data: Record<string, unknown>, revision?: number) => Promise<SyncResult>;
let legacyWriter: LegacyWriter | null = null;
let leases = 0;
let epoch = 0;

/**
 * The old Firebase writer belongs exclusively to a mounted AuthProvider.
 * Never load it from the shared Zustand sync slice used by guest and Kinde.
 */
export function installLegacyJournalWriter(next: LegacyWriter): () => void {
    if (typeof next !== 'function' || (legacyWriter !== null && legacyWriter !== next)) {
        throw new Error('Writer legacy già associato alla sessione corrente.');
    }
    if (!legacyWriter) epoch += 1;
    legacyWriter = next;
    leases += 1;
    let disposed = false;
    return () => {
        if (disposed) return;
        disposed = true;
        if (legacyWriter !== next) return;
        leases -= 1;
        if (leases === 0) {
            legacyWriter = null;
            epoch += 1;
        }
    };
}

export async function saveOwnerJournal(data: Record<string, unknown>, revision?: number): Promise<SyncResult> {
    try {
        const session = captureSession();
        if (session.owner === 'guest') return evaluateGuestJournal(session);
        const writer = legacyWriter;
        const generation = epoch;
        if (!writer || !isCurrentSession(session)) {
            throw new Error('Sessione account legacy non verificata: journal conservato.');
        }
        const result = await writer(data, revision);
        // An old writer's HTTP result cannot become an ACK after unmount or
        // replacement, even when the new account happens to reuse the UID.
        if (legacyWriter !== writer || epoch !== generation || !isCurrentSession(session)) {
            throw new Error('Sessione cambiata durante la replica: journal preservato.');
        }
        return result;
    } catch (error) {
        return classifySyncFailure(error);
    }
}
