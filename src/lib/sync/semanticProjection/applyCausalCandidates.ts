import type { DocumentData } from '../documentProjection';
import type { FieldStamp, SemanticOperation, StampLike, SyncMeta, VectorClock } from './contracts';
import { compareStamps, coversVectorClock, fieldKey, mergeVectors, pathFromFieldKey } from './metadata';
import { readSemanticValue } from './applyDocument';

export function operationStamp(operation: SemanticOperation): StampLike {
    return {
        clock: operation.clock,
        isDelete: operation.isDelete,
        actorId: operation.actorId,
        seq: operation.seq,
    };
}

export function fieldStamp(stamp: FieldStamp): StampLike {
    return {
        clock: stamp.clock,
        isDelete: stamp.deleted,
        actorId: stamp.actorId,
        seq: stamp.seq,
    };
}

export function guardMatches(doc: DocumentData, guard: SemanticOperation['guard'] | undefined): boolean {
    if (!guard) return true;
    let target: any = doc;
    for (const segment of guard.path) {
        if (target === null || target === undefined) return false;
        if (!Object.hasOwn(target, segment)) return false;
        target = target[segment];
    }
    return target === guard.equals;
}

export function deleteBarrier(stamp: FieldStamp | undefined): VectorClock | undefined {
    if (!stamp) return undefined;
    if (stamp.deleteClock) return stamp.deleteClock;
    return stamp.deleted ? stamp.clock : undefined;
}

export function requiredAncestorClock(stamp: FieldStamp): VectorClock {
    const barrier = deleteBarrier(stamp);
    return barrier ? mergeVectors(stamp.clock, barrier) : stamp.clock;
}

export function blockedByAncestor(meta: SyncMeta, operation: SemanticOperation): boolean {
    for (let i = 1; i < operation.path.length; i++) {
        const ancestorKey = fieldKey(operation.path.slice(0, i));
        const ancestor = Object.hasOwn(meta.fields, ancestorKey) ? meta.fields[ancestorKey] : undefined;
        if (!ancestor) continue;
        if (!coversVectorClock(operation.clock, requiredAncestorClock(ancestor))) return true;
    }
    return false;
}

export type UpdateCandidate = {
    stamp: StampLike;
    value: unknown;
    guard?: SemanticOperation['guard'];
    operation?: SemanticOperation;
    source: 'visible' | 'hidden' | 'new';
};

export type DeleteCandidate = {
    stamp: StampLike;
    guard?: SemanticOperation['guard'];
    operation?: SemanticOperation;
    remote: boolean;
};

export function operationDot(operation: SemanticOperation): VectorClock {
    return { [operation.actorId]: operation.seq };
}

export function maxCandidate<T extends { stamp: StampLike }>(candidates: T[]): T {
    let winner = candidates[0];
    for (let i = 1; i < candidates.length; i++) {
        if (compareStamps(candidates[i].stamp, winner.stamp) > 0) winner = candidates[i];
    }
    return winner;
}

export function normalizeUpdateCandidates(
    candidates: UpdateCandidate[],
    barrier: VectorClock | undefined,
    doc: DocumentData,
): UpdateCandidate[] {
    const byDot = new Map<string, UpdateCandidate>();
    for (const candidate of candidates) {
        if (barrier && !coversVectorClock(candidate.stamp.clock, barrier)) continue;
        if (!guardMatches(doc, candidate.guard)) continue;
        const key = `${candidate.stamp.actorId}:${candidate.stamp.seq}`;
        const existing = byDot.get(key);
        if (!existing || candidate.source === 'visible' || (existing.source === 'hidden' && candidate.source === 'new')) {
            byDot.set(key, candidate);
        }
    }

    const unique = [...byDot.values()];
    return unique.filter((candidate, index) =>
        !unique.some((other, otherIndex) =>
            index !== otherIndex && coversVectorClock(other.stamp.clock, candidate.stamp.clock)
            && !coversVectorClock(candidate.stamp.clock, other.stamp.clock)));
}

