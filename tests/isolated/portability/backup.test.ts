import { describe, expect, it } from 'vitest';
import { createBackup, createShareBackup, decodeShareImport, prepareShareImport, verifyBackupBusiness } from '../../../src/lib/backup';
import { UserDataSchema } from '../../../src/lib/schema';
import {
    CURRENT_BACKUP_SCHEMA,
    CURRENT_DATA_SCHEMA,
    CURRENT_SYNC_PROTOCOL,
    FutureVersionError,
    LegacyVersionError,
} from '../../../src/lib/schemaEvolution';
import type { UserData } from '../../../src/types';
const parse = (value: unknown) => UserDataSchema.parse(value) as unknown as UserData;

describe('versioned backup and share import', () => {
    it('round-trips the current representative business fields and all independent version dimensions', () => {
        const data = parse({ profile: { height: 180 }, customFoods: [{ id: 0, name: 'A' }], activeCycleId: 'c',
            activePains: ['knee'], nutritionPlanningOrigin: 'user-edited', pendingConflicts: { nutritionPlanning: { onDaysCount: 0 } },
            catalogOverrides: { foods: { '0': { name: 'Override' } }, hiddenFoodIds: ['x'] }, extension: { flag: true },
            history: Array.from({ length: 24 }, (_, index) => ({ id: 'h' + index, date: (2024 + Math.floor(index / 12)) + '-' + String(index % 12 + 1).padStart(2, '0') + '-01' })) });
        const backup = JSON.parse(JSON.stringify(createBackup(data, 'user:A', { scope: 'cloud-and-device', months: [] }, { device: { workout: 'draft' } })));
        const restored = verifyBackupBusiness(backup);
        expect(backup).toMatchObject({
            format: 'logbook-backup',
            version: CURRENT_BACKUP_SCHEMA,
            dataSchemaVersion: CURRENT_DATA_SCHEMA,
            syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
            type: 'backup',
        });
        expect(backup.userData).toEqual(JSON.parse(JSON.stringify(data)));
        expect(restored).toEqual(parse(data));
        expect(backup.recovery.device.workout).toBe('draft');
        expect(restored.history).toHaveLength(24);
    });

    it('rejects pre-M1 backup formats instead of inventing migrations', () => {
        const legacyV1 = { format: 'logbook-backup', version: 1, type: 'backup', userData: {} };
        const legacyV2 = { format: 'logbook-backup', version: 2, type: 'backup', userData: {} };
        expect(() => decodeShareImport(legacyV1)).toThrow(LegacyVersionError);
        expect(() => decodeShareImport(legacyV2)).toThrow(LegacyVersionError);
    });

    it('rejects pre-launch sync protocols in an otherwise current backup container', () => {
        const base = createBackup(parse({}), 'guest') as any;
        for (const syncProtocolVersion of [1, 2]) {
            expect(() => decodeShareImport({ ...base, syncProtocolVersion })).toThrow(LegacyVersionError);
        }
    });

    it('rejects unknown future backup/data/sync dimensions', () => {
        const base = createBackup(parse({}), 'guest') as any;
        expect(() => decodeShareImport({ ...base, version: CURRENT_BACKUP_SCHEMA + 1 })).toThrow(FutureVersionError);
        expect(() => decodeShareImport({
            ...base,
            version: CURRENT_BACKUP_SCHEMA + 1,
            format: 'logbook-backup-vNext',
        })).toThrow(FutureVersionError);
        expect(() => decodeShareImport({ ...base, dataSchemaVersion: CURRENT_DATA_SCHEMA + 1 })).toThrow(FutureVersionError);
        expect(() => decodeShareImport({ ...base, syncProtocolVersion: 5 })).toThrow(FutureVersionError);
    });

    it('never imports a diary backup, whatever its owner, protocol or coverage', () => {
        const data = parse({ library: [{ id: 'own', name: 'Squat' }] });
        for (const owner of ['guest', 'user:A', null]) {
            for (const protocol of [CURRENT_SYNC_PROTOCOL, 4] as const) {
                const payload = createBackup(data, owner, { scope: 'cloud-and-device', months: [] }, undefined, protocol);
                expect(() => decodeShareImport(payload)).toThrow('non può essere importato');
            }
        }
    });

    it('keeps guest share on protocol 3 and accepts account share on protocol 4', () => {
        const data = parse({ library: [{ id: 'shared', name: 'Squat', isDefault: false }] });
        const guestShare = createShareBackup({ library: data.library });
        const accountShare = createShareBackup({ library: data.library }, 4);
        expect(guestShare).toMatchObject({ type: 'share', owner: null, syncProtocolVersion: CURRENT_SYNC_PROTOCOL });
        expect(accountShare).toMatchObject({ type: 'share', owner: null, syncProtocolVersion: 4 });
        expect(guestShare.recovery).toBeUndefined();
        expect(accountShare.recovery).toBeUndefined();
        expect(decodeShareImport(guestShare).library).toEqual(data.library);
        expect(decodeShareImport(accountShare).library).toEqual(data.library);
    });

    it.each<[string, object, string]>([
        ['a collection that is not a list', { library: {} }, 'library: atteso un elenco'],
        ['an entry without an ID', { customFoods: [{ name: 'lost' }] }, 'customFoods: identificativo non valido'],
        ['an entry that is not a record', { routines: [null] }, 'routines: identificativo non valido'],
        ['the same ID twice', { library: [{ id: 'a' }, { id: 'a' }] }, 'library: identificativo duplicato a'],
        ['a workout without a date', { history: [{ id: 'w', exercises: [] }] }, 'history.w'],
        ['the same set twice in a workout', { history: [{ id: 'w', date: '2026-09-01', exercises: [{ id: 'e', exId: 'x', sets: [{ id: 's' }, { id: 's' }] }] }] }, 'history.w'],
        ['a routine without a list', { routines: [{ id: 'r', exercises: {} }] }, 'routines.0.exercises: atteso un elenco'],
        ['a damaged exercise in a routine', { routines: [{ id: 'r', exercises: [null] }] }, 'routines.0.exercises: elemento'],
        ['a routine exercise without an ID', { routines: [{ id: 'r', exercises: [{}] }] }, 'routines.0.exercises: esercizio'],
        ['the same exercise twice in a routine', { routines: [{ id: 'r', exercises: [{ exId: 'x' }, { exId: 'x' }] }] }, 'routines.0.exercises: identificativo duplicato x'],
        ['a cycle without a list', { trainingCycles: [{ id: 'c', routines: {} }] }, 'trainingCycles.0.routines: atteso un elenco'],
        ['a damaged routine in a cycle', { trainingCycles: [{ id: 'c', routines: [null] }] }, 'trainingCycles.0.routines: elemento'],
        ['a cycle routine without an ID', { trainingCycles: [{ id: 'c', routines: [{}] }] }, 'trainingCycles.0.routines: routine'],
        ['the same routine twice in a cycle', { trainingCycles: [{ id: 'c', routines: [{ routineId: 'r' }, { routineId: 'r' }] }] }, 'trainingCycles.0.routines: identificativo duplicato r'],
        ['a profile that is a list', { profile: [] }, 'profile: atteso un oggetto'],
        ['a day that does not exist', { nutrition: { '2026-02-30': { date: '2026-02-30' } } }, 'Giornata nutrizione non valida o incoerente: 2026-02-30'],
        ['a day under another date', { nutrition: { '2026-09-01': { date: '2026-09-02' } } }, 'Giornata nutrizione non valida o incoerente: 2026-09-01'],
        ['the same meal twice', { nutrition: { '2026-09-01': { date: '2026-09-01', meals: [{ id: 'm' }, { id: 'm' }] } } }, 'nutrition.2026-09-01.meals: identificativo duplicato m'],
        ['an intake of no supplement', { nutrition: { '2026-09-01': { date: '2026-09-01', supplementsIntake: [{ id: 'i' }] } } }, 'integratore senza identificativo valido'],
    ])('refuses %s, in an export and in a shared file, and says where', (_name, userData, message) => {
        const damaged = { ...createBackup(parse({}), 'guest'), userData } as unknown as Parameters<typeof verifyBackupBusiness>[0];
        expect(() => verifyBackupBusiness(damaged)).toThrow(message);
        expect(() => decodeShareImport({ ...damaged, owner: null, type: 'share' })).toThrow(message);
    });

    it.each<[string, unknown]>([
        ['a list', []], ['nothing', null], ['text', 'logbook-backup'],
        ['another format', { ...createShareBackup(parse({})), format: 'other' }], ['another type', { ...createShareBackup(parse({})), type: 'other' }],
    ])('does not import %s', (_name, payload) => {
        expect(() => decodeShareImport(payload)).toThrow('non valido o non supportato');
    });

    it('accepts a current-version share while selecting only shareable collections', () => {
        const base = createBackup(parse({}), null) as any;
        const payload = {
            ...base,
            type: 'share',
            userData: {
                library: [{ id: 'ex-1', name: 'A' }],
                routines: [{ id: 'r-1', name: 'R', exercises: [] }],
                trainingCycles: [],
                profile: { height: 999 },
            },
        };
        expect(decodeShareImport(payload)).toEqual({
            library: payload.userData.library,
            routines: payload.userData.routines,
            trainingCycles: [],
        });
    });

    it('adds missing shared items, keeps the local ones and leaves both inputs and other data untouched', () => {
        const current = parse({ profile: { height: '170' }, library: [{ id: 'same', name: 'local' }],
            history: [{ id: 'h', date: '2026-09-01' }] });
        const incoming = { library: [{ id: 'same', name: 'incoming' }, { id: 'new', name: 'new' }],
            routines: [{ id: 'routine', name: 'Scheda', exercises: [] }] };
        const beforeCurrent = structuredClone(current);
        const beforeIncoming = structuredClone(incoming);
        const result = prepareShareImport(current, incoming);
        expect(result.data.library?.map(item => item.name)).toEqual(['local', 'new']);
        expect(result.data.routines?.map(item => item.id)).toEqual(['routine']);
        expect(result.data).toMatchObject({ profile: { height: '170' }, history: [{ id: 'h' }] });
        expect(result.collisions).toBe(1);
        expect(current).toEqual(beforeCurrent);
        expect(incoming).toEqual(beforeIncoming);
    });

    it('rejects an export whose nutrition totals cannot be represented', () => {
        const payload = { ...createBackup(parse({}), 'guest'), userData: { nutrition: { '2026-09-01': {
            date: '2026-09-01', meals: [{ id: 'overflow', name: 'Pasto', quantity: 2, baseQty: 1, kcal: Number.MAX_VALUE }],
        } } } } as any;
        expect(() => verifyBackupBusiness(payload)).toThrow('Totali nutrizionali non rappresentabili');
    });
});

