import { decodeDeviceRecord, openScopedDeviceRecord } from '../sync/scopedDeviceRecord';
import { draftRegistry } from '../utils/draftRegistry';
import { requiredUpdateRecoveryRegistry } from '../sync/requiredUpdateRecovery';
import { protectedDeviceKey, type ACCOUNT_EDITOR_DRAFT_KEYS } from '../sync/deviceStorageKeys';
import { readBrowserValueStrict } from '../sync/browserStorage';
import { decodeWorkoutRecoveryDraft, encodeAccountWorkoutRecoveryDraft } from '../sync/workoutRecoveryDraftRecord';
import type { DomainOperationBatch } from '../sync/domainOperations';
import type { UserData } from '../../types';
import { onlineDraftAttemptSchema, type OnlineDraftAttempt,
    type RegisterOnlineDraftAttempt, type ResolveOnlineDraftAttempt } from '../sync/onlineDraftAttempt';

// A known editor validation/conflict before staging is not an Auth failure.
export class KindeDraftConflictError extends Error {}

// The verified target no longer exists, so there is no editor to reopen.
export class KindeDraftDiscarded extends Error {}

// Drafts compare business state and owner/consent, not sync metadata.
type KindeDraftCommitBasis = Readonly<{ owner: string; consentRevision?: number; data: UserData }>;
export type KindeDraftWriteGuard = (current: KindeDraftCommitBasis | undefined, register: RegisterOnlineDraftAttempt) => boolean;
export type KindeDraftScope = { owner: string; revision: number; permitted: () => boolean;
    resolveAttempt: ResolveOnlineDraftAttempt; verifyDraftView: () => Promise<void> };

/** What a dated copy must hold for its editor to open it at all. */
export const datedDraftCheck = (schema: { parse: (value: unknown) => unknown }) => (values: Record<string, string>) => {
    schema.parse(values);
    if (Object.hasOwn(values, 'onlineAttempt')) datedAttempt(values);
};
function datedAttempt(values: Record<string, string>) {
    if (values.submitted !== 'yes') throw new Error('Tentativo bozza non verificabile.');
    return onlineDraftAttemptSchema.parse(JSON.parse(values.onlineAttempt));
}

/** The dated record stays under the same editor lock. */
export async function recoverOnlineDatedDraft(name: string, draft: {
    current: () => Record<string, string> | null; replace: (values: Record<string, string>) => void; clear: () => void;
}, resolveAttempt: ResolveOnlineDraftAttempt) {
    const values = draft.current();
    if (!values || !Object.hasOwn(values, 'onlineAttempt')) return;
    const status = await resolveAttempt(name, datedAttempt(values));
    if (status !== 'aborted') {
        draft.clear();
        return;
    }
    const { onlineAttempt: _marker, ...original } = values;
    draft.replace({ ...original, submitted: 'no' });
}

export async function discardOnlineDatedConflict(draft: { clear: () => void }, verify: () => Promise<void>) {
    await verify();
    draft.clear();
}

export type KindeCatalogDraftController<Handle> = {
    handle: Handle;
    prepare: (data: UserData) => {
        operation: DomainOperationBatch;
        beforeCommit: KindeDraftWriteGuard;
        clearAfterCommit?: () => void;
        /** The copy sent with this commit, for when the device refuses to clear it. */
        sentCopy?: () => ResumableCopy;
        verifyConfirmed?: () => Promise<boolean>;
        /** Only for input written before this view was read: what it was written on, and when. */
        shown?: UserData;
        writtenAt?: number;
    };
};

type EditorDraftKey = typeof ACCOUNT_EDITOR_DRAFT_KEYS[number];
type ResumableCopy = { key: EditorDraftKey; raw: string | null };
/** Copies whose save is already in the diary, still here because the device refused to remove them. */
export type SettledCopies = Partial<Record<EditorDraftKey, string>>;

/** An entry left halfway, without opening the record. A copy that cannot be read
 * still counts, because opening it is what explains the problem. */
export function hasStoredCatalogDraft({ owner, settledCopies }: { owner: string; settledCopies?: Readonly<SettledCopies> },
    key: EditorDraftKey): boolean {
    try {
        const raw = readBrowserValueStrict(protectedDeviceKey(key, owner));
        return raw !== null && raw !== settledCopies?.[key];
    }
    catch { return true; }
}

/** The editors a page offers to resume, seen by presence alone. */
export const RESUMABLE_DRAFT_KEYS = ['draft_routine', 'draft_exercise', 'draft_training_cycle',
    'draft:history-workout', 'draft_measurement', 'draft_sleep'] as const satisfies readonly (typeof ACCOUNT_EDITOR_DRAFT_KEYS[number])[];

/**
 * Right after a complete load, removes the copy of a save that is settled:
 * already in the diary, or overtaken by a later change from another device.
 * One never sent, or sent and not received, stays for its editor. Returns the
 * settled copy when the device refuses to remove it.
 */
export async function releaseSettledCatalogDraft({ owner, revision, permitted, resolveAttempt }: KindeDraftScope,
    key: typeof RESUMABLE_DRAFT_KEYS[number]): Promise<string | null> {
    const device = await openScopedDeviceRecord(owner, key, permitted);
    try {
        const { raw, plaintext } = device.read();
        if (raw === null || plaintext === null) return null;
        const stored = decodeWorkoutRecoveryDraft(plaintext, key, owner);
        if (stored.revision !== revision || !stored.onlineAttempt
            || await resolveAttempt(key, stored.onlineAttempt, true) === 'aborted') return null;
        try { device.replace(raw, null); }
        catch { return raw; }
        return null;
    } finally { await device.close(); }
}

