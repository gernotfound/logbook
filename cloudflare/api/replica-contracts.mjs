import { z } from 'zod';
import { candidateApiRoutePolicy } from '../api-route-policy.mjs';

// Handler ownership is separate from route exposure and body budgets. The
// public manifest cannot silently route a specialized consent/key endpoint
// into the document handler.
const REPLICA_HANDLER_ROUTES = [
  '/v1/account/activity', '/v1/sync/control', '/v1/sync/read',
  '/v1/sync/scan', '/v1/rights/scan', '/v1/sync/receipt',
  '/v1/sync/replica/claim', '/v1/sync/replica/retire',
  '/v1/sync/replica/status', '/v1/sync/replica/cancel',
  '/v1/sync/commit', '/v1/sync/commit/status',
  '/v1/sync/online/page', '/v1/sync/online/receipt', '/v1/sync/online/commit', '/v1/sync/online/bulk',
  '/v1/sync/online/status', '/v1/sync/online/convert/finish',
];
const BODY_LIMIT_BYTES = new Map(REPLICA_HANDLER_ROUTES.map(path => {
  const bytes = candidateApiRoutePolicy(path)?.maxBodyBytes;
  if (!Number.isSafeInteger(bytes) || bytes < 1) throw new TypeError('unbounded-replica-route');
  return [path, bytes];
}));
const PATH = /^(?:(?:history_months|nutrition_months)\/[0-9]{4}-(?:0[1-9]|1[0-2]))?$/;
const safeInt = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const documentPath = z.string().max(32).regex(PATH);
const pageInput = z.strictObject({ after: documentPath.nullable(), expectedRevision: safeInt.nullable() })
  .refine(value => (value.after === null) === (value.expectedRevision === null));
const authClaims = z.strictObject({
  uid: z.string().min(1).max(128).refine(s => !s.includes('/') && s.trim() === s),
  authenticated: z.literal(true),
  emailVerified: z.boolean(),
  healthConsentRevision: safeInt.min(1),
  fenceEpoch: safeInt.min(1),
  csrfVerified: z.boolean(),
  rateGatePassed: z.literal(true),
  sessionHash: z.string().regex(/^[a-f0-9]{64}$/),
});

// Activity is identity-only; do not weaken the existing fitness claims schema.
const activityAuthClaims = authClaims.extend({ healthConsentRevision: safeInt });

class BadInput extends Error {
  constructor(code, status) { super(code); this.status = status; }
}

export { BODY_LIMIT_BYTES, BadInput, pageInput, authClaims, activityAuthClaims };