describe('lossless file boundary', () => {
    it.each([
        { extraBusiness: { value: 'preserve' } },
        { nutrition: { '2026-09-01': { date: '2026-09-01', kcal: 'damaged' } } },
        { nutrition: { '2026-09-01': { date: '2026-09-01', cardioSessions: [{ id: 'cardio', modality: 'invalid', durationMinutes: 20 }] } } },
        { activeWorkout: { id: 'active', exercises: [], readiness: { capturedAt: 1, energy: 99 } } },
    ])('rejects a lossy export without changing the source: %j', incoming => {
        const payload = { ...createBackup(parse({}), 'guest'), userData: incoming } as any;
        const before = structuredClone(payload);
        expect(() => verifyBackupBusiness(payload)).toThrow('dati non conservabili senza perdita');
        expect(payload).toEqual(before);
    });

    it('checks the raw active workout before its parser can strip nested fields', () => {
        const payload = { ...createBackup(parse({}), 'guest'), userData: {
            activeWorkout: { id: 'active', exercises: [{
                id: 'instance', exId: 'exercise', sets: [{ id: 'set', kg: '50', reps: '8',
                    segments: [{ id: 'segment', kg: '40', reps: '6', extraBusiness: 'preserve' }],
                }],
            }] },
        } } as any;
        const before = structuredClone(payload);
        expect(() => verifyBackupBusiness(payload)).toThrow('dati non conservabili senza perdita');
        expect(payload).toEqual(before);
    });

    it('rejects loss in a selected share collection while ignoring non-share business fields', () => {
        const payload = { ...createBackup(parse({}), null), type: 'share', userData: {
            routines: [{ id: 'routine', exercises: [{ exId: 'exercise',
                progressionContract: { role: 'primary', extraBusiness: 'preserve' },
            }] }],
            profile: { height: 'not selected' },
        } };
        expect(() => decodeShareImport(payload)).toThrow('dati non conservabili senza perdita');
    });

    it('validates incoming values even when a local collision would hide the fallback', () => {
        const current = parse({ library: [{ id: 'same', name: 'local' }] });
        const payload = { ...createShareBackup(current), userData: {
            library: [{ id: 'same', name: { lost: 'incoming' } }],
        } };
        expect(() => decodeShareImport(payload)).toThrow('dati non conservabili senza perdita');
    });
});
