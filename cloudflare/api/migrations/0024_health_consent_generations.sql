-- SEC-3: retain distinct acceptance proofs, not health data from erased generations.
-- D1 applies a migration transactionally. No rename of a referenced table:
-- the original table name is restored before any dependent view is used.
CREATE TABLE health_consent_acceptances_next (
  uid TEXT NOT NULL REFERENCES sync_subjects(uid) ON DELETE RESTRICT,
  consent_revision INTEGER NOT NULL CHECK (consent_revision BETWEEN 1 AND 9007199254740991 AND consent_revision % 2 = 1),
  privacy_version TEXT NOT NULL CHECK (length(privacy_version) BETWEEN 1 AND 32),
  terms_version TEXT NOT NULL CHECK (length(terms_version) BETWEEN 1 AND 32),
  accepted_at_ms INTEGER NOT NULL CHECK (accepted_at_ms > 0),
  over_18_confirmed INTEGER NOT NULL CHECK (over_18_confirmed = 1),
  activation_epoch INTEGER,
  recovery_generation INTEGER,
  PRIMARY KEY (uid, consent_revision),
  CHECK ((consent_revision = 1 AND activation_epoch IS NULL AND recovery_generation IS NULL)
    OR (consent_revision > 1 AND activation_epoch IS NOT NULL
      AND activation_epoch BETWEEN 2 AND 9007199254740991
      AND recovery_generation IS NOT NULL AND recovery_generation BETWEEN 1 AND 9007199254740991))
);
INSERT INTO health_consent_acceptances_next
  (uid, consent_revision, privacy_version, terms_version, accepted_at_ms, over_18_confirmed)
SELECT uid, consent_revision, privacy_version, terms_version, accepted_at_ms, over_18_confirmed
FROM health_consent_acceptances;
DROP TABLE health_consent_acceptances;
CREATE TABLE health_consent_acceptances (
  uid TEXT NOT NULL REFERENCES sync_subjects(uid) ON DELETE RESTRICT,
  consent_revision INTEGER NOT NULL CHECK (consent_revision BETWEEN 1 AND 9007199254740991 AND consent_revision % 2 = 1),
  privacy_version TEXT NOT NULL CHECK (length(privacy_version) BETWEEN 1 AND 32),
  terms_version TEXT NOT NULL CHECK (length(terms_version) BETWEEN 1 AND 32),
  accepted_at_ms INTEGER NOT NULL CHECK (accepted_at_ms > 0),
  over_18_confirmed INTEGER NOT NULL CHECK (over_18_confirmed = 1),
  activation_epoch INTEGER,
  recovery_generation INTEGER,
  PRIMARY KEY (uid, consent_revision),
  CHECK ((consent_revision = 1 AND activation_epoch IS NULL AND recovery_generation IS NULL)
    OR (consent_revision > 1 AND activation_epoch IS NOT NULL
      AND activation_epoch BETWEEN 2 AND 9007199254740991
      AND recovery_generation IS NOT NULL AND recovery_generation BETWEEN 1 AND 9007199254740991))
);
INSERT INTO health_consent_acceptances
SELECT * FROM health_consent_acceptances_next;
DROP TABLE health_consent_acceptances_next;

CREATE TRIGGER health_consent_acceptance_immutable BEFORE UPDATE ON health_consent_acceptances
BEGIN SELECT RAISE(ABORT, 'consent-acceptance-immutable'); END;

-- OR REPLACE cannot overwrite an accepted generation. First consent retains
-- its existing conditional creation path; later generations use the
-- immutable terminal receipt and strictly monotonic identity and subject fences.
CREATE TRIGGER health_consent_acceptance_no_replace BEFORE INSERT ON health_consent_acceptances
WHEN EXISTS (SELECT 1 FROM health_consent_acceptances a
  WHERE a.uid = NEW.uid AND a.consent_revision = NEW.consent_revision)
BEGIN SELECT RAISE(ABORT, 'consent-acceptance-immutable'); END;

CREATE TRIGGER health_consent_reaccept_fence
BEFORE INSERT ON health_consent_acceptances
WHEN NEW.consent_revision > 1
BEGIN
  SELECT CASE WHEN NEW.accepted_at_ms != (CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))
    OR NOT EXISTS (
      SELECT 1 FROM sync_subjects s
      JOIN auth_principals p ON p.uid = s.uid
      WHERE s.uid = NEW.uid AND s.status = 'withdrawn'
        AND s.consent_revision = NEW.consent_revision - 1
        AND s.erased_before_revision = s.consent_revision
        AND p.status = 'active' AND p.verified_at_ms > 0
        AND p.verified_at_ms <= NEW.accepted_at_ms
        AND NEW.activation_epoch = MAX(s.fence_epoch, p.auth_epoch) + 1
        AND EXISTS (SELECT 1 FROM health_consent_acceptances a
          WHERE a.uid = s.uid AND a.consent_revision = s.consent_revision - 1)
        AND NOT EXISTS (SELECT 1 FROM health_erasure_jobs j
          WHERE j.uid = s.uid AND j.status != 'complete')
        AND NOT EXISTS (SELECT 1 FROM cloud_key_issuance i
          WHERE i.uid = s.uid AND i.consent_revision = NEW.consent_revision)
        AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_intents i WHERE i.uid = s.uid)
        AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_requests r WHERE r.uid = s.uid)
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
)
    )
  THEN RAISE(ABORT, 'consent-reaccept-fenced') END;
END;

-- The accepted proof and both fences advance in the same INSERT statement.
-- A standalone UPDATE cannot reactivate a terminal subject. No old session,
-- key, receipt or replica is inherited; the CAS counter is not reset.
CREATE TRIGGER sync_subject_reaccept_requires_new_acceptance
BEFORE UPDATE ON sync_subjects
WHEN OLD.status != 'active' AND NEW.status = 'active'
  AND NOT (
    OLD.status = 'withdrawn'
    AND OLD.erased_before_revision = OLD.consent_revision
    AND NEW.consent_revision = OLD.consent_revision + 1
    AND NEW.erased_before_revision = OLD.erased_before_revision
    AND EXISTS (
      SELECT 1 FROM health_consent_acceptances a
      JOIN auth_principals p ON p.uid = a.uid
      WHERE a.uid = OLD.uid AND a.consent_revision = NEW.consent_revision
        AND a.activation_epoch = NEW.fence_epoch
        AND a.activation_epoch = MAX(OLD.fence_epoch, p.auth_epoch) + 1
        AND a.accepted_at_ms = (CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))
        AND p.status = 'active'
    )
  )
BEGIN SELECT RAISE(ABORT, 'consent-reaccept-fenced'); END;

CREATE TRIGGER health_consent_reaccept_atomically
AFTER INSERT ON health_consent_acceptances
WHEN NEW.consent_revision > 1
BEGIN
  UPDATE sync_subjects
  SET status = 'active', consent_revision = NEW.consent_revision,
    fence_epoch = NEW.activation_epoch
  WHERE uid = NEW.uid AND status = 'withdrawn'
    AND consent_revision = NEW.consent_revision - 1
    AND erased_before_revision = consent_revision;
  SELECT CASE WHEN changes() != 1
    THEN RAISE(ABORT, 'consent-reaccept-subject-unproven') END;
  UPDATE auth_principals SET auth_epoch = NEW.activation_epoch
  WHERE uid = NEW.uid AND status = 'active'
    AND auth_epoch < NEW.activation_epoch;
  SELECT CASE WHEN changes() != 1
    THEN RAISE(ABORT, 'consent-reaccept-identity-unproven') END;
END;
