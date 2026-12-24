import { describe, expect, it } from 'vitest';
import {
    CURRENT_DATA_SCHEMA, CURRENT_SYNC_PROTOCOL, FutureVersionError, LegacyVersionError, assertCurrentVersion, normalizeBackupRecord, normalizeLocalEnvelopeRecord,
} from '../../../src/lib/schemaEvolution';

describe('Schema evolution current-format boundaries', () => {
    it('keeps accepted current-format records detached from authenticated input', () => {
        const local = {
            version: 5, dataSchemaVersion: CURRENT_DATA_SCHEMA, syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
            data: { profile: { name: 'original' } }, pending: [{ seq: 1 }],
        };
        const normalizedLocal = normalizeLocalEnvelopeRecord(local);
        expect(normalizedLocal).toEqual(local);
        expect(normalizedLocal).not.toBe(local);
        expect(normalizedLocal.data).not.toBe(local.data);
        ((normalizedLocal.data as { profile: { name: string } }).profile).name = 'edited';
        expect(local.data.profile.name).toBe('original');

        const backup = { version: 3, dataSchemaVersion: CURRENT_DATA_SCHEMA,
            syncProtocolVersion: CURRENT_SYNC_PROTOCOL, userData: { profile: { name: 'original' } } };
        const normalizedBackup = normalizeBackupRecord(backup);
        expect(normalizedBackup).toEqual(backup);
        ((normalizedBackup.userData as { profile: { name: string } }).profile).name = 'edited';
        expect(backup.userData.profile.name).toBe('original');
    });

    it('rejects unsupported versions independently in local and backup containers', () => {
        for (const [normalize, version] of [
            [normalizeLocalEnvelopeRecord, 5],
            [normalizeBackupRecord, 3],
        ] as const) {
            const supported = {
                version,
                dataSchemaVersion: CURRENT_DATA_SCHEMA,
                syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
                payload: { value: 'unchanged' },
            };
            const cases = [
                { change: { version: version - 1 }, error: LegacyVersionError },
                { change: { version: version + 1 }, error: FutureVersionError },
                { change: { dataSchemaVersion: CURRENT_DATA_SCHEMA + 1 }, error: FutureVersionError },
                { change: { syncProtocolVersion: normalize === normalizeBackupRecord ? 5 : CURRENT_SYNC_PROTOCOL + 1 }, error: FutureVersionError },
                { change: { syncProtocolVersion: CURRENT_SYNC_PROTOCOL - 1 }, error: LegacyVersionError },
            ];
            for (const { change, error } of cases) {
                const original = { ...supported, ...change };
                const snapshot = structuredClone(original);
                expect(() => normalize(original)).toThrow(error);
                expect(original).toEqual(snapshot);
            }
        }
    });

    it('accepts P4 only as portable business backup metadata, not as a V5 envelope', () => {
        const backup = { version: 3, dataSchemaVersion: CURRENT_DATA_SCHEMA, syncProtocolVersion: 4, userData: {} };
        expect(normalizeBackupRecord(backup)).toEqual(backup);
        expect(() => normalizeLocalEnvelopeRecord({ ...backup, version: 5 })).toThrow(FutureVersionError);
    });

    it('refuses future and legacy current-only formats explicitly', () => {
        expect(() => assertCurrentVersion(2, 1, 'schema')).toThrow(FutureVersionError);
        expect(() => assertCurrentVersion(1, 2, 'schema')).toThrow(LegacyVersionError);
    });

    it('rejects pre-launch sync protocols instead of migrating them into the first real account baseline', () => {
        for (const protocolVersion of [1, 2]) {
            expect(() => normalizeLocalEnvelopeRecord({
                version: 5,
                dataSchemaVersion: CURRENT_DATA_SCHEMA,
                syncProtocolVersion: protocolVersion,
                owner: 'user:a',
                actorId: 'A',
                actorSeq: 0,
                clock: {},
                data: {},
                baseline: {},
                completeMonths: [],
                pending: [],
                syncMetaByDocument: {},
                revision: 0,
            })).toThrow(LegacyVersionError);

            expect(() => normalizeBackupRecord({
                format: 'logbook-backup',
                version: 3,
                dataSchemaVersion: CURRENT_DATA_SCHEMA,
                syncProtocolVersion: protocolVersion,
                type: 'backup',
                owner: 'user:a',
                userData: {},
            })).toThrow(LegacyVersionError);
        }
    });

    it('rejects pre-launch Local Envelope 4 even when the nested schema and sync protocol are current', () => {
        const obsolete = {
            version: 4,
            dataSchemaVersion: CURRENT_DATA_SCHEMA,
            syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
            owner: 'user:a', actorId: 'actor', actorSeq: 0, clock: {},
            data: {}, baseline: {}, completeMonths: [], pending: [],
            syncMetaByDocument: {}, revision: 0,
        };
        expect(() => normalizeLocalEnvelopeRecord(obsolete)).toThrow(LegacyVersionError);
        expect(obsolete.version).toBe(4);
    });
});
