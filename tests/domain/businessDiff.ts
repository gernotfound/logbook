import equal from 'fast-deep-equal';
import type { DocumentData } from '../../src/lib/sync/documentProjection';

export type BusinessChange = { docPath: string; path: string[]; isDelete: boolean; value?: unknown };
type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const idOf = (item: unknown) => isRecord(item) ? item.id ?? item.exId ?? item.routineId : undefined;

function keyed(value: unknown): Map<string, unknown> | null {
    if (!Array.isArray(value)) return null;
    const ids = value.map(idOf);
    if (ids.some(id => id === undefined) || new Set(ids).size !== ids.length) return null;
    return new Map(value.map((item, index) => [String(ids[index]), item]));
}

/** Every business difference between two projections, computed without any
 * application code: it proves what an operation touched and what it left alone. */
export function businessChanges(before: ReadonlyMap<string, DocumentData>, after: ReadonlyMap<string, DocumentData>): BusinessChange[] {
    const changes: BusinessChange[] = [];
    const visit = (docPath: string, path: string[], left: unknown, right: unknown): void => {
        if (equal(left, right)) return;
        if (right === undefined) { changes.push({ docPath, path, isDelete: true }); return; }
        if (isRecord(left) && isRecord(right)) {
            for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
                visit(docPath, [...path, key], Object.hasOwn(left, key) ? left[key] : undefined, Object.hasOwn(right, key) ? right[key] : undefined);
            }
            return;
        }
        const from = keyed(left);
        const to = keyed(right);
        if (!from || !to || (!from.size && !to.size)) { changes.push({ docPath, path, isDelete: false, value: right }); return; }
        for (const id of new Set([...from.keys(), ...to.keys()])) visit(docPath, [...path, id], from.get(id), to.get(id));
        const order = [...to.keys()];
        if (!equal([...from.keys()].filter(id => to.has(id)), order.filter(id => from.has(id)))) {
            changes.push({ docPath, path: [...path, '$order'], isDelete: false, value: order });
        }
    };
    for (const docPath of new Set([...before.keys(), ...after.keys()])) {
        visit(docPath, [], before.get(docPath) ?? {}, after.get(docPath) ?? {});
    }
    return changes;
}
