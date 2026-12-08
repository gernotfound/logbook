import { BACKEND_API_ORIGIN as ACCOUNT_DELETION_API_ORIGIN } from '../../../../src/lib/backendApi';
import { ensureAppCheck } from '../../../../src/lib/firebase';
import { assertDeletionDeadlineActive, withDeletionDeadline } from '../../../../src/lib/deletionDeadline';
import { type AccountDeletionMarker } from '../../../../src/lib/sync/accountGate';

// App Check and HTTP request/response boundary. Durable acknowledgement,
// owner validation and local cleanup remain with the account orchestrator.
export type ServerDeletionStatus = {
    uid: string;
    status: 'requested' | 'deleting' | 'verifying' | 'complete' | 'failed';
    attempts?: number;
    retryable?: boolean;
    error?: string;
};

export const ACCOUNT_DELETION_HTTP_TIMEOUT_MS = 7500;

export class AccountDeletionRequestTimeoutError extends Error {
    constructor() {
        super('Il server di cancellazione non ha risposto entro il limite interattivo.');
        this.name = 'AccountDeletionRequestTimeoutError';
    }
}

export class AccountDeletionReceiptNotFoundError extends Error {
    constructor(readonly uid?: string) {
        super('La ricevuta locale non è più riconosciuta dal server. La copia locale resta conservata: senza una nuova prova attendibile del completamento non verrà cancellata.');
        this.name = 'AccountDeletionReceiptNotFoundError';
    }
}

function accountDeletionUrl(): string {
    if (!ACCOUNT_DELETION_API_ORIGIN) throw new Error('Backend cancellazione account non configurato.');
    return ACCOUNT_DELETION_API_ORIGIN + '/api/account-deletion';
}

export async function appCheckToken(): Promise<string> {
    try {
        await ensureAppCheck();
        const { getLimitedUseAppCheckToken } = await import('../../../../src/lib/appCheck');
        const token = await getLimitedUseAppCheckToken();
        if (!token) throw new Error('Token App Check limited-use assente.');
        return token;
    } catch (error) {
        throw new Error('Verifica App Check non disponibile. Cancellazione non avviata.', { cause: error });
    }
}

const VALID_DELETION_STATUSES = new Set<string>(['requested', 'deleting', 'verifying', 'complete', 'failed']);

function isDeletionStatusForOwner(body: Record<string, unknown>, uid: string): body is Record<string, unknown> & ServerDeletionStatus {
    return body.uid === uid && typeof body.status === 'string' && VALID_DELETION_STATUSES.has(body.status);
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
    try {
        const body: unknown = await response.json();
        return body !== null && typeof body === 'object' && !Array.isArray(body)
            ? body as Record<string, unknown> : {};
    } catch {
        return {};
    }
}

export async function requestServerDeletion(marker: AccountDeletionMarker, idToken: string, appToken: string): Promise<void> {
    const { response, body } = await withDeletionDeadline(async signal => {
        const response = await fetch(accountDeletionUrl(), {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${idToken}`,
                'x-firebase-appcheck': appToken,
            },
            body: JSON.stringify({ receiptToken: marker.receiptToken }),
            cache: 'no-store',
            signal,
        });
        assertDeletionDeadlineActive(signal);
        const body = await readJson(response);
        assertDeletionDeadlineActive(signal);
        return { response, body };
    }, ACCOUNT_DELETION_HTTP_TIMEOUT_MS, () => new AccountDeletionRequestTimeoutError());
    if (!response.ok) {
        const message = typeof body?.error === 'string' ? body.error : 'Impossibile avviare la cancellazione account.';
        throw new Error(message);
    }
    // HTTP success alone is not proof that the trusted backend accepted this
    // owner's durable receipt. Preserve the marker for reconciliation on an
    // unexpected or unparseable response rather than recording a false ACK.
    if ((response.status !== 200 && response.status !== 202)
        || !isDeletionStatusForOwner(body, marker.uid)) {
        throw new Error('Conferma della cancellazione non verificabile. La ricevuta locale resta conservata per il recupero.');
    }
}

export async function fetchAccountDeletionStatus(marker: AccountDeletionMarker, timeoutMs = ACCOUNT_DELETION_HTTP_TIMEOUT_MS): Promise<ServerDeletionStatus> {
    if (!marker.receiptToken) throw new Error('Cancellazione in sospeso senza ricevuta server. Riprendi l’operazione dalle impostazioni.');
    const { response, body } = await withDeletionDeadline(async signal => {
        const token = await appCheckToken();
        assertDeletionDeadlineActive(signal);
        const response = await fetch(accountDeletionUrl(), {
            method: 'GET',
            headers: {
                'x-firebase-appcheck': token,
                'x-account-deletion-uid': marker.uid,
                'x-account-deletion-receipt': marker.receiptToken!,
            },
            cache: 'no-store',
            signal,
        });
        assertDeletionDeadlineActive(signal);
        const body = await readJson(response);
        assertDeletionDeadlineActive(signal);
        return { response, body };
    }, timeoutMs, () => new AccountDeletionRequestTimeoutError());
    if (response.status === 404) throw new AccountDeletionReceiptNotFoundError(marker.uid);
    if (!response.ok) {
        throw new Error(typeof body.error === 'string'
            ? body.error
            : 'Impossibile verificare lo stato della cancellazione. Copia locale conservata.');
    }
    // A server receipt authorizes cleanup only for its exact owner.
    if (!isDeletionStatusForOwner(body, marker.uid)) {
        throw new Error('Stato della cancellazione non coerente con l’account richiesto. Copia locale conservata.');
    }
    return body;
}

