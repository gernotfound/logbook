import type { UserData } from '../../../types';
import { parseChangedUserData } from '../../schema';
import type { DomainOperation, DomainOperationBatch } from './contracts';
import { applyLibraryCatalogOperation } from './libraryCatalogOperations';
import { applyNutritionOperation } from './nutritionOperations';
import { applyTrainingOperation } from './trainingOperations';
import { applyPatch, assertNeverDomainOperation } from './validation';

function applyOne(input: UserData, operation: DomainOperation): UserData {
    // Handlers replace root fields and copy nested collections before any
    // write. Keep this copy-on-write invariant: no nested input branch may be
    // mutated, because the unchanged ones are shared with the result.
    const data = { ...input };
    switch (operation.type) {
        case 'profile.patch':
            data.profile = applyPatch(data.profile ?? {}, operation.patch);
            break;
        case 'nutrition-planning.replace':
        case 'nutrition-day.patch':
        case 'measurement.delete':
        case 'activity-steps.set':
        case 'activity-steps.clear':
        case 'cardio-session.upsert':
        case 'cardio-session.delete':
        case 'nutrition-meal.upsert':
        case 'nutrition-meal.edit':
        case 'nutrition-meal.delete':
        case 'supplement-intake.add':
        case 'supplement-intake.delete':
        case 'supplement.upsert':
        case 'supplement.edit':
        case 'supplement.delete':
            applyNutritionOperation(data, operation);
            break;
        case 'routine.upsert':
        case 'routine.create':
        case 'routine.edit':
        case 'routine.delete':
        case 'training-cycle.upsert':
        case 'training-cycle.delete':
        case 'training-cycle.duplicate':
        case 'training-cycle.remove':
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

    return parseChangedUserData(data, input);
}

export function normalizeDomainOperationBatch(batch: DomainOperationBatch): DomainOperation[] {
    const operations = Array.isArray(batch) ? [...batch] : [batch];
    if (!operations.length) throw new Error('Batch di dominio vuoto');
    return operations;
}

/** `input` must already be normalized: a reading of the archive, or an earlier result. */
export function applyDomainOperations(input: UserData, batch: DomainOperationBatch): UserData {
    return normalizeDomainOperationBatch(batch).reduce(applyOne, input);
}
