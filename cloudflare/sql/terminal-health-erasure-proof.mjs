// Correlated proof over sync_subjects AS s. A terminal receipt is not enough
// if the current primary no longer agrees with the immutable finalization.
// Keep the browser status and independent Recovery promotion on the same
// proof: the next consent generation must never start on a partial erasure.
export const TERMINAL_HEALTH_ERASURE_PROVEN_SQL = `EXISTS (
  SELECT 1 FROM health_erasure_finalizations f
  JOIN health_erasure_jobs j ON j.uid = f.uid
    AND j.consent_revision = f.consent_revision
  WHERE f.uid = s.uid AND s.status = 'withdrawn'
    AND j.status = 'complete' AND j.phase = 'awaiting-keys'
    AND j.fence_epoch = f.fence_epoch AND j.lease_epoch = f.lease_epoch
    AND j.lease_token = f.lease_token
    AND j.completed_at_ms = f.completed_at_ms
    AND j.erased_before_revision = f.erased_before_revision
    AND j.key_disposition = f.key_disposition
    AND s.consent_revision = f.erased_before_revision
    AND s.fence_epoch = f.fence_epoch + 1
    AND s.erased_before_revision = f.erased_before_revision
    AND f.erased_before_revision = f.consent_revision + 1
    AND EXISTS (SELECT 1 FROM sync_state r
      WHERE r.uid = s.uid AND r.revision = f.sync_revision_at_erasure)
    AND NOT EXISTS (SELECT 1 FROM cloud_account_keys k WHERE k.uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM sync_documents d WHERE d.uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM sync_receipts r WHERE r.uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM sync_replica_mutations m WHERE m.uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM sync_replicas r WHERE r.uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM online_sync_receipts WHERE uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM online_conversion_documents WHERE uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM online_conversion_receipts WHERE uid = s.uid)
    AND NOT EXISTS (SELECT 1 FROM online_bulk_documents WHERE uid = s.uid)
    AND (
      (f.key_disposition = 'destroyed' AND EXISTS (
        SELECT 1 FROM cloud_key_issuance i WHERE i.uid = s.uid
          AND i.consent_revision = f.consent_revision AND i.issued_at_ms = f.key_issued_at_ms
      ))
      OR (f.key_disposition = 'never-issued' AND NOT EXISTS (
        SELECT 1 FROM cloud_key_issuance i WHERE i.uid = s.uid AND i.consent_revision = f.consent_revision
      ))
    )
)`;
