import equal from 'fast-deep-equal';
import type { TrainingCycle, UserData, WorkoutRoutine } from '../../../types';
import { TrainingCycleWriteSchema } from '../../schemas/schema_training';
import { hasValidCycleWriteFrequencies, isBoundedCycleCount, MAX_EDITABLE_CYCLE_WEEKS, MAX_CYCLE_SESSIONS_PER_WEEK } from '../../calc/cycleLimits';
import { getLocalDateString } from '../../utils/date';
import { generateUniqueName } from '../../utils/string';
import type { DomainOperation } from './contracts';
import { assertNeverDomainOperation, assertUnique, assertWorkoutSessionIdentities, deleteById, reorderByIds, requireDate, requireId, upsertById } from './validation';

function assertNewCycleRoutineFrequencies(routines: ReadonlyArray<{ frequencyPerWeek?: unknown }>, sessionsPerWeek: unknown): void {
    if (!hasValidCycleWriteFrequencies(routines, sessionsPerWeek)) {
        throw new Error('Frequenza routine ciclo non valida');
    }
}

function findRoutine(data: UserData, id: string): { index: number; value: WorkoutRoutine } {
    const normalized = requireId(id, 'Routine');
    const routines = data.routines ?? [];
    assertUnique(routines, routine => requireId(routine.id, 'Routine'), 'Routine');
    const index = routines.findIndex(routine => routine.id === normalized);
    if (index < 0) throw new Error(`Routine non trovata: ${normalized}`);
    return { index, value: routines[index] };
}

function findCycle(data: UserData, id: string): { index: number; value: TrainingCycle } {
    const normalized = requireId(id, 'Ciclo');
    const cycles = data.trainingCycles ?? [];
    assertUnique(cycles, cycle => requireId(cycle.id, 'Ciclo'), 'Ciclo');
    const index = cycles.findIndex(cycle => cycle.id === normalized);
    if (index < 0) throw new Error(`Ciclo non trovato: ${normalized}`);
    return { index, value: cycles[index] };
}

function requireObservedCycle(data: UserData, expected: TrainingCycle): TrainingCycle {
    const { value } = findCycle(data, expected.id);
    if (!equal(value, expected)) throw new Error('Il ciclo è cambiato. Verifica l’archivio.');
    return value;
}

type TrainingOperation = Extract<DomainOperation, { type:
    | 'routine.upsert'
    | 'routine.create'
    | 'routine.edit'
    | 'routine.delete'
    | 'routine.reorder'
    | 'routine-exercise.upsert'
    | 'routine-exercise.delete'
    | 'routine-exercise.reorder'
    | 'training-cycle.upsert'
    | 'training-cycle.delete'
    | 'training-cycle.duplicate'
    | 'training-cycle.remove'
    | 'training-cycle.reorder'
    | 'training-cycle-routine.upsert'
    | 'training-cycle-routine.delete'
    | 'training-cycle-routine.reorder'
    | 'active-cycle.set'
    | 'active-cycle.switch'
    | 'history.upsert'
    | 'history.delete'
    | 'active-workout.set'
    | 'workout.complete'
    | 'active-pains.set'
}>;

