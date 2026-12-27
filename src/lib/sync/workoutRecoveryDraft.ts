import equal from 'fast-deep-equal';
import { readDeviceValueStrict, writeDeviceValue } from './deviceStorage';
import { decodeWorkoutRecoveryDraft } from './workoutRecoveryDraftRecord';

export function readWorkoutRecoveryDraftImage(name: string, owner: string): { value: unknown | null; raw: string | null } {
    const raw = readDeviceValueStrict(name, owner);
    if (raw === null) return { value: null, raw: null };
    return { value: decodeWorkoutRecoveryDraft(raw, name, owner).value, raw };
}

/**
 * One draft per name: with two tabs open the last edit wins and neither is
 * blocked. `expectedRaw` only protects the cleanup, which must not remove a
 * copy written later in the other tab. An unreadable previous draft is never
 * overwritten or cleared automatically.
 */
export function writeWorkoutRecoveryDraft(
    name: string, owner: string, data: unknown | null, expectedRaw?: string | null,
): string | null {
    const current = readWorkoutRecoveryDraftImage(name, owner);
    if (data === null) {
        if (expectedRaw !== undefined && current.raw !== expectedRaw) return null;
        writeDeviceValue(name, null, owner);
        return null;
    }
    // Refreshing an unchanged draft must not disown it from the editor that wrote it.
    if (current.raw !== null && equal(current.value, data)) return current.raw;
    const raw = JSON.stringify(data);
    writeDeviceValue(name, raw, owner);
    return raw;
}
