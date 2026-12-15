import { z } from 'zod';
import { MAX_CANDIDATE_DOCUMENT_BYTES } from '../api-route-policy.mjs';
import { parseLegacyConversionDocument } from './replica-contracts.mjs';

const HASH = /^[a-f0-9]{64}$/;
const PATH = /^(?:(?:history_months|nutrition_months)\/[0-9]{4}-(?:0[1-9]|1[0-2]))?$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const int = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const envelope = z.strictObject({
  _schemaVersion: z.literal(1),
  _sync: z.strictObject({
    protocolVersion: z.literal(4), revision: int.min(1), consentRevision: int.min(1),
  }),
  _sealed: z.strictObject({
    format: z.literal('thelogbook-cloud-document'), version: z.literal(2),
    nonce: z.string().length(32).regex(BASE64URL),
    ciphertext: z.string().min(22).max(MAX_CANDIDATE_DOCUMENT_BYTES).regex(BASE64URL),
  }),
});
const inputSchema = z.strictObject({
  batchId: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
  sessionWitness: z.string().regex(HASH),
  expectedRevision: int.max(Number.MAX_SAFE_INTEGER - 1), expectedRecoveryGeneration: int.min(1),
  expectedFenceEpoch: int.min(1), consentRevision: int.min(1),
  documents: z.array(z.strictObject({ path: z.string().max(32).regex(PATH), document: envelope })).min(1).max(8),
});

export function parseOnlineBatch(raw) {
  const batch = inputSchema.parse(raw);
  if (batch.consentRevision % 2 !== 1 || new Set(batch.documents.map(d => d.path)).size !== batch.documents.length
    || batch.documents.some(({ document }) =>
      document._sync.revision !== batch.expectedRevision + 1
      || document._sync.consentRevision !== batch.consentRevision
      || new TextEncoder().encode(JSON.stringify(document)).byteLength > MAX_CANDIDATE_DOCUMENT_BYTES)) {
    throw new TypeError('invalid-online-batch');
  }
  return batch;
}

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export async function onlineBatchHash(batch) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(batch)));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

const pageSchema = z.strictObject({
  after: z.string().max(32).regex(PATH).nullable(),
  expectedRevision: int.nullable(), expectedRecoveryGeneration: int.min(1),
}).refine(value => (value.after === null) === (value.expectedRevision === null));

export function parseOnlinePage(raw) {
  return pageSchema.parse(raw);
}

// The D1 row revision is distinct from the account head. During the eventual
// conversion, a legacy envelope needs an explicit v1 decoder, not a relabel.
// This reader accepts only the new format; mixed-format conversion is separate.
export function parseOnlineDocument(raw, revision, consentRevision) {
  const value = envelope.parse(raw);
  if (value._sync.revision !== revision || value._sync.consentRevision !== consentRevision
    || new TextEncoder().encode(JSON.stringify(value)).byteLength > MAX_CANDIDATE_DOCUMENT_BYTES) {
    throw new TypeError('invalid-online-document');
  }
  return value;
}

const receiptQuerySchema = inputSchema.omit({ documents:true }).extend({
  requestHash:z.string().regex(HASH),
});
export function parseOnlineReceiptQuery(raw) {
  const query=receiptQuerySchema.parse(raw);
  if (query.consentRevision % 2 !== 1) throw new TypeError('invalid-online-receipt-query');
  return query;
}


const conversionScope = z.strictObject({
  conversionId: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
  sessionWitness: z.string().regex(HASH),
  expectedRevision: int.max(Number.MAX_SAFE_INTEGER - 1),
  expectedRecoveryGeneration: int.min(1), expectedFenceEpoch: int.min(1),
  consentRevision: int.min(1),
});
const stageConversion = conversionScope.extend({
  path: z.string().max(32).regex(PATH),
  sourceRevision: int.min(1), sourceDocument: z.unknown(), document: envelope,
});
export function parseOnlineConversionStage(raw) {
  const value = stageConversion.parse(raw);
  if (value.consentRevision % 2 !== 1 || value.sourceRevision > value.expectedRevision) {
    throw new TypeError('invalid-conversion-stage');
  }
  parseLegacyConversionDocument(value.sourceDocument, value.consentRevision);
  parseOnlineDocument(value.document, value.expectedRevision + 1, value.consentRevision);
  return value;
}
export function parseOnlineConversionFinish(raw) {
  const value = conversionScope.extend({ documentCount: int.max(8192) }).parse(raw);
  if (value.consentRevision % 2 !== 1) throw new TypeError('invalid-conversion-scope');
  return value;
}
export function parseOnlineProtocolQuery(raw) {
  return z.strictObject({ expectedRecoveryGeneration: int.min(1) }).parse(raw);
}

const bulkScope = inputSchema.omit({ documents:true });
const bulkStage = bulkScope.extend({
  phase:z.literal('stage'), requestHash:z.string().regex(HASH),
  documentCount:int.min(9).max(8192), start:z.boolean(), documents:inputSchema.shape.documents,
});
const bulkFinish = bulkScope.extend({
  phase:z.literal('finish'),
  manifest:z.array(z.strictObject({path:z.string().max(32).regex(PATH),hash:z.string().regex(HASH)})).min(9).max(8192),
});
export function parseOnlineBulk(raw) {
  const value=z.discriminatedUnion('phase',[bulkStage,bulkFinish]).parse(raw);
  if (value.consentRevision%2!==1) throw new TypeError('invalid-online-bulk');
  if (value.phase==='stage') {
    const {phase:_phase,requestHash:_hash,documentCount:_count,start:_start,...batch}=value;
    parseOnlineBatch(batch);
  } else if (value.manifest.some((entry,index)=>index>0 && entry.path<=value.manifest[index-1].path)) {
    throw new TypeError('invalid-online-bulk-manifest');
  }
  return value;
}
