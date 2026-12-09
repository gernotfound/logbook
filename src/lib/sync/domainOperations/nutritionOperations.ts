import equal from 'fast-deep-equal';
import type { NutritionDay, UserData } from '../../../types';
import { CardioSessionSchema } from '../../schemas/schema_nutrition';
import { captureActivitySteps } from '../../activity';
import { calculateLoggedMealTotals } from '../../nutrition/calculateLoggedMealTotals';
import { captureMeasurement, MEASUREMENT_CLEAR_PATCH } from '../../nutrition/measurementHistory';
import { hasMeasurementData } from '../../nutrition/measurementPresence';
import type { DomainOperation } from './contracts';
import { applyPatch, assertNeverDomainOperation, assertUnique, deleteById, reorderByIds, requireDate, requireId, upsertById } from './validation';

function ensureNutritionDay(data: UserData, date: string): NutritionDay {
    const validDate = requireDate(date);
    return data.nutrition?.[validDate] ?? {
        date: validDate,
        kcal: 0,
        carbs: 0,
        pro: 0,
        fat: 0,
        meals: [],
        supplementsIntake: [],
    };
}

function withMealTotals(day: NutritionDay): NutritionDay {
    const totals = calculateLoggedMealTotals(day.meals ?? []);
    return { ...day, kcal: totals.kcal, carbs: totals.carbs, pro: totals.pro, fat: totals.fat };
}

function requireSteps(value: number): number {
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) throw new Error('Passi: valore non valido');
    return value;
}

function requireCapturedAt(value: number | undefined): number | undefined {
    if (value === undefined) return undefined;
    if (!Number.isFinite(value) || value < 0) throw new Error('Attività: timestamp non valido');
    return value;
}

type NutritionOperation = Extract<DomainOperation, { type:
    | 'nutrition-planning.replace'
    | 'nutrition-day.patch'
    | 'nutrition-day.delete'
    | 'measurement.delete'
    | 'activity-steps.set'
    | 'activity-steps.clear'
    | 'cardio-session.upsert'
    | 'cardio-session.delete'
    | 'nutrition-meal.upsert'
    | 'nutrition-meal.edit'
    | 'nutrition-meal.delete'
    | 'supplement-intake.upsert'
    | 'supplement-intake.add'
    | 'supplement-intake.delete'
    | 'supplement.upsert'
    | 'supplement.edit'
    | 'supplement.delete'
    | 'supplement.reorder'
}>;

