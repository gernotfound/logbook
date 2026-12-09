import equal from 'fast-deep-equal';
import type { CachedGlobalCatalog, UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { findLossyNormalization } from './businessNormalizationIntegrity';
import { projectDocuments } from './documentProjection';

export type GuestBusinessChanges = {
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
    const workouts = countChanges(
        indexedEntities(source, 'history_months/'),
        indexedEntities(candidate, 'history_months/'),
    );
    const nutritionDays = countChanges(
        indexedEntities(source, 'nutrition_months/'),
        indexedEntities(candidate, 'nutrition_months/'),
    );
    const classifiedChanges = rootFieldsChanged + workouts.additions + workouts.edits
        + workouts.removals + nutritionDays.additions + nutritionDays.edits
        + nutritionDays.removals;
    return {
        kind: identical ? 'business-identical' : 'business-different',
        rootFieldsChanged, workouts, nutritionDays,
        unclassifiedChanges: !identical && classifiedChanges === 0,
    };
}
