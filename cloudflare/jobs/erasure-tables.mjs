// Explicit reviewed deletion allowlists. The schema inventory is deliberately
// independent: classifying a new table must not automatically authorize DELETE.
export const ACCOUNT_AUTH_CLEANUP_TABLES = Object.freeze([
  Object.freeze({ name: 'auth_sessions', key: 'token_hash' }),
  Object.freeze({ name: 'kinde_deletion_oauth_attempts', key: 'state_hash' }),
  Object.freeze({ name: 'kinde_account_activity', key: 'uid' }),
]);

// maxRows raises the default step only for save receipts: one per save, about
// 400 bytes except for the rare bulk manifest, so 4 per tick took days. Rows
// holding health ciphertext, up to 950 kB each, keep the small default. One
// step every 2 minutes at 64 rows stays under half of the free daily writes.
export const HEALTH_DATA_CLEANUP_TABLES = Object.freeze([
  Object.freeze({ name: 'sync_documents', key: 'path' }),
  Object.freeze({ name: 'sync_receipts', key: 'batch_id' }),
  Object.freeze({ name: 'sync_replica_mutations', key: 'mutation_id' }),
  Object.freeze({ name: 'sync_replicas', key: 'slot' }),
  Object.freeze({ name: 'online_sync_receipts', key: 'batch_id', maxRows: 64 }),
  Object.freeze({ name: 'online_conversion_receipts', key: 'uid' }),
  Object.freeze({ name: 'online_bulk_documents', key: 'path' }),
]);

// All owner health children must be absent if the parent subject is absent.
// Proof and tombstone records are NOT a deletion allowlist.
export const HEALTH_CHILD_TABLES = Object.freeze([
  'sync_state', 'sync_documents', 'sync_receipts', 'sync_replicas', 'sync_replica_mutations',
  'health_consent_acceptances', 'health_legal_renewals', 'health_erasure_jobs', 'health_erasure_finalizations',
  'cloud_account_keys', 'cloud_key_issuance',
  'online_sync_receipts', 'online_conversion_receipts', 'online_bulk_documents',
]);
