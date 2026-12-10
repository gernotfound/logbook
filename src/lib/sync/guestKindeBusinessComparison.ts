import equal from 'fast-deep-equal';
import type { CachedGlobalCatalog, UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { findLossyNormalization } from './businessNormalizationIntegrity';
import { projectDocuments, type DocumentData } from './documentProjection';
import type { AuthenticatedCloudflareCheckpoint } from './cloudReplicaCheckpoint';
import type { LocalEnvelope } from './localEnvelopeValidation';
import { normalizeRemote } from './cloudMergeEngine';
import { assertCloudBusinessPreserved } from './cloudBusinessIntegrity';
import { sanitizeDocumentValues } from '../utils/object';
import { coversVectorClock, parseSyncMeta } from './semanticProjection';
import { normalizeGuestImportReadbackBusiness } from './guestKindeImportBusinessEquivalence';

type GuestBusinessChanges = {
    additions: number;
    edits: number;
    removals: number;
};

export type GuestKindeBusinessComparison = Readonly<{
    kind: 'business-identical' | 'business-different';
    rootFieldsChanged: number;
    workouts: GuestBusinessChanges;
    nutritionDays: GuestBusinessChanges;
    unclassifiedChanges: boolean;
}>;

function businessOnly(data: UserData): UserData {
    const source = structuredClone(data);
    // Guest legal consent is not account authorization and cannot be compared
    // as though a successful login had carried it into the new principal.
    delete source.legalConsent;
    const parsed = UserDataSchema.parse(source) as UserData;
    if (findLossyNormalization(source, parsed)) {
        throw new Error('Dati guest non confrontabili senza perdita: originali conservati.');
    }
    return source;
}

function indexedEntities(
    documents: Map<string, Record<string, unknown>>,
    prefix: 'history_months/' | 'nutrition_months/',
): Map<string, { path: string; value: unknown }> {
    const entities = new Map<string, { path: string; value: unknown }>();
    for (const [path, document] of documents) {
        if (!path.startsWith(prefix)) continue;
        for (const [id, value] of Object.entries(document)) {
            if (entities.has(id) || entities.size >= 100_000) {
                // A moved workout is one edit; two workouts with the same ID
                // in different months are ambiguous and cannot be counted.
                throw new Error('Identità duplicate o archivio troppo grande: originali preservati.');
            }
            entities.set(id, { path, value });
        }
    }
    return entities;
}

function countChanges(
    original: Map<string, { path: string; value: unknown }>,
    current: Map<string, { path: string; value: unknown }>,
): GuestBusinessChanges {
    const outcome: GuestBusinessChanges = { additions: 0, edits: 0, removals: 0 };
    for (const [id, old] of original) {
        const next = current.get(id);
        if (!next) outcome.removals++;
        else if (!equal(old, next)) outcome.edits++;
    }
    for (const id of current.keys()) if (!original.has(id)) outcome.additions++;
    return outcome;
}

/**
 * Read-only three-domain comparison of two independently authenticated
 * snapshots. This is NOT a causal merge: the original was sent through an
 * account journal, while the current guest may include writes by an old tab.
 * No comparison result authorizes ACK, import, cutover, overwrite or purge.
 */
export function compareKindeGuestBusinessSnapshots(
    original: UserData,
    current: UserData,
    catalog: CachedGlobalCatalog,
): GuestKindeBusinessComparison {
    const before = businessOnly(original);
    const after = businessOnly(current);
    const identical = equal(before, after);
    const source = projectDocuments(before, catalog);
    const candidate = projectDocuments(after, catalog);
    const oldRoot = source.get('') ?? {};
    const newRoot = candidate.get('') ?? {};
    const rootFieldsChanged = [...new Set([...Object.keys(oldRoot), ...Object.keys(newRoot)])]
        .filter(key => key !== 'legalConsent'
            && !equal(oldRoot[key], newRoot[key])).length;
    const oldWorkouts = indexedEntities(source, 'history_months/');
    const newWorkouts = indexedEntities(candidate, 'history_months/');
    const oldNutrition = indexedEntities(source, 'nutrition_months/');
    const newNutrition = indexedEntities(candidate, 'nutrition_months/');
    const workouts = countChanges(oldWorkouts, newWorkouts);
    const nutritionDays = countChanges(oldNutrition, newNutrition);
    const classifiedChanges = rootFieldsChanged + workouts.additions + workouts.edits
        + workouts.removals + nutritionDays.additions + nutritionDays.edits
        + nutritionDays.removals;

    // Projection deliberately omits fields such as pendingConflicts and
    // normalizes catalog-visible root values. A difference hidden by that
    // projection must remain visible alongside other, classifiable edits.
    const allFields = new Set([...Object.keys(before), ...Object.keys(after)]);
    const projectedFields = new Set([...Object.keys(oldRoot), ...Object.keys(newRoot),
        'history', 'nutrition', 'legalConsent']);
    const hiddenTopLevel = [...allFields].some(key =>
        key !== 'history' && key !== 'nutrition' && key !== 'legalConsent'
        && !equal(before[key as keyof UserData], after[key as keyof UserData])
        && (!projectedFields.has(key) || equal(oldRoot[key], newRoot[key])));
    const oldHistory = new Map((before.history ?? []).map(item => [String(item.id), item]));
    const newHistory = new Map((after.history ?? []).map(item => [String(item.id), item]));
    const oldOrder = [...oldHistory.keys()].filter(id => newHistory.has(id));
    const newOrder = [...newHistory.keys()].filter(id => oldHistory.has(id));
    const hiddenHistory = !equal(oldOrder, newOrder)
        || [...oldHistory].some(([id, value]) => newHistory.has(id)
            && !equal(value, newHistory.get(id))
            && equal(oldWorkouts.get(id), newWorkouts.get(id)));
    const hiddenNutrition = Object.entries(before.nutrition ?? {}).some(([date, value]) =>
        Object.hasOwn(after.nutrition ?? {}, date)
        && !equal(value, after.nutrition?.[date])
        && equal(oldNutrition.get(date), newNutrition.get(date)));
    return {
        kind: identical ? 'business-identical' : 'business-different',
        rootFieldsChanged, workouts, nutritionDays,
        unclassifiedChanges: !identical && (
            classifiedChanges === 0 || hiddenTopLevel || hiddenHistory || hiddenNutrition),
    };
}


export type GuestKindeLocalBusinessReconciliation = Readonly<{
    kind: 'local-no-collisions' | 'local-conflicts' | 'unclassified';
    independentGuestChanges: number;
    alreadyPresentLocally: number;
    conflictingGuestChanges: number;
}>;

/**
 * Three-way BUSINESS observation, never a causal replay decision. A field
 * untouched in the local account can still have changed on D1 or another
 * device. Even "local-no-collisions" cannot authorize a journal write, ACK,
 * cloud cutover or guest purge without a new authenticated D1 checkpoint.
 *
 * Root fields are atomic: disjoint nested edits to the same profile or plan
 * are treated as conflicts until an explicit business policy exists.
 */
export function compareKindeGuestBusinessWithLocalAccount(
    original: UserData,
    currentGuest: UserData,
    localAccount: UserData,
    catalog: CachedGlobalCatalog,
): GuestKindeLocalBusinessReconciliation {
    const guestComparison = compareKindeGuestBusinessSnapshots(original, currentGuest, catalog);
    const accountComparison = compareKindeGuestBusinessSnapshots(original, localAccount, catalog);
    const base = projectDocuments(businessOnly(original), catalog);
    const guest = projectDocuments(businessOnly(currentGuest), catalog);
    const account = projectDocuments(businessOnly(localAccount), catalog);
    const changes = {
        independentGuestChanges: 0,
        alreadyPresentLocally: 0,
        conflictingGuestChanges: 0,
    };
    const classify = (before: unknown, afterGuest: unknown, afterAccount: unknown) => {
        if (equal(before, afterGuest)) return;
        if (equal(before, afterAccount)) changes.independentGuestChanges++;
        else if (equal(afterGuest, afterAccount)) changes.alreadyPresentLocally++;
        else changes.conflictingGuestChanges++;
    };
    const baseRoot = base.get('') ?? {};
    const guestRoot = guest.get('') ?? {};
    const accountRoot = account.get('') ?? {};
    const rootFields = new Set([
        ...Object.keys(baseRoot), ...Object.keys(guestRoot), ...Object.keys(accountRoot),
    ]);
    for (const key of rootFields) {
        if (key !== 'legalConsent') {
            classify(baseRoot[key], guestRoot[key], accountRoot[key]);
        }
    }
    for (const prefix of ['history_months/', 'nutrition_months/'] as const) {
        const before = indexedEntities(base, prefix);
        const afterGuest = indexedEntities(guest, prefix);
        const afterAccount = indexedEntities(account, prefix);
        const ids = new Set([...before.keys(), ...afterGuest.keys()]);
        for (const id of ids) {
            classify(before.get(id), afterGuest.get(id), afterAccount.get(id));
        }
    }
    const unclassified = guestComparison.unclassifiedChanges
        || accountComparison.unclassifiedChanges;
    return {
        kind: unclassified ? 'unclassified'
            : changes.conflictingGuestChanges > 0 ? 'local-conflicts'
                : 'local-no-collisions',
        ...changes,
    };
}

export type GuestKindeCloudBusinessReconciliation = Readonly<{
    kind: 'incomplete-original' | 'unclassified' | 'conflicts' | 'causal-review-required' | 'no-collisions';
    independentGuestChanges: number;
    alreadyPresentInCloud: number;
    conflictingGuestChanges: number;
    causallyUncertainGuestChanges: number;
}>;

/**
 * Compare against authenticated primary D1, not the local account projection.
 * A document whose causal metadata changed is deliberately NOT a source of
 * automatically replayable guest edits, even if its visible value reverted.
 * The original import prefix is not a complete common ancestor.
 */
export function compareKindeGuestBusinessWithCloudCheckpoint(
    original: UserData,
    currentGuest: UserData,
    account: LocalEnvelope,
    checkpoint: AuthenticatedCloudflareCheckpoint,
    coverage: 'prefix' | 'complete',
    catalog: CachedGlobalCatalog,
    allowProvenOriginalSuccessor = false,
): GuestKindeCloudBusinessReconciliation {
    const ack = account.guestKindeD1Acknowledgement;
    if (!ack || checkpoint.revision < ack.revision
        || checkpoint.fenceEpoch !== ack.fenceEpoch
        || checkpoint.consentRevision !== ack.consentRevision
        || account.cloudIntegrityFence || account.cloudflareDelivery
        || account.cloudflareReplicaClaim || account.cloudflareReplicaRetirement
        || account.cloudflareReplicaCancellation) {
        throw new Error('Checkpoint D1 non confrontabile con il trasferimento originale.');
    }
    const originalDocs = projectDocuments({ ...original, legalConsent: account.data.legalConsent }, catalog);
    const base = projectDocuments(businessOnly(original), catalog);
    const guest = projectDocuments(businessOnly(currentGuest), catalog);
    const cloud = new Map<string, DocumentData>();
    const metadata = new Map<string, ReturnType<typeof parseSyncMeta>>();
    for (const [path, document] of checkpoint.documents) {
        const meta = parseSyncMeta(document.sync);
        assertCloudBusinessPreserved(path, document.business,
            sanitizeDocumentValues(normalizeRemote(path, document.business)));
        const reference = originalDocs.get(path);
        metadata.set(path, meta);
        const normalized = reference
            ? normalizeGuestImportReadbackBusiness(path, document.business, reference)
            : document.business;
        cloud.set(path, normalized);
    }
    for (const [path, previous] of Object.entries(account.syncMetaByDocument)) {
        const current = metadata.get(path);
        if (!current || !coversVectorClock(current.clock, previous.clock)) {
            throw new Error('Documento D1 confermato mancante o causalmente obsoleto: copie preservate.');
        }
        if (equal(current, previous) && !equal(cloud.get(path), originalDocs.get(path))) {
            throw new Error('Dati D1 diversi a parità di metadati causali: copie preservate.');
        }
    }
    // A snapshot at the original ACK revision must not silently change
    // either document content or causal metadata since the historical proof.
    if (checkpoint.revision === ack.revision && !allowProvenOriginalSuccessor) {
        if (metadata.size !== Object.keys(account.syncMetaByDocument).length
            || [...metadata].some(([path, meta]) =>
                !equal(meta, account.syncMetaByDocument[path])
                || !equal(cloud.get(path), originalDocs.get(path)))) {
            throw new Error('Checkpoint D1 diverso alla stessa revisione: copie preservate.');
        }
    }
    const changes = {
        independentGuestChanges: 0,
        alreadyPresentInCloud: 0,
        conflictingGuestChanges: 0,
        causallyUncertainGuestChanges: 0,
    };
    if (coverage === 'prefix') return { kind: 'incomplete-original', ...changes };
    if (account.pending.length || !cloud.has('')) {
        throw new Error('Trasferimento originale non completo: copie preservate.');
    }
    // Metadata at this path must be exactly the original confirmed metadata,
    // or the path must be absent in BOTH snapshots (a genuinely new month).
    // Different entities in an advanced month are conservatively deferred
    // to the causal reconciliation policy, rather than using last-write-wins.
    const unchanged = (path: string) =>
        equal(metadata.get(path), account.syncMetaByDocument[path]);
    const classify = (before: unknown, afterGuest: unknown, afterCloud: unknown, paths: string[]) => {
        if (equal(before, afterGuest)) return;
        if (equal(afterGuest, afterCloud)) changes.alreadyPresentInCloud++;
        else if (!equal(before, afterCloud)) changes.conflictingGuestChanges++;
        else if (paths.every(unchanged)) changes.independentGuestChanges++;
        else changes.causallyUncertainGuestChanges++;
    };
    const beforeRoot = base.get('') ?? {};
    const guestRoot = guest.get('') ?? {};
    const cloudRoot = cloud.get('') ?? {};
    for (const key of new Set([...Object.keys(beforeRoot), ...Object.keys(guestRoot)])) {
        if (key !== 'legalConsent') classify(beforeRoot[key], guestRoot[key], cloudRoot[key], ['']);
    }
    for (const prefix of ['history_months/', 'nutrition_months/'] as const) {
        const before = indexedEntities(base, prefix);
        const afterGuest = indexedEntities(guest, prefix);
        const afterCloud = indexedEntities(cloud, prefix);
        for (const id of new Set([...before.keys(), ...afterGuest.keys()])) {
            const originalEntity = before.get(id);
            const guestEntity = afterGuest.get(id);
            const cloudEntity = afterCloud.get(id);
            const paths = [...new Set([originalEntity?.path, guestEntity?.path, cloudEntity?.path]
                .filter((path): path is string => path !== undefined))];
            classify(originalEntity, guestEntity, cloudEntity, paths);
        }
    }
    const comparison = compareKindeGuestBusinessSnapshots(original, currentGuest, catalog);
    return {
        kind: comparison.unclassifiedChanges ? 'unclassified'
            : changes.conflictingGuestChanges > 0 ? 'conflicts'
                : changes.causallyUncertainGuestChanges > 0 ? 'causal-review-required'
                    : 'no-collisions',
        ...changes,
    };
}
