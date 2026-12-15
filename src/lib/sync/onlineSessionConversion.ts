import { z } from 'zod';
import { openCloudDocument, prepareOnlineCloudConversion, type SealedCloudDocument, type SealedOnlineCloudDocument } from './cloudDocumentCipher';
import { normalizeRemote } from './cloudMergeEngine';
import { assertCloudBusinessPreserved } from './cloudBusinessIntegrity';
import type { CloudReplicaCompleteScan } from './cloudReplicaTransport';
import { archiveProofDigest } from './archiveProofDigest';
import { readCompleteOnlineSnapshot, withOnlineSaveLock, type OnlineSessionScope, type OnlineSessionRefreshTransport } from './onlineSessionLocal';

type ConversionScope = {
    conversionId: string; expectedRevision: number; expectedFenceEpoch: number;
    consentRevision: number; expectedRecoveryGeneration: number; sessionWitness: string;
};
type Stage = ConversionScope & {
    path: string; sourceRevision: number; sourceDocument: SealedCloudDocument; document: SealedOnlineCloudDocument;
};
type Finish = ConversionScope & { documentCount: number };
export type OnlineConversionTransport = {
    protocolStatus: (query: { expectedRecoveryGeneration: number }, csrfToken: string) => Promise<unknown>;
    stageConversion: (entry: Stage, csrfToken: string) => Promise<unknown>;
    finishConversion: (query: Finish, csrfToken: string) => Promise<unknown>;
};
const safeInt = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const statusSchema = z.strictObject({
    uid: z.string(), writeProtocol: z.union([z.literal(3), z.literal(4)]), revision: safeInt,
    fenceEpoch: safeInt.min(1), consentRevision: safeInt.min(1), recoveryGeneration: safeInt.min(1),
});
const stageResult = z.strictObject({ outcome: z.literal('staged'), conversionId: z.string(), path: z.string() });
const finishResult = z.strictObject({
    outcome: z.literal('committed'), conversionId: z.string(), committedRevision: safeInt.min(1),
    currentRevision: safeInt.min(1), documentCount: safeInt.max(8192), recoveryGeneration: safeInt.min(1),
});
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;

function check(scope: OnlineSessionScope) {
    if (!scope.current() || !scope.online()) throw new Error('Conversione account sospesa: copia originale conservata.');
}
export async function observeOnlineWriteProtocol(scope: OnlineSessionScope, transport: OnlineConversionTransport) {
    check(scope);
    const status = statusSchema.parse(await transport.protocolStatus({
        expectedRecoveryGeneration: scope.recoveryGeneration,
    }, scope.csrfToken));
    check(scope);
    if (status.uid !== scope.uid || status.fenceEpoch !== scope.fenceEpoch
        || status.consentRevision !== scope.consentRevision || status.recoveryGeneration !== scope.recoveryGeneration) {
        throw new Error('Contesto conversione account non verificato.');
    }
    return status;
}

/**
 * No ordinary P3 writer or local journal is called here. A complete pinned
 * source scan is authenticated and validated before the first preparation
 * request. Each staged ciphertext is equivalent to its source; only finish
 * switches authority. A different session starts from the actual server
 * state, never replays a previous session's business journal.
 */
