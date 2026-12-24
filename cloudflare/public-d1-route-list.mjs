// Explicit review boundary: adding an endpoint to the private API policy must
// not expose it on the public origin until this list is deliberately changed.
export const PUBLIC_D1_ROUTES = Object.freeze([
  '/v1/consent/status',
  '/v1/consent/initial',
  '/v1/consent/reaccept',
  '/v1/consent/renew',
  '/v1/consent/withdraw',
  '/v1/cloud-key/sync',
  '/v1/cloud-key/recovery-inspect',
  '/v1/cloud-key/rights-export',
  '/v1/sync/online/page',
  '/v1/sync/online/receipt',
  '/v1/sync/online/commit',
  '/v1/sync/online/bulk',
  '/v1/sync/online/status',
  '/v1/sync/online/convert/finish',
  '/v1/rights/scan',
  '/v1/account/activity',
]);

// The public Worker returns 404 for these paths before using its private binding.
export const RETIRED_ACCOUNT_SYNC_ROUTES = Object.freeze([
  '/v1/sync/control',
  '/v1/sync/read',
  '/v1/sync/scan',
  '/v1/sync/receipt',
  '/v1/sync/commit',
  '/v1/sync/commit/status',
  '/v1/sync/replica/claim',
  '/v1/sync/replica/retire',
  '/v1/sync/replica/status',
  '/v1/sync/replica/cancel',
]);
