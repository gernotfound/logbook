import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { CURRENT_DATA_SCHEMA } from '../schemaEvolution';
import { calculateDocSizeBytes, checkDocSize, DOC_SIZE_LIMIT_BYTES } from '../checkDocSize';
import { decodeBase64url, encodeBase64url } from './base64url';
import type { DocumentData } from './documentProjection';
import type { EditTimes, TimedDocument } from './lastWriteMerge';

/**
 * Versioned, self-authenticating cloud DOCUMENT envelope.
 *
 * This module has no Documenti, Auth, KMS, IndexedDB or PWA lifecycle effects.
 * Live callers must separately enforce authenticated account-key access,
 * Rules, backup/erasure and session fencing; this codec alone authorizes no I/O.
 */
const CLOUD_CIPHER_FORMAT = 'thelogbook-cloud-document' as const;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });
const KEY_SIZE = 32;
const NONCE_SIZE = 24;
const AUTH_TAG_SIZE = 16;
const MAX_CIPHERTEXT_SIZE = 1024 * 1024;
const MONTH_PATH = /^(history_months|nutrition_months)\/\d{4}-(0[1-9]|1[0-2])$/;

export class CloudCiphertextError extends Error {
    readonly code = 'invalid-cloud-ciphertext';
    constructor() {
        super('Documento cloud cifrato non valido: dati locali e operazioni pendenti conservati.');
        this.name = 'CloudCiphertextError';
    }
}

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        && Object.getPrototypeOf(value) === Object.prototype;
}

/** Canonical JSON used exclusively for authenticating public metadata. */
function canonical(value: unknown): string {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
    if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (record(value)) {
        return '{' + Object.keys(value).sort().map(key =>
            JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
    }
    throw new CloudCiphertextError();
}

function assertIdentity(uid: string, path: string): void {
    if (!uid || uid.length > 128 || uid.includes('/') || !(path === '' || MONTH_PATH.test(path))) {
        throw new CloudCiphertextError();
    }
}

function unbase64url(value: unknown, maxSize: number): Uint8Array {
    if (typeof value !== 'string' || value.length > Math.ceil(maxSize / 3) * 4 + 4) throw new CloudCiphertextError();
    const bytes = decodeBase64url(value);
    if (!bytes || bytes.length > maxSize) throw new CloudCiphertextError();
    return bytes;
}

function checkKey(key: Uint8Array): void {
    if (!(key instanceof Uint8Array) || key.length !== KEY_SIZE) throw new CloudCiphertextError();
}

// Protocol 4 ciphertext for online accounts: revision and consent are
// authenticated and no causal field or replica identity is stored.
const ONLINE_CIPHER_VERSION = 2 as const;
const ONLINE_PROTOCOL = 4 as const;
type OnlineMetadata = {
    protocolVersion: typeof ONLINE_PROTOCOL;
    revision: number;
    consentRevision: number;
};
export type SealedOnlineCloudDocument = {
    _schemaVersion: typeof CURRENT_DATA_SCHEMA;
    _sync: OnlineMetadata;
    _sealed: {
        format: typeof CLOUD_CIPHER_FORMAT;
        version: typeof ONLINE_CIPHER_VERSION;
        nonce: string;
        ciphertext: string;
    };
};

function onlineMetadata(revision: number, consentRevision: number): OnlineMetadata {
    if (!Number.isSafeInteger(revision) || revision < 1
        || !Number.isSafeInteger(consentRevision) || consentRevision < 1 || consentRevision % 2 !== 1) {
        throw new CloudCiphertextError();
    }
    return { protocolVersion: ONLINE_PROTOCOL, revision, consentRevision };
}

function onlineAssociatedData(uid: string, path: string, metadata: OnlineMetadata): Uint8Array {
    assertIdentity(uid, path);
    return textEncoder.encode(canonical([
        CLOUD_CIPHER_FORMAT, ONLINE_CIPHER_VERSION, uid, path, CURRENT_DATA_SCHEMA, metadata,
    ]));
}

function assertOnlineBusiness(value: unknown): asserts value is DocumentData {
    if (!record(value) || Object.hasOwn(value, '_sync') || Object.hasOwn(value, '_schemaVersion')
        || Object.hasOwn(value, '_sealed') || Object.hasOwn(value, EDITS_FIELD)) throw new CloudCiphertextError();
}

/** Edit times travel inside the ciphertext, beside the business data: the
 * server must not learn when each health value was written. */
const EDITS_FIELD = '_edits';
function assertEditTimes(value: unknown): asserts value is EditTimes {
    if (!record(value) || !Object.values(value).every(time => Number.isSafeInteger(time) && (time as number) > 0)) {
        throw new CloudCiphertextError();
    }
}

export class OnlineDocumentCapacityError extends Error {
    constructor() {
        super('Il documento supera il limite di dimensione di sicurezza.');
        this.name = 'OnlineDocumentCapacityError';
    }
}

/** The caller must pass the complete validated document, not a patch. */
export function sealOnlineCloudDocument(
    key: Uint8Array, uid: string, path: string, business: DocumentData,
    revision: number, consentRevision: number, edits?: EditTimes,
): SealedOnlineCloudDocument {
    checkKey(key);
    assertIdentity(uid, path);
    assertOnlineBusiness(business);
    const metadata = onlineMetadata(revision, consentRevision);
    if (edits) assertEditTimes(edits);
    const payload = textEncoder.encode(canonical(edits ? { ...business, [EDITS_FIELD]: edits } : business));
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_SIZE));
    const document: SealedOnlineCloudDocument = {
        _schemaVersion: CURRENT_DATA_SCHEMA, _sync: metadata,
        _sealed: { format: CLOUD_CIPHER_FORMAT, version: ONLINE_CIPHER_VERSION, nonce: encodeBase64url(nonce), ciphertext: '' },
    };
    // Base64url has no padding. Count the tag and wire envelope before
    // starting encryption or creating any durable attempt.
    const encodedBytes = Math.ceil((payload.length + AUTH_TAG_SIZE) * 4 / 3);
    if (calculateDocSizeBytes(document) + encodedBytes > DOC_SIZE_LIMIT_BYTES) throw new OnlineDocumentCapacityError();
    document._sealed.ciphertext = encodeBase64url(xchacha20poly1305(key, nonce, onlineAssociatedData(uid, path, metadata)).encrypt(payload));
    return document;
}

