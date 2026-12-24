/** Salvataggi dell'account: operazioni di dominio, importazioni e scelte di recupero. */
import equal from 'fast-deep-equal';
import { updateArchiveRecord } from './secureArchiveRepository';
import { projectDocuments } from './documentProjection';
import { normalizeDomainOperationBatch, applyDomainOperations, type DomainOperationBatch } from './domainOperations';
import { UserDataSchema } from '../schema';
import type { UserData, LegalConsent, CachedGlobalCatalog } from '../../types';
import { findLossyNormalization } from './businessNormalizationIntegrity';
import { requireBusinessId } from '../businessIdentity';
import { sanitizeDocumentValues } from '../utils/object';
import {
    recoveryChoicesSchema, applyRecoveryChoices, recoverySelectionSchema, type RecoverySelection,
} from './onlineSelectiveRecovery';
import {
    onlineDraftTarget, readOnlineDraftTarget, prepareOnlineDraftAttempt, newOnlineAttemptId,
    type RegisterOnlineDraftAttempt, type OnlineDraftEffect,
} from './onlineDraftAttempt';
import {
    fail, checkOnline, readOnlineLocalArchive, sameScope, digest, canonical, closureLedger, withOnlineSaveLock,
    parseArchive, checkCurrent, MAX_ONLINE_DOCUMENTS, OnlineDeliveryUnavailableError, validatedBusiness,
    type Archive, type Scope, type OnlineSessionTransport, type Change,
} from './onlineSessionLocal';
import { onlineBusiness, comparablePortableBusiness } from './onlineSessionBusiness';
import { stageOnlineLocalSave, resumeLocked } from './onlineSessionDelivery';
import { previewOnlineRecovery, type RecoveryPreview } from './onlineSessionRecovery';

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

/** Reuse the domain reducer and full root/month projection. No semantic
 * clocks, actor slots or auto-rebase: one CAS covers all affected documents,
 * including an empty shard when its last entry is removed or moved. */
export async function submitOnlineDomainOperations(
    scope: Scope, expectedRevision: number, operation: DomainOperationBatch,
    legalConsent: LegalConsent, catalog: CachedGlobalCatalog, accountKey: Uint8Array,
    transport: OnlineSessionTransport, beforeCommit?: OnlineFitnessWriteGuard,
): Promise<OnlineSaveOutcome> {
    checkOnline(scope);
    const operations = normalizeDomainOperationBatch(structuredClone(operation));
    if (operations.some(op => op.type === 'legal-consent.set')) fail();
    const archive = await readOnlineLocalArchive(scope);
    if (!sameScope(archive, scope) || archive.pending || archive.serverRevision !== expectedRevision) fail();
    const current = onlineBusiness(archive, legalConsent, catalog);
    const closedWorkoutIds = workoutClosures(archive, current, operations);
    const desired = applyDomainOperations(current, operations);
    const target = beforeCommit && onlineDraftTarget(operations);
    const value = target && readOnlineDraftTarget(desired, target);
    const effect = target && value !== null && value !== undefined
        ? { target, digest: await digest(canonical(sanitizeDocumentValues(value))) } : undefined;
    return commitOnlineProjectedSnapshot(scope, expectedRevision, archive, current, desired,
        legalConsent, catalog, accountKey, transport, closedWorkoutIds, beforeCommit, effect);
}

type OnlineSaveOutcome = 'unchanged' | 'acknowledged' | 'pending' | 'recovery-only' | 'acknowledged-refresh-required';

