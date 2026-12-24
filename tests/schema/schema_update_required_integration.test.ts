import { beforeEach, describe, expect, it } from 'vitest';
import { useAppStore } from '../../src/store/useAppStore';
import { CURRENT_DATA_SCHEMA, CURRENT_LOCAL_ENVELOPE, CURRENT_SYNC_PROTOCOL, FutureVersionError, normalizeLocalEnvelopeRecord } from '../../src/lib/schemaEvolution';
import { requiredUpdateRecoveryRegistry } from '../../src/lib/sync/requiredUpdateRecovery';

const envelope = (changes: Record<string, unknown>) => ({
    version: CURRENT_LOCAL_ENVELOPE, dataSchemaVersion: CURRENT_DATA_SCHEMA,
    syncProtocolVersion: CURRENT_SYNC_PROTOCOL, ...changes,
});

describe('runtime update-required compatibility signal', () => {
    beforeEach(() => {
        useAppStore.setState({
            compatibilityStatus: 'ok',
            compatibilityError: null,
            saveError: null,
            syncing: false,
            syncHealth: 'synced',
            localPersistenceBlocked: false,
        });
    });

    it('enters fail-closed state for a future local data schema', () => {
        expect(() => normalizeLocalEnvelopeRecord(envelope({ dataSchemaVersion: CURRENT_DATA_SCHEMA + 1 }))).toThrow(FutureVersionError);

        expect(useAppStore.getState().compatibilityStatus).toBe('update-required');
        expect(useAppStore.getState().compatibilityError).toContain('aggiorna TheLogBook');
    });

    it('blocks the transition before session invalidation when volatile recovery fails', () => {
        const unregister = requiredUpdateRecoveryRegistry.register(() => {
            throw new Error('quota');
        });
        try {
            expect(() => normalizeLocalEnvelopeRecord(envelope({ dataSchemaVersion: CURRENT_DATA_SCHEMA + 1 }))).toThrow(FutureVersionError);

            expect(useAppStore.getState().compatibilityStatus).toBe('ok');
            expect(useAppStore.getState().localPersistenceBlocked).toBe(true);
            expect(useAppStore.getState().saveError).toContain('ricaricamento è bloccato');
        } finally {
            unregister();
        }
    });

    it('also enters fail-closed state for a future local sync protocol', () => {
        expect(() => normalizeLocalEnvelopeRecord(envelope({ syncProtocolVersion: CURRENT_SYNC_PROTOCOL + 1 }))).toThrow(FutureVersionError);

        expect(useAppStore.getState().compatibilityStatus).toBe('update-required');
        expect(useAppStore.getState().compatibilityError).toContain('sync protocol');
    });
});
