import { describe, expect, it } from 'vitest';
import { UserDataSchema } from '../../../src/lib/schema';
import { applyDomainOperations, type DomainOperation } from '../../../src/lib/sync/domainOperations';
import {
    classifyOnlineDraftAttempt, newOnlineDraftLedger, onlineDraftTarget, prepareOnlineDraftAttempt, readOnlineDraftTarget,
    settleOnlineDraftAttempt, type OnlineDraftAttempt, type OnlineDraftLedger,
} from '../../../src/lib/sync/onlineDraftAttempt';
import type { UserData } from '../../../src/types';

const DATE = '2026-12-10';
const food = (id: string, name: string) => ({ id, name, kcal: 100, carbs: 10, pro: 5, fat: 2, isCustom: true });
const exercise = (id: string, name: string) => ({ id, name, setsCount: 3, sets: [], muscles: [], secondaryMuscles: [] });
const routine = (id: string, name: string) => ({ id, name, exercises: [] });
const cycle = (id: string, name: string) => ({ id, name, durationWeeks: 4, sessionsPerWeek: 3, routines: [] });
const session = (id: string, notes: string) => ({ id, date: DATE, routineName: notes, exercises: [], pains: [] });
const meal = (id: string, quantity: number) => ({ id, name: 'Riso', meal: 'Pranzo', quantity, kcal: 350, carbs: 78, pro: 7, fat: 1 });
const cardio = (id: string, minutes: number) => ({ id, modality: 'run', durationMinutes: minutes });
const supplement = (id: string, name: string) => ({ id, name, unit: 'g' });
const intake = (id: string, amount: number) => ({ id, supplementId: 's1', amount, unit: 'g', name: 'Creatina' });

const data = UserDataSchema.parse({
    profile: { height: '180', gender: 'm' },
    routines: [routine('r1', 'Uno'), routine('r2', 'Due')],
    library: [exercise('e1', 'Panca'), exercise('e2', 'Squat')],
    trainingCycles: [cycle('c1', 'Forza'), cycle('c2', 'Massa')],
    history: [session('w1', 'Spinta'), session('w2', 'Tirata')],
    customFoods: [food('f1', 'Pane'), food('f2', 'Riso')],
    supplements: [supplement('s1', 'Creatina'), supplement('s2', 'Magnesio')],
    nutrition: { [DATE]: { date: DATE, weight: 80, steps: 100, meals: [meal('m1', 100), meal('m2', 50)],
        cardioSessions: [cardio('k1', 30), cardio('k2', 20)], supplementsIntake: [intake('i1', 5), intake('i2', 3)] } },
    activeWorkout: session('live', 'In corso'),
}) as unknown as UserData;
const op = (value: unknown) => value as DomainOperation;