export async function openKindeCatalogDraft<T extends { submitted: boolean }>({
    owner, key, revision, permitted, parse, initialize, resolveAttempt, verifyDraftView, resetAfterAbort, afterResolution,
}: KindeDraftScope & {
    key: EditorDraftKey;
    resetAfterAbort?: (submitted: T) => T;
    afterResolution?: (submitted: T) => T | null;
    parse: (value: unknown) => T;
    initialize: () => T;
}) {
    if (!owner.startsWith('user:') || !Number.isSafeInteger(revision) || revision < 1) {
        throw new Error('Consenso della bozza non verificabile.');
    }
    const device = await openScopedDeviceRecord(owner, key, permitted);
    try {
        const { raw: storedRaw, plaintext } = device.read();
        let raw = storedRaw;
        let draft: T;
        let marker: OnlineDraftAttempt | undefined;
        if (storedRaw === null || plaintext === null) draft = initialize();
        else {
            const stored = decodeDeviceRecord({ name: key, raw: storedRaw }, () => {
                const decoded = decodeWorkoutRecoveryDraft(plaintext, key, owner);
                if (decoded.revision !== revision) throw new Error('Bozza di un consenso precedente. Copia conservata.');
                const value = parse(decoded.value);
                if (decoded.onlineAttempt && !value.submitted) throw new Error('Tentativo bozza non verificabile.');
                return { value, onlineAttempt: decoded.onlineAttempt };
            });
            draft = stored.value;
            if (stored.onlineAttempt) {
                marker = stored.onlineAttempt;
                const attemptStatus = await resolveAttempt(key, marker);
                if (attemptStatus !== 'aborted') {
                    const remaining = afterResolution?.(draft) ?? null;
                    const next = remaining === null ? null : parse(remaining);
                    if (next?.submitted) throw new Error('Riconciliazione bozza non verificabile.');
                    raw = device.replace(raw, next === null ? null : encodeAccountWorkoutRecoveryDraft(key, owner, revision, next));
                    marker = undefined;
                    draft = next ?? initialize();
                } else {
                    const restored = parse(resetAfterAbort ? resetAfterAbort(draft) : { ...draft, submitted: false });
                    if (restored.submitted) throw new Error('Ripresa bozza non verificabile.');
                    raw = device.replace(raw, encodeAccountWorkoutRecoveryDraft(key, owner, revision, restored));
                    draft = restored;
                    marker = undefined;
                }
            }
        }
        const current = () => {
            if (device.read().raw !== raw) throw new Error('Bozza cambiata: copia più recente conservata.');
            return draft;
        };
        // The archive readback cannot prove a device-only form's latest
        // ciphertext. Like dated editors, a mounted P4 editor must attest
        // its exact observed record before either reload path; do not rewrite it.
        const verify = () => { current(); };
        draftRegistry.register(verify);
        const unregisterRecovery = requiredUpdateRecoveryRegistry.register(verify);
        const close = () => {
            draftRegistry.unregister(verify);
            unregisterRecovery();
            void device.close();
        };
        const persist = (next: T, onlineAttempt?: OnlineDraftAttempt) => {
            const validated = parse(next);
            raw = device.replace(raw, encodeAccountWorkoutRecoveryDraft(key, owner, revision, validated, onlineAttempt));
            draft = validated;
            marker = onlineAttempt;
        };
        const clear = () => {
            raw = device.replace(raw, null);
            draft = initialize();
            marker = undefined;
        };
        const discard = () => {
            raw = device.replace(raw, null);
            close();
        };
        // A composite slot may retain other untouched inputs after exactly
        // one acknowledged operation. Never clear those along with its marker.
        const clearConfirmed = () => {
            if (!afterResolution) { discard(); return; }
            const remaining = afterResolution(current());
            if (remaining === null) { discard(); return; }
            if (remaining.submitted) throw new Error('Riconciliazione bozza non verificabile.');
            persist(remaining);
            close();
        };
        return {
            current, discard, clear, close,
            discardConflict: async (next: T, retainCompatibleInput = false) => {
                if (draft.submitted || marker || raw === null) return false;
                const validated = parse(next);
                await verifyDraftView();
                // replace checks the exact ciphertext, vault and current editor lease after the await.
                raw = device.replace(raw, retainCompatibleInput ? encodeAccountWorkoutRecoveryDraft(key, owner, revision, validated) : null);
                draft = validated;
                return true;
            },
            editable: () => {
                const value = current();
                if (value.submitted) throw new Error('Salvataggio già tentato. Verifica l’archivio.');
                return value;
            },
            persist,
            prepareCommit: <Operation extends DomainOperationBatch>(submitted: T, operation: Operation, verify?: (envelope: KindeDraftCommitBasis) => void,
                attempt?: Partial<T>) => ({
                operation,
                beforeCommit: (envelope: KindeDraftCommitBasis | undefined, register: RegisterOnlineDraftAttempt) => {
                    if (current() !== submitted || envelope?.consentRevision !== revision || envelope.owner !== owner) return false;
                    verify?.(envelope);
                    // The exact attempt survives a crash or an ambiguous outcome
                    // without permitting the same user intent to be sent twice.
                    const marked = { ...submitted, ...attempt, submitted: true };
                    register(key, marker => persist(marked, marker));
                    return true;
                },
                clearAfterCommit: clearConfirmed,
                sentCopy: () => ({ key, raw }),
                verifyConfirmed: async () => {
                    current();
                    return Boolean(marker && await resolveAttempt(key, marker, true) !== 'aborted');
                },
            }),
        };
    } catch (error) {
        void device.close();
        throw error;
    }
}
