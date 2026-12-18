import { openScopedDeviceRecord } from '../sync/scopedDeviceRecord';
import { draftRegistry } from '../utils/draftRegistry';
import { requiredUpdateRecoveryRegistry } from '../sync/requiredUpdateRecovery';
import type { ACCOUNT_EDITOR_DRAFT_KEYS } from '../sync/deviceStorageKeys';
import { decodeWorkoutRecoveryDraft, encodeAccountWorkoutRecoveryDraft } from '../sync/workoutRecoveryDraftRecord';
import type { DomainOperation } from '../sync/domainOperations';
import type { UserData } from '../../types';
import { onlineDraftAttemptSchema, type OnlineDraftAttempt, type OnlineDraftAttemptState,
    type RegisterOnlineDraftAttempt, type ResolveOnlineDraftAttempt } from '../sync/onlineDraftAttempt';

// A known editor validation/conflict before staging is not an Auth failure.
export class KindeDraftConflictError extends Error {}

// The verified target no longer exists, so there is no editor to reopen.
export class KindeDraftDiscarded extends Error {}

// Drafts compare business state and owner/consent, not replica metadata.
type KindeDraftCommitBasis = Readonly<{ owner: string; consentRevision?: number; data: UserData }>;
export type KindeDraftWriteGuard = (current: KindeDraftCommitBasis | undefined, register?: RegisterOnlineDraftAttempt) => boolean;
export type KindeDraftScope = { owner: string; revision: number; permitted: () => boolean;
    resolveAttempt?: ResolveOnlineDraftAttempt; verifyDraftView?: () => Promise<void> };

/** A dated record and all its writer witnesses remain under the same editor lock. */
export async function recoverOnlineDatedDraft(name: string, draft: {
    current: () => Record<string, string> | null; replace: (values: Record<string, string>) => void; clear: () => void;
}, resolveAttempt?: ResolveOnlineDraftAttempt, afterResolution?: (values: Record<string, string>) => Record<string, string> | null) {
    const values = draft.current();
    if (!values || !Object.hasOwn(values, 'onlineAttempt')) return;
    if (!resolveAttempt || values.submitted !== 'yes') throw new Error('Tentativo bozza non verificabile.');
    const marker = onlineDraftAttemptSchema.parse(JSON.parse(values.onlineAttempt));
    const status = await resolveAttempt(name, marker);
    if (status === 'equivalent' || status === 'kept-current') {
        const remaining = afterResolution?.(values);
        if (remaining) {
            if (Object.hasOwn(remaining, 'onlineAttempt') || remaining.submitted === 'yes') {
                throw new Error('Riconciliazione bozza non verificabile.');
            }
            draft.replace(remaining);
        } else draft.clear();
        return;
    }
    if (status !== 'aborted') return;
    const { onlineAttempt: _marker, ...original } = values;
    draft.replace({ ...original, submitted: 'no' });
}

export async function discardOnlineDatedConflict(draft: {
    clear: () => void; replace: (values: Record<string, string>) => void;
}, verify: () => Promise<void>, remaining?: Record<string, string>) {
    await verify();
    if (remaining) draft.replace(remaining);
    else draft.clear();
}

export type KindeCatalogDraftController<Handle> = {
    handle: Handle;
    prepare: (data: UserData) => {
        operation: DomainOperation;
        beforeCommit: KindeDraftWriteGuard;
        clearAfterCommit?: () => void;
        verifyConfirmed?: () => Promise<boolean>;
    };
};

