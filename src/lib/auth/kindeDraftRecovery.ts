import equal from 'fast-deep-equal';
import { setOwnDataProperty } from '../utils/object';

/** Callers define the business dependency groups. Preserve all other
 * current fields, including fields not exposed by the form. A conflict
 * never authorizes a partial silent save of this entity. */
export function reconcileDraftGroups<T extends object>(original: T, proposed: T, current: T,
    groups: readonly (readonly string[])[]): T | null {
    const before = original as Record<string, unknown>;
    const after = proposed as Record<string, unknown>;
    const now = current as Record<string, unknown>;
    const result = structuredClone(current);
    const same = (left: Record<string, unknown>, right: Record<string, unknown>, keys: readonly string[]) =>
        keys.every(key => Object.hasOwn(left, key) === Object.hasOwn(right, key) && equal(left[key], right[key]));
    for (const keys of groups) {
        if (same(before, after, keys) || same(now, after, keys)) continue;
        if (!same(before, now, keys)) return null;
        for (const key of keys) {
            if (Object.hasOwn(after, key)) setOwnDataProperty(result as Record<string, unknown>, key, structuredClone(after[key]));
            else Reflect.deleteProperty(result, key);
        }
    }
    return result;
}
