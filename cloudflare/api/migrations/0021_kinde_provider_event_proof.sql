-- A Kinde-signed user.deleted event may independently attest a completed
-- provider deletion when the Management DELETE response was lost. Only a
-- verified, exact-owner, post-DELETE-start event is stored; never the JWT,
-- subject, email or any other webhook profile data.
CREATE TABLE kinde_account_erasure_provider_events (
  uid TEXT PRIMARY KEY REFERENCES kinde_account_erasure_requests(uid) ON DELETE RESTRICT,
  event_id TEXT NOT NULL UNIQUE CHECK (
    length(event_id) BETWEEN 7 AND 134 AND event_id GLOB 'event_*'
      AND event_id NOT GLOB '*[^a-zA-Z0-9_-]*'
  ),
  event_at_ms INTEGER NOT NULL CHECK (event_at_ms > 0),
  jwt_sha256 TEXT NOT NULL CHECK (length(jwt_sha256) = 64 AND jwt_sha256 NOT GLOB '*[^0-9a-f]*'),
  recorded_at_ms INTEGER NOT NULL CHECK (recorded_at_ms > 0)
) STRICT;

CREATE TRIGGER kinde_account_erasure_provider_event_insert_fence
BEFORE INSERT ON kinde_account_erasure_provider_events
WHEN NEW.recorded_at_ms IS NOT
    (CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))
  OR NEW.event_at_ms > NEW.recorded_at_ms + 30000
  OR EXISTS (SELECT 1 FROM kinde_account_erasure_provider_events WHERE uid = NEW.uid OR event_id = NEW.event_id)
  OR EXISTS (SELECT 1 FROM kinde_account_erasure_completions WHERE uid = NEW.uid)
  OR NOT EXISTS (
    SELECT 1 FROM kinde_account_erasure_provider_progress p
    JOIN kinde_account_erasure_requests r ON r.uid = p.uid
    JOIN auth_principals a ON a.uid = p.uid
    JOIN kinde_erasure_targets t ON t.uid = p.uid
    WHERE p.uid = NEW.uid AND a.status = 'disabled'
      AND a.auth_epoch = r.prior_auth_epoch + 1
      AND p.present_at_ms IS NOT NULL AND p.delete_started_at_ms IS NOT NULL
      AND NEW.event_at_ms >= p.delete_started_at_ms
  )
BEGIN SELECT RAISE(ABORT, 'kinde-provider-event-fenced'); END;

CREATE TRIGGER kinde_account_erasure_provider_event_no_update
BEFORE UPDATE ON kinde_account_erasure_provider_events
BEGIN SELECT RAISE(ABORT, 'kinde-provider-event-immutable'); END;

CREATE TRIGGER kinde_account_erasure_provider_event_no_delete
BEFORE DELETE ON kinde_account_erasure_provider_events
BEGIN SELECT RAISE(ABORT, 'kinde-provider-event-immutable'); END;

-- Preserve the full preexisting terminal fence. The signed event is an
-- alternative to a witnessed HTTP DELETE acknowledgement, never to current
-- owner/lease, cleanup, independent Recovery denial or absence readback.
DROP TRIGGER kinde_account_erasure_completion_fence;
CREATE TRIGGER kinde_account_erasure_completion_fence
BEFORE INSERT ON kinde_account_erasure_completions
WHEN NEW.completed_at_ms IS NOT
    (CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))
  OR EXISTS (SELECT 1 FROM kinde_account_erasure_completions WHERE uid = NEW.uid)
  OR NOT EXISTS (
    SELECT 1 FROM kinde_account_erasure_provider_progress x
    JOIN kinde_account_erasure_requests r ON r.uid = x.uid
    JOIN auth_principals p ON p.uid = r.uid
    WHERE r.uid = NEW.uid AND p.status = 'disabled' AND p.auth_epoch = r.prior_auth_epoch + 1
      AND x.lease_epoch = NEW.lease_epoch AND x.lease_token = NEW.lease_token
      AND x.lease_until_ms > NEW.completed_at_ms
      AND (
        x.delete_acknowledged_at_ms <= NEW.completed_at_ms
        OR EXISTS (
          SELECT 1 FROM kinde_account_erasure_provider_events e
          WHERE e.uid = x.uid AND x.delete_started_at_ms IS NOT NULL
            AND e.event_at_ms >= x.delete_started_at_ms
            AND e.recorded_at_ms <= NEW.completed_at_ms
        )
      )
  )
  OR EXISTS (SELECT 1 FROM auth_sessions WHERE uid = NEW.uid)
  OR EXISTS (SELECT 1 FROM kinde_deletion_oauth_attempts WHERE uid = NEW.uid)
  OR EXISTS (SELECT 1 FROM cloud_account_keys WHERE uid = NEW.uid)
  OR EXISTS (SELECT 1 FROM sync_documents WHERE uid = NEW.uid)
  OR EXISTS (SELECT 1 FROM sync_receipts WHERE uid = NEW.uid)
  OR EXISTS (SELECT 1 FROM sync_replicas WHERE uid = NEW.uid)
  OR EXISTS (SELECT 1 FROM sync_replica_mutations WHERE uid = NEW.uid)
  OR EXISTS (
    SELECT 1 FROM sync_subjects s WHERE s.uid = NEW.uid AND NOT EXISTS (
      SELECT 1 FROM health_erasure_finalizations f
      WHERE f.uid = s.uid AND s.status = 'withdrawn'
        AND f.erased_before_revision = s.consent_revision AND s.erased_before_revision = s.consent_revision
        AND s.fence_epoch = f.fence_epoch + 1
    )
  )
BEGIN SELECT RAISE(ABORT, 'kinde-account-erasure-completion-fenced'); END;
