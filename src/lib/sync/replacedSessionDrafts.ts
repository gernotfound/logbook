import { openScopedDeviceRecord } from './scopedDeviceRecord';
import { openScopedDatedDraft } from './scopedDatedDraft';
import { ACCOUNT_EDITOR_DRAFT_KEYS } from './deviceStorageKeys';
import { decodeWorkoutRecoveryDraft } from './workoutRecoveryDraftRecord';
import { onlineDraftAttemptSchema } from './onlineDraftAttempt';
import { stableStorageKeyInventory } from './stableStorageKeyInventory';

const DATED_DRAFT = /^draft:activity-(?:steps|cardio):[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const catalogDrafts = new Set<string>(ACCOUNT_EDITOR_DRAFT_KEYS);

function editorDraftNames(owner: string): string[] {
    if (typeof localStorage === 'undefined') return [];
    const prefix = `logbook:v2:${owner}:sealed:`;
    const names: string[] = [];
    for (const key of stableStorageKeyInventory('Bozze cambiate durante la sostituzione della sessione.')) {
        if (!key.startsWith(prefix)) continue;
        const name = key.slice(prefix.length);
        if (catalogDrafts.has(name) || DATED_DRAFT.test(name)) names.push(name);
    }
    return names;
}

/** A missing attempt is a draft that was never sent. A listed attempt is the
 * one receipt inspection proved was not committed. Every other attempt stays. */
function shouldDrop(attemptId: string | null, dropAttemptId: string | null, keepAttemptId: string | null) {
    if (attemptId !== null && attemptId === keepAttemptId) return false;
    if (attemptId === null) return true;
    return dropAttemptId !== null && attemptId === dropAttemptId;
}

function datedAttemptId(values: Record<string, string>) {
    if (!values.onlineAttempt) return null;
    return onlineDraftAttemptSchema.parse(JSON.parse(values.onlineAttempt)).attemptId;
}

/**
 * Drop editor drafts that belong to a session the receipt has shown was
 * replaced and not uploaded. An unreadable copy is left in place by throwing
 * before the new session witness is stored.
 */
export async function discardUnsentDraftsOfReplacedSession({
    owner, consentRevision, permitted, dropAttemptId, keepAttemptId,
}: {
    owner: string;
    consentRevision: number;
    permitted: () => boolean;
    dropAttemptId: string | null;
    keepAttemptId: string | null;
}) {
    for (const name of editorDraftNames(owner)) {
        if (DATED_DRAFT.test(name)) {
            const draft = await openScopedDatedDraft({ name, owner, revision: consentRevision, permitted });
            let dropped = false;
            try {
                const values = draft.current();
                if (values && shouldDrop(datedAttemptId(values), dropAttemptId, keepAttemptId)) {
                    draft.discard();
                    dropped = true;
                }
            } finally {
                if (!dropped) draft.close();
            }
            continue;
        }
        const device = await openScopedDeviceRecord(owner, name, permitted);
        try {
            const current = device.read();
            if (current.raw === null || current.plaintext === null) continue;
            const attemptId = decodeWorkoutRecoveryDraft(current.plaintext, name, owner).onlineAttempt?.attemptId ?? null;
            if (shouldDrop(attemptId, dropAttemptId, keepAttemptId)) device.replace(current.raw, null);
        } finally {
            device.close();
        }
    }
}
