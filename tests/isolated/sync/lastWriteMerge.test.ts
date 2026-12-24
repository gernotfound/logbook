import { describe, expect, it } from 'vitest';
import { mergeLastWrites, stampEditTimes, type TimedDocument } from '../../../src/lib/sync/lastWriteMerge';
import type { DocumentData } from '../../../src/lib/sync/documentProjection';

type Docs = Record<string, DocumentData>;
const NUTRITION = 'nutrition_months/2026-12';
const DAY = '2026-12-10';
const map = (docs: Docs) => new Map(Object.entries(docs));

/** Documents saved at a given moment, starting from the ones already online. */
function save(from: Map<string, TimedDocument>, docs: Docs, writtenAt: number) {
    const after = map(docs);
    const times = stampEditTimes(from, after, writtenAt);
    return new Map([...from, ...[...after].map(([path, business]) => [path, { business, edits: times.get(path) }] as const)]);
}
function merge(original: Map<string, TimedDocument>, proposed: Docs, current: Map<string, TimedDocument>, writtenAt: number) {
    return Object.fromEntries(mergeLastWrites({ original, proposed: map(proposed), current, writtenAt }));
}
const day = (fields: Record<string, unknown>) => ({ [NUTRITION]: { [DAY]: {
    date: DAY, kcal: 0, carbs: 0, pro: 0, fat: 0, meals: [], supplementsIntake: [], ...fields } } });
const meal = (id: string, kcal: number) => ({ id, name: id, amount: 100, unit: 'g', mealType: 'Pranzo', kcal, carbs: 1, pro: 2, fat: 3 });
const root = (fields: Record<string, unknown>) => ({ '': { profile: {}, routines: [], activeWorkout: null, ...fields } });

