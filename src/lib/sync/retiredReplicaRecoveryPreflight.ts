import equal from 'fast-deep-equal';
import type { CachedGlobalCatalog, UserData } from '../../types';
import type { AuthenticatedCloudflareCheckpoint } from './cloudReplicaCheckpoint';
import type { CloudReplicaControlSnapshot } from './cloudReplicaTransport';
import { projectDocuments, type DocumentData } from './documentProjection';
import type { LocalEnvelope } from './localEnvelopeValidation';
import { userOwner } from './owner';
import { isReplicaMembershipEligible, parseReplicaControl } from './replicaProtocol';
import {
    applySemanticOperations, coversVectorClock, diffDocuments, getMergePolicy, mergeVectors, parseSyncMeta,
} from './semanticProjection';
import { pathFromFieldKey } from './semanticProjection/metadata';

type RetiredReplicaDivergenceEvidence = Readonly<{
    changedCloudFieldStamps: number;
    pendingWithOverlappingCloudStamps: number;
    unclassifiedDocuments: number;
    entitiesWithCompetingVersions: number;
}>;

export type RetiredReplicaRecoveryPreflight =
    | { kind: 'baseline-unchanged'; pendingOperations: number; cloudRevision: number }
    | { kind: 'reconciliation-required'; reason:
        'no-pending' | 'transition' | 'no-old-replica' | 'unverifiable-lineage'
        | 'replica-active' | 'possible-lost-ack'
        | 'local-replay-diverged' }
    | { kind: 'reconciliation-required'; reason: 'cloud-diverged'; evidence: RetiredReplicaDivergenceEvidence };

function pathsOverlap(left: readonly string[], right: readonly string[]): boolean {
    const prefixLength = Math.min(left.length, right.length);
    return left.slice(0, prefixLength).every((segment, index) => segment === right[index]);
}

function hasIgnoredBusinessChange(path: string, baseline: DocumentData, remote: DocumentData): boolean {
    if (!path.startsWith('nutrition_months/')) return false;
    // The current semantic diff intentionally ignores calculated daily totals.
    // Their independent mutation is not proof of a safe causal reconciliation.
    for (const day of new Set([...Object.keys(baseline), ...Object.keys(remote)])) {
        const before = baseline[day];
        const after = remote[day];
        if ((before !== undefined && (!before || typeof before !== 'object' || Array.isArray(before)))
            || (after !== undefined && (!after || typeof after !== 'object' || Array.isArray(after)))) return true;
        // A newly added/removed day still changes ignored totals. A field
        // stamp on the day must not make those omitted changes disappear.
        const left = (before ?? {}) as Record<string, unknown>;
        const right = (after ?? {}) as Record<string, unknown>;
        for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
            if (getMergePolicy(path, [day, key]) === 'ignore' && !equal(left[key], right[key])) return true;
        }
    }
    return false;
}

function hasUnexplainedBusinessChange(
    path: string,
    baseline: DocumentData,
    remote: DocumentData,
    witnessedPaths: readonly string[][],
): boolean {
    if (equal(baseline, remote)) return false;
    try {
        const changes = diffDocuments(new Map([[path, baseline]]), new Map([[path, remote]]),
            'diagnostic', 1, { diagnostic: 1 });
        // A changed child stamp cannot explain a wholesale parent replacement.
        // Nor can a semantic diff explain fields intentionally ignored by its policy.
        return changes.length === 0 || hasIgnoredBusinessChange(path, baseline, remote)
            || changes.some(change => !witnessedPaths.some(witness =>
                witness.length <= change.path.length && pathsOverlap(witness, change.path)));
    } catch {
        // A diagnostic must not interpret an un-diffable document as independent.
        return true;
    }
}

type LocatedEntity = { docPath: string; value: unknown };
function monthlyEntities(documents: ReadonlyMap<string, DocumentData>, collection: string): Map<string, LocatedEntity> {
    const entities = new Map<string, LocatedEntity>();
    for (const [path, document] of documents) {
        if (!path.startsWith(`${collection}/`)) continue;
        for (const [id, value] of Object.entries(document)) {
            // The authenticated full scan must not contain two histories for
            // the same workout ID in different months. A diagnosis cannot
            // safely choose one when provenance is ambiguous.
            if (entities.has(id)) throw new Error('Identità business duplicata nella scansione cloud.');
            entities.set(id, { docPath: path, value });
        }
    }
    return entities;
}

