import { KindeCandidateBoundaryError } from './kindeCandidateClient';

export interface KindeCandidateRightsScan {
    recoveryGeneration: number;
    revision: number;
    fenceEpoch: number;
    consentRevision: number;
    documents: Array<{ path: string; revision: number; document: unknown }>;
}

export interface KindeCandidateRightsDocument {
    business: Record<string, unknown>;
    sync: { protocolVersion: 4; revision: number; consentRevision: number };
    dataSchemaVersion: number;
}

/** A complete scan whose documents were all opened with the account key. */
export interface KindeCandidateRightsCheckpoint {
    recoveryGeneration: number;
    revision: number;
    fenceEpoch: number;
    consentRevision: number;
    documents: Map<string, KindeCandidateRightsDocument>;
}

const SCAN_PAGE_SIZE = 8;
const MAX_SCAN_PAGES = 1024;
const MAX_EXPORT_SCAN_BYTES = 64 * 1024 * 1024;
// The Worker accepts at most eight documents of 950 KB per read/page.
// Bound response memory without rejecting a legitimate maximum-size page.
const MAX_ENVELOPE_BYTES = 950_000;
const MAX_PAGE_METADATA_BYTES = 16_384;
const MAX_DOCUMENT_RESPONSE_BYTES = SCAN_PAGE_SIZE * MAX_ENVELOPE_BYTES + MAX_PAGE_METADATA_BYTES;
const MAX_RESPONSE_CHUNKS = 32_768;
const CLOUD_REQUEST_TIMEOUT_MS = 15_000;
const DOCUMENT_PATH = /^(?:(?:history_months|nutrition_months)\/\d{4}-(?:0[1-9]|1[0-2]))?$/;

/**
 * Bound every response before JSON allocation. A failed or partial read is
 * never evidence of an empty account.
 */
