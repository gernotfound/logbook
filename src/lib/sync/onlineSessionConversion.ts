import { z } from 'zod';
import { readCompleteOnlineSnapshot } from './onlineSessionRefresh';
import { withOnlineSaveLock, type OnlineSessionScope, type OnlineSessionRefreshTransport } from './onlineSessionLocal';

type ActivationScope = {
    conversionId: string; expectedRevision: 0; expectedFenceEpoch: number;
    consentRevision: number; expectedRecoveryGeneration: number; sessionWitness: string;
    documentCount: 0;
};
export type OnlineActivationTransport = {
    protocolStatus: (query: { expectedRecoveryGeneration: number }, csrfToken: string) => Promise<unknown>;
    finishConversion: (query: ActivationScope, csrfToken: string) => Promise<unknown>;
};
const safeInt = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const statusSchema = z.strictObject({
    uid: z.string(), writeProtocol: z.union([z.literal(3), z.literal(4)]), revision: safeInt,
    fenceEpoch: safeInt.min(1), consentRevision: safeInt.min(1), recoveryGeneration: safeInt.min(1),
});
const finishResult = z.strictObject({
    outcome: z.literal('committed'), conversionId: z.string(), committedRevision: z.literal(1),
    currentRevision: safeInt.min(1), documentCount: z.literal(0), recoveryGeneration: safeInt.min(1),
});
function check(scope: OnlineSessionScope) {
    if (!scope.current() || !scope.online()) throw new Error('Attivazione archivio account sospesa.');
}
export async function observeOnlineWriteProtocol(scope: OnlineSessionScope, transport: OnlineActivationTransport) {
    check(scope);
    const status = statusSchema.parse(await transport.protocolStatus({
        expectedRecoveryGeneration: scope.recoveryGeneration,
    }, scope.csrfToken));
    check(scope);
    if (status.uid !== scope.uid || status.fenceEpoch !== scope.fenceEpoch
        || status.consentRevision !== scope.consentRevision || status.recoveryGeneration !== scope.recoveryGeneration) {
        throw new Error('Contesto attivazione account non verificato.');
    }
    return status;
}

/** Start the new writer only on a verified empty destination. The server
 * independently checks absence of old data in the activation transaction.
 * No legacy scan, ciphertext conversion or migration evidence is needed. */
export function activateFreshOnlineAccount(
    scope: OnlineSessionScope, accountKey: Uint8Array,
    transport: OnlineActivationTransport & OnlineSessionRefreshTransport,
) {
    return withOnlineSaveLock(scope, async () => {
        if (!(accountKey instanceof Uint8Array) || accountKey.length !== 32) throw new Error('Chiave account non valida.');
        const status = await observeOnlineWriteProtocol(scope, transport);
        if (status.writeProtocol === 4) {
            const snapshot = await readCompleteOnlineSnapshot(scope, accountKey, transport);
            if (snapshot.revision !== 1 || snapshot.documents.length) throw new Error('Destinazione account non nuova.');
            return;
        }
        if (status.revision !== 0) throw new Error('Destinazione account non nuova.');
        const query: ActivationScope = {
            conversionId: Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join(''),
            expectedRevision: 0, expectedFenceEpoch: scope.fenceEpoch,
            consentRevision: scope.consentRevision, expectedRecoveryGeneration: scope.recoveryGeneration,
            sessionWitness: scope.sessionWitness, documentCount: 0,
        };
        let response: unknown;
        check(scope);
        try {
            response = await transport.finishConversion(query, scope.csrfToken);
        } catch (error) {
            const observed = await observeOnlineWriteProtocol(scope, transport);
            if (observed.writeProtocol === 3 && observed.revision !== 0) throw error;
            check(scope);
            response = await transport.finishConversion(query, scope.csrfToken);
        }
        check(scope);
        const receipt = finishResult.parse(response);
        if (receipt.conversionId !== query.conversionId || receipt.currentRevision !== 1
            || receipt.recoveryGeneration !== scope.recoveryGeneration) throw new Error('Attivazione account non verificata.');
        const snapshot = await readCompleteOnlineSnapshot(scope, accountKey, transport);
        if (snapshot.revision !== 1 || snapshot.documents.length) throw new Error('Destinazione account non nuova.');
        check(scope);
    });
}