async function commitOnlineProjectedSnapshot(
    scope: Scope, expectedRevision: number, archive: Archive, current: UserData, desired: UserData,
    legalConsent: LegalConsent, catalog: CachedGlobalCatalog, accountKey: Uint8Array,
    transport: OnlineSessionTransport, closedWorkoutIds: readonly string[], beforeCommit?: OnlineFitnessWriteGuard,
    draftEffect?: OnlineDraftEffect, recoverySelection?: RecoverySelection,
): Promise<OnlineSaveOutcome> {
    if (!equal(desired.legalConsent, legalConsent)) fail();
    const before = projectDocuments(current, catalog);
    const after = projectDocuments(desired, catalog);
    const replacements: Change[] = [];
    for (const path of new Set([...before.keys(), ...after.keys()])) {
        const previous = before.get(path) ?? {};
        const next = after.get(path) ?? {};
        if (!equal(previous, next)) replacements.push({ path, business: next });
    }
    const guard = (register: RegisterOnlineDraftAttempt) => !beforeCommit || beforeCommit({
        owner: scope.owner, consentRevision: scope.consentRevision, data: structuredClone(current),
    }, register);
    if (!replacements.length) {
        if (!equal(current, desired)) fail();
        const ledger = closureLedger(archive.closedWorkoutIds, closedWorkoutIds);
        const ledgerChanged = ledger.length !== (archive.closedWorkoutIds?.length ?? 0);
        if (beforeCommit || ledgerChanged || recoverySelection) {
            // A draft's business witness must still match inside the local
            // transaction even for a no-op; unchanged is not a cloud ACK.
            await withOnlineSaveLock(scope, () => updateArchiveRecord<unknown>(scope.owner, raw => {
                checkOnline(scope);
                if (!equal(parseArchive(raw, scope.owner), archive)) fail();
                const attempt = prepareOnlineDraftAttempt(archive.draftAttempts, newOnlineAttemptId(), null, draftEffect);
                if (!guard(attempt.register)) fail();
                checkCurrent(scope);
                const draftAttempts = attempt.result();
                if (!ledgerChanged && draftAttempts === archive.draftAttempts && !recoverySelection) return raw;
                if (archive.revision >= Number.MAX_SAFE_INTEGER) fail();
                return parseArchive({ ...archive, revision: archive.revision + 1, closedWorkoutIds: ledger,
                    ...(draftAttempts ? { draftAttempts } : {}),
                    ...(recoverySelection ? { recoveryResolutions: [...(archive.recoveryResolutions ?? []), {
                        ...recoverySelection, result: { kind: 'unchanged', revision: expectedRevision },
                    }] } : {}) }, scope.owner);
            }));
            checkCurrent(scope);
        }
        return 'unchanged';
    }
    // A genuinely empty account needs its root/consent alongside the first
    // monthly change. Never split one domain action across cloud commits.
    if (!archive.documents.length && !replacements.some(doc => doc.path === '')) {
        const root = after.get('');
        if (!root) fail();
        replacements.unshift({ path: '', business: root });
    }
    if (replacements.length > MAX_ONLINE_DOCUMENTS) fail();
    const projected = new Map(archive.documents.map(doc => [doc.path, doc]));
    for (const change of replacements) projected.set(change.path, { ...change, revision: expectedRevision + 1 });
    const reconstructed = onlineBusiness({ documents: [...projected.values()] }, legalConsent, catalog);
    if (!equal(comparablePortableBusiness(reconstructed), comparablePortableBusiness(desired))) fail();
    // Hold the same owner lock across durable stage and delivery. A generic
    // refresh/resume in another tab cannot consume this intent or replace it
    // with an unrelated pending record before the originating caller sees ACK.
    return withOnlineSaveLock(scope, async () => {
        const intent = await stageOnlineLocalSave(scope, expectedRevision, replacements, accountKey,
            (record, register) => equal(record, archive) && guard(register), closedWorkoutIds, undefined, draftEffect, recoverySelection);
        try {
            const result = await resumeLocked(scope, accountKey, transport, undefined, intent);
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
            const saved = await readOnlineLocalArchive(scope);
            if (!equal(saved.pending, intent)) throw error;
            return 'pending';
        }
    });
}

async function submitOnlineSnapshot(
    scope: Scope, expectedRevision: number, previewBase: UserData, desiredInput: UserData,
    legalConsent: LegalConsent, catalog: CachedGlobalCatalog, accountKey: Uint8Array,
    transport: OnlineSessionTransport, recoverySelection?: RecoverySelection, expectedArchive?: Archive,
): Promise<OnlineSaveOutcome> {
    checkOnline(scope);
    const desired = sanitizeDocumentValues(structuredClone(desiredInput));
    const archive = await readOnlineLocalArchive(scope);
    if (!sameScope(archive, scope) || archive.pending || archive.serverRevision !== expectedRevision
        || (expectedArchive && !equal(archive, expectedArchive))) fail();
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
    return commitOnlineProjectedSnapshot(scope, expectedRevision, archive, current, next,
        legalConsent, catalog, accountKey, transport, [...closed], () => true, undefined, recoverySelection);
}

export function submitOnlinePortableSnapshot(
    scope: Scope, expectedRevision: number, previewBase: UserData, desiredInput: UserData,
    legalConsent: LegalConsent, catalog: CachedGlobalCatalog, accountKey: Uint8Array, transport: OnlineSessionTransport,
) {
    return submitOnlineSnapshot(scope, expectedRevision, previewBase, desiredInput, legalConsent, catalog, accountKey, transport);
}

export async function submitOnlineRecoverySelection(scope: Scope, expectedRevision: number, preview: RecoveryPreview,
    choicesInput: unknown, legalConsent: LegalConsent, catalog: CachedGlobalCatalog,
    accountKey: Uint8Array, transport: OnlineSessionTransport) {
    const choices = recoveryChoicesSchema.parse(choicesInput);
    const observed = await previewOnlineRecovery(scope, expectedRevision, legalConsent, catalog, accountKey);
    const source = observed.sources.find(item => item.sourceId === preview.sourceId);
    if (!source || !equal(source, preview)) fail();
    const currentDocuments = projectDocuments(observed.current, catalog);
    const patched = applyRecoveryChoices(currentDocuments, source.units, choices);
    const selection = recoverySelectionSchema.parse({ sourceId: source.sourceId, sourceHash: source.sourceHash, choices });
    if (patched.size === currentDocuments.size && [...patched].every(([path, value]) => equal(value, currentDocuments.get(path)))) {
        // A keep-current choice or exact equivalent content must never
        // materialize a synthetic empty root or normalize unrelated data.
        return commitOnlineProjectedSnapshot(scope, expectedRevision, observed.archive, observed.current, observed.current,
            legalConsent, catalog, accountKey, transport, [], undefined, undefined, selection);
    }
    const documents = [...patched].map(([path, business]) => ({
        path, business: validatedBusiness(path, business), revision: expectedRevision + 1,
    }));
    const desired = onlineBusiness({ documents }, legalConsent, catalog);
    const projected = projectDocuments(desired, catalog);
    // Compare the entire reconstructed projection, including the untouched
    // values: tolerant normalization must not silently expand the selection.
    for (const path of new Set([...patched.keys(), ...projected.keys()])) {
        if (!equal(validatedBusiness(path, patched.get(path) ?? {}), validatedBusiness(path, projected.get(path) ?? {}))) fail();
    }
    return submitOnlineSnapshot(scope, expectedRevision, observed.current, desired, legalConsent, catalog,
        accountKey, transport, selection, observed.archive);
}
