import equal from 'fast-deep-equal';
import type { CachedGlobalCatalog, UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { findLossyNormalization } from './businessNormalizationIntegrity';
import { projectDocuments } from './documentProjection';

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