export async function openKindeCatalogDraft<T extends { submitted: boolean }>({
    owner, key, revision, permitted, parse, initialize, expectedRaw, resolveAttempt, verifyDraftView, resetAfterAbort, afterResolution,
}: KindeDraftScope & {
    key: typeof ACCOUNT_EDITOR_DRAFT_KEYS[number];
    resetAfterAbort?: (submitted: T) => T;
    afterResolution?: (submitted: T) => T | null;
    parse: (value: unknown) => T;
    initialize: () => T;
    expectedRaw?: string;
}) {
    if (!owner.startsWith('user:') || !Number.isSafeInteger(revision) || revision < 1) {
        throw new Error('Consenso della bozza non verificabile.');
    }
    const device = await openScopedDeviceRecord(owner, key, permitted);
    try {
        const initial = device.read();
        if (expectedRaw !== undefined && (initial.raw !== expectedRaw || initial.plaintext === null)) {
            throw new Error('La bozza è cambiata. Riprendila esplicitamente.');
        }
        let raw = initial.raw;
        let draft: T;
        let attemptStatus: OnlineDraftAttemptState | undefined;
        let marker: OnlineDraftAttempt | undefined;
        if (initial.plaintext === null) draft = initialize();
        else {
            const decoded = decodeWorkoutRecoveryDraft(initial.plaintext, key, owner);
            if (decoded.revision !== revision) throw new Error('Bozza di un consenso precedente. Copia conservata.');
            draft = parse(decoded.value);
            if (decoded.onlineAttempt) {
                if (!resolveAttempt || !draft.submitted) throw new Error('Tentativo bozza non verificabile.');
                marker = decoded.onlineAttempt;
                attemptStatus = await resolveAttempt(key, marker);
                // A continuing workout has device-only timer/check-in state.
                // Reconcile it in its own controller, never delete that copy.
                if ((attemptStatus === 'equivalent' || (attemptStatus === 'kept-current' && key !== 'draft:active-workout')) && expectedRaw === undefined
                    && (key !== 'draft:active-workout' || ('closing' in draft && draft.closing === true))) {
                    const remaining = afterResolution?.(draft) ?? null;
                    const next = remaining === null ? null : parse(remaining);
                    if (next?.submitted) throw new Error('Riconciliazione bozza non verificabile.');
                    raw = device.replace(raw, next === null ? null : encodeAccountWorkoutRecoveryDraft(key, owner, revision, next));
                    marker = undefined;
                    draft = next ?? initialize();
                }
                if (attemptStatus === 'aborted') {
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
        if (resolveAttempt) draftRegistry.register(verify);
        const unregisterRecovery = resolveAttempt ? requiredUpdateRecoveryRegistry.register(verify) : undefined;
        const close = () => {
            if (resolveAttempt) draftRegistry.unregister(verify);
            unregisterRecovery?.();
            device.close();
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
                if (!verifyDraftView || draft.submitted || marker || raw === null) return false;
                const validated = parse(next);
                await verifyDraftView();
                // replace checks the exact ciphertext, vault and current editor lease after the await.
                raw = device.replace(raw, retainCompatibleInput ? encodeAccountWorkoutRecoveryDraft(key, owner, revision, validated) : null);
                draft = validated;
                return true;
            },
            mayReconcileSubmitted: !resolveAttempt || attemptStatus === 'equivalent',
            captureRaw: () => { current(); return raw; },
            editable: () => {
                const value = current();
                if (value.submitted) throw new Error('Salvataggio già tentato. Verifica l’archivio.');
                return value;
            },
            persist,
            prepareCommit: (submitted: T, operation: DomainOperation, verify?: (envelope: KindeDraftCommitBasis) => void,
                attempt?: Partial<T>) => ({
                operation,
                beforeCommit: (envelope: KindeDraftCommitBasis | undefined, register?: RegisterOnlineDraftAttempt) => {
                    if (current() !== submitted || envelope?.consentRevision !== revision || envelope.owner !== owner) return false;
                    verify?.(envelope);
                    // The exact attempt survives a crash or an ambiguous outcome
                    // without permitting the same user intent to be sent twice.
                    const marked = { ...submitted, ...attempt, submitted: true };
                    if (register) register(key, marker => persist(marked, marker));
                    else {
                        if (resolveAttempt) throw new Error('Tentativo Protocollo 4 privo di prova atomica.');
                        persist(marked);
                    }
                    return true;
                },
                clearAfterCommit: clearConfirmed,
                verifyConfirmed: async () => {
                    current();
                    return Boolean(resolveAttempt && marker && await resolveAttempt(key, marker, true) === 'equivalent');
                },
            }),
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
