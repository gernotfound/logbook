-- A new ADK is issued only from the proven empty start of a new consent
-- generation. The global CAS is never reset, and old issuance markers remain.
CREATE VIEW sync_renewed_generation_start AS
WITH previous AS (
  SELECT f.uid, 'withdrawn' AS status, f.erased_before_revision AS consent_revision,
    f.fence_epoch + 1 AS fence_epoch, f.erased_before_revision
  FROM health_erasure_finalizations f
)
SELECT live.uid, live.consent_revision
FROM previous s JOIN sync_subjects live ON live.uid = s.uid
JOIN health_consent_acceptances c ON c.uid = live.uid AND c.consent_revision = live.consent_revision
WHERE live.status = 'active' AND live.consent_revision > 1
  AND live.consent_revision % 2 = 1 AND live.consent_revision = s.consent_revision + 1
  AND live.erased_before_revision = s.consent_revision
  AND c.activation_epoch = live.fence_epoch AND c.activation_epoch > s.fence_epoch
  AND c.recovery_generation >= 1
  AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_intents i WHERE i.uid = live.uid)
  AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_requests r WHERE r.uid = live.uid)
  AND EXISTS (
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
    AND (
      (f.key_disposition = 'destroyed' AND EXISTS (
        SELECT 1 FROM cloud_key_issuance i WHERE i.uid = s.uid
          AND i.consent_revision = f.consent_revision AND i.issued_at_ms = f.key_issued_at_ms
      ))
      OR (f.key_disposition = 'never-issued' AND NOT EXISTS (
        SELECT 1 FROM cloud_key_issuance i WHERE i.uid = s.uid AND i.consent_revision = f.consent_revision
      ))
    )
);

DROP TRIGGER cloud_key_first_issuance;
CREATE TRIGGER cloud_key_first_issuance BEFORE INSERT ON cloud_account_keys
BEGIN
  SELECT CASE WHEN
    EXISTS (SELECT 1 FROM cloud_key_issuance i
      WHERE i.uid = NEW.uid AND i.consent_revision = NEW.consent_revision)
    OR NOT EXISTS (
      SELECT 1 FROM sync_subjects s
      JOIN sync_state state ON state.uid = s.uid
      JOIN health_consent_acceptances c ON c.uid = s.uid
      JOIN auth_principals p ON p.uid = s.uid
      WHERE s.uid = NEW.uid AND s.status = 'active'
        AND s.consent_revision = NEW.consent_revision
        AND s.fence_epoch = p.auth_epoch
        AND p.status = 'active' AND p.verified_at_ms IS NOT NULL
        AND p.verified_at_ms <= (CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))
        AND c.consent_revision = s.consent_revision AND c.over_18_confirmed = 1
        AND c.accepted_at_ms > 0
        AND c.accepted_at_ms <= (CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))
        AND ((s.consent_revision = 1 AND s.erased_before_revision = 0 AND state.revision = 0)
          OR EXISTS (SELECT 1 FROM sync_renewed_generation_start start
            WHERE start.uid = s.uid AND start.consent_revision = s.consent_revision))
    )
    OR EXISTS (SELECT 1 FROM sync_documents WHERE uid = NEW.uid)
    OR EXISTS (SELECT 1 FROM sync_replicas WHERE uid = NEW.uid)
    OR EXISTS (SELECT 1 FROM sync_receipts WHERE uid = NEW.uid)
    OR EXISTS (SELECT 1 FROM sync_replica_mutations WHERE uid = NEW.uid)
    OR EXISTS (SELECT 1 FROM health_erasure_jobs j
      WHERE j.uid = NEW.uid AND j.status != 'complete')
  THEN RAISE(ABORT, 'cloud-key-provision-fenced') END;
END;