/** Business alternatives can conflict even with disjoint field stamps. */
export type RetiredReplicaCompetingEntity = Readonly<{
    kind: 'history' | 'nutrition' | 'active-workout';
    entityId: string;
    baseline: LocatedEntity | null;
    device: LocatedEntity | null;
    cloud: LocatedEntity | null;
}>;

/** Preserve original business alternatives with their document locations. */
export function collectRetiredReplicaCompetingEntities(
    local: LocalEnvelope,
    base: ReadonlyMap<string, DocumentData>,
    desired: ReadonlyMap<string, DocumentData>,
    remote: ReadonlyMap<string, DocumentData>,
): RetiredReplicaCompetingEntity[] {
    const touched = new Map<string, Set<string>>();
    let activeWorkoutTouched = false;
    for (const operation of local.pending) {
        if (operation.docPath === '' && (!operation.path.length || operation.path[0] === 'activeWorkout')) {
            activeWorkoutTouched = true;
        }
        const collection = operation.docPath.split('/')[0];
        if (collection !== 'history_months' && collection !== 'nutrition_months') continue;
        const ids = touched.get(collection) ?? new Set<string>();
        if (operation.path.length) ids.add(operation.path[0]);
        else {
            for (const snapshot of [base, desired, remote]) {
                for (const id of Object.keys(snapshot.get(operation.docPath) ?? {})) ids.add(id);
            }
        }
        touched.set(collection, ids);
    }
    const competing: RetiredReplicaCompetingEntity[] = [];
    for (const [collection, ids] of touched) {
        const before = monthlyEntities(base, collection);
        const mine = monthlyEntities(desired, collection);
        const theirs = monthlyEntities(remote, collection);
        for (const id of ids) {
            if (!equal(before.get(id)?.value, mine.get(id)?.value)
                && !equal(before.get(id)?.value, theirs.get(id)?.value)
                && !equal(mine.get(id)?.value, theirs.get(id)?.value)) {
                competing.push({ kind: collection === 'history_months' ? 'history' : 'nutrition',
                    entityId: id, baseline: before.get(id) ?? null,
                    device: mine.get(id) ?? null, cloud: theirs.get(id) ?? null });
            }
        }
    }
    if (activeWorkoutTouched && !equal(base.get('')?.activeWorkout, desired.get('')?.activeWorkout)
        && !equal(base.get('')?.activeWorkout, remote.get('')?.activeWorkout)
        && !equal(desired.get('')?.activeWorkout, remote.get('')?.activeWorkout)) {
        const located = (document: DocumentData | undefined): LocatedEntity | null =>
            document && Object.hasOwn(document, 'activeWorkout')
                ? { docPath: '', value: document.activeWorkout } : null;
        competing.push({ kind: 'active-workout', entityId: 'activeWorkout',
            baseline: located(base.get('')), device: located(desired.get('')),
            cloud: located(remote.get('')) });
    }
    return competing;
}

/**
 * Counts causal witnesses, not user-visible conflicts or safe-to-replay edits.
 * A field-level non-overlap cannot prove semantic independence (guards,
 * derived state and absent/compacted stamps also matter). No values or paths
 * leave this summary, and recovery must still obtain fresh, atomic fences.
 */
