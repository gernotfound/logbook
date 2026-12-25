/** Unione automatica: vince l'ultima modifica scritta su ogni singolo dato.
 * Modulo puro: nessuna rete, chiave, archivio o sessione. */
import equal from 'fast-deep-equal';
import type { LoggedMealItem } from '../../types';
import { normalizeBusinessId } from '../businessIdentity';
import { calculateLoggedMealTotals } from '../nutrition/calculateLoggedMealTotals';
import { setOwnDataProperty } from '../utils/object';
import type { DocumentData } from './documentProjection';

/** Istante (ora del server, ms) dell'ultima scrittura di ciascun dato. */
export type EditTimes = Record<string, number>;
export type TimedDocument = { business: DocumentData; edits?: EditTimes };
type Documents = ReadonlyMap<string, TimedDocument>;
type Json = Record<string, unknown>;
type Unit = { path: string; value: unknown; write: (documents: Map<string, DocumentData>, value: unknown) => void };

/** Fields that only make sense together are one piece of data. */
const DAY_GROUPS: Readonly<Record<string, readonly string[]>> = {
    bodyFat: ['bf', 'bfProvenance'],
    sleep: ['sleepHours', 'sleepDeep', 'sleepLight', 'sleepRem', 'sleepAwake'],
    steps: ['steps', 'stepsSource', 'stepsCapturedAt'],
    totals: ['kcal', 'carbs', 'pro', 'fat'],
};
const GROUPED_DAY_FIELDS = new Set(Object.values(DAY_GROUPS).flat());
const DAY_LISTS = ['meals', 'cardioSessions', 'supplementsIntake'];
const ROOT_LISTS = ['library', 'customFoods', 'routines', 'trainingCycles', 'supplements'];
const PLANNING = ['nutritionPlanning', 'nutritionPlanningOrigin'];

const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object'
    && Object.getPrototypeOf(value) === Object.prototype;
const own = (source: Json, key: string) => Object.hasOwn(source, key) ? source[key] : undefined;

/** null when an entry has no unique identity: the list is then one piece of data. */
function listIds(value: unknown): string[] | null {
    if (!Array.isArray(value)) return null;
    const ids = value.map(item => isRecord(item) ? normalizeBusinessId(item.id) : null);
    return ids.every(id => id !== null) && new Set(ids).size === ids.length ? ids as string[] : null;
}

function documentAt(documents: Map<string, DocumentData>, path: string) {
    let document = documents.get(path);
    if (!document) documents.set(path, document = {});
    return document;
}
function assign(target: Json, key: string, value: unknown) {
    if (value === undefined) Reflect.deleteProperty(target, key);
    else setOwnDataProperty<unknown>(target, key, structuredClone(value));
}
function assignFields(target: Json, fields: readonly string[], value: unknown) {
    for (const field of fields) assign(target, field, isRecord(value) ? own(value, field) : undefined);
}
function assignListItem(target: Json, field: string, id: string, value: unknown) {
    const list = Array.isArray(target[field]) ? [...target[field]] as Json[] : [];
    const index = list.findIndex(item => normalizeBusinessId(item.id) === id);
    if (value === undefined) { if (index >= 0) list.splice(index, 1); }
    else if (index >= 0) list[index] = structuredClone(value) as Json;
    else list.push(structuredClone(value) as Json);
    target[field] = list;
}
function pick(source: Json, fields: readonly string[]) {
    const present = fields.filter(field => own(source, field) !== undefined);
    return present.length ? Object.fromEntries(present.map(field => [field, source[field]])) : undefined;
}

/** Lists stay whole unless every version identifies each of its entries. */
type WholeLists = ReadonlySet<string>;
function wholeLists(versions: readonly ReadonlyMap<string, DocumentData>[]): WholeLists {
    const whole = new Set<string>();
    const inspect = (scope: string, source: Json, fields: readonly string[]) => {
        for (const field of fields) {
            const value = own(source, field);
            if (value !== undefined && value !== null && !listIds(value)) whole.add(scope + field);
        }
    };
    for (const documents of versions) for (const [path, document] of documents) {
        if (path === '') inspect('', document, ROOT_LISTS);
        else if (path.startsWith('nutrition_months/')) {
            for (const [date, day] of Object.entries(document)) if (isRecord(day)) inspect(date + '/', day, DAY_LISTS);
        }
    }
    return whole;
}

