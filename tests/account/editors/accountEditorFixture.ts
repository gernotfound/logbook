import { vi } from 'vitest';
import type { useKindeCandidateFitnessLifecycle } from '../../../src/contexts/auth/useKindeCandidateFitnessLifecycle';
import { useDialogStore } from '../../../src/store/useDialogStore';
import type { NutritionDay, UserData } from '../../../src/types';

export type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;

export const confirmed = { outcome: { kind: 'cloud-acknowledged' as const }, draftCleared: true };

/** A ready account whose session can be revoked while an editor is waiting. */
export function accountRealm(data: Partial<UserData>, methods: Record<string, unknown> = {}) {
    let current = true;
    const submit = vi.fn(async (_operation: unknown) => ({ kind: 'cloud-acknowledged' as const }));
    const realm = {
        state: {
            phase: 'ready',
            snapshot: {
                owner: 'user:k_' + 'X'.repeat(43),
                principal: { uid: 'k_' + 'X'.repeat(43), fenceEpoch: 1, healthConsentRevision: 1 },
                data,
            },
        },
        captureEditWitness: () => ({ owner: 'user:k_' + 'X'.repeat(43), isCurrent: () => current }),
        submit,
        ...methods,
    } as unknown as Realm;
    return { realm, submit, endSession: () => { current = false; } };
}

/** The same page after a save made elsewhere in the diary: a new verified copy, the same data. */
export const afterSave = (realm: Realm) => ({ ...realm, state: structuredClone(realm.state) }) as Realm;

/** A stored day with only the fields relevant to the test. */
export const dayOf = (date: string, fields: Partial<NutritionDay>): NutritionDay =>
    ({ date, kcal: 0, carbs: 0, pro: 0, fat: 0, ...fields });

/** Records what the encrypted device copy would hold, so tests assert on kept input. */
export function deviceDraft<Initial>(initial: Initial) {
    return { initial, hasRetainedInput: false, write: vi.fn(), discard: vi.fn(), close: vi.fn() };
}

export function dialogs() {
    const { showAlert, showConfirm } = useDialogStore.getState();
    const alert = vi.mocked(showAlert);
    const confirm = vi.mocked(showConfirm);
    alert.mockReset().mockResolvedValue(undefined);
    confirm.mockReset().mockResolvedValue(true);
    return { alert, confirm };
}

export function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
    return { promise, resolve, reject };
}
