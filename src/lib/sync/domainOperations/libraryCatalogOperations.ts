import type { Exercise, UserData } from '../../../types';
import { exerciseRoutineReferences } from '../../exerciseRoutineReferences';
import type { DomainOperation } from './contracts';
import { applyPatch, assertNeverDomainOperation, deleteById, requireId, upsertById } from './validation';

const EXERCISE_EDITOR_FIELDS = ['name', 'notes', 'muscles', 'secondaryMuscles', 'trackingType', 'isBodyweight', 'equipmentWeight'] as const;

type LibraryCatalogOperation = Extract<DomainOperation, { type:
    | 'exercise.upsert'
    | 'exercise.edit'
    | 'exercise.delete'
    | 'food.upsert'
    | 'food.edit'
    | 'food.delete'
    | 'catalog.exercise.patch'
    | 'catalog.food.patch'
    | 'catalog.exercise.visibility'
    | 'catalog.food.visibility'
}>;

export function applyLibraryCatalogOperation(data: UserData, operation: LibraryCatalogOperation): void {
    switch (operation.type) {
        case 'exercise.upsert': {
            // The cloud projection adds the personal-origin flag. Record it at
            // the domain boundary so the reducer and authenticated readback agree.
            const exercise = { ...operation.exercise, id: requireId(operation.exercise.id, 'Esercizio'),
                isDefault: operation.exercise.isDefault ?? false };
            data.library = upsertById(data.library, exercise, item => requireId(item.id, 'Esercizio'), 'Archivio esercizi')
                .sort((a, b) => a.name.localeCompare(b.name, 'it'));
            break;
        }
        case 'exercise.edit': {
            const id = requireId(operation.id, 'Esercizio');
            const existing = data.library?.find(item => item.id === id);
            if (!existing || existing.isDefault) throw new Error('Esercizio personale non più disponibile.');
            const patch: Partial<Exercise> = {};
            for (const field of EXERCISE_EDITOR_FIELDS) {
                if (Object.hasOwn(operation.fields, field)) Reflect.set(patch, field, operation.fields[field]);
            }
            const exercise = applyPatch({ ...existing, isDefault: false }, patch);
            data.library = upsertById(data.library, exercise, item => requireId(item.id, 'Esercizio'), 'Archivio esercizi')
                .sort((a, b) => a.name.localeCompare(b.name, 'it'));
            break;
        }
        case 'exercise.delete': {
            const id = requireId(operation.id, 'Esercizio');
            if (operation.expectedRoutineIds !== undefined) {
                const existing = data.library?.find(item => item.id === id);
                const currentIds = exerciseRoutineReferences(data.routines ?? [], id);
                const confirmedIds = [...operation.expectedRoutineIds].sort();
                if (!existing || existing.isDefault || currentIds.length !== confirmedIds.length
                    || currentIds.some((routineId, index) => routineId !== confirmedIds[index])) {
                    throw new Error('Esercizio o schede collegate cambiati dopo la conferma.');
                }
            }
            data.library = deleteById(data.library, id, item => requireId(item.id, 'Esercizio'), 'Archivio esercizi');
            data.routines = (data.routines ?? []).map(routine => ({
                ...routine,
                exercises: (routine.exercises ?? []).filter(exercise => requireId(exercise.exId, 'Esercizio routine') !== id),
            }));
            break;
        }
        case 'food.upsert':
        case 'food.edit': {
            const id = requireId(operation.food.id, 'Alimento');
            const existing = data.customFoods?.find(item => requireId(item.id, 'Alimento') === id);
            if (operation.type === 'food.edit' && !existing) {
                throw new Error('Alimento non più presente nell’archivio.');
            }
            // Creation/duplication is personal even when the source was a
            // catalog food. An edit preserves the existing origin; projection
            // must not introduce a flag absent from the intended business value.
            const food = { ...operation.food, id: operation.food.id, isCustom: existing?.isCustom ?? true };
            data.customFoods = upsertById(data.customFoods, food, item => requireId(item.id, 'Alimento'), 'Archivio alimenti');
            break;
        }
        case 'food.delete':
            data.customFoods = deleteById(data.customFoods, requireId(operation.id, 'Alimento'), item => requireId(item.id, 'Alimento'), 'Archivio alimenti');
            break;
        case 'catalog.exercise.patch': {
            const id = requireId(operation.id, 'Override esercizio');
            // The current catalog-override record schema drops this key; reject instead of silently losing the write.
            if (id === '__proto__') throw new Error('Override esercizio: identificativo non rappresentabile');
            const overrides = data.catalogOverrides ?? {};
            const exercises = { ...(overrides.exercises ?? {}) };
            const existing = Object.hasOwn(exercises, id) ? exercises[id] : {};
            const patched = applyPatch(existing, operation.patch);
            if (Object.keys(patched).length) {
                Object.defineProperty(exercises, id, { value: patched, writable: true, enumerable: true, configurable: true });
            } else if (Object.hasOwn(exercises, id)) {
                delete exercises[id];
            }
            data.catalogOverrides = { ...overrides, exercises };
            break;
        }
        case 'catalog.food.patch': {
            const id = requireId(operation.id, 'Override alimento');
            // The current catalog-override record schema drops this key; reject instead of silently losing the write.
            if (id === '__proto__') throw new Error('Override alimento: identificativo non rappresentabile');
            const overrides = data.catalogOverrides ?? {};
            const foods = { ...(overrides.foods ?? {}) };
            const existing = Object.hasOwn(foods, id) ? foods[id] : {};
            const patched = applyPatch(existing, operation.patch);
            if (Object.keys(patched).length) {
                Object.defineProperty(foods, id, { value: patched, writable: true, enumerable: true, configurable: true });
            } else if (Object.hasOwn(foods, id)) {
                delete foods[id];
            }
            data.catalogOverrides = { ...overrides, foods };
            break;
        }
        case 'catalog.exercise.visibility': {
            const id = requireId(operation.id, 'Visibilità esercizio');
            const overrides = data.catalogOverrides ?? {};
            const hidden = new Set(overrides.hiddenExerciseIds ?? []);
            if (operation.hidden) hidden.add(id); else hidden.delete(id);
            data.catalogOverrides = { ...overrides, hiddenExerciseIds: [...hidden] };
            break;
        }
        case 'catalog.food.visibility': {
            const id = requireId(operation.id, 'Visibilità alimento');
            const overrides = data.catalogOverrides ?? {};
            const hidden = new Set((overrides.hiddenFoodIds ?? []).map(String));
            if (operation.hidden) hidden.add(id); else hidden.delete(id);
            data.catalogOverrides = { ...overrides, hiddenFoodIds: [...hidden] };
            break;
        }
        default: return assertNeverDomainOperation(operation);
    }
}
