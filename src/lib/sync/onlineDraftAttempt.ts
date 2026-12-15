import { z } from 'zod';
import { ACCOUNT_EDITOR_DRAFT_KEYS } from './deviceStorageKeys';

const id = z.string().regex(/^[a-f0-9]{32}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const draftName = z.string().refine(name =>
    (ACCOUNT_EDITOR_DRAFT_KEYS as readonly string[]).includes(name)
    || /^draft:activity-(?:steps|cardio):[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(name));

export const onlineDraftAttemptSchema = z.strictObject({
    archiveId: id, attemptId: id, previousId: id.nullable(), requestHash: hash.nullable(),
}).refine(value => value.attemptId !== value.previousId);
export type OnlineDraftAttempt = z.infer<typeof onlineDraftAttemptSchema>;
const entry = z.strictObject({
    attemptId: id, requestHash: hash.nullable(),
    state: z.enum(['staged', 'confirmed', 'recovery', 'unchanged']),
}).refine(value => (value.requestHash === null) === (value.state === 'unchanged'));
export const onlineDraftLedgerSchema = z.strictObject({
    archiveId: id, entries: z.record(draftName, entry),
}).refine(value => new Set(Object.values(value.entries).map(item => item.attemptId)).size === Object.keys(value.entries).length);
export type OnlineDraftLedger = z.infer<typeof onlineDraftLedgerSchema>;
export type OnlineDraftAttemptState = 'aborted' | 'staged' | 'confirmed' | 'recovery' | 'unchanged' | 'unknown';
export type ResolveOnlineDraftAttempt = (name: string, marker: OnlineDraftAttempt) => Promise<OnlineDraftAttemptState>;
export type RegisterOnlineDraftAttempt = (name: string, persist: (marker: OnlineDraftAttempt) => void) => void;

export const newOnlineAttemptId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
    value => value.toString(16).padStart(2, '0')).join('');
export const newOnlineDraftLedger = (): OnlineDraftLedger => ({ archiveId: newOnlineAttemptId(), entries: {} });

/** The synchronous device marker is written before the IndexedDB commit. Only
 * the ledger update in that SAME transaction proves staging. A predecessor
 * and independent archive identity distinguish abort from a lost/rebuilt vault
 * or a superseded marker. Keep one ledger entry per draft slot, not per save. */
export function prepareOnlineDraftAttempt(ledger: OnlineDraftLedger | undefined, attemptId: string,
    requestHash: string | null) {
    let next = ledger;
    let registered = false;
    const register: RegisterOnlineDraftAttempt = (name, persist) => {
        if (!ledger || registered) throw new Error('Provenienza del tentativo non verificabile.');
        draftName.parse(name);
        const marker = onlineDraftAttemptSchema.parse({
            archiveId: ledger.archiveId, attemptId, previousId: ledger.entries[name]?.attemptId ?? null, requestHash,
        });
        next = onlineDraftLedgerSchema.parse({ ...ledger, entries: { ...ledger.entries,
            [name]: { attemptId, requestHash, state: requestHash === null ? 'unchanged' : 'staged' } } });
        registered = true;
        persist(marker);
    };
    return { register, result: () => next };
}

export function settleOnlineDraftAttempt(ledger: OnlineDraftLedger | undefined,
    pending: { batch: { batchId: string }; requestHash: string }, state: 'confirmed' | 'recovery') {
    if (!ledger) return ledger;
    const matches = Object.entries(ledger.entries).filter(([, value]) => value.attemptId === pending.batch.batchId);
    if (!matches.length) return ledger;
    const [name, value] = matches[0];
    if (value.state !== 'staged' || value.requestHash !== pending.requestHash) {
        throw new Error('Ricevuta della bozza non verificabile.');
    }
    return onlineDraftLedgerSchema.parse({ ...ledger, entries: { ...ledger.entries, [name]: { ...value, state } } });
}

export function classifyOnlineDraftAttempt(ledger: OnlineDraftLedger | undefined,
    name: string, input: OnlineDraftAttempt): OnlineDraftAttemptState {
    draftName.parse(name);
    const marker = onlineDraftAttemptSchema.parse(input);
    if (!ledger || marker.archiveId !== ledger.archiveId) return 'unknown';
    const current = ledger.entries[name];
    if (current?.attemptId === marker.attemptId) {
        return current.requestHash === marker.requestHash ? current.state : 'unknown';
    }
    return (current?.attemptId ?? null) === marker.previousId ? 'aborted' : 'unknown';
}