export function persistHiddenCandidates(candidates: UpdateCandidate[], winner: UpdateCandidate) {
    return candidates
        .filter(candidate => candidate !== winner)
        .sort((left, right) =>
            left.stamp.actorId.localeCompare(right.stamp.actorId) || left.stamp.seq - right.stamp.seq)
        .map(candidate => ({
            clock: { ...candidate.stamp.clock },
            actorId: candidate.stamp.actorId,
            seq: candidate.stamp.seq,
            value: structuredClone(candidate.value),
            ...(candidate.guard ? { guard: structuredClone(candidate.guard) } : {}),
        }));
}

export function canonicalStamp(stamp: FieldStamp): FieldStamp {
    const barrier = deleteBarrier(stamp);
    return {
        clock: { ...stamp.clock },
        actorId: stamp.actorId,
        seq: stamp.seq,
        ...(stamp.deleted ? { deleted: true } : {}),
        ...(barrier ? { deleteClock: { ...barrier } } : {}),
        ...(stamp.guard ? { guard: structuredClone(stamp.guard) } : {}),
        ...(stamp.candidates?.length ? {
            candidates: stamp.candidates.map(candidate => ({
                clock: { ...candidate.clock },
                actorId: candidate.actorId,
                seq: candidate.seq,
                value: structuredClone(candidate.value),
                ...(candidate.guard ? { guard: structuredClone(candidate.guard) } : {}),
            })),
        } : {}),
    };
}

export type CapturedDescendant = {
    key: string;
    path: string[];
    stamp: FieldStamp;
    visibleValue?: unknown;
};

export type ProtectedDescendant = {
    key: string;
    path: string[];
    stamp: FieldStamp;
    value?: unknown;
};

export function captureDescendant(doc: DocumentData, docPath: string, key: string, stamp: FieldStamp): CapturedDescendant {
    const path = pathFromFieldKey(key);
    return {
        key,
        path,
        stamp: canonicalStamp(stamp),
        ...(stamp.deleted ? {} : { visibleValue: structuredClone(readSemanticValue(doc, docPath, path)) }),
    };
}

export function reconcileCapturedDescendant(
    captured: CapturedDescendant,
    ancestor: FieldStamp,
    doc: DocumentData,
): ProtectedDescendant | undefined {
    const required = requiredAncestorClock(ancestor);
    const stamp = captured.stamp;

    if (stamp.deleted) {
        if (!coversVectorClock(stamp.clock, required) || !guardMatches(doc, stamp.guard)) return undefined;
        return { key: captured.key, path: captured.path, stamp: canonicalStamp(stamp) };
    }

    const candidates: UpdateCandidate[] = [{
        stamp: fieldStamp(stamp),
        value: structuredClone(captured.visibleValue),
        guard: stamp.guard ? structuredClone(stamp.guard) : undefined,
        source: 'visible',
    }];
    for (const candidate of stamp.candidates ?? []) {
        candidates.push({
            stamp: {
                clock: candidate.clock,
                isDelete: false,
                actorId: candidate.actorId,
                seq: candidate.seq,
            },
            value: structuredClone(candidate.value),
            guard: candidate.guard ? structuredClone(candidate.guard) : undefined,
            source: 'hidden',
        });
    }

    const descendantBarrier = deleteBarrier(stamp);
    const requiredBarrier = descendantBarrier
        ? mergeVectors(descendantBarrier, required)
        : required;
    const survivors = normalizeUpdateCandidates(candidates, requiredBarrier, doc);
    if (!survivors.length) return undefined;

    const selected = maxCandidate(survivors);
    const hidden = persistHiddenCandidates(survivors, selected);
    const nextStamp: FieldStamp = {
        clock: { ...selected.stamp.clock },
        actorId: selected.stamp.actorId,
        seq: selected.stamp.seq,
        ...(descendantBarrier ? { deleteClock: { ...descendantBarrier } } : {}),
        ...(selected.guard ? { guard: structuredClone(selected.guard) } : {}),
        ...(hidden.length ? { candidates: hidden } : {}),
    };
    return {
        key: captured.key,
        path: captured.path,
        stamp: nextStamp,
        value: structuredClone(selected.value),
    };
}