async function readBoundedResponse(response: Response, maxBytes: number): Promise<{ value: unknown; bytes: number }> {
    const declared = response.headers.get('content-length');
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)
        || response.body === null) {
        throw new KindeCandidateBoundaryError(0);
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    let complete = false;
    try {
        for (let index = 0; index < MAX_RESPONSE_CHUNKS; index += 1) {
            const { value, done } = await reader.read();
            if (done) {
                complete = true;
                break;
            }
            if (!ArrayBuffer.isView(value) || value.BYTES_PER_ELEMENT !== 1) {
                throw new KindeCandidateBoundaryError(0);
            }
            length += value.byteLength;
            if (length > maxBytes) throw new KindeCandidateBoundaryError(0);
            chunks.push(new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice());
        }
        if (!complete) throw new KindeCandidateBoundaryError(0);
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return { value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown, bytes: length };
    } catch {
        throw new KindeCandidateBoundaryError(0);
    } finally {
        if (!complete) void reader.cancel().catch(() => {});
        try { reader.releaseLock(); } catch { /* A timed-out transport read may still be pending. */ }
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeRevision(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

// A complete read is only authoritative with bounded, monotonic, revision-
// pinned pages of an account that uses the current write protocol.
async function collectCompleteScan(
    fetchPage: (after: string | null, revision: number | null) => Promise<{ value: unknown; bytes: number }>,
    maxCollectedBytes: number,
): Promise<KindeCandidateRightsScan> {
    if (!Number.isSafeInteger(maxCollectedBytes)
        || maxCollectedBytes < 1 || maxCollectedBytes > MAX_EXPORT_SCAN_BYTES) {
        throw new KindeCandidateBoundaryError(0);
    }
    let after: string | null = null;
    let expectedRevision: number | null = null;
    let fenceEpoch: number | null = null;
    let consentRevision: number | null = null;
    let recoveryGeneration: number | undefined;
    const documents: KindeCandidateRightsScan['documents'] = [];
    const encoder = new TextEncoder();
    let collectedBytes = 0;
    for (let index = 0; index < MAX_SCAN_PAGES; index += 1) {
        const { value, bytes } = await fetchPage(after, expectedRevision);
        if (!isRecord(value) || !safeRevision(value.revision)
            || !safeRevision(value.fenceEpoch)
            || !safeRevision(value.consentRevision) || value.consentRevision < 1
            || !Array.isArray(value.documents)
            || value.documents.length > SCAN_PAGE_SIZE
            || typeof value.complete !== 'boolean'
            || (value.nextAfter !== null && typeof value.nextAfter !== 'string')
            || (expectedRevision !== null && value.revision !== expectedRevision)
            || (fenceEpoch !== null && value.fenceEpoch !== fenceEpoch)
            || (consentRevision !== null && value.consentRevision !== consentRevision)
            || !safeRevision(value.recoveryGeneration) || value.recoveryGeneration < 1
            || (index > 0 && value.recoveryGeneration !== recoveryGeneration)
            || value.writeProtocol !== 4) {
            throw new KindeCandidateBoundaryError(0);
        }
        const page: KindeCandidateRightsScan['documents'] = [];
        let envelopeBytes = 0;
        let previous = after;
        for (const item of value.documents) {
            if (!isRecord(item) || typeof item.path !== 'string'
                || !DOCUMENT_PATH.test(item.path)
                || (previous !== null && item.path <= previous)
                || !safeRevision(item.revision) || item.revision < 1
                || item.revision > value.revision || !isRecord(item.document)) {
                throw new KindeCandidateBoundaryError(0);
            }
            const size = encoder.encode(JSON.stringify(item.document)).byteLength;
            if (size > MAX_ENVELOPE_BYTES) throw new KindeCandidateBoundaryError(0);
            envelopeBytes += size;
            page.push({ path: item.path, revision: item.revision, document: item.document });
            previous = item.path;
        }
        if (value.complete !== (value.nextAfter === null)
            || (!value.complete && (page.length !== SCAN_PAGE_SIZE || value.nextAfter !== previous))) {
            throw new KindeCandidateBoundaryError(0);
        }
        // D1's account limit counts stored envelopes. The HTTP framing has
        // its own per-page cap, so it cannot consume the account budget.
        const metadataBytes = bytes - envelopeBytes;
        if (envelopeBytes > maxCollectedBytes - collectedBytes
            || metadataBytes < 0 || metadataBytes > MAX_PAGE_METADATA_BYTES) {
            throw new KindeCandidateBoundaryError(0);
        }
        collectedBytes += envelopeBytes;
        documents.push(...page);
        expectedRevision = value.revision as number;
        fenceEpoch = value.fenceEpoch as number;
        consentRevision = value.consentRevision as number;
        recoveryGeneration = value.recoveryGeneration;
        if (value.complete) {
            return { revision: expectedRevision, fenceEpoch, consentRevision, recoveryGeneration, documents };
        }
        after = value.nextAfter as string;
    }
    throw new KindeCandidateBoundaryError(0);
}

/**
 * Rights-only read. This deliberately exposes ONLY a complete,
 * revision-pinned read: no active-fitness transport, commit or ACK method.
 * The private Worker checks the original withdrawal and independent cutoff.
 */
export function createKindeCandidateRightsScan(
    send: typeof fetch = fetch, maxCollectedBytes = MAX_EXPORT_SCAN_BYTES,
) {
    return {
        async scanAll(csrfToken: string): Promise<KindeCandidateRightsScan> {
            if (typeof csrfToken !== 'string' || !csrfToken) {
                throw new KindeCandidateBoundaryError(0);
            }
            return collectCompleteScan(async (after, expectedRevision) => {
                let response: Response;
                try {
                    response = await send('/v1/rights/scan', {
                        method: 'POST', mode: 'same-origin', credentials: 'include',
                        cache: 'no-store', redirect: 'error',
                        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
                        body: JSON.stringify({ after, expectedRevision }),
                        signal: AbortSignal.timeout(CLOUD_REQUEST_TIMEOUT_MS),
                    });
                } catch {
                    throw new KindeCandidateBoundaryError(0);
                }
                if (!response.ok) throw new KindeCandidateBoundaryError(response.status);
                const noStore = response.headers.get('cache-control')?.toLowerCase()
                    .split(',').some(item => item.trim() === 'no-store') ?? false;
                const type = response.headers.get('content-type')?.toLowerCase() ?? '';
                if (!noStore || (type !== 'application/json' && !type.startsWith('application/json;'))
                    || response.redirected) {
                    throw new KindeCandidateBoundaryError(0);
                }
                return readBoundedResponse(response, MAX_DOCUMENT_RESPONSE_BYTES);
            }, maxCollectedBytes);
        },
    };
}
