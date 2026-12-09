import { setOwnDataProperty } from '../../utils/object';
import type { DocumentData } from '../documentProjection';
import { calculateLoggedMealTotals } from '../../nutrition/calculateLoggedMealTotals';
import type { SemanticOperation } from './contracts';
import { requireBusinessId } from '../../businessIdentity';
import { getMergePolicy, identitySeed, resolveIdentity } from './policy';

export function normalizeDomainData(docs: Map<string, DocumentData>) {
    for (const [path, doc] of docs.entries()) {
        if (path.startsWith('nutrition_months/')) {
            for (const [, dayData] of Object.entries(doc)) {
                if (dayData && typeof dayData === 'object' && !Array.isArray(dayData)) {
                    // Schema defaults are business representation, not causal
                    // writes. Stamping an empty keyed parent would mask a
                    // concurrent meal/intake from another device.
                    for (const key of ['meals', 'supplementsIntake', 'cardioSessions']) {
                        if (!Object.hasOwn(dayData, key)) setOwnDataProperty(dayData as Record<string, unknown>, key, []);
                    }
                }
                if (dayData && typeof dayData === 'object' && Array.isArray((dayData as any).meals)) {
                    const totals = calculateLoggedMealTotals((dayData as any).meals);
                    (dayData as any).kcal = totals.kcal;
                    (dayData as any).carbs = totals.carbs;
                    (dayData as any).pro = totals.pro;
                    (dayData as any).fat = totals.fat;
                }
            }
        } else if (path.startsWith('history_months/')) {
            for (const [id, workoutData] of Object.entries(doc)) {
                if (id === '_sync') continue;
                if (!workoutData || typeof workoutData !== 'object' || !(workoutData as any).id) delete doc[id];
                else if (!Object.hasOwn(workoutData, 'exercises')) setOwnDataProperty(workoutData as Record<string, unknown>, 'exercises', []);
            }
        }
    }
}

export function readSemanticValue(doc: DocumentData, docPath: string, path: string[]): unknown {
    if (!path.length) return undefined;
    if (path[path.length - 1] === '$order' && getMergePolicy(docPath, path.slice(0, -1)) === 'ordered-keyed') {
        const collection = readSemanticValue(doc, docPath, path.slice(0, -1));
        if (!Array.isArray(collection)) return [];
        return collection.map(item => resolveIdentity(path.slice(0, -1), item));
    }

    let current: any = doc;
    for (let i = 0; i < path.length; i++) {
        if (current === null || current === undefined) return undefined;
        const currentPath = path.slice(0, i + 1);
        const policy = getMergePolicy(docPath, currentPath);

        if (policy === 'keyed' || policy === 'ordered-keyed') {
            const arr = Object.hasOwn(current, path[i]) ? current[path[i]] : undefined;
            if (!Array.isArray(arr)) return undefined;
            if (i + 1 >= path.length) return arr;
            const itemId = path[i + 1];
            const item = arr.find((value: any) => resolveIdentity(currentPath, value) === String(itemId));
            if (item === undefined) return undefined;
            if (i + 1 === path.length - 1) return item;
            current = item;
            i++;
        } else {
            if (!Object.hasOwn(current, path[i])) return undefined;
            if (i === path.length - 1) return current[path[i]];
            current = current[path[i]];
        }
    }
    return current;
}

export function applyWinnerToDocument(
    doc: DocumentData,
    operation: SemanticOperation,
    ordersToApply: Map<any[], { path: string[], orderIds: string[] }>,
): void {
    const p = operation.path;
    const isOrderPayload = p[p.length - 1] === '$order'
        && getMergePolicy(operation.docPath, p.slice(0, -1)) === 'ordered-keyed';
    // The replay result must not share mutable references with a durable
    // journal operation. Subsequent field winners and derived normalization
    // may modify the document after this value has been installed.
    const value = operation.isDelete ? undefined : structuredClone(operation.value);

    let current: any = doc;
    let parentIsArray = false;
    let arrRef: any[] = [];
    let itemIndex = -1;

    for (let i = 0; i < p.length - 1; i++) {
        const currentPath = p.slice(0, i + 1);
        const pol = getMergePolicy(operation.docPath, currentPath);

        if (pol === 'keyed' || pol === 'ordered-keyed') {
            if (!Object.hasOwn(current, p[i]) || !Array.isArray(current[p[i]])) setOwnDataProperty(current, p[i], []);
            const arr = current[p[i]] as any[];
            const itemId = isOrderPayload && i + 1 === p.length - 1
                ? p[i + 1]
                : requireBusinessId(p[i + 1], `Invalid identity in ${p[i]}`);

            if (i + 1 === p.length - 1) {
                if (isOrderPayload) {
                    ordersToApply.set(arr, { path: currentPath, orderIds: value as string[] });
                    parentIsArray = false;
                    break;
                }
                parentIsArray = true;
                arrRef = arr;
                itemIndex = arr.findIndex((x: any) => resolveIdentity(currentPath, x) === String(itemId));
                break;
            }

            let idx = arr.findIndex((x: any) => resolveIdentity(currentPath, x) === String(itemId));
            if (idx < 0) {
                arr.push(identitySeed(currentPath, itemId));
                idx = arr.length - 1;
            }
            current = arr[idx];
            i++;
        } else {
            if (!Object.hasOwn(current, p[i]) || current[p[i]] === undefined || current[p[i]] === null) {
                setOwnDataProperty(current, p[i], {});
            }
            current = current[p[i]];
        }
    }

    const lastSeg = p[p.length - 1];
    if (isOrderPayload) {
        return;
    }
    if (parentIsArray) {
        if (operation.isDelete) {
            if (itemIndex >= 0) arrRef.splice(itemIndex, 1);
        } else if (itemIndex >= 0) {
            if (typeof value === 'object' && value !== null) arrRef[itemIndex] = { ...arrRef[itemIndex], ...value };
            else arrRef[itemIndex] = value;
        } else {
            arrRef.push(value);
        }
        return;
    }
    if (operation.isDelete) delete current[lastSeg];
    else setOwnDataProperty(current, lastSeg, value);
}