export function applyNutritionOperation(data: UserData, operation: NutritionOperation): void {
    switch (operation.type) {
        case 'nutrition-planning.replace':
            data.nutritionPlanning = structuredClone(operation.value);
            if (operation.origin) data.nutritionPlanningOrigin = operation.origin;
            break;
        case 'nutrition-day.patch': {
            const date = requireDate(operation.date);
            const day = ensureNutritionDay(data, date);
            const patched = applyPatch<NutritionDay>(day, operation.patch);
            data.nutrition = { ...(data.nutrition ?? {}), [date]: { ...patched, date } };
            break;
        }
        case 'nutrition-day.delete': {
            const date = requireDate(operation.date);
            const nutrition = { ...(data.nutrition ?? {}) };
            delete nutrition[date];
            data.nutrition = nutrition;
            break;
        }
        case 'measurement.delete': {
            const date = requireDate(operation.date);
            const day = data.nutrition?.[date];
            if (!day || !hasMeasurementData(day) || !equal(captureMeasurement(day), operation.expected)) {
                throw new Error('Misurazione cambiata dopo la conferma.');
            }
            data.nutrition = { ...data.nutrition, [date]: applyPatch(day, MEASUREMENT_CLEAR_PATCH) };
            break;
        }
        case 'activity-steps.set': {
            const date = requireDate(operation.date);
            const day = ensureNutritionDay(data, date);
            const steps = requireSteps(operation.steps);
            const capturedAt = requireCapturedAt(operation.capturedAt);
            const next = { ...day, date, steps, stepsSource: operation.source ?? 'manual' as const };
            if (capturedAt === undefined) delete next.stepsCapturedAt;
            else next.stepsCapturedAt = capturedAt;
            data.nutrition = { ...(data.nutrition ?? {}), [date]: next };
            break;
        }
        case 'activity-steps.clear': {
            const date = requireDate(operation.date);
            const day = data.nutrition?.[date];
            if (operation.expected && !equal(captureActivitySteps(day), operation.expected)) {
                throw new Error('I passi sono cambiati dopo la conferma.');
            }
            if (!day) break;
            const next = { ...day };
            delete next.steps;
            delete next.stepsSource;
            delete next.stepsCapturedAt;
            data.nutrition = { ...(data.nutrition ?? {}), [date]: next };
            break;
        }
        case 'cardio-session.upsert': {
            const date = requireDate(operation.date);
            const day = ensureNutritionDay(data, date);
            const session = CardioSessionSchema.parse(operation.session);
            const id = requireId(session.id, 'Sessione cardio');
            const cardioSessions = upsertById(day.cardioSessions, { ...session, id }, item => requireId(item.id, 'Sessione cardio'), 'Sessioni cardio');
            data.nutrition = { ...(data.nutrition ?? {}), [date]: { ...day, date, cardioSessions } };
            break;
        }
        case 'cardio-session.delete': {
            const date = requireDate(operation.date);
            const sessionId = requireId(operation.sessionId, 'Sessione cardio');
            const day = data.nutrition?.[date];
            if (operation.expected && !equal(day?.cardioSessions?.find(item => item.id === sessionId), operation.expected)) {
                throw new Error('La sessione cardio è cambiata dopo la conferma.');
            }
            if (!day) break;
            const cardioSessions = deleteById(day.cardioSessions, sessionId, item => requireId(item.id, 'Sessione cardio'), 'Sessioni cardio');
            data.nutrition = { ...(data.nutrition ?? {}), [date]: { ...day, date, cardioSessions } };
            break;
        }
        case 'nutrition-meal.upsert': {
            const date = requireDate(operation.date);
            const mealId = requireId(operation.meal.id, 'Pasto');
            const day = ensureNutritionDay(data, date);
            const meals = upsertById(day.meals, { ...operation.meal, id: mealId }, meal => requireId(meal.id, 'Pasto'), 'Pasti');
            data.nutrition = { ...(data.nutrition ?? {}), [date]: withMealTotals({ ...day, date, meals }) };
            break;
        }
        case 'nutrition-meal.edit': {
            const date = requireDate(operation.date);
            const mealId = requireId(operation.mealId, 'Pasto');
            const day = data.nutrition?.[date];
            const meals = [...(day?.meals ?? [])];
            assertUnique(meals, meal => requireId(meal.id, 'Pasto'), 'Pasti');
            const index = meals.findIndex(meal => meal.id === mealId);
            // A stale editor may not recreate a meal that the durable data no longer contains.
            if (!day || index < 0) throw new Error('Alimento non più presente nella giornata.');
            const { quantity, meal } = operation;
            if (quantity !== undefined && (!Number.isFinite(quantity) || quantity < 0)) {
                throw new Error('Quantità alimento non valida.');
            }
            if (meal !== undefined && (typeof meal !== 'string' || !meal.trim())) {
                throw new Error('Tipo di pasto non valido.');
            }
            if (quantity === undefined && meal === undefined) break;
            const current = meals[index];
            meals[index] = { ...current, quantity: quantity ?? current.quantity, meal: meal ?? current.meal };
            data.nutrition = { ...data.nutrition, [date]: withMealTotals({ ...day, meals }) };
            break;
        }
        case 'nutrition-meal.delete': {
            const date = requireDate(operation.date);
            const mealId = requireId(operation.mealId, 'Pasto');
            const day = ensureNutritionDay(data, date);
            const meals = deleteById(day.meals, mealId, meal => requireId(meal.id, 'Pasto'), 'Pasti');
            data.nutrition = { ...(data.nutrition ?? {}), [date]: withMealTotals({ ...day, date, meals }) };
            break;
        }
        case 'supplement-intake.upsert':
        case 'supplement-intake.add': {
            const date = requireDate(operation.date);
            const intakeId = requireId(operation.intake.id, 'Assunzione integratore');
            const supplementId = requireId(operation.intake.supplementId, 'Integratore');
            if (!Number.isFinite(operation.intake.amount) || operation.intake.amount <= 0) {
                throw new Error('La quantità assunta deve essere positiva.');
            }
            if (operation.type === 'supplement-intake.add' && !data.supplements?.some(item => item.id === supplementId)) {
                throw new Error('Integratore non più presente nella libreria.');
            }
            const day = ensureNutritionDay(data, date);
            const supplementsIntake = upsertById(
                day.supplementsIntake,
                { ...operation.intake, id: intakeId },
                intake => requireId(intake.id, 'Assunzione integratore'),
                'Assunzioni integratori',
            );
            data.nutrition = { ...(data.nutrition ?? {}), [date]: { ...day, date, supplementsIntake } };
            break;
        }
        case 'supplement-intake.delete': {
            const date = requireDate(operation.date);
            const intakeId = requireId(operation.intakeId, 'Assunzione integratore');
            const day = ensureNutritionDay(data, date);
            const supplementsIntake = deleteById(
                day.supplementsIntake,
                intakeId,
                intake => requireId(intake.id, 'Assunzione integratore'),
                'Assunzioni integratori',
            );
            data.nutrition = { ...(data.nutrition ?? {}), [date]: { ...day, date, supplementsIntake } };
            break;
        }
        case 'supplement.upsert':
        case 'supplement.edit': {
            const supplement = { ...operation.supplement, id: requireId(operation.supplement.id, 'Integratore') };
            if (operation.type === 'supplement.edit' && !data.supplements?.some(item => item.id === supplement.id)) {
                throw new Error('Integratore non più presente nella libreria.');
            }
            if (!supplement.name.trim() || !supplement.unit.trim()) throw new Error('Nome e unità integratore obbligatori.');
            if ([supplement.target, supplement.portion].some(value => value !== undefined && (!Number.isFinite(value) || value <= 0))) {
                throw new Error('Le dosi dell’integratore devono essere positive.');
            }
            data.supplements = upsertById(data.supplements, supplement, item => requireId(item.id, 'Integratore'), 'Integratori');
            break;
        }
        case 'supplement.delete':
            data.supplements = deleteById(data.supplements, requireId(operation.id, 'Integratore'), item => requireId(item.id, 'Integratore'), 'Integratori');
            break;
        case 'supplement.reorder':
            data.supplements = reorderByIds(data.supplements, operation.ids, item => requireId(item.id, 'Integratore'), 'Integratori');
            break;
        default: return assertNeverDomainOperation(operation);
    }
}
