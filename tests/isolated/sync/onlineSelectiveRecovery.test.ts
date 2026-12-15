import { describe, it, expect } from 'vitest';
import { compareRecoveryDocuments, applyRecoveryChoices } from '../../../src/lib/sync/onlineSelectiveRecovery';
import type { DocumentData } from '../../../src/lib/sync/documentProjection';

const docs = (entries: [string, DocumentData][]) => new Map(entries);
const root = (value: DocumentData) => docs([['', value]]);
const choices = (id: string) => [{ unitId: id, decision: 'recover' }];
describe('online recovery comparison without replay', () => {
    it('does not replace unrelated fields, and distinguishes missing from recorded zero', () => {
        const original = root({ profile: { height: '170', weight: 80 } });
        const proposed = root({ profile: { height: '180', weight: 80, restingHeartRate: 0 } });
        const current = root({ profile: { height: '170', weight: 82, note: 'new' } });
        const units = compareRecoveryDocuments(original, proposed, current);
        expect(units).toHaveLength(2);
        expect(units.find(unit => unit.id.includes('restingHeartRate'))?.parts[0]).toMatchObject({
            original: { present: false }, proposed: { present: true, value: 0 },
        });
        expect(applyRecoveryChoices(current, units, choices(units.find(unit => unit.id.includes('height'))!.id)).get(''))
            .toEqual({ profile: { height: '180', weight: 82, note: 'new' } });
        expect(current.get('')).toEqual({ profile: { height: '170', weight: 82, note: 'new' } });
    });
    it('does not recreate a removed parent just because the specific field is absent', () => {
        const units = compareRecoveryDocuments(root({ profile: { height: '170' } }),
            root({ profile: { height: '170', weight: 81 } }), root({ profile: null }));
        expect(units[0].status).toBe('conflict');
        expect(() => applyRecoveryChoices(root({ profile: null }), units, choices(units[0].id))).toThrow();
    });
    it('groups workout closure and history together and blocks an independently moved workout', () => {
        const workout = { id: 'w1', date: '2026-10-10', exercises: [] };
        const before = docs([['', { activeWorkout: workout, activePains: [] }], ['history_months/2026-10', {}]]);
        const after = docs([['', { activeWorkout: null, activePains: [] }], ['history_months/2026-10', { w1: workout }]]);
        const units = compareRecoveryDocuments(before, after, before, ['w1']);
        expect(units).toHaveLength(1);
        expect(units[0]).toMatchObject({ category: 'workout-lifecycle', status: 'available' });
        expect(applyRecoveryChoices(before, units, choices(units[0].id))).toEqual(after);
        const moved = docs([['', { activeWorkout: null, activePains: [] }], ['history_months/2026-11', { w1: { ...workout, date: '2026-11-10' } }]]);
        const conflicted = compareRecoveryDocuments(before, after, moved, ['w1']);
        expect(conflicted[0].status).toBe('conflict');
        expect(() => applyRecoveryChoices(moved, conflicted, choices(conflicted[0].id))).toThrow();
    });
    it('keeps reference-related catalog changes indivisible even if a different collection changed later', () => {
        const exercise = { id: 'e1', name: 'Exercise' };
        const before = root({ library: [exercise], routines: [] });
        const after = root({ library: [], routines: [] });
        const current = root({ library: [exercise], routines: [{ id: 'r1', exercises: [{ exId: 'e1' }] }] });
        const units = compareRecoveryDocuments(before, after, current);
        expect(units[0].status).toBe('conflict');
        expect(() => applyRecoveryChoices(current, units, choices(units[0].id))).toThrow();
    });
});
