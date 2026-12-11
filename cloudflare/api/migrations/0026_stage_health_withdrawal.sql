-- A withdrawn odd revision without an erasure job is a durable block.
-- The consent Worker queues the job only after the independent denial.
-- Older writers can still queue from active and withdraw in one statement.
DROP TRIGGER health_erasure_queue_withdraw;

CREATE TRIGGER health_erasure_queue_withdraw AFTER INSERT ON health_erasure_jobs
BEGIN
  UPDATE sync_subjects SET status = 'withdrawn'
  WHERE uid = NEW.uid AND status IN ('active', 'withdrawn')
    AND consent_revision = NEW.consent_revision
    AND fence_epoch = NEW.fence_epoch
    AND consent_revision % 2 = 1
    AND erased_before_revision = consent_revision - 1;
  SELECT CASE WHEN changes() != 1
    THEN RAISE(ABORT, 'withdrawal-fenced') END;
END;

-- An accepted account deletion also takes over a staged health withdrawal.
DROP TRIGGER kinde_account_erasure_freeze;

CREATE TRIGGER kinde_account_erasure_freeze
AFTER INSERT ON kinde_account_erasure_requests
BEGIN
  INSERT INTO health_erasure_jobs (uid, consent_revision, fence_epoch, requested_at_ms)
  SELECT s.uid, s.consent_revision, s.fence_epoch, NEW.requested_at_ms
  FROM sync_subjects s
  WHERE s.uid = NEW.uid AND s.status IN ('active', 'withdrawn')
    AND s.consent_revision % 2 = 1
    AND NOT EXISTS (SELECT 1 FROM health_erasure_jobs j
      WHERE j.uid = s.uid AND j.consent_revision = s.consent_revision);

  UPDATE auth_principals SET status = 'disabled', auth_epoch = auth_epoch + 1
  WHERE uid = NEW.uid AND status IN ('active', 'disabled') AND auth_epoch = NEW.prior_auth_epoch;
  SELECT CASE WHEN changes() != 1 THEN RAISE(ABORT, 'kinde-account-erasure-request-fenced') END;
END;
