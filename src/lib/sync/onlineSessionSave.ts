/** Salvataggi dell'account: operazioni di dominio, importazioni e unione di quelli interrotti. */
import equal from 'fast-deep-equal';
import { projectDocuments, projectDocumentsAtPaths, documentPathsTouchedByChange, type DocumentData } from './documentProjection';
import { normalizeDomainOperationBatch, applyDomainOperations, type DomainOperationBatch } from './domainOperations';
import { UserDataSchema } from '../schema';
import type { UserData, LegalConsent, CachedGlobalCatalog } from '../../types';
import { findLossyNormalization } from './businessNormalizationIntegrity';
import { requireBusinessId } from '../businessIdentity';
import { sanitizeDocumentValues } from '../utils/object';
import { mergeLastWrites, stampEditTimes } from './lastWriteMerge';
import { OnlineDocumentCapacityError } from './cloudDocumentCipher';
import {
    onlineDraftTarget, readOnlineDraftTarget, prepareOnlineDraftAttempt, settleOnlineDraftAttempt, newOnlineAttemptId,
    type RegisterOnlineDraftAttempt, type OnlineDraftEffect,
} from './onlineDraftAttempt';
import {
    fail, checkOnline, sameScope, digest, canonical, closureLedger, withOnlineSaveLock,
    checkCurrent, MAX_ONLINE_DOCUMENTS, OnlineDeliveryUnavailableError, validatedBusiness,
    openOnlineLocalArchive, reuseOrOpenOnlineLocalArchive, updateOpenedOnlineArchive, parseArchive,
    type Archive, type Scope, type OnlineSessionTransport, type Change, type OpenedOnlineArchive,
} from './onlineSessionLocal';
import { onlineBusiness, comparablePortableBusiness } from './onlineSessionBusiness';
import { stageOpenedOnlineLocalSave, resumeLocked } from './onlineSessionDelivery';

/** A stale device draft cannot start or complete an ID already closed on
 * this device or in server history. The current server-active ID is still
 * authoritative. An ordinary
 * closure joins the ledger only with its exact ACK; uncommitted evidence
 * stays with the quarantined intent, not the next session's editable base. */
function workoutClosures(archive: Archive, current: UserData, operations: ReturnType<typeof normalizeDomainOperationBatch>) {
    const closed = new Set(archive.closedWorkoutIds ?? []);
    const historical = new Set((current.history ?? []).map(workout => requireBusinessId(workout.id, 'Allenamento storico')));
    const added = new Set<string>();
    let active = current.activeWorkout ? requireBusinessId(current.activeWorkout.id, 'Allenamento attivo') : null;
    const mark = (id: string) => { closed.add(id); added.add(id); };
    const cannotReopen = (id: string) => active !== id && (closed.has(id) || historical.has(id));
    for (const op of operations) {
        if (op.type === 'active-workout.set') {
            if (op.workout) {
                const id = requireBusinessId(op.workout.id, 'Allenamento attivo');
                if (op.deletedWorkoutId !== undefined || (active !== null && active !== id) || cannotReopen(id)) fail();
                active = id;
            } else {
                const id = op.deletedWorkoutId === undefined ? active : requireBusinessId(op.deletedWorkoutId, 'Allenamento eliminato');
                if (active !== null && id !== active) fail();
                if (id) mark(id);
                active = null;
            }
        } else if (op.type === 'workout.complete') {
            const id = requireBusinessId(op.workout.id, 'Allenamento completato');
            if ((active !== null && active !== id) || cannotReopen(id) || historical.has(id)) fail();
            mark(id);
            historical.add(id);
            active = null;
        } else if (op.type === 'history.upsert') {
            historical.add(requireBusinessId(op.workout.id, 'Allenamento storico'));
        }
    }
    return [...added];
}

export type OnlineFitnessWriteGuard = (current: Readonly<{
    owner: string; consentRevision: number; data: UserData;
}>, register: RegisterOnlineDraftAttempt) => boolean;

type WriteContext = { writtenAt?: number; shown?: UserData };

