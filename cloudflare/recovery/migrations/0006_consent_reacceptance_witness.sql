-- A new consent can advance the terminal floor only through an immutable,
-- generation-pinned witness. No old cutoff or account denial is removed.
CREATE TABLE recovery_consent_reacceptances (
  uid TEXT NOT NULL REFERENCES recovery_owner_fences(uid) ON DELETE RESTRICT,
  consent_revision INTEGER NOT NULL CHECK (consent_revision BETWEEN 3 AND 9007199254740991 AND consent_revision % 2 = 1),
  prior_fence_epoch INTEGER NOT NULL CHECK (prior_fence_epoch >= 1),
  fence_epoch INTEGER NOT NULL CHECK (fence_epoch > prior_fence_epoch AND fence_epoch <= 9007199254740991),
  recovery_generation INTEGER NOT NULL CHECK (recovery_generation >= 1),
  decision_digest TEXT NOT NULL CHECK (length(decision_digest) = 64 AND decision_digest NOT GLOB '*[^0-9a-f]*'),
  target_status TEXT NOT NULL CHECK (target_status IN ('active', 'blocked')),
  PRIMARY KEY (uid, consent_revision)
) STRICT;

CREATE TRIGGER recovery_reacceptance_insert_fenced
BEFORE INSERT ON recovery_consent_reacceptances
WHEN EXISTS (SELECT 1 FROM recovery_consent_reacceptances w
  WHERE w.uid = NEW.uid AND w.consent_revision = NEW.consent_revision)
  OR NOT EXISTS (
    SELECT 1 FROM recovery_owner_fences f
    JOIN recovery_erasure_cutoffs c ON c.uid = f.uid
      AND c.consent_revision = f.consent_revision - 1
      AND c.fence_epoch = f.fence_epoch - 1
    CROSS JOIN recovery_control r
    WHERE f.uid = NEW.uid AND f.status = 'withdrawn'
      AND f.consent_revision = NEW.consent_revision - 1
      AND f.erased_before_revision = f.consent_revision
      AND f.fence_epoch = NEW.prior_fence_epoch
      AND c.finalized = 1 AND r.singleton = 1 AND r.mode = 'open'
      AND r.generation = NEW.recovery_generation
      AND NOT EXISTS (SELECT 1 FROM recovery_erasure_cutoffs pending
        WHERE pending.uid = f.uid AND pending.finalized = 0)
  )
  OR (NEW.target_status = 'active' AND EXISTS (
    SELECT 1 FROM recovery_account_erasure_denials a WHERE a.uid = NEW.uid))
BEGIN SELECT RAISE(ABORT, 'recovery-reacceptance-fenced'); END;

CREATE TRIGGER recovery_reacceptance_no_update
BEFORE UPDATE ON recovery_consent_reacceptances
BEGIN SELECT RAISE(ABORT, 'recovery-reacceptance-immutable'); END;

CREATE TRIGGER recovery_reacceptance_no_delete
BEFORE DELETE ON recovery_consent_reacceptances
BEGIN SELECT RAISE(ABORT, 'recovery-reacceptance-immutable'); END;

DROP TRIGGER recovery_owner_monotone;

CREATE TRIGGER recovery_owner_monotone BEFORE UPDATE ON recovery_owner_fences
WHEN NEW.uid != OLD.uid
  OR NEW.change_seq != OLD.change_seq + 1
  OR NEW.consent_revision < OLD.consent_revision
  OR NEW.fence_epoch < OLD.fence_epoch
  OR NEW.erased_before_revision < OLD.erased_before_revision
  OR NOT (
    (OLD.status = 'pending' AND NEW.status IN ('active', 'blocked')
      AND NEW.consent_revision = 1
      AND NEW.fence_epoch = OLD.fence_epoch
      AND NEW.erased_before_revision = 0)
    OR (OLD.status = 'active' AND NEW.status = 'blocked'
      AND NEW.consent_revision = OLD.consent_revision
      AND NEW.fence_epoch = OLD.fence_epoch
      AND NEW.erased_before_revision = OLD.erased_before_revision)
    OR (OLD.status = 'blocked' AND NEW.status = 'withdrawn'
      AND NEW.consent_revision = OLD.consent_revision
      AND NEW.fence_epoch = OLD.fence_epoch
      AND NEW.erased_before_revision = OLD.erased_before_revision)
    OR (OLD.status IN ('blocked', 'withdrawn') AND NEW.status = 'withdrawn'
      AND NEW.consent_revision = OLD.consent_revision + 1
      AND NEW.fence_epoch = OLD.fence_epoch + 1
      AND NEW.erased_before_revision = NEW.consent_revision)
    OR (OLD.status = 'withdrawn' AND OLD.erased_before_revision = OLD.consent_revision
      AND NEW.status IN ('active', 'blocked')
      AND NEW.consent_revision = OLD.consent_revision + 1
      AND NEW.fence_epoch > OLD.fence_epoch
      AND NEW.erased_before_revision = OLD.erased_before_revision
      AND EXISTS (
        SELECT 1 FROM recovery_consent_reacceptances w
        JOIN recovery_control r ON r.singleton = 1 AND r.mode = 'open'
          AND r.generation = w.recovery_generation
        WHERE w.uid = OLD.uid AND w.consent_revision = NEW.consent_revision
          AND w.prior_fence_epoch = OLD.fence_epoch AND w.fence_epoch = NEW.fence_epoch
          AND w.target_status = NEW.status
      ))
    OR (OLD.status IN ('pending', 'blocked', 'withdrawn') AND NEW.status = 'deleted'
      AND NEW.consent_revision = OLD.consent_revision
      AND NEW.fence_epoch = OLD.fence_epoch
      AND NEW.erased_before_revision = OLD.erased_before_revision)
  )
BEGIN SELECT RAISE(ABORT, 'recovery-fence-regression'); END;

CREATE TRIGGER recovery_reacceptance_apply
AFTER INSERT ON recovery_consent_reacceptances
BEGIN
  UPDATE recovery_owner_fences SET status = NEW.target_status,
    consent_revision = NEW.consent_revision, fence_epoch = NEW.fence_epoch,
    change_seq = change_seq + 1
  WHERE uid = NEW.uid AND status = 'withdrawn'
    AND consent_revision = NEW.consent_revision - 1
    AND erased_before_revision = consent_revision
    AND fence_epoch = NEW.prior_fence_epoch;
  SELECT CASE WHEN changes() != 1
    THEN RAISE(ABORT, 'recovery-reacceptance-fenced') END;
END;
