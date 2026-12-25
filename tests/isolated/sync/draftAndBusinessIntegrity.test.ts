import { describe, expect, it } from 'vitest';
import { reconcileDraftGroups } from '../../../src/lib/auth/kindeDraftRecovery';
import { parseKindeWorkoutSnapshot } from '../../../src/lib/auth/kindeCandidateWorkoutSnapshot';
import { onlineBusiness } from '../../../src/lib/sync/onlineSessionBusiness';
import { applyDomainOperations } from '../../../src/lib/sync/domainOperations';
import type { LegalConsent, UserData } from '../../../src/types';

describe('a device draft beside newer online data', () => {
    const groups = [['weight', 'unit'], ['note']];
    it('keeps the newer value of fields the person did not touch', () => {
        expect(reconcileDraftGroups<object>({ weight: 80, note: 'a' }, { weight: 81, note: 'a' }, { weight: 80, note: 'b', other: 1 }, groups))
            .toEqual({ weight: 81, note: 'b', other: 1 });
    });
    it('removes the field the person cleared', () => {
        expect(reconcileDraftGroups<object>({ weight: 80, note: 'a' }, { weight: 80 }, { weight: 80, note: 'a' }, groups)).toEqual({ weight: 80 });
    });
    it('refuses to choose when the same group changed on both sides', () => {
        expect(reconcileDraftGroups<object>({ weight: 80, unit: 'kg' }, { weight: 81, unit: 'kg' }, { weight: 80, unit: 'lb' }, groups)).toBeNull();
    });
});

describe('a stored workout session', () => {
    const set = (id: string) => ({ id, reps: '5', kg: '100' });
    const session = (sets: object[]) => ({ id: 'w1', date: '2026-08-20', exercises: [{ id: 'e1', exId: 'bench', sessionNote: '', sets }] });
    it('is read back whole', () => {
        expect(parseKindeWorkoutSnapshot(session([set('s1'), set('s2')]))).toMatchObject(session([set('s1'), set('s2')]));
    });
    it('is refused when two sets share an identity or a value would be lost', () => {
        expect(() => parseKindeWorkoutSnapshot(session([set('s1'), set('s1')]))).toThrow();
        expect(() => parseKindeWorkoutSnapshot({ ...session([set('s1')]), pains: 'spalla' })).toThrow('Copia della seduta non verificabile.');
    });
});

describe('the diary rebuilt from the account documents', () => {
    const consent: LegalConsent = { hasAcceptedTerms: true, hasAcceptedHealthData: true, acceptedAt: '2026-08-01T00:00:00.000Z', privacyVersion: '1', termsVersion: '1' };
    it('refuses the same workout stored in two months', () => {
        const workout = { id: 'w1', date: '2026-07-31', routineName: 'Push', exercises: [] };
        const read = (...months: string[]) => onlineBusiness({
            documents: months.map(month => ({ path: `history_months/${month}`, business: { w1: workout } })),
        } as never, consent, { exercises: [], foods: [] } as never);
        expect(read('2026-07').history?.map(item => item.id)).toEqual(['w1']);
        expect(() => read('2026-07', '2026-08')).toThrow();
    });
});

describe('a date that does not exist', () => {
    it('is never written to the diary', () => {
        const record = (date: string) => applyDomainOperations({} as UserData, { type: 'nutrition-day.patch', date, patch: { weight: 80 } } as never);
        expect(record('2026-02-28').nutrition?.['2026-02-28']?.weight).toBe(80);
        expect(() => record('2026-02-30')).toThrow('Data dominio non valida');
    });
});