/** What an operation changes, computed locally on the data its editor showed. */
async function projectOperations(scope: Scope, archive: Archive, operation: DomainOperationBatch,
    legalConsent: LegalConsent, catalog: CachedGlobalCatalog, { writtenAt, shown }: WriteContext, withEffect: boolean) {
    const operations = normalizeDomainOperationBatch(structuredClone(operation));
    if (operations.some(op => op.type === 'legal-consent.set')) fail();
    if (!sameScope(archive, scope) || archive.pending || archive.unsent) fail();
    const current = onlineBusiness(archive, legalConsent, catalog);
    // Another tab of this session may have saved after this one was shown. The
    // operation then applies to what the user saw, and only its own data moves.
    const seen = shown && !equal(shown, current) ? shown : current;
    const closedWorkoutIds = workoutClosures(archive, seen, operations);
    const written = applyDomainOperations(seen, operations);
    const time = Math.min(writtenAt ?? scope.serverNow(), scope.serverNow());
    // P4 replaces whole documents: each touched month is projected complete,
    // never as a single entity. An empty archive still needs the root beside
    // the first monthly write.
    const emptyArchive = archive.documents.length === 0;
    // Merge still starts from what the editor saw. The documents actually
    // written are those current vs desired, because another tab may have
    // moved a workout to a month the stale editor never showed.
    const operationPaths = documentPathsTouchedByChange(seen, written, emptyArchive);
    const desired = seen === current ? written : onlineBusiness({ documents: mergedDocuments(archive, {
        original: timed(projectDocumentsAtPaths(seen, catalog, operationPaths)),
        proposed: projectDocumentsAtPaths(written, catalog, operationPaths), writtenAt: time,
    }) }, legalConsent, catalog);
    const documentPaths = seen === current ? operationPaths
        : documentPathsTouchedByChange(current, desired, emptyArchive);
    const target = withEffect ? onlineDraftTarget(operations) : undefined;
    const value = target && readOnlineDraftTarget(desired, target);
    const effect: OnlineDraftEffect | undefined = target && value !== null && value !== undefined
        ? { target, digest: await digest(canonical(sanitizeDocumentValues(value))) } : undefined;
    return { current, seen, desired, closedWorkoutIds, time, effect, documentPaths };
}

/** A genuinely empty account needs its root/consent alongside the first
 * monthly change. Never split one domain action across cloud commits.
 * Ordinary domain saves pass the touched document paths; bulk replacement
 * and unsent merge keep the full projection. */
function changedDocuments(archive: Archive, current: UserData, desired: UserData, catalog: CachedGlobalCatalog,
    paths?: ReadonlySet<string>) {
    const before = paths ? projectDocumentsAtPaths(current, catalog, paths) : projectDocuments(current, catalog);
    const after = paths ? projectDocumentsAtPaths(desired, catalog, paths) : projectDocuments(desired, catalog);
    const replacements: Change[] = [];
    for (const path of new Set([...before.keys(), ...after.keys()])) {
        const next = after.get(path) ?? {};
        if (!equal(before.get(path) ?? {}, next)) replacements.push({ path, business: next });
    }
    if (replacements.length && !archive.documents.length && !replacements.some(doc => doc.path === '')) {
        const root = after.get('');
        if (!root) fail();
        replacements.unshift({ path: '', business: root });
    }
    if (replacements.length > MAX_ONLINE_DOCUMENTS) fail();
    return { before, replacements };
}

/** Reuse the domain reducer and project only the documents this operation
 * touches. No semantic clocks, actor slots or auto-rebase: one CAS covers
 * all affected documents, including an empty shard when its last entry is
 * removed or moved. The reconstruction proof after projection stays complete. */
export async function submitOnlineDomainOperations(
    scope: Scope, expectedRevision: number, operation: DomainOperationBatch,
    legalConsent: LegalConsent, catalog: CachedGlobalCatalog, accountKey: Uint8Array,
    transport: OnlineSessionTransport, beforeCommit?: OnlineFitnessWriteGuard,
    context: WriteContext = {},
): Promise<OnlineSaveOutcome> {
    checkOnline(scope);
    const opened = await openOnlineLocalArchive(scope);
    const archive = opened.archive;
    if (archive.serverRevision !== expectedRevision) fail();
    const { current, seen, desired, closedWorkoutIds, time, effect, documentPaths } =
        await projectOperations(scope, archive, operation, legalConsent, catalog, context, !!beforeCommit);
    return commitOnlineProjectedSnapshot(scope, expectedRevision, opened, current, desired, legalConsent, catalog, accountKey,
        transport, closedWorkoutIds, { beforeCommit, effect, writtenAt: time, shown: seen, documentPaths });
}

/** The connection failed before anything could be sent: keep the write in the
 * encrypted archive. The next verified opening merges and delivers it. */
