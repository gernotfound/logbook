import { decodeDeviceRecord, openScopedDeviceRecord, UnreadableDeviceRecordError } from './scopedDeviceRecord';
import { openScopedDatedDraft } from './scopedDatedDraft';
import { ACCOUNT_EDITOR_DRAFT_KEYS } from './deviceStorageKeys';
import { decodeWorkoutRecoveryDraft } from './workoutRecoveryDraftRecord';
import { stableStorageKeyInventory } from './stableStorageKeyInventory';

const DATED_DRAFT = /^draft:activity-(?:steps|cardio):[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
// A workout lives only on this device until it ends (PO 2026-12-24): signing
// in again, or elsewhere, must not cost the person the session in progress.
const catalogDrafts = new Set<string>(ACCOUNT_EDITOR_DRAFT_KEYS.filter(name => name !== 'draft:active-workout'));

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

/**
 * Drop editor input of a replaced session that the user never saved. A draft
 * with an attempt was saved: the merge of that save decides its outcome. An
 * unreadable copy stays where it is and must not keep the whole diary closed:
 * its editor reports it and lets its owner drop it. Any other failure stops the
 * replacement before the new session witness is stored.
 */
export async function discardUnsentDraftsOfReplacedSession({
    owner, consentRevision, permitted,
}: {
    owner: string;
    consentRevision: number;
    permitted: () => boolean;
}) {
    for (const name of editorDraftNames(owner)) {
        try { await discardUnsentDraft({ name, owner, consentRevision, permitted }); }
        catch (error) { if (!(error instanceof UnreadableDeviceRecordError)) throw error; }
    }
}

async function discardUnsentDraft({ name, owner, consentRevision, permitted }: {
    name: string; owner: string; consentRevision: number; permitted: () => boolean;
}) {
    if (DATED_DRAFT.test(name)) {
        const draft = await openScopedDatedDraft({ name, owner, revision: consentRevision, permitted });
        let dropped = false;
        try {
            const values = draft.current();
            if (values && !values.onlineAttempt) {
                draft.discard();
                dropped = true;
            }
        } finally {
            if (!dropped) draft.close();
        }
        return;
    }
    const device = await openScopedDeviceRecord(owner, name, permitted);
    try {
        const { raw, plaintext } = device.read();
        if (raw === null || plaintext === null) return;
        const { onlineAttempt } = decodeDeviceRecord({ name, raw }, () => decodeWorkoutRecoveryDraft(plaintext, name, owner));
        if (!onlineAttempt) device.replace(raw, null);
    } finally {
        await device.close();
    }
}
