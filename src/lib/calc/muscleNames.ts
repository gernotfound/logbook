import { MUSCLES } from '../constants/muscles';

const MUSCLE_NAMES = new Map(MUSCLES.map(muscle => [muscle.id, muscle.name]));

export function getMuscleName(id: string): string {
    if (!id || typeof id !== 'string') return '';
    return MUSCLE_NAMES.get(id) ?? id;
}