export function applyTrainingOperation(data: UserData, operation: TrainingOperation): void {
    switch (operation.type) {
        case 'routine.upsert':
        case 'routine.create': {
            const routine = { ...operation.routine, id: requireId(operation.routine.id, 'Routine') };
            assertUnique(routine.exercises ?? [], item => requireId(item.exId, 'Esercizio routine'), 'Esercizi routine');
            const creating = operation.type === 'routine.create';
            if (creating && data.routines?.some(item => item.id === routine.id)) throw new Error('Scheda già esistente');
            data.routines = upsertById(data.routines, routine, item => requireId(item.id, 'Routine'), 'Routine');
            if (creating) data.routines.sort((a, b) => a.name.localeCompare(b.name));
            break;
        }
        case 'routine.edit': {
            // Resolve the routine inside the commit, against the current archive.
            const { index, value } = findRoutine(data, operation.id);
            const { name, exercises } = operation;
            assertUnique(exercises, item => requireId(item.exId, 'Esercizio routine'), 'Esercizi routine');
            data.routines = [...(data.routines ?? [])];
            data.routines[index] = { ...value, name, exercises };
            break;
        }
        case 'routine.delete':
            data.routines = deleteById(data.routines, requireId(operation.id, 'Routine'), item => requireId(item.id, 'Routine'), 'Routine');
            break;
        case 'routine.reorder':
            data.routines = reorderByIds(data.routines, operation.ids, item => requireId(item.id, 'Routine'), 'Routine');
            break;
        case 'routine-exercise.upsert': {
            const { index, value } = findRoutine(data, operation.routineId);
            const exercise = { ...operation.exercise, exId: requireId(operation.exercise.exId, 'Esercizio routine') };
            const exercises = upsertById(value.exercises, exercise, item => requireId(item.exId, 'Esercizio routine'), 'Esercizi routine');
            data.routines = [...(data.routines ?? [])];
            data.routines[index] = { ...value, exercises };
            break;
        }
        case 'routine-exercise.delete': {
            const { index, value } = findRoutine(data, operation.routineId);
            const exercises = deleteById(value.exercises, requireId(operation.exId, 'Esercizio routine'), item => requireId(item.exId, 'Esercizio routine'), 'Esercizi routine');
            data.routines = [...(data.routines ?? [])];
            data.routines[index] = { ...value, exercises };
            break;
        }
        case 'routine-exercise.reorder': {
            const { index, value } = findRoutine(data, operation.routineId);
            const exercises = reorderByIds(value.exercises, operation.exIds, item => requireId(item.exId, 'Esercizio routine'), 'Esercizi routine');
            data.routines = [...(data.routines ?? [])];
            data.routines[index] = { ...value, exercises };
            break;
        }
        case 'training-cycle.upsert': {
            // Tolerant read schemas discard invalid and duplicate routine identities.
            // A domain write must reject them before parsing, not silently save a truncated cycle.
            if (!isBoundedCycleCount(operation.cycle.durationWeeks, MAX_EDITABLE_CYCLE_WEEKS)
                || (operation.cycle.sessionsPerWeek !== undefined
                    && !isBoundedCycleCount(operation.cycle.sessionsPerWeek, MAX_CYCLE_SESSIONS_PER_WEEK))) {
                throw new Error('Durata o frequenza del ciclo non valida');
            }
            const inputRoutines: unknown = operation.cycle.routines;
            if (inputRoutines !== undefined) {
                if (!Array.isArray(inputRoutines)) throw new Error('Routine ciclo: elenco non valido');
                assertUnique(inputRoutines, (item: unknown) => requireId(
                    item && typeof item === 'object' && 'routineId' in item ? item.routineId : undefined,
                    'Routine ciclo',
                ), 'Routine ciclo');
                assertNewCycleRoutineFrequencies(inputRoutines, operation.cycle.sessionsPerWeek);
            }
            const cycle = TrainingCycleWriteSchema.parse({ ...operation.cycle, id: requireId(operation.cycle.id, 'Ciclo') });
            if (Array.isArray(inputRoutines) && cycle.routines.length !== inputRoutines.length) {
                throw new Error('Routine ciclo: impossibile conservare tutte le routine');
            }
            const current = data.trainingCycles ?? [];
            if (operation.expected !== undefined) {
                if (operation.expected === null) {
                    if (current.some(item => item.id === cycle.id)) throw new Error('Ciclo già esistente');
                } else {
                    if (operation.expected.id !== cycle.id) throw new Error('Identità del ciclo cambiata');
                    requireObservedCycle(data, operation.expected);
                }
                for (const item of cycle.routines) findRoutine(data, item.routineId);
            }
            data.trainingCycles = upsertById(data.trainingCycles, cycle, item => requireId(item.id, 'Ciclo'), 'Cicli');
            // Activate the first cycle only when creating from an explicitly
            // empty target and the archive still has no active cycle.
            if (operation.expected === null && current.length === 0 && (data.activeCycleId ?? null) === null) {
                data.activeCycleId = cycle.id;
            }
            break;
        }
        case 'training-cycle.delete':
            data.trainingCycles = deleteById(data.trainingCycles, requireId(operation.id, 'Ciclo'), item => requireId(item.id, 'Ciclo'), 'Cicli');
            break;
        case 'training-cycle.duplicate': {
            const source = requireObservedCycle(data, operation.source);
            const cycles = data.trainingCycles ?? [];
            const id = requireId(operation.id, 'Ciclo');
            if (cycles.some(cycle => cycle.id === id)) throw new Error('Ciclo già esistente');
            if (!Number.isSafeInteger(operation.createdAt) || operation.createdAt < 0) {
                throw new Error('Data di creazione del ciclo non valida');
            }
            const duplicate = TrainingCycleWriteSchema.parse({
                ...source, id, name: generateUniqueName(source.name, cycles.map(cycle => cycle.name)),
                createdAt: operation.createdAt, isActive: false,
            });
            for (const item of duplicate.routines) findRoutine(data, item.routineId);
            data.trainingCycles = [...cycles, duplicate];
            break;
        }
        case 'training-cycle.remove': {
            const cycle = requireObservedCycle(data, operation.expected);
            if ((data.activeCycleId ?? null) !== operation.expectedActiveId) {
                throw new Error('Il ciclo attivo è cambiato. Verifica l’archivio.');
            }
            const remaining = (data.trainingCycles ?? []).filter(item => item.id !== cycle.id);
            data.trainingCycles = remaining;
            if (data.activeCycleId === cycle.id) data.activeCycleId = remaining[0]?.id ?? null;
            break;
        }
        case 'training-cycle.reorder':
            data.trainingCycles = reorderByIds(data.trainingCycles, operation.ids, item => requireId(item.id, 'Ciclo'), 'Cicli');
            break;
        case 'training-cycle-routine.upsert': {
            const { index, value } = findCycle(data, operation.cycleId);
            const routine = { ...operation.routine, routineId: requireId(operation.routine.routineId, 'Routine ciclo') };
            const routines = upsertById(value.routines, routine, item => requireId(item.routineId, 'Routine ciclo'), 'Routine ciclo');
            assertNewCycleRoutineFrequencies(routines, value.sessionsPerWeek);
            data.trainingCycles = [...(data.trainingCycles ?? [])];
            data.trainingCycles[index] = { ...value, routines };
            break;
        }
        case 'training-cycle-routine.delete': {
            const { index, value } = findCycle(data, operation.cycleId);
            const routines = deleteById(value.routines, requireId(operation.routineId, 'Routine ciclo'), item => requireId(item.routineId, 'Routine ciclo'), 'Routine ciclo');
            data.trainingCycles = [...(data.trainingCycles ?? [])];
            data.trainingCycles[index] = { ...value, routines };
            break;
        }
        case 'training-cycle-routine.reorder': {
            const { index, value } = findCycle(data, operation.cycleId);
            const routines = reorderByIds(value.routines, operation.routineIds, item => requireId(item.routineId, 'Routine ciclo'), 'Routine ciclo');
            data.trainingCycles = [...(data.trainingCycles ?? [])];
            data.trainingCycles[index] = { ...value, routines };
            break;
        }
        case 'active-cycle.set':
            data.activeCycleId = operation.id === null ? null : requireId(operation.id, 'Ciclo attivo');
            break;
        case 'active-cycle.switch': {
            if ((data.activeCycleId ?? null) !== operation.expectedActiveId) {
                throw new Error('Il ciclo attivo è cambiato. Verifica l’archivio.');
            }
            data.activeCycleId = operation.id === null ? null : findCycle(data, operation.id).value.id;
            break;
        }
        case 'history.upsert': {
            const workout = { ...operation.workout, id: requireId(operation.workout.id, 'Allenamento') };
            assertWorkoutSessionIdentities(workout, 'Allenamento storico');
            requireDate(workout.date ?? (workout.globalStartTime ? getLocalDateString(workout.globalStartTime) : ''));
            const current = data.history ?? [];
            assertUnique(current, item => requireId(item.id, 'Allenamento'), 'Storico allenamenti');
            const index = current.findIndex(item => item.id === workout.id);
            data.history = index < 0
                ? [workout, ...current]
                : current.map((item, itemIndex) => itemIndex === index ? workout : item);
            break;
        }
        case 'history.delete':
            data.history = deleteById(data.history, requireId(operation.id, 'Allenamento'), item => requireId(item.id, 'Allenamento'), 'Storico allenamenti');
            break;
        case 'active-workout.set':
            if (operation.workout) assertWorkoutSessionIdentities(operation.workout, 'Allenamento attivo');
            data.activeWorkout = operation.workout ? structuredClone(operation.workout) : null;
            break;
        case 'workout.complete': {
            const workout = { ...operation.workout, id: requireId(operation.workout.id, 'Allenamento') };
            assertWorkoutSessionIdentities(workout, 'Allenamento completato');
            requireDate(workout.date ?? (workout.globalStartTime ? getLocalDateString(workout.globalStartTime) : ''));
            const expectedActiveId = requireId(operation.expectedActiveWorkoutId, 'Sessione attesa');
            if (expectedActiveId !== workout.id) throw new Error('Allenamento completato non corrisponde alla sessione attesa');
            const activeId = data.activeWorkout ? requireId(data.activeWorkout.id, 'Allenamento attivo corrente') : null;
            if (activeId !== null && activeId !== expectedActiveId) {
                throw new Error('Allenamento completato non corrisponde alla sessione attiva');
            }
            const current = data.history ?? [];
            assertUnique(current, item => requireId(item.id, 'Allenamento'), 'Storico allenamenti');
            data.history = [workout, ...current.filter(item => item.id !== workout.id)];
            data.activeWorkout = null;
            data.activePains = [...operation.activePains];
            break;
        }
        case 'active-pains.set':
            data.activePains = [...operation.pains];
            break;
        default: return assertNeverDomainOperation(operation);
    }
}