export async function keepUnsentDomainOperations(scope: Scope, operation: DomainOperationBatch,
    legalConsent: LegalConsent, catalog: CachedGlobalCatalog, beforeCommit?: OnlineFitnessWriteGuard,
    context: WriteContext = {}): Promise<'pending' | 'unchanged'> {
    const opened = await openOnlineLocalArchive(scope);
    const archive = opened.archive;
    const { current, seen, desired, closedWorkoutIds, time, effect, documentPaths } =
        await projectOperations(scope, archive, operation, legalConsent, catalog, context, !!beforeCommit);
    const { replacements } = changedDocuments(archive, current, desired, catalog, documentPaths);
    if (!replacements.length) return 'unchanged';
    const base = new Map(archive.documents.map(({ path, ...previous }) => [path, previous]));
    const requestHash = await digest(canonical(replacements));
    await withOnlineSaveLock(scope, async () => {
        const currentOpened = await reuseOrOpenOnlineLocalArchive(scope, opened);
        await updateOpenedOnlineArchive(scope, currentOpened, record => {
            checkCurrent(scope);
            if (archive.revision >= Number.MAX_SAFE_INTEGER || !equal(record, archive)) fail();
            const attemptId = newOnlineAttemptId();
            const attempt = prepareOnlineDraftAttempt(archive.draftAttempts, attemptId, requestHash, effect);
            if (beforeCommit && !beforeCommit({ owner: scope.owner, consentRevision: scope.consentRevision,
                data: structuredClone(seen) }, attempt.register)) fail();
            checkCurrent(scope);
            // Not sent, so never confirmed by a receipt: the outcome of the draft
            // is read from the data once the merge has been delivered.
            const draftAttempts = settleOnlineDraftAttempt(attempt.result(), { batch: { batchId: attemptId }, requestHash }, 'recovery');
            return parseArchive({ ...archive, revision: archive.revision + 1, ...(draftAttempts ? { draftAttempts } : {}),
                unsent: { writtenAt: time, changes: replacements,
                    baseDocuments: replacements.map(({ path }) => ({ path, previous: base.get(path) ?? null })),
                    ...(closedWorkoutIds.length ? { closedWorkoutIds } : {}) } }, scope.owner);
        });
    });
    checkCurrent(scope);
    return 'pending';
}

type OnlineSaveOutcome = 'unchanged' | 'acknowledged' | 'pending' | 'recovery-only' | 'acknowledged-refresh-required';

