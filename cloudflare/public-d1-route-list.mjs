// Explicit review boundary: adding an endpoint to the private API policy must
// not expose it on the public origin until this list is deliberately changed.
export const PUBLIC_D1_ROUTES = Object.freeze([
  '/v1/consent/status',
  '/v1/consent/initial',
  '/v1/consent/reaccept',
  '/v1/consent/withdraw',
  '/v1/cloud-key/sync',
  '/v1/cloud-key/recovery-inspect',
  '/v1/cloud-key/rights-export',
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
  '/v1/rights/scan',
  '/v1/account/activity',
]);
