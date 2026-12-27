import { describe, expect, it, vi } from 'vitest';
import { NutritionDaySchema, UserDataSchema, WorkoutSessionSchema } from '../../src/lib/schema';
import type { UserData, WorkoutSession } from '../../src/types';
import { applyDomainOperations, type DomainOperation } from '../../src/lib/sync/domainOperations';
import { projectDocuments } from '../../src/lib/sync/documentProjection';
import {
    CURRENT_BACKUP_SCHEMA,
    CURRENT_DATA_SCHEMA,
    CURRENT_LOCAL_ENVELOPE,
    CURRENT_SYNC_PROTOCOL,
} from '../../src/lib/schemaEvolution';
import { base, catalog, compile } from './domainFixture';

function deepFreeze<T>(value: T): T {
    if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
        for (const child of Object.values(value)) deepFreeze(child);
        Object.freeze(value);
    }
    return value;
}

describe('Domain reducer input isolation across operations', () => {
    it('does not mutate frozen nested source data for unrelated or compound writes', () => {
        const session: WorkoutSession = {
            id: 'w-1', date: '2026-09-15', exercises: [{
                id: 'session-ex-1', exId: 'e-1', sessionNote: '', sets: [],
            }],
        };
        const before = deepFreeze(base({
            profile: { height: '170' },
            nutrition: {
                '2026-09-15': {
                    date: '2026-09-15', kcal: 0, carbs: 0, pro: 0, fat: 0,
                    meals: [{ id: 'meal-0', name: 'Riso', meal: 'Cena', baseQty: 100, quantity: 100, kcal: 0, carbs: 0, pro: 0, fat: 0 }],
                    supplementsIntake: [{ id: 'i-1', supplementId: 's-1', amount: 1, time: 1 }],
                    cardioSessions: [{ id: 'c-1', modality: 'walk', durationMinutes: 30 }],
                    steps: 100,
                },
            },
            history: [session],
            library: [{ id: 'e-1', name: 'Esercizio', setsCount: 3, sets: [] }],
            routines: [{ id: 'r-1', name: 'Routine', exercises: [{ exId: 'e-1', setsCount: 3 }] }],
            supplements: [{ id: 's-1', name: 'Creatina', unit: 'g' }],
            catalogOverrides: { exercises: {}, foods: {} },
        }));
        const snapshot = structuredClone(before);
        const cases: DomainOperation[] = [
            { type: 'profile.patch', patch: { height: '171' } },
            { type: 'nutrition-day.patch', date: '2026-09-15', patch: { weight: '80' } },
            { type: 'activity-steps.set', date: '2026-09-15', steps: 4567 },
            { type: 'activity-steps.clear', date: '2026-09-15' },
            { type: 'nutrition-meal.upsert', date: '2026-09-15', meal: {
                id: 'meal-1', name: 'Pasto', meal: 'Pranzo', baseQty: 100, quantity: 100,
                kcal: 120, carbs: 12, pro: 8, fat: 4,
            } },
            { type: 'nutrition-meal.edit', date: '2026-09-15', mealId: 'meal-0', quantity: 200 },
            { type: 'nutrition-meal.delete', date: '2026-09-15', mealId: 'meal-0' },
            { type: 'cardio-session.upsert', date: '2026-09-15', session: { id: 'c-1', modality: 'walk', durationMinutes: 40 } },
            { type: 'cardio-session.delete', date: '2026-09-15', sessionId: 'c-1' },
            { type: 'supplement-intake.add', date: '2026-09-15', intake: { id: 'i-2', supplementId: 's-1', amount: 1, time: 1 } },
            { type: 'supplement-intake.delete', date: '2026-09-15', intakeId: 'i-1' },
            { type: 'routine.create', routine: { id: 'r-2', name: 'Alfa', exercises: [] } },
            { type: 'routine.edit', id: 'r-1', name: 'Routine', exercises: [{ exId: 'e-1', setsCount: 4 }] },
            { type: 'exercise.delete', id: 'e-1' },
            { type: 'history.upsert', workout: { ...session, date: '2026-10-15' } },
            { type: 'history.delete', id: 'w-1' },
            { type: 'catalog.exercise.patch', id: 'e-1', patch: { name: 'Mio nome' } },
            { type: 'catalog.exercise.visibility', id: 'e-1', hidden: true },
            { type: 'active-workout.set', workout: session },
            { type: 'workout.complete', workout: session, expectedActiveWorkoutId: 'w-1', activePains: [] },
        ];
        for (const operation of cases) {
            const result = applyDomainOperations(before, operation);
            expect(result).not.toBe(before);
            expect(result).toEqual(UserDataSchema.parse(result));
            expect(result.history).not.toBe(before.history);
            expect(result.nutrition).not.toBe(before.nutrition);
            expect(before).toEqual(snapshot);
        }
    });

    it('validates only the sessions and days an operation replaced, with the result of a full validation', () => {
        const session = (id: string): WorkoutSession => ({ id, date: '2026-09-15', exercises: [] });
        const day = (date: string) => ({ date, kcal: 0, carbs: 0, pro: 0, fat: 0, meals: [], supplementsIntake: [], cardioSessions: [] });
        const before = deepFreeze(UserDataSchema.parse({
            history: [session('w-1'), session('w-2'), session('w-3')],
            nutrition: { '2026-09-14': day('2026-09-14'), '2026-09-15': day('2026-09-15') },
        }) as unknown as UserData);
        const sessions = vi.spyOn(WorkoutSessionSchema, 'parse');
        const days = vi.spyOn(NutritionDaySchema, 'parse');
        const run = (operation: DomainOperation | DomainOperation[]) => {
            sessions.mockClear();
            days.mockClear();
            const result = applyDomainOperations(before, operation);
            const validated = [sessions.mock.calls.length, days.mock.calls.length];
            expect(result).toEqual(UserDataSchema.parse(structuredClone(result)));
            return { result, validated };
        };
        try {
            const profile = run({ type: 'profile.patch', patch: { height: '171' } });
            expect(profile.validated).toEqual([0, 0]);

            const weight = run({ type: 'nutrition-day.patch', date: '2026-09-15', patch: { weight: '80' } as never });
            expect(weight.validated).toEqual([0, 1]);
            expect(weight.result.nutrition?.['2026-09-15']?.weight).toBe(80);
            expect(weight.result.nutrition?.['2026-09-14']).toBe(before.nutrition?.['2026-09-14']);

            const edited = { ...session('w-2'), routineName: 42, exercises: [{
                id: 'x-1', exId: 'e-1', sets: [{ id: 's-1', kg: 80, reps: 8 }],
            }] } as unknown as WorkoutSession;
            const history = run({ type: 'history.upsert', workout: edited });
            expect(history.validated).toEqual([1, 0]);
            expect(history.result.history?.map(item => item.id)).toEqual(['w-1', 'w-2', 'w-3']);
            expect(history.result.history?.[1]).toMatchObject({ routineName: '42', exercises: [{ sets: [{ kg: '80', reps: '8' }] }] });
            expect(history.result.history?.[0]).toBe(before.history?.[0]);

            // Every step of a batch validates what that step replaced.
            const batch = run([
                { type: 'activity-steps.set', date: '2026-09-15', steps: 10 },
                { type: 'workout.complete', workout: session('w-4'), expectedActiveWorkoutId: 'w-4', activePains: [] },
                { type: 'activity-steps.set', date: '2026-09-16', steps: 20 },
            ]);
            expect(batch.validated).toEqual([1, 2]);
            expect(batch.result.history?.map(item => item.id)).toEqual(['w-4', 'w-1', 'w-2', 'w-3']);
        } finally {
            sessions.mockRestore();
            days.mockRestore();
        }
    });

    it('does not leak partial edits from a failed frozen multi-operation batch', () => {
        const before = deepFreeze(base({
            nutrition: { '2026-09-15': {
                date: '2026-09-15', kcal: 0, carbs: 0, pro: 0, fat: 0, meals: [], supplementsIntake: [],
            } },
            history: [{ id: 'w-original', date: '2026-09-15', exercises: [] }],
        }));
        const snapshot = structuredClone(before);
        expect(() => applyDomainOperations(before, [
            { type: 'activity-steps.set', date: '2026-09-15', steps: 3000 },
            { type: 'history.upsert', workout: { id: 'w-new', date: '2026-10-15', exercises: [] } },
            { type: 'activity-steps.set', date: '2026-09-15', steps: -1 },
        ])).toThrow('Passi: valore non valido');
        expect(before).toEqual(snapshot);
    });
});

