import { describe, expect, it } from 'vitest';

import type { CachedGlobalCatalog, UserData } from '../../src/types';
import {
    DomainParsers,
    CardioSessionSchema,
    LoggedMealItemSchema,
    NutritionDaySchema,
    SupplementIntakeSchema,
    UserDataSchema,
} from '../../src/lib/schema';
import { createBackup, verifyBackupBusiness } from '../../src/lib/backup';
import { applyDomainOperations } from '../../src/lib/sync/domainOperations';
import { applyRemoteDocuments, projectDocuments } from '../../src/lib/sync/documentProjection';
import { requireCompleteNutritionMonthDocument, IncompleteCloudMonthError } from '../../src/lib/sync/monthlyIntegrity';

const catalog: CachedGlobalCatalog = {
    manifest: {
        version: 'f003-test',
        updatedAt: '2026-09-29T00:00:00.000Z',
        schemaVersion: 1,
        docRefs: { exercises: 'catalog/exercises', foods: 'catalog/foods' },
        itemCounts: { exercises: 0, foods: 0 },
    },
    exercises: [],
    foods: [],
    cachedAt: 0,
};

const validMeal = {
    id: 'meal-ok',
    name: 'Riso',
    meal: 'pranzo',
    quantity: 100,
    kcal: 350,
    carbs: 75,
    pro: 7,
    fat: 1,
};

const validIntake = {
    id: 'intake-ok',
    supplementId: 'supp-ok',
    amount: 1,
    time: 123,
};

const malformedDay = {
    date: '2026-09-29',
    meals: [
        validMeal,
        { ...validMeal, id: '' },
        { ...validMeal, id: '   ' },
        { ...validMeal, id: 'bad/id' },
        { ...validMeal, id: '$order' },
        { name: 'ghost', meal: 'cena', quantity: 1, kcal: 1, carbs: 0, pro: 0, fat: 0 },
    ],
    supplementsIntake: [
        validIntake,
        { ...validIntake, id: '' },
        { ...validIntake, id: 'bad/id' },
        { ...validIntake, id: '$order' },
        { ...validIntake, id: 'intake-without-supplement', supplementId: '' },
    ],
};