describe('what each editor watches in the account archive', () => {
    it.each<[string, unknown, unknown, unknown]>([
        ['a routine', { type: 'routine.upsert', routine: routine('r1', 'Uno') },
            { type: 'routine.upsert', routine: routine('r1', 'Nuovo') }, { type: 'routine.upsert', routine: routine('r2', 'Altro') }],
        ['an exercise', { type: 'exercise.upsert', exercise: exercise('e1', 'Panca') },
            { type: 'exercise.upsert', exercise: exercise('e1', 'Panca inclinata') }, { type: 'exercise.upsert', exercise: exercise('e2', 'Altro') }],
        ['a cycle', { type: 'training-cycle.upsert', cycle: cycle('c1', 'Forza') },
            { type: 'training-cycle.upsert', cycle: cycle('c1', 'Picco') }, { type: 'training-cycle.upsert', cycle: cycle('c2', 'Altro') }],
        ['a past workout', { type: 'history.upsert', workout: session('w1', 'Spinta') },
            { type: 'history.upsert', workout: session('w1', 'Gambe') }, { type: 'history.upsert', workout: session('w2', 'Altro') }],
        ['a food', { type: 'food.upsert', food: food('f1', 'Pane') },
            { type: 'food.upsert', food: food('f1', 'Pane integrale') }, { type: 'food.upsert', food: food('f2', 'Altro') }],
        ['a supplement', { type: 'supplement.upsert', supplement: supplement('s1', 'Creatina') },
            { type: 'supplement.upsert', supplement: supplement('s1', 'Creatina pura') }, { type: 'supplement.upsert', supplement: supplement('s2', 'Altro') }],
        ['a cardio session', { type: 'cardio-session.upsert', date: DATE, session: cardio('k1', 30) },
            { type: 'cardio-session.upsert', date: DATE, session: cardio('k1', 45) }, { type: 'cardio-session.upsert', date: DATE, session: cardio('k2', 45) }],
        ['the steps', { type: 'activity-steps.set', date: DATE, steps: 100 },
            { type: 'activity-steps.set', date: DATE, steps: 101 }, { type: 'nutrition-day.patch', date: DATE, patch: { weight: 79 } }],
        ['a measurement', { type: 'nutrition-day.patch', date: DATE, patch: { weight: 80 } },
            { type: 'nutrition-day.patch', date: DATE, patch: { weight: 79 } }, { type: 'activity-steps.set', date: DATE, steps: 101 }],
        ['the profile', { type: 'profile.patch', patch: { height: '180' } },
            { type: 'profile.patch', patch: { height: '181' } }, { type: 'profile.patch', patch: { gender: 'f' } }],
        ['the live workout', { type: 'active-workout.set', workout: session('live', 'In corso') },
            { type: 'active-workout.set', workout: session('live', 'Cambiato') }, { type: 'profile.patch', patch: { height: '181' } }],
    ])('%s: notices its own change and ignores the others', (_name, edited, own, unrelated) => {
        const target = onlineDraftTarget([op(edited)])!;
        const before = readOnlineDraftTarget(data, target);
        expect(before).not.toBeNull();
        expect(readOnlineDraftTarget(applyDomainOperations(data, op(own)), target)).not.toEqual(before);
        expect(readOnlineDraftTarget(applyDomainOperations(data, op(unrelated)), target)).toEqual(before);
    });

    it('a meal, an intake and a planning are watched on their own', () => {
        const day = data.nutrition![DATE]!;
        const change = (fields: object): UserData => ({ ...data, nutrition: { [DATE]: { ...day, ...fields } } });
        const mealTarget = onlineDraftTarget([op({ type: 'nutrition-meal.edit', date: DATE, mealId: 'm1', changes: {} })])!;
        expect(readOnlineDraftTarget(data, mealTarget)).toEqual({ meal: expect.objectContaining({ id: 'm1', quantity: 100 }) });
        expect(readOnlineDraftTarget(change({ meals: [meal('m2', 50)] }), mealTarget)).toEqual({ meal: null });
        const intakeTarget = onlineDraftTarget([op({ type: 'supplement-intake.add', date: DATE, intake: intake('i1', 5) })])!;
        expect(readOnlineDraftTarget(data, intakeTarget)).toMatchObject({ id: 'i1', amount: 5 });
        expect(readOnlineDraftTarget(change({ supplementsIntake: [intake('i2', 3)] }), intakeTarget)).toBeNull();
        const planning = onlineDraftTarget([op({ type: 'nutrition-planning.replace' })])!;
        const plan = { onDaysCount: 3 } as unknown as UserData['nutritionPlanning'];
        expect(readOnlineDraftTarget({ ...data, nutritionPlanning: plan }, planning)).toEqual({ plan, origin: null });
        expect(readOnlineDraftTarget({} as UserData, planning)).toEqual({ plan: null, origin: null });
    });

    it('a finished workout is both no longer live and present in the history', () => {
        const target = onlineDraftTarget([op({ type: 'workout.complete', workout: session('live', 'In corso'), expectedActiveWorkoutId: 'live', activePains: [] })])!;
        expect(target).toEqual({ kind: 'workout-closure', id: 'live' });
        expect(onlineDraftTarget([op({ type: 'active-workout.set', workout: null, deletedWorkoutId: 'live' })])).toEqual(target);
        expect(readOnlineDraftTarget(data, target)).toEqual({ active: true, history: null });
        const finished = { ...data, activeWorkout: null, history: [...data.history!, session('live', 'Finito')] } as UserData;
        expect(readOnlineDraftTarget(finished, target)).toEqual({ active: false, history: expect.objectContaining({ id: 'live' }) });
        expect(readOnlineDraftTarget({} as UserData, target)).toEqual({ active: false, history: null });
    });

    it('a missing measurement is not a recorded zero', () => {
        const target = onlineDraftTarget([op({ type: 'activity-steps.set', date: DATE, steps: 0 })])!;
        const steps = (day: object) => (readOnlineDraftTarget({ nutrition: { [DATE]: day } } as unknown as UserData, target) as unknown[])[0];
        expect(steps({ steps: 0 })).toEqual({ value: 0 });
        expect(steps({})).toBeNull();
        expect(steps({ steps: undefined })).toBeNull();
        expect((readOnlineDraftTarget({} as UserData, target) as unknown[])[0]).toBeNull();
    });

    it('gives no evidence for several changes at once or for other operations', () => {
        const steps = op({ type: 'activity-steps.set', date: DATE, steps: 1 });
        for (const operations of [[], [steps, steps], [op({ type: 'routine.delete', id: 'r1' })],
            [op({ type: 'active-workout.set', workout: null })], [op({ type: 'profile.patch', patch: { unknown: 1 } })]]) {
            expect(onlineDraftTarget(operations)).toBeUndefined();
        }
    });
});

