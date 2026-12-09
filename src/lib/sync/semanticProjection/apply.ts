import { CURRENT_SYNC_PROTOCOL } from '../../schemaEvolution';
import { setOwnDataProperty } from '../../utils/object';
import type { DocumentData } from '../documentProjection';
import type { FieldStamp, SemanticOperation, StampLike, SyncMeta } from './contracts';
import { coversVectorClock, fieldKey, mergeVectors } from './metadata';
import { resolveIdentity } from './policy';
import { applyWinnerToDocument, normalizeDomainData, readSemanticValue } from './applyDocument';
import {
    operationStamp, fieldStamp, guardMatches, deleteBarrier, blockedByAncestor,
    operationDot, maxCandidate, normalizeUpdateCandidates, persistHiddenCandidates,
    canonicalStamp, captureDescendant, reconcileCapturedDescendant,
    type UpdateCandidate, type DeleteCandidate, type ProtectedDescendant,
} from './applyCausalCandidates';

export function applySemanticOperations(
    base: Map<string, DocumentData>,
    ops: SemanticOperation[],
    remoteSyncMetas: Record<string, SyncMeta> = {}
): { documents: Map<string, DocumentData>, syncMetas: Record<string, SyncMeta> } {
    const resultDocs = new Map<string, DocumentData>();
    for (const [path, doc] of base.entries()) resultDocs.set(path, JSON.parse(JSON.stringify(doc)));

    const resultMetas: Record<string, SyncMeta> = {};
    for (const [path, meta] of Object.entries(remoteSyncMetas)) {
        resultMetas[path] = {
            protocolVersion: CURRENT_SYNC_PROTOCOL,
            clock: { ...meta.clock },
            fields: Object.fromEntries(Object.entries(meta.fields).map(([key, stamp]) => [
                key,
                canonicalStamp(stamp),
            ])),
            ...(meta.writer ? { writer: { ...meta.writer } } : {}),
        };
    }

    for (const [path] of base.entries()) {
        if (!resultMetas[path]) resultMetas[path] = { protocolVersion: CURRENT_SYNC_PROTOCOL, clock: {}, fields: {} };
    }
    for (const op of ops) {
        if (!resultMetas[op.docPath]) resultMetas[op.docPath] = { protocolVersion: CURRENT_SYNC_PROTOCOL, clock: {}, fields: {} };
    }

    const grouped = new Map<string, SemanticOperation[]>();
    for (const op of ops) {
        const key = `${op.docPath}:${fieldKey(op.path)}`;
        const existing = grouped.get(key) || [];
        existing.push(op);
        grouped.set(key, existing);
    }

    const groupedEntries = Array.from(grouped.entries()).sort((a, b) =>
        a[1][0].path.length - b[1][0].path.length || a[0].localeCompare(b[0]));
    const ordersToApply = new Map<any[], { path: string[], orderIds: string[] }>();

    for (const [, opList] of groupedEntries) {
        const docPath = opList[0].docPath;
        const meta = resultMetas[docPath];
        const doc = resultDocs.get(docPath) || {};

        // Every delivered event advances the document frontier. Guard/ancestor
        // rejection never mutates the winning field timestamp.
        meta.clock = mergeVectors(meta.clock, ...opList.map(operation => operation.clock));

        const eligible = opList.filter(operation =>
            guardMatches(doc, operation.guard) && !blockedByAncestor(meta, operation));

        if (!eligible.length) {
            resultDocs.set(docPath, doc);
            continue;
        }

        const fk = fieldKey(opList[0].path);
        const remoteStamp = Object.hasOwn(meta.fields, fk) ? meta.fields[fk] : undefined;
        const deleteOperations = eligible.filter(operation => operation.isDelete);

        // A delete barrier is monotone and survives later recreation. Any update
        // that has not observed every delete remains permanently stale for this field.
        let barrier = deleteBarrier(remoteStamp);
        if (deleteOperations.length) {
            barrier = mergeVectors(barrier ?? {}, ...deleteOperations.map(operationDot));
        }

        const rawUpdateCandidates: UpdateCandidate[] = [];
        if (remoteStamp && !remoteStamp.deleted) {
            rawUpdateCandidates.push({
                stamp: fieldStamp(remoteStamp),
                value: structuredClone(readSemanticValue(doc, docPath, opList[0].path)),
                guard: remoteStamp.guard ? structuredClone(remoteStamp.guard) : undefined,
                source: 'visible',
            });
            for (const candidate of remoteStamp.candidates ?? []) {
                rawUpdateCandidates.push({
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
        }
        for (const operation of eligible) {
            if (operation.isDelete) continue;
            rawUpdateCandidates.push({
                stamp: operationStamp(operation),
                value: structuredClone(operation.value),
                guard: operation.guard ? structuredClone(operation.guard) : undefined,
                operation,
                source: 'new',
            });
        }

        const updateCandidates = normalizeUpdateCandidates(rawUpdateCandidates, barrier, doc);
        let selectedStamp: StampLike;
        let selectedGuard: SemanticOperation['guard'] | undefined;
        let selectedOperation: SemanticOperation | undefined;
        let hiddenCandidates: ReturnType<typeof persistHiddenCandidates> = [];

        if (updateCandidates.length) {
            const selected = maxCandidate(updateCandidates);
            selectedStamp = selected.stamp;
            selectedGuard = selected.guard ? structuredClone(selected.guard) : undefined;
            hiddenCandidates = persistHiddenCandidates(updateCandidates, selected);
            if (selected.source === 'new') {
                selectedOperation = selected.operation;
            } else if (selected.source === 'hidden') {
                selectedOperation = {
                    docPath,
                    path: [...opList[0].path],
                    value: structuredClone(selected.value),
                    isDelete: false,
                    actorId: selected.stamp.actorId,
                    seq: selected.stamp.seq,
                    clock: { ...selected.stamp.clock },
                    ...(selected.guard ? { guard: structuredClone(selected.guard) } : {}),
                };
            }
        } else {
            const deleteCandidates: DeleteCandidate[] = [];
            if (remoteStamp?.deleted) {
                deleteCandidates.push({
                    stamp: fieldStamp(remoteStamp),
                    guard: remoteStamp.guard ? structuredClone(remoteStamp.guard) : undefined,
                    remote: true,
                });
            }
            for (const operation of deleteOperations) {
                deleteCandidates.push({
                    stamp: operationStamp(operation),
                    guard: operation.guard ? structuredClone(operation.guard) : undefined,
                    operation,
                    remote: false,
                });
            }
            if (!deleteCandidates.length) {
                resultDocs.set(docPath, doc);
                continue;
            }
            const selected = maxCandidate(deleteCandidates);
            selectedStamp = selected.stamp;
            selectedGuard = selected.guard ? structuredClone(selected.guard) : undefined;
            selectedOperation = selected.operation;
        }

        const nextStamp: FieldStamp = {
            clock: { ...selectedStamp.clock },
            actorId: selectedStamp.actorId,
            seq: selectedStamp.seq,
            ...(selectedStamp.isDelete ? { deleted: true } : {}),
            ...(barrier ? { deleteClock: { ...barrier } } : {}),
            ...(selectedGuard ? { guard: selectedGuard } : {}),
            ...(hiddenCandidates.length ? { candidates: hiddenCandidates } : {}),
        };

        if (!nextStamp.deleted && nextStamp.deleteClock && !coversVectorClock(nextStamp.clock, nextStamp.deleteClock)) {
            throw new Error('Visible causal winner does not cover delete barrier');
        }

        let protectedDescendants: ProtectedDescendant[] = [];
        if (selectedOperation) {
            const prefix = `${fk}/`;
            const descendants = Object.entries(meta.fields).filter(([key]) => key.startsWith(prefix));
            const capturedDescendants = descendants
                .map(([key, stamp]) => captureDescendant(doc, docPath, key, stamp));

            applyWinnerToDocument(doc, selectedOperation, ordersToApply);

            protectedDescendants = capturedDescendants
                .map(captured => reconcileCapturedDescendant(captured, nextStamp, doc))
                .filter((item): item is ProtectedDescendant => item !== undefined);

            for (const [key] of descendants) delete meta.fields[key];
            for (const item of protectedDescendants) setOwnDataProperty(meta.fields, item.key, item.stamp);
        }

        setOwnDataProperty(meta.fields, fk, nextStamp);

        if (selectedOperation) {
            protectedDescendants
                .sort((left, right) => left.path.length - right.path.length || left.key.localeCompare(right.key))
                .forEach(item => applyWinnerToDocument(doc, {
                    docPath,
                    path: item.path,
                    isDelete: item.stamp.deleted === true,
                    ...(item.stamp.deleted ? {} : { value: item.value }),
                    actorId: item.stamp.actorId,
                    seq: item.stamp.seq,
                    clock: item.stamp.clock,
                    ...(item.stamp.guard ? { guard: structuredClone(item.stamp.guard) } : {}),
                }, ordersToApply));
        }

        resultDocs.set(docPath, doc);
    }

    for (const [arr, { path, orderIds }] of ordersToApply.entries()) {
        const entities = new Map<string, any>();
        for (const item of arr) entities.set(resolveIdentity(path, item), item);

        const winnerOrder = orderIds.filter(id => entities.has(id));
        const orderedIds = new Set(winnerOrder);
        const missing = [...entities.keys()].filter(id => !orderedIds.has(id)).sort();
        const finalOrder = [...winnerOrder, ...missing];

        arr.length = 0;
        for (const id of finalOrder) arr.push(entities.get(id));
    }

    normalizeDomainData(resultDocs);
    return { documents: resultDocs, syncMetas: resultMetas };
}