function describeCloudDivergence(
    local: LocalEnvelope,
    cloud: AuthenticatedCloudflareCheckpoint,
    base: ReturnType<typeof projectDocuments>,
    desired: ReturnType<typeof projectDocuments>,
): RetiredReplicaDivergenceEvidence {
    let changedCloudFieldStamps = 0;
    let unclassifiedDocuments = 0;
    const overlappingPending = new Set<number>();
    const paths = new Set([...base.keys(), ...cloud.documents.keys(), ...Object.keys(local.syncMetaByDocument)]);
    for (const path of paths) {
        const baseline = base.get(path);
        const remote = cloud.documents.get(path);
        if (!baseline || !remote || !Object.hasOwn(local.syncMetaByDocument, path)) {
            unclassifiedDocuments++;
            continue;
        }
        const previousMeta = parseSyncMeta(local.syncMetaByDocument[path]);
        const currentMeta = parseSyncMeta(remote.sync);
        const fieldKeys = new Set([...Object.keys(previousMeta.fields), ...Object.keys(currentMeta.fields)]);
        let changedFields = 0;
        let lostFieldWitness = false;
        let explainedClock = previousMeta.clock;
        const witnessedPaths: string[][] = [];
        for (const key of fieldKeys) {
            if (equal(previousMeta.fields[key], currentMeta.fields[key])) continue;
            changedFields++;
            changedCloudFieldStamps++;
            const changedPath = pathFromFieldKey(key);
            const currentStamp = currentMeta.fields[key];
            if (currentStamp) {
                witnessedPaths.push(changedPath);
                explainedClock = mergeVectors(explainedClock, currentStamp.clock,
                    ...(currentStamp.deleteClock ? [currentStamp.deleteClock] : []),
                    ...(currentStamp.candidates?.map(candidate => candidate.clock) ?? []));
            } else {
                // A vanished witness might be legitimate causal GC, but a
                // document clock alone does not prove its safe retirement.
                lostFieldWitness = true;
            }
            local.pending.forEach((operation, index) => {
                if (operation.docPath === path && (pathsOverlap(operation.path, changedPath)
                    || (operation.guard && pathsOverlap(operation.guard.path, changedPath)))) {
                    overlappingPending.add(index);
                }
            });
        }
        // A legitimate stamped edit can coexist with an untracked business edit
        // or an advanced frontier. Never let the presence of one stamp mask it.
        if (lostFieldWitness || hasUnexplainedBusinessChange(path, baseline, remote.business, witnessedPaths)
            || !coversVectorClock(currentMeta.clock, previousMeta.clock)
            || !coversVectorClock(explainedClock, currentMeta.clock)
            || (changedFields === 0 && !equal(previousMeta, currentMeta))) {
            unclassifiedDocuments++;
        }
    }
    return { changedCloudFieldStamps,
        pendingWithOverlappingCloudStamps: overlappingPending.size, unclassifiedDocuments,
        entitiesWithCompetingVersions: collectRetiredReplicaCompetingEntities(local, base, desired,
            new Map([...cloud.documents].map(([path, document]) => [path, document.business]))).length };
}

/** Confirm the old incarnation is retired without inferring an ACK from its inherited counter. */
export function retiredReplicaLineageBlocker(
    local: LocalEnvelope, control: CloudReplicaControlSnapshot, nowMs = Date.now(),
): 'no-old-replica' | 'unverifiable-lineage' | 'replica-active' | 'possible-lost-ack' | null {
    const previous = local.replica;
    if (!previous || previous.slot !== local.actorId) {
        return 'no-old-replica';
    }
    const parsed = parseReplicaControl({
        protocolVersion: 3, consentRevision: control.consentRevision, replicas: control.replicas,
        mutation: { slot: previous.slot, action: 'checkpoint' },
    });
    const entry = parsed.replicas[previous.slot];
    const baselineSlotSeq = Object.values(local.syncMetaByDocument).reduce((maximum, meta) => Math.max(
        maximum, meta.clock[previous.slot] ?? 0,
        meta.writer?.slot === previous.slot ? meta.writer.seq : 0,
    ), 0);
    // A recorded incarnation must have a monotone successor in the same
    // slot. D1 forbids reusing a replica ID, and atomically advances lastSeq
    // with each committed writer; that counter also survives slot reuse.
    // Contradictory lineage cannot rule out an old commit, even if the remote
    // business baseline is still identical.
    if (!entry || entry.generation < previous.generation
        || (entry.generation === previous.generation && entry.replicaId !== previous.replicaId)
        || (entry.generation > previous.generation && entry.replicaId === previous.replicaId)
        || entry.lastSeq < baselineSlotSeq) {
        return 'unverifiable-lineage';
    }
    const sameIncarnation = entry.replicaId === previous.replicaId
        && entry.generation === previous.generation;
    if (sameIncarnation && isReplicaMembershipEligible(entry, nowMs)) {
        return 'replica-active';
    }
    // D1 inherits lastSeq when a slot is reused. Even a NEW generation with
    // an overlapping sequence cannot disprove a lost ACK from its predecessor:
    // the counter alone identifies neither the committed incarnation nor its
    // immutable body. Only a content-bound receipt can close that journal.
    if (local.pending.some(op => op.seq <= entry.lastSeq)) {
        return 'possible-lost-ack';
    }
    return null;
}