describe('F-003 nutrition identity integrity', () => {
    it('rejects invalid business identities at the nested entity schema boundary', () => {
        expect(() => LoggedMealItemSchema.parse({ ...validMeal, id: '' })).toThrow();
        expect(() => LoggedMealItemSchema.parse({ ...validMeal, id: 'bad/id' })).toThrow();
        expect(() => LoggedMealItemSchema.parse({ ...validMeal, id: '$order' })).toThrow();
        expect(() => SupplementIntakeSchema.parse({ ...validIntake, supplementId: '$order' })).toThrow();
        expect(() => CardioSessionSchema.parse({
            id: '$order', modality: 'run', durationMinutes: 30,
        })).toThrow();
        expect(() => SupplementIntakeSchema.parse({ ...validIntake, id: '' })).toThrow();
        expect(() => SupplementIntakeSchema.parse({ ...validIntake, supplementId: '' })).toThrow();
        expect(() => LoggedMealItemSchema.parse({ ...validMeal, id: 42 })).toThrow();
        expect(() => SupplementIntakeSchema.parse({ ...validIntake, id: 7 })).toThrow();
        expect(() => SupplementIntakeSchema.parse({ ...validIntake, supplementId: 9 })).toThrow();
        // Public catalog foods may still have numeric IDs; this is not a meal identity.
        expect(LoggedMealItemSchema.parse({ ...validMeal, foodId: 42 }).foodId).toBe(42);
    });

    it('quarantines numeric meal and intake identities without modifying the source', () => {
        const raw = {
            date: '2026-09-29', kcal: 350, carbs: 75, pro: 7, fat: 1,
            meals: [{ ...validMeal, id: 42 }, validMeal],
            supplementsIntake: [{ ...validIntake, id: 7 }, { ...validIntake, supplementId: 9 }, validIntake],
        };
        const original = structuredClone(raw);
        const parsed = NutritionDaySchema.parse(raw);
        expect(parsed.meals?.map(meal => meal.id)).toEqual(['meal-ok']);
        expect(parsed.supplementsIntake?.map(intake => intake.id)).toEqual(['intake-ok']);
        expect(raw).toEqual(original);
        expect(() => requireCompleteNutritionMonthDocument('2026-09', { '2026-09-29': raw }))
            .toThrow(IncompleteCloudMonthError);
    });

    it('rejects invalid calendar keys and mismatched day identity at the authoritative parser', () => {
        const specialKey = JSON.parse('{"__proto__":{"date":"__proto__","kcal":2400}}') as Record<string, unknown>;
        const before = structuredClone(specialKey);
        expect(() => DomainParsers.parseNutrition(specialKey)).toThrow(/Giornata nutrizione non valida/);
        expect(specialKey).toEqual(before);
        expect(Object.hasOwn(specialKey, '__proto__')).toBe(true);

        const invalidDate = { '2026-9-29': { date: '2026-9-29', kcal: 2400 } };
        expect(() => DomainParsers.parseNutrition(invalidDate)).toThrow(/Giornata nutrizione non valida/);

        // The supported daily-data parser, not a retired measurement form,
        // owns canonical local-calendar validation including leap years.
        expect(() => DomainParsers.parseNutrition({
            '2025-02-29': { date: '2025-02-29', kcal: 2400 },
        })).toThrow(/Giornata nutrizione non valida/);
        const leapDay = DomainParsers.parseNutrition({
            '2024-02-29': { date: '2024-02-29', kcal: 2400 },
        });
        expect(Object.keys(leapDay)).toEqual(['2024-02-29']);

        const mismatchedDay = { '2026-09-29': { date: '2026-09-30', kcal: 2400 } };
        expect(() => DomainParsers.parseNutrition(mismatchedDay)).toThrow(/Giornata nutrizione incoerente/);
        expect(mismatchedDay['2026-09-29'].date).toBe('2026-09-30');

        const valid = DomainParsers.parseNutrition({ '2026-09-29': { date: '2026-09-29', kcal: 2400 } });
        expect(Object.keys(valid)).toEqual(['2026-09-29']);
        expect(valid['2026-09-29'].kcal).toBe(2400);
    });

    it('quarantines malformed nested records while preserving valid siblings during hydration parsing', () => {
        const nutrition = DomainParsers.parseNutrition({ '2026-09-29': malformedDay });

        expect(nutrition['2026-09-29'].meals?.map(item => item.id)).toEqual(['meal-ok']);
        expect(nutrition['2026-09-29'].supplementsIntake?.map(item => item.id)).toEqual(['intake-ok']);

        const parsed = UserDataSchema.parse({ nutrition: { '2026-09-29': malformedDay } }) as unknown as UserData;
        expect(parsed.nutrition?.['2026-09-29'].meals?.map(item => item.id)).toEqual(['meal-ok']);
        expect(parsed.nutrition?.['2026-09-29'].supplementsIntake?.map(item => item.id)).toEqual(['intake-ok']);
    });

    it('does not re-project or re-sync quarantined ghost records', () => {
        const base = UserDataSchema.parse({}) as unknown as UserData;
        const remoteDocuments = new Map<string, Record<string, unknown>>([
            ['nutrition_months/2026-09', { '2026-09-29': malformedDay }],
        ]);

        const hydrated = applyRemoteDocuments(base, remoteDocuments, catalog);
        const day = hydrated.nutrition?.['2026-09-29'];
        expect(day?.meals?.map(item => item.id)).toEqual(['meal-ok']);
        expect(day?.supplementsIntake?.map(item => item.id)).toEqual(['intake-ok']);

        const projected = projectDocuments(hydrated, catalog);
        const projectedDay = projected.get('nutrition_months/2026-09')?.['2026-09-29'] as {
            meals?: Array<{ id: string }>;
            supplementsIntake?: Array<{ id: string }>;
        } | undefined;
        expect(projectedDay?.meals?.map(item => item.id)).toEqual(['meal-ok']);
        expect(projectedDay?.supplementsIntake?.map(item => item.id)).toEqual(['intake-ok']);
    });


    it('keeps normal ID-based delete and upsert usable after malformed hydration', () => {
        const hydrated = UserDataSchema.parse({
            nutrition: { '2026-09-29': malformedDay },
        }) as unknown as UserData;

        const withoutMeal = applyDomainOperations(hydrated, {
            type: 'nutrition-meal.delete',
            date: '2026-09-29',
            mealId: 'meal-ok',
        });
        expect(withoutMeal.nutrition?.['2026-09-29'].meals).toEqual([]);

        const withNewMeal = applyDomainOperations(withoutMeal, {
            type: 'nutrition-meal.upsert',
            date: '2026-09-29',
            meal: { ...validMeal, id: 'meal-new' },
        });
        expect(withNewMeal.nutrition?.['2026-09-29'].meals?.map(item => item.id)).toEqual(['meal-new']);

        const withoutIntake = applyDomainOperations(withNewMeal, {
            type: 'supplement-intake.delete',
            date: '2026-09-29',
            intakeId: 'intake-ok',
        });
        expect(withoutIntake.nutrition?.['2026-09-29'].supplementsIntake).toEqual([]);

        const withNewIntake = applyDomainOperations(withoutIntake, {
            type: 'supplement-intake.upsert',
            date: '2026-09-29',
            intake: { ...validIntake, id: 'intake-new' },
        });
        expect(withNewIntake.nutrition?.['2026-09-29'].supplementsIntake?.map(item => item.id)).toEqual(['intake-new']);
    });

    it('continues to reject malformed nested identities at the backup/import boundary', () => {
        const backup = createBackup(UserDataSchema.parse({}) as unknown as UserData, 'guest') as any;
        backup.userData = {
            nutrition: {
                '2026-09-29': {
                    date: '2026-09-29',
                    meals: [{ ...validMeal, id: '' }],
                },
            },
        };

        expect(() => verifyBackupBusiness(backup)).toThrow(/identificativo .*valido/i);

        backup.userData.nutrition['2026-09-29'].meals = [{ ...validMeal, id: 'bad/id' }];
        expect(() => verifyBackupBusiness(backup)).toThrow(/identificativo non valido/i);

        backup.userData.nutrition['2026-09-29'].meals = [validMeal];
        backup.userData.nutrition['2026-09-29'].supplementsIntake = [{ ...validIntake, supplementId: '' }];
        expect(() => verifyBackupBusiness(backup)).toThrow(/integratore senza identificativo valido/i);
    });
});
