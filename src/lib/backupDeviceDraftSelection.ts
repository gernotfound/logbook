const MAX_DEVICE_RECOVERY_DRAFTS = 1024;
// The backup also contains raw, owner/epoch-bound recovery witnesses. Those
// remain exportable evidence, not portable drafts: never install them into a
// new device/session merely because their names begin with "draft:".
export const isPortableDeviceDraftKey = (name: string): boolean => {
    if (name === 'draft_exercise' || name === 'draft_routine') return true;
    const match = /^draft:([a-z0-9-]+):([a-zA-Z0-9_.:-]{1,128})$/.exec(name);
    if (!match) return false;
    const [, kind, target] = match;
    if (kind === 'pre-session' || kind === 'post-session') return true;
    if (kind === 'measurement' || kind === 'sleep' || kind === 'activity-steps') return true;
    if (kind.startsWith('activity-cardio-') && kind.length > 'activity-cardio-'.length) return true;
    return kind === 'buffered' && /^(input|textarea):[a-zA-Z0-9_.:-]{1,128}$/.test(target);
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

/** P4 attempt markers and retained input belong to the original archive.
 * A file claiming P3 metadata must not make them portable. */
export function hasOnlineDraftAttemptEvidence(value: string): boolean {
    let decoded: unknown;
    try { decoded = JSON.parse(value); } catch { return false; }
    return isRecord(decoded) && ((decoded.__logbookWorkoutRecoveryDraft === 1
        && (Object.hasOwn(decoded, 'onlineAttempt') || (isRecord(decoded.data) && Object.hasOwn(decoded.data, 'onlineRetained'))))
        || (decoded.__logbookDatedDraft === 2 && isRecord(decoded.values)
            && (Object.hasOwn(decoded.values, 'onlineAttempt') || Object.hasOwn(decoded.values, 'onlineRetained'))));
}

export interface BackupDeviceDraft {
    name: string;
    value: string;
}

/**
 * The recovery section is untrusted file content, not a local vault backup.
 * Workouts, timer and the causal envelope cannot be transplanted across
 * storage generations. Only independent drafts are eligible for a guarded
 * no-overwrite restore after the business import. In particular, independent
 * buffered/dated writer intents stay in the raw backup as provenance evidence
 * and are never counted or installed as portable drafts.
 */
export function selectBackupDeviceDrafts(recovery: unknown): BackupDeviceDraft[] {
    if (recovery === null || recovery === undefined) return [];
    if (!isRecord(recovery)) throw new Error('Backup: sezione recupero non valida.');
    if (!Object.hasOwn(recovery, 'device')) return [];
    if (!isRecord(recovery.device)) throw new Error('Backup: sezione bozze di recupero non valida.');
    const entries = Object.entries(recovery.device).filter(([name]) => isPortableDeviceDraftKey(name));
    if (entries.length > MAX_DEVICE_RECOVERY_DRAFTS) throw new Error('Backup: troppe bozze di recupero.');
    let total = 0;
    return entries.flatMap(([name, value]) => {
        if (typeof value !== 'string' || value.length > 100_000) {
            throw new Error('Backup: bozza di recupero non valida.');
        }
        total += value.length;
        if (total > 1_000_000) throw new Error('Backup: bozze di recupero troppo grandi.');
        if (!name.startsWith('draft:buffered:')) {
            let decoded: unknown;
            try { decoded = JSON.parse(value); } catch { throw new Error('Backup: bozza non JSON.'); }
            if (!isRecord(decoded)) throw new Error('Backup: bozza con struttura non valida.');
        }
        return hasOnlineDraftAttemptEvidence(value) ? [] : [{ name, value }];
    });
}