describe('M8 Domain Operations V4', () => {
    it('rejects prototype-sensitive patch keys instead of changing object inheritance', () => {
        const before = base({ profile: { height: '170' } });
        for (const key of ['__proto__', 'constructor', 'prototype']) {
            const patch = JSON.parse(JSON.stringify({ [key]: { forged: true } }));
            expect(() => applyDomainOperations(before, { type: 'profile.patch', patch }))
                .toThrow('Chiave patch non valida');
        }
        expect(before.profile?.height).toBe('170');
        expect(Object.getPrototypeOf(before.profile)).toBe(Object.prototype);
    });

    it('preserves source data and batch isolation when a later operation fails', () => {
        const before = base({ nutrition: {} });
        const original = structuredClone(before);
        const after = applyDomainOperations(before, [
            { type: 'activity-steps.set', date: '2026-09-15', steps: 4500 },
            { type: 'activity-steps.set', date: '2026-09-16', steps: 6200 },
        ]);

        expect(after).not.toBe(before);
        expect(before).toEqual(original);
        expect(after.nutrition?.['2026-09-15']?.steps).toBe(4500);
        expect(after.nutrition?.['2026-09-16']?.steps).toBe(6200);

        expect(() => applyDomainOperations(before, [
            { type: 'activity-steps.set', date: '2026-09-15', steps: 9999 },
            { type: 'activity-steps.set', date: '2026-09-16', steps: -1 },
        ])).toThrow('Passi: valore non valido');
        expect(before).toEqual(original);
    });

    it('rejects non-representable meal totals without publishing a partially applied domain batch', () => {
        const before = base({ profile: { height: '170' } });
        const original = structuredClone(before);
        expect(() => applyDomainOperations(before, [
            { type: 'profile.patch', patch: { height: '180' } },
            { type: 'nutrition-meal.upsert', date: '2026-09-15', meal: {
                id: 'overflow', name: 'Overflow', meal: 'Pranzo', baseQty: 1, quantity: 2,
                kcal: Number.MAX_VALUE, carbs: 0, pro: 0, fat: 0,
            } },
        ])).toThrow('Totali nutrizionali non rappresentabili');
        expect(before).toEqual(original);
    });

    it('keeps all persisted version dimensions unchanged', () => {
        expect(CURRENT_DATA_SCHEMA).toBe(1);
        expect(CURRENT_SYNC_PROTOCOL).toBe(3);
        expect(CURRENT_LOCAL_ENVELOPE).toBe(5);
        expect(CURRENT_BACKUP_SCHEMA).toBe(3);
    });

    it('compiles and replays a prototype-named workout identity without dropping its monthly shard entry', () => {
        const before = base({ history: [] });
        const workout: WorkoutSession = {
            id: '__proto__', date: '2026-09-15', exercises: [], routineName: 'Sicuro',
        };
        const { after, operations, replay } = compile(before, { type: 'history.upsert', workout });
        expect(after.history?.find(item => item.id === '__proto__')).toBeDefined();
        expect(operations.length).toBeGreaterThan(0);
        expect(operations.every(op => op.docPath === 'history_months/2026-09' && op.path[0] === '__proto__')).toBe(true);
        const month = replay.get('history_months/2026-09')!;
        expect(Object.hasOwn(month, '__proto__')).toBe(true);
        expect(Object.getPrototypeOf(month)).toBe(Object.prototype);
        expect(month['__proto__']).toMatchObject({ id: '__proto__', date: '2026-09-15' });
    });

    it('fails closed for catalog keys that Zod record maps cannot persist, without dropping other reserved-name overrides', () => {
        const before = base({ catalogOverrides: { exercises: {}, foods: {} } });
        expect(() => applyDomainOperations(before, {
            type: 'catalog.exercise.patch', id: '__proto__', patch: { name: 'Non conservabile' },
        })).toThrow('identificativo non rappresentabile');
        expect(() => applyDomainOperations(before, {
            type: 'catalog.food.patch', id: '__proto__', patch: { name: 'Non conservabile' },
        })).toThrow('identificativo non rappresentabile');

        const after = applyDomainOperations(before, [
            { type: 'catalog.exercise.patch', id: 'constructor', patch: { name: 'Esercizio personale' } },
            { type: 'catalog.food.patch', id: 'toString', patch: { name: 'Alimento personale' } },
        ]);
        const exercises = after.catalogOverrides?.exercises ?? {};
        const foods = after.catalogOverrides?.foods ?? {};
        expect(Object.hasOwn(exercises, 'constructor')).toBe(true);
        expect(exercises['constructor']).toEqual({ name: 'Esercizio personale' });
        expect(Object.getPrototypeOf(exercises)).toBe(Object.prototype);
        expect(Object.hasOwn(foods, 'toString')).toBe(true);
        expect(foods['toString']).toEqual({ name: 'Alimento personale' });
        expect(Object.getPrototypeOf(foods)).toBe(Object.prototype);
        const persisted = projectDocuments(after, catalog).get('')!;
        expect(Object.hasOwn((persisted.catalogOverrides as Record<string, Record<string, unknown>>).exercises, 'constructor')).toBe(true);
        expect(({} as Record<string, unknown>).name).toBeUndefined();
        expect(before.catalogOverrides?.exercises).toEqual({});
    });
});