/** expectedRevision is the document row revision, not the account head. */
export function openTimedCloudDocument(
    key: Uint8Array, uid: string, path: string, raw: unknown,
    expectedRevision: number, expectedConsentRevision: number,
): TimedDocument {
    checkKey(key);
    assertIdentity(uid, path);
    const metadata = onlineMetadata(expectedRevision, expectedConsentRevision);
    if (!record(raw) || Object.keys(raw).sort().join(',') !== '_schemaVersion,_sealed,_sync'
        || raw._schemaVersion !== CURRENT_DATA_SCHEMA
        || !record(raw._sync) || Object.keys(raw._sync).sort().join(',') !== 'consentRevision,protocolVersion,revision'
        || raw._sync.protocolVersion !== metadata.protocolVersion || raw._sync.revision !== metadata.revision
        || raw._sync.consentRevision !== metadata.consentRevision
        || !record(raw._sealed) || Object.keys(raw._sealed).sort().join(',') !== 'ciphertext,format,nonce,version'
        || raw._sealed.format !== CLOUD_CIPHER_FORMAT || raw._sealed.version !== ONLINE_CIPHER_VERSION) {
        throw new CloudCiphertextError();
    }
    try {
        checkDocSize(raw, path || 'User Profile');
        const nonce = unbase64url(raw._sealed.nonce, NONCE_SIZE);
        const ciphertext = unbase64url(raw._sealed.ciphertext, MAX_CIPHERTEXT_SIZE);
        if (nonce.length !== NONCE_SIZE || ciphertext.length < AUTH_TAG_SIZE) throw new CloudCiphertextError();
        const plaintext = xchacha20poly1305(key, nonce, onlineAssociatedData(uid, path, metadata)).decrypt(ciphertext);
        const content: unknown = JSON.parse(textDecoder.decode(plaintext));
        if (!record(content)) throw new CloudCiphertextError();
        const { [EDITS_FIELD]: edits, ...business } = content;
        assertOnlineBusiness(business);
        if (edits === undefined) return { business };
        assertEditTimes(edits);
        return { business, edits };
    } catch {
        throw new CloudCiphertextError();
    }
}

/** Business data only, for readers that do not write (rights, evidence). */
export function openOnlineCloudDocument(...args: Parameters<typeof openTimedCloudDocument>): DocumentData {
    return openTimedCloudDocument(...args).business;
}