async function commitOnlineProjectedSnapshot(
    scope: Scope, expectedRevision: number, opened: OpenedOnlineArchive, current: UserData, desired: UserData,
    legalConsent: LegalConsent, catalog: CachedGlobalCatalog, accountKey: Uint8Array,
    transport: OnlineSessionTransport, closedWorkoutIds: readonly string[],
    { beforeCommit, effect, writtenAt = scope.serverNow(), shown = current, resolvesUnsent = false, documentPaths }: {
        beforeCommit?: OnlineFitnessWriteGuard; effect?: OnlineDraftEffect; writtenAt?: number;
        shown?: UserData; resolvesUnsent?: boolean; documentPaths?: ReadonlySet<string>;
    } = {},
): Promise<OnlineSaveOutcome> {
    const archive = opened.archive;
    if (!equal(desired.legalConsent, legalConsent)) fail();
    const { before, replacements } = changedDocuments(archive, current, desired, catalog, documentPaths);
    const guard = (register: RegisterOnlineDraftAttempt) => !beforeCommit || beforeCommit({
        owner: scope.owner, consentRevision: scope.consentRevision, data: structuredClone(shown),
    }, register);
    if (!replacements.length) {
        if (!equal(current, desired)) fail();
        const ledger = closureLedger(archive.closedWorkoutIds, closedWorkoutIds);
        const ledgerChanged = ledger.length !== (archive.closedWorkoutIds?.length ?? 0);
        if (beforeCommit || ledgerChanged || resolvesUnsent) {
            // A draft's business witness must still match inside the local
            // transaction even for a no-op; unchanged is not a cloud ACK.
            await withOnlineSaveLock(scope, async () => {
                const currentOpened = await reuseOrOpenOnlineLocalArchive(scope, opened);
                await updateOpenedOnlineArchive(scope, currentOpened, record => {
                    checkOnline(scope);
                    if (!equal(record, archive)) fail();
                    const attempt = prepareOnlineDraftAttempt(archive.draftAttempts, newOnlineAttemptId(), null, effect);
                    if (!guard(attempt.register)) fail();
                    checkCurrent(scope);
                    const draftAttempts = attempt.result();
                    if (!ledgerChanged && draftAttempts === archive.draftAttempts && !resolvesUnsent) return record;
                    if (archive.revision >= Number.MAX_SAFE_INTEGER) fail();
                    const { unsent: _merged, ...rest } = archive;
                    return parseArchive({ ...(resolvesUnsent ? rest : archive), revision: archive.revision + 1, closedWorkoutIds: ledger,
                        ...(draftAttempts ? { draftAttempts } : {}) }, scope.owner);
                });
            });
            checkCurrent(scope);
        }
        return 'unchanged';
    }
    const times = stampEditTimes(new Map([...before].map(([path, business]) =>
        [path, { business, edits: archive.documents.find(doc => doc.path === path)?.edits }])),
    new Map(replacements.map(entry => [entry.path, entry.business])), writtenAt);
    for (const entry of replacements) entry.edits = times.get(entry.path);
    const projected = new Map(archive.documents.map(doc => [doc.path, doc]));
    for (const change of replacements) projected.set(change.path, { ...change, revision: expectedRevision + 1 });
    const reconstructed = onlineBusiness({ documents: [...projected.values()] }, legalConsent, catalog);
    if (!equal(comparablePortableBusiness(reconstructed), comparablePortableBusiness(desired))) fail();
    // Hold the same owner lock across durable stage and delivery. A generic
    // refresh/resume in another tab cannot consume this intent or replace it
    // with an unrelated pending record before the originating caller sees ACK.
    return withOnlineSaveLock(scope, async () => {
        const currentOpened = await reuseOrOpenOnlineLocalArchive(scope, opened);
        const staged = await stageOpenedOnlineLocalSave(scope, expectedRevision, replacements, accountKey, {
            beforeCommit: (record, register) => equal(record, archive) && guard(register),
            closedWorkoutIds, draftEffect: effect, writtenAt, resolvesUnsent, opened: currentOpened });
        const intent = staged.pending;
        try {
            const result = await resumeLocked(scope, accountKey, transport, undefined, intent, staged.opened, true);
            if (result === 'idle') fail();
            // The exact receipt is already verified. A newer head prevents
            // installing this image, not classifying its original commit.
            return result === 'refresh-required' ? 'acknowledged-refresh-required' : result;
        } catch (error) {
            if (!(error instanceof OnlineDeliveryUnavailableError)) throw error;
            checkCurrent(scope);
            // A timeout may conceal a successful D1 commit. Report only the
            // existence of this exact durable intent, never a cloud ACK, and
            // never infer that a different tab's pending write belongs to us.
            let saved: OpenedOnlineArchive;
            try {
                saved = await reuseOrOpenOnlineLocalArchive(scope, staged.opened);
            } catch {
                // The record changed after staging: re-read as today instead of
                // trusting the copy opened before the other write.
                saved = await openOnlineLocalArchive(scope);
            }
            if (!equal(saved.archive.pending, intent)) throw error;
            return 'pending';
        }
    });
}

async function submitOnlineSnapshot(
    scope: Scope, expectedRevision: number, previewBase: UserData, desiredInput: UserData,
    legalConsent: LegalConsent, catalog: CachedGlobalCatalog, accountKey: Uint8Array,
    transport: OnlineSessionTransport,
): Promise<OnlineSaveOutcome> {
    checkOnline(scope);
    const desired = sanitizeDocumentValues(structuredClone(desiredInput));
    const opened = await openOnlineLocalArchive(scope);
    const archive = opened.archive;
    if (!sameScope(archive, scope) || archive.pending || archive.serverRevision !== expectedRevision) fail();
    const current = onlineBusiness(archive, legalConsent, catalog);
    if (!equal(current, previewBase) || !equal(desired.legalConsent, legalConsent)
        || desired.pendingConflicts !== undefined) fail();

    const normalized = UserDataSchema.parse(desired) as unknown as UserData;
    if (findLossyNormalization(desired, normalized)) fail();
    const target = projectDocuments(normalized, catalog);
    const documents = [...target].map(([path, business]) => ({
        path, business: validatedBusiness(path, business), revision: expectedRevision + 1,
    }));
    const replay = onlineBusiness({ ...archive, documents }, legalConsent, catalog);
    if (!equal(comparablePortableBusiness(replay), comparablePortableBusiness(normalized))) {
        throw new Error('Dati non rappresentabili senza perdita nell’archivio account.');
    }
    const previousActive = current.activeWorkout?.id;
    const nextActive = normalized.activeWorkout?.id;
    const historical = new Set((normalized.history ?? []).map(workout => requireBusinessId(workout.id, 'Allenamento storico')));
    if (nextActive && (historical.has(nextActive) || (nextActive !== previousActive
        && ((archive.closedWorkoutIds ?? []).includes(nextActive)
            || (current.history ?? []).some(workout => workout.id === nextActive))))) {
        throw new Error('L’operazione riaprirebbe un allenamento già chiuso.');
    }
    // A recovery may explicitly remove an active workout or old history.
    // Preserve closed identities so an existing device draft cannot revive it.
    const closed = new Set((current.history ?? []).map(workout => requireBusinessId(workout.id, 'Allenamento storico'))
        .filter(id => !historical.has(id)));
    if (previousActive && previousActive !== nextActive) closed.add(previousActive);
    const next = equal(comparablePortableBusiness(current), comparablePortableBusiness(normalized)) ? current : normalized;
    return commitOnlineProjectedSnapshot(scope, expectedRevision, opened, current, next,
        legalConsent, catalog, accountKey, transport, [...closed], { beforeCommit: () => true });
}

