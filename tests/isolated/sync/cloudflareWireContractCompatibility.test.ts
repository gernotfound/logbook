import { describe, expect, it } from 'vitest';
import { parseOnlineBatch } from '../../../cloudflare/api/online-session-contract.mjs';
import {
    CURRENT_BACKUP_SCHEMA, CURRENT_DATA_SCHEMA, CURRENT_LOCAL_ENVELOPE,
    CURRENT_SYNC_PROTOCOL, FutureVersionError, LegacyVersionError,
    normalizeBackupRecord, normalizeLocalEnvelopeRecord,
} from '../../../src/lib/schemaEvolution';
import { CloudCiphertextError, openOnlineCloudDocument, sealOnlineCloudDocument } from '../../../src/lib/sync/cloudDocumentCipher';

const owner = 'k_' + 'a'.repeat(43);
const accountKey = new Uint8Array(32).fill(37);

describe('versioned browser formats', () => {
    it('keeps the local envelope and backup dimensions independent of the cloud DTO', () => {
        const fields = { dataSchemaVersion: CURRENT_DATA_SCHEMA, syncProtocolVersion: CURRENT_SYNC_PROTOCOL };
        expect(normalizeLocalEnvelopeRecord({ version: CURRENT_LOCAL_ENVELOPE, ...fields }))
            .toMatchObject({ version: CURRENT_LOCAL_ENVELOPE, ...fields });
        expect(normalizeBackupRecord({ version: CURRENT_BACKUP_SCHEMA, ...fields }))
            .toMatchObject({ version: CURRENT_BACKUP_SCHEMA, ...fields });
        expect(() => normalizeLocalEnvelopeRecord({ version: CURRENT_LOCAL_ENVELOPE + 1, ...fields }))
            .toThrow(FutureVersionError);
        expect(() => normalizeBackupRecord({ version: CURRENT_BACKUP_SCHEMA + 1, ...fields }))
            .toThrow(FutureVersionError);
        expect(() => normalizeBackupRecord({ version: CURRENT_BACKUP_SCHEMA - 1, ...fields }))
            .toThrow(LegacyVersionError);
        expect(() => normalizeLocalEnvelopeRecord({ version: CURRENT_LOCAL_ENVELOPE, ...fields,
            syncProtocolVersion: CURRENT_SYNC_PROTOCOL + 1 })).toThrow(FutureVersionError);
        expect(() => normalizeBackupRecord({ version: CURRENT_BACKUP_SCHEMA, ...fields,
            dataSchemaVersion: CURRENT_DATA_SCHEMA + 1 })).toThrow(FutureVersionError);
    });
});

describe('online session candidate browser codec and Worker DTO agree', () => {
    it('authenticates the same complete ciphertext and rejects mismatched revision or old writer metadata', () => {
        const business = { profile: { height: '177' } };
        const document = sealOnlineCloudDocument(accountKey, owner, '', business, 8, 1);
        const batch = { batchId: 'online-wire-0001', sessionWitness: 'c'.repeat(64), expectedRevision: 7, expectedRecoveryGeneration: 2,
            expectedFenceEpoch: 5, consentRevision: 1, documents: [{ path: '', document }] };
        const parsed = parseOnlineBatch(batch);
        expect(JSON.stringify(parsed)).not.toContain('"height"');
        expect(openOnlineCloudDocument(accountKey, owner, '', parsed.documents[0].document, 8, 1)).toEqual(business);
        expect(() => parseOnlineBatch({ ...batch, expectedRevision: 6 })).toThrow();
        expect(() => parseOnlineBatch({ ...batch, unexpected: true })).toThrow();
        for (const [path, value] of [
            ['_schemaVersion', CURRENT_DATA_SCHEMA + 1], ['profile', { height: '177' }],
        ] as const) {
            const altered = { ...document, [path]: value };
            expect(() => parseOnlineBatch({ ...batch, documents: [{ path: '', document: altered }] })).toThrow();
            expect(() => openOnlineCloudDocument(accountKey, owner, '', altered, 8, 1)).toThrow(CloudCiphertextError);
        }
    });
});