/** Project an absent plan in the representation the authenticated writer uses. */
export function projectRetiredReplicaDocuments(
    data: UserData, catalog: CachedGlobalCatalog, referenceRoot: DocumentData | undefined,
): Map<string, DocumentData> {
    const documents = projectDocuments(data, catalog);
    const root = documents.get('');
    // Hydration can parse a null plan as {}. Treat only that exact empty
    // value without a known origin as absent, and only against a null plan.
    if (root && referenceRoot?.nutritionPlanning === null && referenceRoot.nutritionPlanningOrigin === null
        && equal(root.nutritionPlanning, {}) && root.nutritionPlanningOrigin === null) {
        root.nutritionPlanning = null;
    }
    return documents;
}

/**
 * Read-only precondition for a future explicit recovery. Even an unchanged
 * baseline is not permission to claim, rewrite or acknowledge: the remote
 * revision, session, consent and local journal need fresh atomic fences at
 * the eventual write. A lost ACK must never be inferred from clock coverage.
 */
export function preflightRetiredReplicaRecovery(
    uid: string,
    local: LocalEnvelope,
    cloud: AuthenticatedCloudflareCheckpoint,
    control: CloudReplicaControlSnapshot,
    catalog: CachedGlobalCatalog,
    nowMs = Date.now(),
): RetiredReplicaRecoveryPreflight {
    if (local.owner !== userOwner(uid) || local.cloudIntegrityFence
        || local.consentRevision !== control.consentRevision
        || control.uid !== uid || control.revision !== cloud.revision
        || control.consentRevision !== cloud.consentRevision
        || control.fenceEpoch !== cloud.fenceEpoch) {
        throw new Error('Preflight replica: owner, consenso o snapshot D1 non verificabile.');
    }
    if (!local.pending.length) return { kind: 'reconciliation-required', reason: 'no-pending' };
    if (local.cloudflareDelivery || local.cloudflareReplicaClaim
        || local.cloudflareReplicaRetirement || local.cloudflareReplicaCancellation) {
        return { kind: 'reconciliation-required', reason: 'transition' };
    }
    const lineageBlocker = retiredReplicaLineageBlocker(local, control, nowMs);
    if (lineageBlocker) return { kind: 'reconciliation-required', reason: lineageBlocker };

    const cloudRoot = cloud.documents.get('')?.business;
    const base = projectRetiredReplicaDocuments(local.baseline, catalog, cloudRoot);
    const current = projectRetiredReplicaDocuments(local.data, catalog, cloudRoot);
    const baseRoot = base.get('');
    const currentRoot = current.get('');
    // Hydration obtains consent from the trusted Kinde/D1 status, while a
    // normal fitness write leaves the corresponding encrypted field null.
    // Compare that exact cloud representation only when local consent agrees.
    if (baseRoot && currentRoot && cloudRoot?.legalConsent === null
        && equal(local.baseline.legalConsent, local.data.legalConsent)) {
        baseRoot.legalConsent = null;
        currentRoot.legalConsent = null;
    }
    // A divergent cloud is not evidence of a remote conflict until the
    // original journal itself accounts for the local business version.
    // Keep this proof ahead of diagnostics that compare local and remote.
    const replay = applySemanticOperations(base, local.pending, local.syncMetaByDocument).documents;
    if (replay.size !== current.size || [...current].some(([path, desired]) => !equal(replay.get(path), desired))) {
        return { kind: 'reconciliation-required', reason: 'local-replay-diverged' };
    }
    let diverged = base.size !== cloud.documents.size
        || Object.keys(local.syncMetaByDocument).length !== cloud.documents.size;
    for (const [path, expected] of base) {
        const verified = cloud.documents.get(path);
        if (!verified || !equal(expected, verified.business)
            || !Object.hasOwn(local.syncMetaByDocument, path)
            || !equal(parseSyncMeta(local.syncMetaByDocument[path]), parseSyncMeta(verified.sync))) {
            diverged = true;
        }
    }
    if (diverged) return { kind: 'reconciliation-required', reason: 'cloud-diverged',
        evidence: describeCloudDivergence(local, cloud, base, current) };
    return { kind: 'baseline-unchanged', pendingOperations: local.pending.length,
        cloudRevision: cloud.revision };
}
