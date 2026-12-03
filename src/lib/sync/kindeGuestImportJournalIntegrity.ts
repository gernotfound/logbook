import equal from 'fast-deep-equal';
import { getCachedCatalog } from '../catalog/catalogService';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { removeUndefinedValuesForFirestore } from '../utils/object';
import { projectDocuments, applyRemoteDocuments } from './documentProjection';
import { enforceMonthlyEntityTombstones } from './monthlyEntityTombstones';
import { diffDocuments, applySemanticOperations } from './semanticProjection';
import { sequenceOperationsForBoundedTransactions } from './syncBatching';
import type { LocalEnvelope } from './localEnvelopeValidation';

const normalize = (data: UserData) =>
    removeUndefinedValuesForFirestore(UserDataSchema.parse(data) as UserData);

/**
 * The first guest import is the *first causal change* on an empty D1 replica.
 * Reconstruct the exact operation bytes using the SAME compiler as the
 * production snapshot commit. A later account edit could return the business
 * to its previous value but must not be sent as part of this guest import.
 * None of these checks authorize remote delivery or guest deletion.
 */
export async function assertKindeGuestImportJournalExact(
    local: LocalEnvelope, current: () => boolean,
): Promise<void> {
    if (!current() || !local.guestKindeImport || !local.replica
        || local.actorId !== local.replica.slot || local.syncMetaByDocument === null
        || Object.keys(local.syncMetaByDocument).length !== 0
        || local.cloudIntegrityFence || local.cloudflareReplicaClaim
        || local.cloudflareReplicaRetirement || local.cloudflareReplicaCancellation
        || local.actorSeq < 1 || local.pending.length === 0) {
        throw new Error('Journal import guest non verificabile: copie cifrate preservate.');
    }
    const catalog = await getCachedCatalog();
    if (!current()) throw new Error('Sessione cambiata: journal import guest preservato.');
    const baseline = projectDocuments(local.baseline, catalog);
    const desired = projectDocuments(local.data, catalog);
    const actor = local.actorId;
    const clock = { [actor]: 1 };
    const changes = enforceMonthlyEntityTombstones(
        baseline, desired, diffDocuments(baseline, desired, actor, 1, clock),
        actor, 1, clock,
    );
    const sequenced = sequenceOperationsForBoundedTransactions(changes, actor, 0, {});
    if (!equal(sequenced.operations, local.pending)
        || sequenced.actorSeq !== local.actorSeq
        || !equal(sequenced.clock, local.clock)) {
        throw new Error('Journal import guest differente dal primo commit: operazioni preservate.');
    }
    const replay = applySemanticOperations(baseline, local.pending);
    const resulting = applyRemoteDocuments(local.baseline, replay.documents, catalog);
    if (!equal(normalize(resulting), normalize(local.data)) || !current()) {
        throw new Error('Journal import guest non riproduce il business: dati preservati.');
    }
}
