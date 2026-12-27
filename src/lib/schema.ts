import { z } from './zod';
import type { UserData } from '../types';
import { createDefaultNutritionPlanning } from './nutritionDefaults';
import { normalizeBusinessId } from './businessIdentity';
import { safeString } from './schemas/schema_utils';

export * from './schemas/schema_utils';
export * from './schemas/schema_profile';
export * from './schemas/schema_nutrition';
export * from './schemas/schema_training';
export * from './schemas/schema_catalog';

import { UserProfileSchema, LegalConsentSchema } from './schemas/schema_profile';
import { NutritionDaySchema, FoodSchema, NutritionPlanningSchema, SupplementSchema } from './schemas/schema_nutrition';
import { ExerciseSchema, WorkoutRoutineSchema, WorkoutSessionSchema, TrainingCycleSchema } from './schemas/schema_training';
import { CatalogOverridesSchema } from './schemas/schema_catalog';


const normalizePersistedWorkoutId = (record: unknown): string | null => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
    return normalizeBusinessId((record as { id?: unknown }).id);
};

type PersistedSession = z.output<typeof WorkoutSessionSchema> & { id: string };

/** Sessions in `verified` are already an output of this schema: they are kept as they are. */
const sanitizeWorkoutHistory = (data: unknown, verified?: ReadonlySet<unknown>): PersistedSession[] => {
    if (data === undefined) return [];
    if (!Array.isArray(data)) {
        return [];
    }

    const result: PersistedSession[] = [];
    const seen = new Set<string>();
    for (const raw of data) {
        const id = normalizePersistedWorkoutId(raw);
        if (!id || seen.has(id)) {
            continue;
        }

        seen.add(id);
        result.push(verified?.has(raw) ? raw as PersistedSession : { ...WorkoutSessionSchema.parse(raw), id });
    }
    return result;
};

// Each valid session was already parsed by sanitizeWorkoutHistory. Parsing
// the resulting array again also repeats all nested sets and segments.
const WorkoutHistorySchema = z.unknown().transform(data => sanitizeWorkoutHistory(data)).default([]);

const sanitizePersistedActiveWorkout = (data: unknown): unknown => {
    if (data === undefined || data === null) return null;

    const id = normalizePersistedWorkoutId(data);
    if (!id) {
        return null;
    }

    return { ...(data as Record<string, unknown>), id };
};

const PersistedActiveWorkoutSchema = z.preprocess(
    sanitizePersistedActiveWorkout,
    WorkoutSessionSchema.nullable(),
).catch(null).default(null);

export const defaultUserDataFallback: UserData = {
    profile: {},
    library: [],
    routines: [],
    history: [],
    nutrition: {},
    customFoods: [],
    activeWorkout: null,
    nutritionPlanning: createDefaultNutritionPlanning(),
    nutritionPlanningOrigin: 'generated-default' as const,
    trainingCycles: [],
    activeCycleId: null,
    supplements: [],
    activePains: [],
    catalogOverrides: { exercises: {}, foods: {}, hiddenExerciseIds: [], hiddenFoodIds: [] }
};

function sanitizeTopLevelIdentityCollection<T extends { id?: unknown }>(
    value: unknown,
    schema: z.ZodType<T>,
): Array<T & { id: string }> {
    if (!Array.isArray(value)) return [];
    const result: Array<T & { id: string }> = [];
    const seen = new Set<string>();
    for (const raw of value) {
        const parsed = schema.safeParse(raw);
        const id = parsed.success ? normalizeBusinessId(parsed.data.id) : null;
        if (!parsed.success || !id || seen.has(id)) continue;
        seen.add(id);
        result.push({ ...parsed.data, id });
    }
    return result;
}

// The identity sanitizer already runs each item through its Zod schema.
// Transform its verified output directly instead of parsing the array twice.
const parsedIdentityCollection = <T extends { id?: unknown }>(schema: z.ZodType<T>) =>
    z.unknown().transform(value => sanitizeTopLevelIdentityCollection(value, schema)).default([]);

export const UserDataSchema = z.object({
    profile: UserProfileSchema.optional().catch({}).default({}),
    library: parsedIdentityCollection(ExerciseSchema),
    routines: parsedIdentityCollection(WorkoutRoutineSchema),
    history: WorkoutHistorySchema, // Stored online in monthly documents (history_months)
    nutrition: z.record(z.string(), NutritionDaySchema).optional().catch({}).default({}), // nutrition_months
    customFoods: parsedIdentityCollection(FoodSchema),
    activeWorkout: PersistedActiveWorkoutSchema,
    nutritionPlanning: NutritionPlanningSchema.optional().catch(undefined),
    trainingCycles: parsedIdentityCollection(TrainingCycleSchema),
    activeCycleId: z.union([z.string(), z.null()]).optional().catch(null).default(null),
    supplements: parsedIdentityCollection(SupplementSchema),
    activePains: z.array(safeString('')).optional().catch([]).default([]),
    catalogOverrides: CatalogOverridesSchema.optional().catch({ exercises: {}, foods: {}, hiddenExerciseIds: [], hiddenFoodIds: [] }).default({ exercises: {}, foods: {}, hiddenExerciseIds: [], hiddenFoodIds: [] }),
    legalConsent: LegalConsentSchema,
    nutritionPlanningOrigin: z.enum(['generated-default', 'user-edited']).optional().catch(undefined),
    pendingConflicts: z.object({
        nutritionPlanning: NutritionPlanningSchema.optional().catch(undefined)
    }).optional().catch(undefined),

}).catch(() => {
    return defaultUserDataFallback as any;
}).default(defaultUserDataFallback as any);

/**
 * Same result as `UserDataSchema.parse(next)`, for a `next` derived from an
 * already normalized `previous` without editing its branches: sessions and
 * days it still shares with `previous` are not validated again. They are the
 * part of the diary that grows with the years.
 */
export function parseChangedUserData(next: UserData, previous: UserData): UserData {
    const { history, nutrition, ...rest } = next;
    const days = new Set<unknown>(Object.values(previous.nutrition ?? {}));
    return {
        ...UserDataSchema.parse(rest) as unknown as UserData,
        history: sanitizeWorkoutHistory(history, new Set(previous.history)) as UserData['history'],
        nutrition: Object.fromEntries(Object.entries(nutrition ?? {}).map(([date, day]) =>
            [date, days.has(day) ? day : NutritionDaySchema.parse(day)])) as UserData['nutrition'],
    };
}

export const DomainParsers = {
    parseActiveWorkout: (data: unknown) => PersistedActiveWorkoutSchema.parse(data),
};

// ==========================================
// Application Tab & Navigation Schemas (ARCH-05)
// ==========================================

export const AppTabSchema = z.enum(['home', 'training', 'nutrition', 'data']);
export const TrainingSubTabSchema = z.enum(['session', 'planning', 'routines', 'exercises', 'history']);
export const NutritionSubTabSchema = z.enum(['meals', 'planning', 'archive', 'history', 'supplements']);
export const DataSubTabSchema = z.enum(['measurements', 'sleep', 'activity', 'biometry', 'history']);
