import { getLocalDateString } from '../../utils/date';
import type { WorkoutSession } from '../../../types';
import { requireBusinessId } from '../../businessIdentity';

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function assertNeverDomainOperation(_operation: never): never {
    throw new Error('Operazione di dominio non supportata');
}

export function requireId(value: unknown, label: string): string {
    return requireBusinessId(value, label);
}

export function assertWorkoutSessionIdentities(workout: WorkoutSession, label = 'Allenamento'): void {
    requireId(workout.id, label);
    const exercises = workout.exercises ?? [];
    assertUnique(exercises, exercise => requireId(exercise.id, `${label} esercizio`), `${label} esercizi`);
    for (const exercise of exercises) {
        requireId(exercise.exId, `${label} esercizio catalogo`);
        const sets = exercise.sets ?? [];
        assertUnique(sets, set => requireId(set.id, `${label} set`), `${label} set`);
        for (const set of sets) {
            const segments = set.segments ?? [];
            assertUnique(segments, segment => requireId(segment.id, `${label} segmento`), `${label} segmenti`);
        }
    }
}

export function requireDate(date: string): string {
    if (!DATE_RE.test(date) || getLocalDateString(new Date(`${date}T12:00:00`)) !== date) {
        throw new Error('Data dominio non valida');
    }
    return date;
}

export function assertUnique<T>(items: readonly T[], identity: (item: T) => string, label: string): void {
    const seen = new Set<string>();
    for (const item of items) {
        const id = identity(item);
        if (seen.has(id)) throw new Error(`${label}: identificativo duplicato ${id}`);
        seen.add(id);
    }
}

export function applyPatch<T extends object>(target: T, patch: Partial<T>): T {
    const result = { ...target } as T;
    for (const key of Object.keys(patch) as Array<keyof T>) {
        // Patch fields are named properties, not business entity identifiers.
        // Reserved keys must never be interpreted as prototype mutations.
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
            throw new Error('Chiave patch non valida');
        }
        const value = patch[key];
        if (value === undefined) Reflect.deleteProperty(result, key);
        // Defining an own property avoids implicit setters when updating fields.
        else Object.defineProperty(result, key, { value, writable: true, enumerable: true, configurable: true });
    }
    return result;
}

export function upsertById<T>(
    items: readonly T[] | undefined,
    item: T,
    identity: (value: T) => string,
    label: string,
): T[] {
    const current = [...(items ?? [])];
    assertUnique(current, identity, label);
    const id = identity(item);
    const index = current.findIndex(value => identity(value) === id);
    if (index < 0) current.push(item);
    else current[index] = item;
    assertUnique(current, identity, label);
    return current;
}

export function deleteById<T>(
    items: readonly T[] | undefined,
    id: string,
    identity: (value: T) => string,
    label: string,
): T[] {
    const current = [...(items ?? [])];
    assertUnique(current, identity, label);
    return current.filter(value => identity(value) !== id);
}
