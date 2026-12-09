import { describe, expect, it } from 'vitest';
import type { CachedGlobalCatalog, UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { compareKindeGuestBusinessSnapshots, compareKindeGuestBusinessWithLocalAccount } from './guestKindeBusinessComparison';

const catalog: CachedGlobalCatalog = {
    manifest: {
        version: 'cf03-synthetic', updatedAt: '2026-12-09T00:00:00.000Z',
        schemaVersion: 1,
        docRefs: { exercises: 'synthetic/exercises', foods: 'synthetic/foods' },
        itemCounts: { exercises: 0, foods: 0 },
    },
    exercises: [], foods: [], cachedAt: Date.parse('2026-12-09T00:00:00.000Z'),
};
const snapshot = (patch: Partial<UserData> = {}): UserData =>
    UserDataSchema.parse({ ...patch }) as UserData;
const workout = (id: string, date: string, routineName = 'Prova') => ({
    id, date, routineName, exercises: [],
});
const day = (date: string, kcal: number) => ({
    date, kcal, carbs: 0, pro: 0, fat: 0,
    meals: [], supplementsIntake: [], cardioSessions: [],
});

describe('guest→Kinde read-only business evidence (no writer / no cutover)', () => {
    it('does not count the independent guest legal consent as account business', () => {
        const original = snapshot();
        const current = snapshot({
            legalConsent: { hasAcceptedTerms: true, hasAcceptedHealthData: true,
                acceptedAt: '2026-12-09T08:00:00.000Z',
                privacyVersion: 'guest', termsVersion: 'guest' },
        });
        expect(compareKindeGuestBusinessSnapshots(original, current, catalog)).toEqual({
            kind: 'business-identical', rootFieldsChanged: 0,
            workouts: { additions: 0, edits: 0, removals: 0 },
            nutritionDays: { additions: 0, edits: 0, removals: 0 },
            unclassifiedChanges: false,
        });
        expect(current.legalConsent).toBeDefined();
    });

    it('classifies added, edited, deleted and moved workouts by stable ID across months', () => {
        const before = snapshot({
            history: [
                workout('session-moved', '2026-10-25'),
                workout('session-edited', '2026-11-02'),
                workout('session-deleted', '2026-11-03'),
            ],
        });
        const after = snapshot({
            history: [
                workout('session-moved', '2026-12-01'),
                workout('session-edited', '2026-11-02', 'Cambiato'),
                workout('session-new', '2026-12-04'),
            ],
        });
        const originalJson = JSON.stringify(before);
        const changedJson = JSON.stringify(after);
        const result = compareKindeGuestBusinessSnapshots(before, after, catalog);
        expect(result).toMatchObject({
            kind: 'business-different', rootFieldsChanged: 0,
            workouts: { additions: 1, edits: 2, removals: 1 },
            nutritionDays: { additions: 0, edits: 0, removals: 0 },
            unclassifiedChanges: false,
        });
        expect(JSON.stringify(before)).toBe(originalJson);
        expect(JSON.stringify(after)).toBe(changedJson);
    });

    it('counts nutrition days and general business changes separately without declaring a merge', () => {
        const before = snapshot({
            profile: { height: '175' },
            nutrition: {
                '2026-10-01': day('2026-10-01', 1800),
                '2026-11-01': day('2026-11-01', 1800),
            },
        });
        const after = snapshot({
            profile: { height: '177' },
            nutrition: {
                '2026-11-01': day('2026-11-01', 2000),
                '2026-12-01': day('2026-12-01', 1900),
            },
        });
        const result = compareKindeGuestBusinessSnapshots(before, after, catalog);
        expect(result).toMatchObject({
            kind: 'business-different', rootFieldsChanged: 1,
            workouts: { additions: 0, edits: 0, removals: 0 },
            nutritionDays: { additions: 1, edits: 1, removals: 1 },
            unclassifiedChanges: false,
        });
    });

    it('preserves the original and refuses duplicate history identities across monthly shards', () => {
        const original = snapshot({ history: [workout('shared-id', '2026-10-01')] });
        const current = { ...original, history: [
            workout('shared-id', '2026-10-01'),
            workout('shared-id', '2026-11-01'),
        ] } as UserData;
        // The permissive parser would silently quarantine the duplicate;
        // comparison must reject the source before that can be mistaken for
        // an unchanged business snapshot.
        expect(() => compareKindeGuestBusinessSnapshots(original, current, catalog))
            .toThrow(/non confrontabili senza perdita/);
        expect(current.history).toHaveLength(2);
    });

    it('reports an unclassified change alongside counted additions when older tabs reorder history', () => {
        const original = snapshot({ history: [
            workout('first', '2026-10-01'),
            workout('second', '2026-10-02'),
        ] });
        const current = snapshot({ history: [
            workout('second', '2026-10-02'),
            workout('first', '2026-10-01'),
            workout('new', '2026-10-03'),
        ] });
        const result = compareKindeGuestBusinessSnapshots(original, current, catalog);
        expect(result).toMatchObject({
            kind: 'business-different', rootFieldsChanged: 0,
            workouts: { additions: 1, edits: 0, removals: 0 },
            unclassifiedChanges: true,
        });
        expect(original.history?.[0]?.id).toBe('first');
    });

    it('refuses lossy or unclassified transformations instead of presenting a false match', () => {
        const before = snapshot();
        const damaged = { ...before, profile: { height: '170', hips: '90' } } as UserData;
        expect(() => compareKindeGuestBusinessSnapshots(before, damaged, catalog))
            .toThrow(/non confrontabili senza perdita/);

        const unprojected = { ...before,
            pendingConflicts: { nutritionPlanning: { unexpected: 'unverified' } },
        } as unknown as UserData;
        // A schema-accepted field omitted from the cloud projection is not
        // a reason to discard the original, nor a complete accounted-for diff.
        expect(compareKindeGuestBusinessSnapshots(before, unprojected, catalog))
            .toMatchObject({
                kind: 'business-different', unclassifiedChanges: true,
            });
    });
});


describe('guest→Kinde three-way local collision assessment (never a cloud merge)', () => {
    it('separates guest-only additions from same-identity concurrent account edits and deletions', () => {
        const original = snapshot({
            profile: { height: '175' },
            history: [workout('shared', '2026-10-01')],
            nutrition: { '2026-10-01': day('2026-10-01', 1800) },
        });
        const guest = snapshot({
            profile: { height: '176' },
            history: [
                workout('shared', '2026-10-01', 'Guest edit'),
                workout('guest-new', '2026-11-02'),
            ],
            nutrition: {},
        });
        const account = snapshot({
            profile: { height: '180' },
            history: [workout('shared', '2026-10-01', 'Account edit')],
            nutrition: { '2026-10-01': day('2026-10-01', 2100) },
        });
        const before = [original, guest, account].map(value => JSON.stringify(value));
        expect(compareKindeGuestBusinessWithLocalAccount(original, guest, account, catalog))
            .toEqual({
                kind: 'local-conflicts',
                independentGuestChanges: 1,
                alreadyPresentLocally: 0,
                conflictingGuestChanges: 3,
            });
        expect([original, guest, account].map(value => JSON.stringify(value))).toEqual(before);
    });

    it('recognizes a moved workout by stable ID without treating it as delete plus add', () => {
        const original = snapshot({ history: [workout('moved', '2026-10-01')] });
        const guest = snapshot({ history: [workout('moved', '2026-11-01')] });
        expect(compareKindeGuestBusinessWithLocalAccount(original, guest, original, catalog))
            .toEqual({
                kind: 'local-no-collisions',
                independentGuestChanges: 1,
                alreadyPresentLocally: 0,
                conflictingGuestChanges: 0,
            });
    });

    it('recognizes a convergent account edit without staging duplicate guest operations', () => {
        const original = snapshot({ nutrition: { '2026-10-01': day('2026-10-01', 1800) } });
        const edited = snapshot({ nutrition: { '2026-10-01': day('2026-10-01', 2100) } });
        expect(compareKindeGuestBusinessWithLocalAccount(original, edited, edited, catalog))
            .toEqual({
                kind: 'local-no-collisions',
                independentGuestChanges: 0,
                alreadyPresentLocally: 1,
                conflictingGuestChanges: 0,
            });
    });

    it('does not classify independent account-only edits as guest replay candidates', () => {
        const original = snapshot({ profile: { height: '175' } });
        const account = snapshot({ profile: { height: '177' } });
        expect(compareKindeGuestBusinessWithLocalAccount(original, original, account, catalog))
            .toEqual({
                kind: 'local-no-collisions',
                independentGuestChanges: 0,
                alreadyPresentLocally: 0,
                conflictingGuestChanges: 0,
            });
    });

    it('fails closed on unprojected metadata even alongside unrelated guest additions', () => {
        const original = snapshot();
        const guest = snapshot({ history: [workout('new', '2026-12-01')] });
        const account = {
            ...original,
            pendingConflicts: { nutritionPlanning: { unexpected: 'unverified' } },
        } as unknown as UserData;
        expect(compareKindeGuestBusinessWithLocalAccount(original, guest, account, catalog))
            .toEqual({
                kind: 'unclassified',
                independentGuestChanges: 1,
                alreadyPresentLocally: 0,
                conflictingGuestChanges: 0,
            });
    });

    it('rejects duplicate entities and lossy normalization before offering any local count', () => {
        const original = snapshot({ history: [workout('duplicate', '2026-10-01')] });
        const changed = { ...original, history: [
            workout('duplicate', '2026-10-01'), workout('duplicate', '2026-11-01'),
        ] } as UserData;
        expect(() => compareKindeGuestBusinessWithLocalAccount(
            original, changed, original, catalog,
        )).toThrow(/non confrontabili senza perdita/);
    });
});