describe('what happened to a draft that was being saved', () => {
    const SLOT = `draft:activity-steps:${DATE}`;
    const id = (value: string) => value.repeat(32);
    const hash = (value: string) => value.repeat(64);
    function attempt(ledger: OnlineDraftLedger, attemptId: string, requestHash: string | null = hash('a'), name = SLOT) {
        let marker!: OnlineDraftAttempt;
        const prepared = prepareOnlineDraftAttempt(ledger, attemptId, requestHash);
        prepared.register(name, value => { marker = value; });
        return { marker, ledger: prepared.result()!, prepared };
    }
    const receipt = (batchId: string, requestHash = hash('a')) => ({ batch: { batchId }, requestHash });

    it('follows it from staged to confirmed or to recovery', () => {
        const { marker, ledger } = attempt(newOnlineDraftLedger(), id('1'));
        expect(classifyOnlineDraftAttempt(ledger, SLOT, marker)).toBe('staged');
        for (const state of ['confirmed', 'recovery'] as const) {
            expect(classifyOnlineDraftAttempt(settleOnlineDraftAttempt(ledger, receipt(id('1')), state), SLOT, marker)).toBe(state);
        }
        expect(settleOnlineDraftAttempt(ledger, receipt(id('9')), 'confirmed')).toBe(ledger);
        expect(settleOnlineDraftAttempt(undefined, receipt(id('1')), 'confirmed')).toBeUndefined();
        const same = attempt(newOnlineDraftLedger(), id('2'), null);
        expect(classifyOnlineDraftAttempt(same.ledger, SLOT, same.marker)).toBe('unchanged');
    });

    it('refuses a receipt for other bytes or for a draft already settled', () => {
        const { ledger } = attempt(newOnlineDraftLedger(), id('1'));
        expect(() => settleOnlineDraftAttempt(ledger, receipt(id('1'), hash('b')), 'confirmed')).toThrow('non verificabile');
        const settled = settleOnlineDraftAttempt(ledger, receipt(id('1')), 'recovery');
        expect(() => settleOnlineDraftAttempt(settled, receipt(id('1')), 'confirmed')).toThrow('non verificabile');
    });

    it('calls it aborted only when the archive still shows exactly the previous attempt', () => {
        const first = attempt(newOnlineDraftLedger(), id('1'));
        const second = attempt(first.ledger, id('2'));
        expect(classifyOnlineDraftAttempt(first.ledger, SLOT, second.marker)).toBe('aborted');
        expect(classifyOnlineDraftAttempt(second.ledger, SLOT, first.marker)).toBe('unknown');
        expect(classifyOnlineDraftAttempt(second.ledger, SLOT, { ...second.marker, requestHash: hash('b') })).toBe('unknown');
        expect(classifyOnlineDraftAttempt({ ...first.ledger, archiveId: id('e') }, SLOT, second.marker)).toBe('unknown');
        expect(classifyOnlineDraftAttempt(undefined, SLOT, second.marker)).toBe('unknown');
    });

    it('registers one known draft per save, and never without an archive', () => {
        const { prepared } = attempt(newOnlineDraftLedger(), id('1'));
        const persist = () => { throw new Error('must not be written'); };
        expect(() => prepared.register(SLOT, persist)).toThrow('Provenienza');
        expect(() => prepareOnlineDraftAttempt(undefined, id('1'), hash('a')).register(SLOT, persist)).toThrow('Provenienza');
        for (const name of ['draft:unknown', `x${SLOT}`, `${SLOT}x`]) {
            expect(() => prepareOnlineDraftAttempt(newOnlineDraftLedger(), id('1'), hash('a')).register(name, persist)).toThrow();
        }
        const used = attempt(newOnlineDraftLedger(), id('1')).ledger;
        expect(() => attempt(used, id('1'), hash('a'), `draft:activity-cardio:${DATE}`)).toThrow();
    });
});
