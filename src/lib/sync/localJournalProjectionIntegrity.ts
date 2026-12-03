import equal from 'fast-deep-equal';
import type { UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { getCachedCatalog } from '../catalog/catalogService';
import { removeUndefinedValuesForFirestore } from '../utils/object';
import { findLossyNormalization } from './businessNormalizationIntegrity';
import { projectDocuments, applyRemoteDocuments } from './documentProjection';
import { enforceMonthlyEntityTombstones } from './monthlyEntityTombstones';
import { diffDocuments, applySemanticOperations } from './semanticProjection';
import { sequenceOperationsForBoundedTransactions } from './syncBatching';

const canonicalBusiness = (value: UserData) =>
    removeUndefinedValuesForFirestore(UserDataSchema.parse(value) as UserData);

/**
 * A bulk restore must be representable by the SAME semantic journal as the
 * production snapshot writer. Reject unrepresentable fields before the first
 * IndexedDB mutation; a successful JSON decode is not sufficient evidence.
 */
export async function assertDurableProjection(current: UserData, desired: UserData,
    actorId: string, actorSeq: number, clock: Record<string, number>,
    allowLocalConflictMetadata = true,
): Promise<void> {
    // The guest-transfer path cannot move device-only conflict decisions
    // through a cloud semantic journal; restore has a separate metadata path.
    if (!allowLocalConflictMetadata
        && !equal(canonicalBusiness(current).pendingConflicts,
            canonicalBusiness(desired).pendingConflicts)) {
        throw new Error('Dati guest locali non rappresentabili nel journal: import sospeso.');
    }
    const catalog = await getCachedCatalog();
    const baseDocuments = projectDocuments(current, catalog);
    const desiredDocuments = projectDocuments(desired, catalog);
    const provisional = actorSeq + 1;
    const provisionalClock = { ...clock, [actorId]: provisional };
    const diff = diffDocuments(baseDocuments, desiredDocuments, actorId, provisional, provisionalClock);
    const operations = enforceMonthlyEntityTombstones(
        baseDocuments, desiredDocuments, diff, actorId, provisional, provisionalClock,
    );
    const sequenced = sequenceOperationsForBoundedTransactions(operations, actorId, actorSeq, clock);
    const { documents } = applySemanticOperations(baseDocuments, sequenced.operations);
    const replayed = applyRemoteDocuments(current, documents, catalog);
    if (allowLocalConflictMetadata) {
        replayed.pendingConflicts = desired.pendingConflicts;
    }
    const normalizedReplay = canonicalBusiness(replayed);
    const normalizedDesired = canonicalBusiness(desired);
    if (!equal(normalizedReplay, normalizedDesired)) {
        // Emit a property path, never the health value. An extra *defined*
        // field still fails; only JSON-elided undefined values are equivalent.
        const missing = findLossyNormalization(normalizedDesired, normalizedReplay);
        const unexpected = findLossyNormalization(normalizedReplay, normalizedDesired);
        const path = (missing ?? unexpected ?? []).join('.') || '<root>';
        throw new Error(`Backup non rappresentabile dal journal corrente (${path}): ripristino annullato.`);
    }
}