function documentUnits(documents: ReadonlyMap<string, DocumentData>, whole: WholeLists) {
    const units = new Map<string, Unit>();
    const add = (id: string, path: string, value: unknown, write: Unit['write']) => {
        if (value !== undefined) units.set(id, { path, value, write });
    };
    const addList = (prefix: string, path: string, source: Json, field: string, target: (documents: Map<string, DocumentData>) => Json) => {
        const value = own(source, field);
        const ids = listIds(value);
        if (!ids) return;
        ids.forEach((id, index) => add(prefix + field + '/' + id, path, (value as unknown[])[index],
            (all, next) => assignListItem(target(all), field, id, next)));
        add(prefix + field + '/$order', path, ids, (all, next) => {
            const container = target(all);
            const wanted = next as string[] | undefined;
            const list = container[field];
            if (!wanted || !Array.isArray(list)) return;
            const rank = (item: Json) => {
                const index = wanted.indexOf(normalizeBusinessId(item.id) ?? '');
                return index < 0 ? wanted.length : index;
            };
            container[field] = [...list as Json[]].sort((a, b) => rank(a) - rank(b));
        });
    };
    for (const [path, document] of documents) {
        if (path === '') {
            const root = (all: Map<string, DocumentData>) => documentAt(all, '');
            for (const key of Object.keys(document)) {
                const value = document[key];
                // Consent belongs to the server and is never merged.
                if (key === 'legalConsent' || PLANNING.includes(key)) continue;
                if (ROOT_LISTS.includes(key) && !whole.has(key)) {
                    addList('', path, document, key, root);
                } else if (key === 'profile' && isRecord(value)) {
                    for (const field of Object.keys(value)) add('profile/' + field, path, value[field], (all, next) => {
                        const target = root(all);
                        if (!isRecord(target.profile)) target.profile = {};
                        assign(target.profile as Json, field, next);
                    });
                } else if (key === 'catalogOverrides' && isRecord(value)) {
                    for (const kind of Object.keys(value)) {
                        const entries = value[kind];
                        const hidden = Array.isArray(entries);
                        const ids = hidden ? entries.map(String) : isRecord(entries) ? Object.keys(entries) : [];
                        for (const id of ids) add('catalogOverrides/' + kind + '/' + id, path, hidden ? true : (entries as Json)[id], (all, next) => {
                            const target = root(all);
                            if (!isRecord(target.catalogOverrides)) target.catalogOverrides = {};
                            const overrides = target.catalogOverrides as Json;
                            if (hidden) {
                                const rest = (Array.isArray(overrides[kind]) ? overrides[kind] : []).map(String).filter(item => item !== id);
                                overrides[kind] = next === undefined ? rest : [...rest, id];
                                return;
                            }
                            if (!isRecord(overrides[kind])) overrides[kind] = {};
                            assign(overrides[kind] as Json, id, next);
                        });
                    }
                } else {
                    // The projection writes null for an absent root value.
                    add(key, path, value ?? undefined, (all, next) => { root(all)[key] = structuredClone(next ?? null); });
                }
            }
            const planning = pick(document, PLANNING);
            if (planning && PLANNING.some(key => planning[key] !== null)) {
                add('nutritionPlanning', path, planning, (all, next) => {
                    for (const key of PLANNING) root(all)[key] = structuredClone((isRecord(next) ? next[key] : null) ?? null);
                });
            }
        } else if (path.startsWith('history_months/')) {
            // A workout can move to another month: its identity is only its ID.
            for (const id of Object.keys(document)) add('history/' + id, path, { path, workout: document[id] }, (all, next) => {
                for (const [other, entries] of all) if (other.startsWith('history_months/')) Reflect.deleteProperty(entries, id);
                if (isRecord(next)) assign(documentAt(all, next.path as string), id, next.workout);
            });
        } else {
            for (const date of Object.keys(document)) {
                const day = document[date];
                if (!isRecord(day)) continue;
                const target = (all: Map<string, DocumentData>) => {
                    const month = documentAt(all, path);
                    if (!isRecord(own(month, date))) {
                        setOwnDataProperty<unknown>(month, date, { date, kcal: 0, carbs: 0, pro: 0, fat: 0, meals: [], supplementsIntake: [] });
                    }
                    return month[date] as Json;
                };
                const prefix = 'day/' + date + '/';
                const hasMeals = Array.isArray(day.meals) && day.meals.length > 0;
                for (const [group, fields] of Object.entries(DAY_GROUPS)) {
                    // With meals the totals are derived, not written by the user.
                    if (group === 'totals' && (hasMeals || fields.every(field => !day[field]))) continue;
                    add(prefix + group, path, pick(day, fields), (all, next) => {
                        if (group === 'totals' && next === undefined) next = { kcal: 0, carbs: 0, pro: 0, fat: 0 };
                        assignFields(target(all), fields, next);
                    });
                }
                for (const field of Object.keys(day)) {
                    if (field === 'date' || GROUPED_DAY_FIELDS.has(field)) continue;
                    if (DAY_LISTS.includes(field) && !whole.has(date + '/' + field)) addList(prefix, path, day, field, target);
                    else add(prefix + field, path, day[field], (all, next) => assign(target(all), field, next));
                }
            }
        }
    }
    return units;
}

const isOrder = (id: string) => id.endsWith('/$order');
/** Adding or removing an entry is not a reorder of the remaining ones. */
function sameOrder(left: unknown, right: unknown) {
    const a = (left ?? []) as string[];
    const b = (right ?? []) as string[];
    return equal(a.filter(id => b.includes(id)), b.filter(id => a.includes(id)));
}
const sameUnit = (id: string, left: unknown, right: unknown) => isOrder(id) ? sameOrder(left, right) : equal(left, right);