export function submitOnlinePortableSnapshot(
    scope: Scope, expectedRevision: number, previewBase: UserData, desiredInput: UserData,
    legalConsent: LegalConsent, catalog: CachedGlobalCatalog, accountKey: Uint8Array, transport: OnlineSessionTransport,
) {
    return submitOnlineSnapshot(scope, expectedRevision, previewBase, desiredInput, legalConsent, catalog, accountKey, transport);
}

const timed = (documents: ReadonlyMap<string, DocumentData>) =>
    new Map([...documents].map(([path, business]) => [path, { business }]));

function mergedDocuments(archive: Archive, write: Pick<Parameters<typeof mergeLastWrites>[0], 'original' | 'proposed' | 'writtenAt'>) {
    const current = new Map(archive.documents.map(doc => [doc.path, doc]));
    return [...mergeLastWrites({ ...write, current })].map(([path, business]) => ({ path, business,
        revision: current.get(path)?.revision ?? archive.serverRevision + 1 }));
}

/** Finish a save that never reached the server. Data written elsewhere in the
 * meantime stays unless this write is later; nothing is asked to the user.
 * The result is an ordinary new intent under the current session. */
export async function deliverUnsentSave(scope: Scope, legalConsent: LegalConsent, catalog: CachedGlobalCatalog,
    accountKey: Uint8Array, transport: OnlineSessionTransport): Promise<OnlineSaveOutcome | 'idle'> {
    checkOnline(scope);
    const opened = await openOnlineLocalArchive(scope);
    const archive = opened.archive;
    const unsent = archive.unsent;
    if (!unsent) return 'idle';
    if (!sameScope(archive, scope) || archive.pending) fail();
    const current = onlineBusiness(archive, legalConsent, catalog);
    // A clock moved forward must not make this write win over later ones.
    const writtenAt = Math.min(unsent.writtenAt, scope.serverNow());
    const discard = () => commitOnlineProjectedSnapshot(scope, archive.serverRevision, opened, current, current,
        legalConsent, catalog, accountKey, transport, [], { resolvesUnsent: true });
    let desired: UserData;
    try {
        const documents = mergedDocuments(archive, {
            original: new Map(unsent.baseDocuments.map(({ path, previous }) => [path, previous ?? { business: {} }])),
            proposed: new Map(unsent.changes.map(entry => [entry.path, entry.business])), writtenAt,
        });
        const merged = onlineBusiness({ documents }, legalConsent, catalog);
        const active = merged.activeWorkout?.id;
        // A workout closed on this device is not reopened by an older save.
        desired = active !== undefined && active !== current.activeWorkout?.id && archive.closedWorkoutIds?.includes(String(active))
            ? { ...merged, activeWorkout: current.activeWorkout ?? null } : merged;
    } catch (error) {
        // An impossible combination must never lock the diary: the verified
        // server state stays, as for any older write.
        console.warn('Unione del salvataggio interrotto non applicabile:', error);
        return discard();
    }
    const stillActive = desired.activeWorkout?.id;
    const closures = (unsent.closedWorkoutIds ?? []).filter(id => id !== String(stillActive));
    try {
        return await commitOnlineProjectedSnapshot(scope, archive.serverRevision, opened, current, desired,
            legalConsent, catalog, accountKey, transport, closures, { writtenAt, resolvesUnsent: true });
    } catch (error) {
        if (!(error instanceof OnlineDocumentCapacityError)) throw error;
        return discard();
    }
}
