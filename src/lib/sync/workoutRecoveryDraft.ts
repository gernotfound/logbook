import equal from 'fast-deep-equal';
import { readDeviceValueStrict, writeDeviceValue } from './deviceStorage';
import { decodeWorkoutRecoveryDraft } from './workoutRecoveryDraftRecord';

export function readWorkoutRecoveryDraftImage(name: string, owner: string): { value: unknown | null; raw: string | null } {
    const raw = readDeviceValueStrict(name, owner);
    if (raw === null) return { value: null, raw: null };
    return { value: decodeWorkoutRecoveryDraft(raw, name, owner).value, raw };
}

export function readWorkoutRecoveryDraft(name: string, owner: string): unknown | null {
    return readWorkoutRecoveryDraftImage(name, owner).value;
}

/** An unreadable previous draft is never overwritten or cleared automatically. */
export function writeWorkoutRecoveryDraft(
    name: string, owner: string, data: unknown | null, expectedRaw?: string | null,
): string | null {
    const current = readWorkoutRecoveryDraftImage(name, owner);
    // Owner equality alone cannot distinguish two editors in the same session.
    if (expectedRaw !== undefined && current.raw !== expectedRaw) {
        throw new Error('Bozza workout modificata da un’altra scheda: copia più recente conservata.');
    }
    if (data === null) {
        writeDeviceValue(name, null, owner);
        return null;
    }
    // Refreshing an unchanged draft must not invalidate a different mounted
    // editor's observed ciphertext.
    if (current.raw !== null && equal(current.value, data)) return current.raw;
    const raw = JSON.stringify(data);
    writeDeviceValue(name, raw, owner);
    return raw;
}