function changedUnits(before: ReadonlyMap<string, Unit>, after: ReadonlyMap<string, Unit>) {
    return [...new Set([...before.keys(), ...after.keys()])]
        .filter(id => !sameUnit(id, before.get(id)?.value, after.get(id)?.value))
        // Entries must exist before their order can be applied.
        .sort((a, b) => Number(isOrder(a)) - Number(isOrder(b)));
}

/** Stamp only what this write touched, keeping every other time. */
export function stampEditTimes(before: Documents, after: ReadonlyMap<string, DocumentData>, writtenAt: number): Map<string, EditTimes> {
    const previous = new Map([...before].filter(([path]) => after.has(path)).map(([path, document]) => [path, document.business]));
    const whole = wholeLists([previous, after]);
    const old = documentUnits(previous, whole);
    const next = documentUnits(after, whole);
    const result = new Map([...after.keys()].map(path => [path, { ...before.get(path)?.edits }]));
    for (const id of changedUnits(old, next)) {
        for (const path of new Set([old.get(id)?.path, next.get(id)?.path])) {
            const times = path === undefined ? undefined : result.get(path);
            if (times) setOwnDataProperty(times, id, Math.max(writtenAt, times[id] ?? 0));
        }
    }
    return result;
}

function latestTimes(documents: Documents) {
    const times = new Map<string, number>();
    for (const { edits } of documents.values()) for (const [id, time] of Object.entries(edits ?? {})) {
        times.set(id, Math.max(time, times.get(id) ?? 0));
    }
    return times;
}

/** `original` and `proposed` are the documents this device started from and
 * wrote; `current` is the verified server state. Data nobody else touched is
 * applied; data written elsewhere is replaced only by a later write. */
export function mergeLastWrites({ original, proposed, current, writtenAt }: {
    original: Documents; proposed: ReadonlyMap<string, DocumentData>; current: Documents; writtenAt: number;
}): Map<string, DocumentData> {
    const plain = (documents: Documents) => new Map([...documents].map(([path, document]) => [path, document.business]));
    const before = plain(original);
    const now = plain(current);
    const whole = wholeLists([before, proposed, now]);
    const originalUnits = documentUnits(before, whole);
    const proposedUnits = documentUnits(proposed, whole);
    const currentUnits = documentUnits(now, whole);
    const originalTimes = latestTimes(original);
    const currentTimes = latestTimes(current);
    const result = new Map([...now].map(([path, document]) => [path, structuredClone(document)]));
    // Nothing online yet: the first save also carries the whole root and its consent.
    const firstRoot = proposed.get('');
    if (firstRoot && !result.has('')) result.set('', structuredClone(firstRoot));
    const mealDates = new Set<string>();
    const dates = new Set<string>();
    for (const id of changedUnits(originalUnits, proposedUnits)) {
        const next = proposedUnits.get(id);
        const seen = currentUnits.get(id)?.value;
        if (sameUnit(id, seen, next?.value)) continue;
        const untouched = sameUnit(id, seen, originalUnits.get(id)?.value) && currentTimes.get(id) === originalTimes.get(id);
        if (!untouched && (currentTimes.get(id) ?? 0) >= writtenAt) continue;
        const write = (next ?? originalUnits.get(id))?.write;
        write?.(result, next?.value);
        const [scope, date, field] = id.split('/');
        if (scope !== 'day') continue;
        dates.add(date);
        if (field === 'meals' || field === 'totals') mealDates.add(date);
    }
    for (const date of dates) {
        const path = 'nutrition_months/' + date.slice(0, 7);
        const month = result.get(path);
        const day = month && own(month, date);
        if (!month || !isRecord(day)) continue;
        if (mealDates.has(date) && Array.isArray(day.meals)) {
            const items = day.meals as LoggedMealItem[];
            if (items.length || !proposedUnits.has('day/' + date + '/totals')) {
                const { kcal, carbs, pro, fat } = calculateLoggedMealTotals(items);
                Object.assign(day, { kcal, carbs, pro, fat });
            }
        }
        // This write removed the whole day and nothing else is recorded in it.
        const removed = isRecord(before.get(path)?.[date]) && !isRecord(proposed.get(path)?.[date]);
        const empty = ![...documentUnits(new Map([[path, { [date]: day }]]), whole).entries()]
            .some(([id, unit]) => !isOrder(id) && !(Array.isArray(unit.value) && !unit.value.length));
        if (removed && empty) Reflect.deleteProperty(month, date);
    }
    // A closed workout never becomes active again, whichever write came last.
    const root = result.get('');
    const active = root?.activeWorkout;
    if (root && isRecord(active)) {
        const id = normalizeBusinessId(active.id);
        if (id && [...result].some(([path, document]) => path.startsWith('history_months/') && Object.hasOwn(document, id))) root.activeWorkout = null;
    }
    return result;
}
