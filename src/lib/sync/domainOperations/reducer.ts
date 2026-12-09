import type { UserData } from '../../../types';
import { UserDataSchema } from '../../schema';
import type { DomainOperation, DomainOperationBatch } from './contracts';
import { applyLibraryCatalogOperation } from './libraryCatalogOperations';
import { applyNutritionOperation } from './nutritionOperations';
import { applyTrainingOperation } from './trainingOperations';
import { applyPatch, assertNeverDomainOperation } from './validation';

function applyOne(data: UserData, operation: DomainOperation): UserData {

    switch (operation.type) {
        case 'profile.patch':
            data.profile = applyPatch(data.profile ?? {}, operation.patch);
            break;
        case 'nutrition-planning.replace':
        case 'nutrition-day.patch':
        case 'nutrition-day.delete':
        case 'measurement.delete':
        case 'activity-steps.set':
        case 'activity-steps.clear':
        case 'cardio-session.upsert':
        case 'cardio-session.delete':
        case 'nutrition-meal.upsert':
        case 'nutrition-meal.edit':
        case 'nutrition-meal.delete':
        case 'supplement-intake.upsert':
        case 'supplement-intake.add':
        case 'supplement-intake.delete':
        case 'supplement.upsert':
        case 'supplement.edit':
        case 'supplement.delete':
        case 'supplement.reorder':
            applyNutritionOperation(data, operation);
            break;
        case 'routine.upsert':
        case 'routine.create':
        case 'routine.edit':
        case 'routine.delete':
        case 'routine.reorder':
        case 'routine-exercise.upsert':
        case 'routine-exercise.delete':
        case 'routine-exercise.reorder':
        case 'training-cycle.upsert':
        case 'training-cycle.delete':
        case 'training-cycle.duplicate':
        case 'training-cycle.remove':
        case 'training-cycle.reorder':
        case 'training-cycle-routine.upsert':
        case 'training-cycle-routine.delete':
        case 'training-cycle-routine.reorder':
        case 'active-cycle.set':
        case 'active-cycle.switch':
        case 'history.upsert':
        case 'history.delete':
        case 'active-workout.set':
        case 'workout.complete':
        case 'active-pains.set':
            applyTrainingOperation(data, operation);
            break;
        case 'exercise.upsert':
        case 'exercise.edit':
        case 'exercise.delete':
        case 'food.upsert':
        case 'food.edit':
        case 'food.delete':
        case 'catalog.exercise.patch':
        case 'catalog.food.patch':
        case 'catalog.exercise.visibility':
        case 'catalog.food.visibility':
            applyLibraryCatalogOperation(data, operation);
            break;
        case 'legal-consent.set':
            data.legalConsent = structuredClone(operation.consent);
            break;
        default: return assertNeverDomainOperation(operation);
    }

    return UserDataSchema.parse(data) as unknown as UserData;
}

export function normalizeDomainOperationBatch(batch: DomainOperationBatch): DomainOperation[] {
    const operations = Array.isArray(batch) ? [...batch] : [batch];
    if (!operations.length) throw new Error('Batch di dominio vuoto');
    return operations;
}

export function applyDomainOperations(input: UserData, batch: DomainOperationBatch): UserData {
    const operations = normalizeDomainOperationBatch(batch);
    // applyOne replaces root fields and copies nested collections before any write.
    // The existing per-operation Zod parse still validates and normalizes the result.
    // Keep this copy-on-write invariant: no nested input branch may be mutated.
    const draft = { ...input };
    return operations.reduce((state, operation) => applyOne(state, operation), draft);
}