export function convertOnlineCloudArchive(
    scope: OnlineSessionScope, accountKey: Uint8Array,
    transport: OnlineConversionTransport & OnlineSessionRefreshTransport,
    scanLegacy: (maxBytes: number) => Promise<CloudReplicaCompleteScan>,
    options: { pristineOnly?: boolean } = {},
) {
    return withOnlineSaveLock(scope, async () => {
        if (!(accountKey instanceof Uint8Array) || accountKey.length !== 32) throw new Error('Chiave account non valida.');
        const status = await observeOnlineWriteProtocol(scope, transport);
        if (status.writeProtocol === 4) return { kind: 'already-online' as const, revision: status.revision };
        if (options.pristineOnly && status.revision !== 0) throw new Error('Account non nuovo: trasferimento ospite sospeso.');
        if (status.revision >= Number.MAX_SAFE_INTEGER) throw new Error('Revisione archivio fuori limite.');
        const source = await scanLegacy(MAX_ARCHIVE_BYTES);
        check(scope);
        if (source.revision !== status.revision || source.fenceEpoch !== scope.fenceEpoch
            || source.consentRevision !== scope.consentRevision || source.recoveryGeneration !== scope.recoveryGeneration
            || (options.pristineOnly && source.documents.length !== 0)
            || source.documents.length > 8192 || (source.documents.length > 0 && source.documents[0].path !== '')) {
            throw new Error('Archivio cloud precedente non verificato.');
        }
        let last: string | null = null;
        let oldBytes = 0;
        const encoder = new TextEncoder();
        const historyIds = new Set<string>();
        // Validate the full source before any stage, including cross-month
        // duplicates that a tolerant business parser could otherwise drop.
        for (const row of source.documents) {
            check(scope);
            if ((last !== null && row.path <= last) || !Number.isSafeInteger(row.revision)
                || row.revision < 1 || row.revision > source.revision) throw new Error('Pagina conversione non valida.');
            last = row.path;
            oldBytes += encoder.encode(JSON.stringify(row.document)).byteLength;
            if (oldBytes > MAX_ARCHIVE_BYTES) throw new Error('Archivio oltre il limite di conversione.');
            const decoded = openCloudDocument(accountKey, scope.uid, row.path, row.document);
            if (decoded.sync.writer?.consentRevision !== scope.consentRevision) throw new Error('Generazione precedente non verificata.');
            assertCloudBusinessPreserved(row.path, decoded.business, normalizeRemote(row.path, decoded.business));
            if (row.path.startsWith('history_months/')) {
                for (const id of Object.keys(decoded.business)) {
                    if (historyIds.has(id)) throw new Error('Allenamento duplicato: archivio originale conservato.');
                    historyIds.add(id);
                }
            }
        }
        const conversion: ConversionScope = {
            conversionId: Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join(''),
            expectedRevision: source.revision, expectedFenceEpoch: scope.fenceEpoch,
            consentRevision: scope.consentRevision, expectedRecoveryGeneration: scope.recoveryGeneration,
            sessionWitness: scope.sessionWitness,
        };
        let newBytes = 0;
        const ciphertextDigests = new Map<string, string>();
        for (const row of source.documents) {
            check(scope);
            const prepared = prepareOnlineCloudConversion(accountKey, scope.uid, row.path, row.document,
                source.revision + 1, scope.consentRevision);
            const bytes = encoder.encode(JSON.stringify(prepared.document));
            newBytes += bytes.byteLength;
            if (newBytes > MAX_ARCHIVE_BYTES) throw new Error('Archivio oltre il limite di conversione.');
            const digest = await archiveProofDigest(bytes);
            check(scope);
            const reply = stageResult.parse(await transport.stageConversion({
                ...conversion, path: row.path, sourceRevision: row.revision,
                sourceDocument: prepared.legacy, document: prepared.document,
            }, scope.csrfToken));
            check(scope);
            if (reply.conversionId !== conversion.conversionId || reply.path !== row.path) {
                throw new Error('Preparazione conversione non confermata.');
            }
            ciphertextDigests.set(row.path, digest);
        }
        const query = { ...conversion, documentCount: source.documents.length };
        let response: unknown;
        check(scope);
        try {
            response = await transport.finishConversion(query, scope.csrfToken);
        } catch (error) {
            // A lost response can conceal an already committed switch. Read
            // protocol/head first, then reconcile only the exact attempt.
            const observed = await observeOnlineWriteProtocol(scope, transport);
            if (observed.writeProtocol === 3 && observed.revision !== source.revision) throw error;
            check(scope);
            response = await transport.finishConversion(query, scope.csrfToken);
        }
        check(scope);
        const receipt = finishResult.parse(response);
        if (receipt.conversionId !== conversion.conversionId || receipt.committedRevision !== source.revision + 1
            || receipt.currentRevision < receipt.committedRevision || receipt.documentCount !== source.documents.length
            || receipt.recoveryGeneration !== scope.recoveryGeneration) throw new Error('Ricevuta conversione non verificata.');
        const snapshot = await readCompleteOnlineSnapshot(scope, accountKey, transport);
        if (snapshot.revision < receipt.currentRevision
            || (snapshot.revision === receipt.committedRevision && snapshot.documents.length !== source.documents.length)) {
            throw new Error('Rilettura conversione non verificata.');
        }
        // Later committed edits may supersede a converted document. Never
        // install the old conversion snapshot over them; unchanged converted
        // rows must still match the exact bytes prepared by this attempt.
        for (const [path, digest] of ciphertextDigests) {
            const document = snapshot.ciphertextByPath.get(path);
            if (!document || document._sync.revision < receipt.committedRevision) throw new Error('Documento convertito mancante.');
            if (document._sync.revision === receipt.committedRevision
                && await archiveProofDigest(encoder.encode(JSON.stringify(document))) !== digest) {
                throw new Error('Documento convertito non equivalente.');
            }
            check(scope);
        }
        return { kind: 'converted' as const, revision: snapshot.revision };
    });
}
