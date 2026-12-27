import { UserDataSchema } from '../../src/lib/schema';
import type { CachedGlobalCatalog, UserData } from '../../src/types';
import { applyDomainOperations, type DomainOperation } from '../../src/lib/sync/domainOperations';
import { projectDocuments } from '../../src/lib/sync/documentProjection';
import { businessChanges } from './businessDiff';

export const catalog: CachedGlobalCatalog = {
    manifest: {
        version: 'm8-test',
        updatedAt: '2026-09-15T00:00:00.000Z',
        schemaVersion: 1,
        docRefs: { exercises: 'catalog/exercises', foods: 'catalog/foods' },
        itemCounts: { exercises: 0, foods: 0 },
    },
    exercises: [],
    foods: [],
    cachedAt: 0,
};

export const base = (overrides: Partial<UserData> = {}): UserData =>
    UserDataSchema.parse(overrides) as unknown as UserData;

// The production reducer and projection, compared by an independent diff.
export const compile = (before: UserData, operation: DomainOperation | DomainOperation[]) => {
    const after = applyDomainOperations(before, operation);
    const replay = projectDocuments(after, catalog);
    return { after, operations: businessChanges(projectDocuments(before, catalog), replay), replay };
};