describe('last written value wins, different data are joined', () => {
    it('keeps the weight of one device and the steps of the other', () => {
        const base = save(new Map(), day({ kcal: 0 }), 100);
        const online = save(base, day({ steps: 9000 }), 300);
        expect(merge(base, day({ weight: 80 }), online, 200)[NUTRITION][DAY]).toMatchObject({ weight: 80, steps: 9000 });
    });

    it.each([
        ['an earlier write arriving later does not replace the newer value', 200, 300, 81],
        ['the later write wins even if another value arrived online first', 300, 200, 80],
    ])('%s', (_name, mine, other, expected) => {
        const base = save(new Map(), day({ weight: 79 }), 100);
        const online = save(base, day({ weight: 81 }), other);
        expect(merge(base, day({ weight: 80 }), online, mine)[NUTRITION][DAY]).toMatchObject({ weight: expected });
    });

    it('notices a value changed elsewhere and then set back', () => {
        const base = save(new Map(), day({ weight: 79 }), 100);
        const online = save(save(base, day({ weight: 85 }), 200), day({ weight: 79 }), 300);
        expect(merge(base, day({ weight: 80 }), online, 250)[NUTRITION][DAY]).toMatchObject({ weight: 79 });
        expect(merge(base, day({ weight: 80 }), online, 350)[NUTRITION][DAY]).toMatchObject({ weight: 80 });
    });

    it('joins foods added by two devices and recomputes the day totals', () => {
        const base = save(new Map(), day({ meals: [meal('a', 100)], kcal: 100, carbs: 1, pro: 2, fat: 3 }), 100);
        const online = save(base, day({ meals: [meal('a', 100), meal('b', 50)], kcal: 150, carbs: 2, pro: 4, fat: 6 }), 300);
        const merged = merge(base, day({ meals: [meal('a', 100), meal('c', 25)], kcal: 125, carbs: 2, pro: 4, fat: 6 }), online, 200);
        const result = merged[NUTRITION][DAY] as { meals: { id: string }[] };
        expect(result.meals.map(item => item.id).sort()).toEqual(['a', 'b', 'c']);
        expect(result).toMatchObject({ kcal: 175, carbs: 3, pro: 6, fat: 9 });
    });

    it('applies the later of a deletion and an edit of the same routine', () => {
        const routine = (name: string) => ({ id: 'r1', name, exercises: [] });
        const base = save(new Map(), root({ routines: [routine('Prima')] }), 100);
        const online = save(base, root({ routines: [routine('Modificata')] }), 200);
        expect(merge(base, root({ routines: [] }), online, 300)['']).toMatchObject({ routines: [] });
        expect(merge(base, root({ routines: [] }), online, 150)['']).toMatchObject({ routines: [routine('Modificata')] });
        const deleted = save(base, root({ routines: [] }), 200);
        expect(merge(base, root({ routines: [routine('Rinominata')] }), deleted, 150)['']).toMatchObject({ routines: [] });
        expect(merge(base, root({ routines: [routine('Rinominata')] }), deleted, 300)['']).toMatchObject({ routines: [routine('Rinominata')] });
    });

    it('keeps an entry added elsewhere while applying the order chosen here', () => {
        const items = (...ids: string[]) => root({ routines: ids.map(id => ({ id, name: id, exercises: [] })) });
        const base = save(new Map(), items('a', 'b'), 100);
        const online = save(base, items('a', 'b', 'c'), 300);
        const { routines } = merge(base, items('b', 'a'), online, 200)[''] as { routines: { id: string }[] };
        expect(routines.map(item => item.id)).toEqual(['b', 'a', 'c']);
    });

    it('never reopens a workout closed elsewhere', () => {
        const active = (note: string) => root({ activeWorkout: { id: 'w1', note } });
        const base = save(new Map(), active('inizio'), 100);
        const online = save(base, { ...root({}), 'history_months/2026-12': { w1: { id: 'w1' } } }, 200);
        const merged = merge(base, active('dopo'), online, 300);
        expect(merged['']).toMatchObject({ activeWorkout: null });
        expect(merged['history_months/2026-12']).toEqual({ w1: { id: 'w1' } });
    });

    it('moves a stored workout to another month without leaving a copy', () => {
        const [november, december] = ['history_months/2026-11', 'history_months/2026-12'];
        const base = save(new Map(), { [november]: { w1: { id: 'w1' }, w2: { id: 'w2' } } }, 100);
        const online = save(base, { [november]: { w1: { id: 'w1' }, w2: { id: 'w2' }, w3: { id: 'w3' } } }, 200);
        expect(merge(base, { [november]: { w2: { id: 'w2' } }, [december]: { w1: { id: 'w1' } } }, online, 150)).toEqual({
            [november]: { w2: { id: 'w2' }, w3: { id: 'w3' } }, [december]: { w1: { id: 'w1' } } });
    });

    it('removes a day only when nothing written elsewhere remains in it', () => {
        const base = save(new Map(), day({ weight: 80 }), 100);
        expect(merge(base, { [NUTRITION]: {} }, base, 200)[NUTRITION]).toEqual({});
        const online = save(base, day({ weight: 80, steps: 500 }), 150);
        const kept = merge(base, { [NUTRITION]: {} }, online, 200)[NUTRITION][DAY] as object;
        expect(kept).toMatchObject({ steps: 500 });
        expect(kept).not.toHaveProperty('weight');
    });

    it('never merges the consent and saves the whole root into an empty account', () => {
        const base = save(new Map(), root({ legalConsent: { version: 1 } }), 100);
        const changed = merge(base, root({ legalConsent: { version: 2 }, profile: { height: '180' } }), base, 200);
        expect(changed['']).toMatchObject({ legalConsent: { version: 1 }, profile: { height: '180' } });
        const first = root({ legalConsent: { version: 1 }, profile: { height: '180' } });
        expect(merge(new Map(), first, new Map(), 200)).toEqual(first);
    });

    it('joins different profile fields, even when the online profile is still missing', () => {
        const base = save(new Map(), root({ profile: { height: '170', sex: 'M' } }), 100);
        const online = save(base, root({ profile: { height: '180', sex: 'M' } }), 300);
        expect(merge(base, root({ profile: { height: '170', sex: 'F' } }), online, 200)[''].profile).toEqual({ height: '180', sex: 'F' });
        const empty = save(new Map(), { '': { routines: [], activeWorkout: null } }, 100);
        expect(merge(empty, root({ profile: { height: '175' } }), empty, 200)[''].profile).toEqual({ height: '175' });
    });

    it('joins the catalog items hidden or changed on two devices', () => {
        const overrides = (hidden: string[], patches: Record<string, unknown>) =>
            root({ catalogOverrides: { hiddenExerciseIds: hidden, exercises: patches } });
        const base = save(new Map(), overrides(['a'], { squat: { notes: 'prima' } }), 100);
        const online = save(base, overrides(['a', 'b'], { squat: { notes: 'prima' }, bench: { notes: 'altrove' } }), 300);
        expect(merge(base, overrides(['c'], { squat: { notes: 'qui' } }), online, 200)[''].catalogOverrides).toEqual({
            hiddenExerciseIds: ['b', 'c'], exercises: { squat: { notes: 'qui' }, bench: { notes: 'altrove' } } });
        expect(merge(base, overrides(['a'], {}), online, 200)[''].catalogOverrides).toEqual({
            hiddenExerciseIds: ['a', 'b'], exercises: { bench: { notes: 'altrove' } } });
        const empty = save(new Map(), root({}), 100);
        expect(merge(empty, overrides(['a'], { squat: { notes: 'qui' } }), empty, 200)[''].catalogOverrides).toEqual({
            hiddenExerciseIds: ['a'], exercises: { squat: { notes: 'qui' } } });
    });

    it('replaces the nutrition plan together with its origin', () => {
        const plan = (kcal: number, origin: string) => root({ nutritionPlanning: { kcal }, nutritionPlanningOrigin: origin });
        const base = save(new Map(), plan(2000, 'manuale'), 100);
        const online = save(base, plan(2500, 'calcolata'), 300);
        expect(merge(base, plan(1800, 'manuale'), online, 200)['']).toMatchObject({ nutritionPlanning: { kcal: 2500 }, nutritionPlanningOrigin: 'calcolata' });
        expect(merge(base, plan(1800, 'manuale'), online, 400)['']).toMatchObject({ nutritionPlanning: { kcal: 1800 }, nutritionPlanningOrigin: 'manuale' });
        const removed = root({ nutritionPlanning: null, nutritionPlanningOrigin: null });
        expect(merge(base, removed, base, 200)['']).toMatchObject({ nutritionPlanning: null, nutritionPlanningOrigin: null });
    });

    it('keeps the later of two whole lists when an entry cannot be identified', () => {
        const list = (...names: string[]) => root({ routines: names.map(name => ({ name })) });
        const base = save(new Map(), list('a'), 100);
        const online = save(base, list('a', 'altrove'), 300);
        expect(merge(base, list('a', 'qui'), online, 200)[''].routines).toEqual([{ name: 'a' }, { name: 'altrove' }]);
        expect(merge(base, list('a', 'qui'), online, 400)[''].routines).toEqual([{ name: 'a' }, { name: 'qui' }]);
        const meals = (...names: string[]) => day({ meals: names.map(name => ({ name, kcal: 10, carbs: 0, pro: 0, fat: 0 })) });
        const dayBase = save(new Map(), meals('a'), 100);
        const dayOnline = save(dayBase, meals('a', 'altrove'), 300);
        const kept = merge(dayBase, meals('a', 'qui'), dayOnline, 200)[NUTRITION][DAY] as { meals: { name: string }[] };
        expect(kept.meals.map(item => item.name)).toEqual(['a', 'altrove']);
    });

    it('never mixes the phases of two different nights', () => {
        const base = save(new Map(), day({ sleepHours: 6, sleepDeep: 1, sleepRem: 1 }), 100);
        const online = save(base, day({ sleepHours: 8, sleepLight: 5 }), 300);
        const mine = day({ sleepHours: 7, sleepDeep: 2 });
        const later = merge(base, mine, online, 400)[NUTRITION][DAY];
        expect(later).toMatchObject({ sleepHours: 7, sleepDeep: 2 });
        expect(later).not.toHaveProperty('sleepLight');
        expect(later).not.toHaveProperty('sleepRem');
        expect(merge(base, mine, online, 200)[NUTRITION][DAY]).toEqual(online.get(NUTRITION)!.business[DAY]);
    });

    it('treats the totals typed by hand as one value and clears them together', () => {
        const typed = { kcal: 2000, carbs: 200, pro: 150, fat: 60 };
        const base = save(new Map(), day(typed), 100);
        const online = save(base, day({ ...typed, weight: 80 }), 300);
        const edited = { kcal: 1800, carbs: 180, pro: 140, fat: 50 };
        expect(merge(base, day(edited), online, 200)[NUTRITION][DAY]).toMatchObject({ ...edited, weight: 80 });
        expect(merge(base, day({ weight: 79 }), base, 200)[NUTRITION][DAY]).toMatchObject({ kcal: 0, carbs: 0, pro: 0, fat: 0, weight: 79 });
    });

    it('creates a complete day when the online month does not have it yet', () => {
        const base = save(new Map(), { [NUTRITION]: {} }, 100);
        expect(merge(base, day({ weight: 80 }), base, 200)).toEqual(day({ weight: 80 }));
        expect(merge(new Map(), day({ steps: 10 }), new Map(), 200)).toEqual(day({ steps: 10 }));
    });

    it('keeps an emptied day that was not removed', () => {
        const base = save(new Map(), day({ weight: 80 }), 100);
        expect(merge(base, day({}), base, 200)).toEqual(day({}));
    });

    it('edits an entry in place without duplicating it', () => {
        const items = (first: string) => root({ routines: [{ id: 'a', name: first }, { id: 'b', name: 'b' }] });
        const base = save(new Map(), items('prima'), 100);
        expect(merge(base, items('dopo'), base, 200)[''].routines).toEqual([{ id: 'a', name: 'dopo' }, { id: 'b', name: 'b' }]);
    });

    it('removes a workout from the history without touching the others', () => {
        const month = 'history_months/2026-12';
        const base = save(new Map(), { [month]: { w1: { id: 'w1' }, w2: { id: 'w2' } } }, 100);
        expect(merge(base, { [month]: { w2: { id: 'w2' } } }, base, 200)).toEqual({ [month]: { w2: { id: 'w2' } } });
    });

    it('saves the active workout while only other workouts are closed', () => {
        const active = (note: string) => root({ activeWorkout: { id: 'w2', note } });
        const base = save(new Map(), { ...active('inizio'), 'history_months/2026-12': { w1: { id: 'w1' } } }, 100);
        expect(merge(base, active('dopo'), base, 200)['']).toMatchObject({ activeWorkout: { id: 'w2', note: 'dopo' } });
    });

    it('records the time of touched data only and never moves it back', () => {
        const base = save(new Map(), day({ weight: 80, steps: 1 }), 500);
        const times = stampEditTimes(base, map(day({ weight: 81, steps: 1 })), 900).get(NUTRITION)!;
        expect(times[`day/${DAY}/weight`]).toBe(900);
        expect(times[`day/${DAY}/steps`]).toBe(500);
        expect(stampEditTimes(base, map(day({ weight: 82, steps: 1 })), 400).get(NUTRITION)![`day/${DAY}/weight`]).toBe(500);
    });
});
