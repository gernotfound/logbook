-- Acceptance of new legal texts by an account whose health consent is active.
-- The original acceptance stays untouched: the generation, the archive and the
-- keys bound to it do not change. Each row proves one exact pair of versions.
CREATE TABLE health_legal_renewals (
  uid TEXT NOT NULL REFERENCES sync_subjects(uid) ON DELETE RESTRICT,
  consent_revision INTEGER NOT NULL,
  privacy_version TEXT NOT NULL CHECK (length(privacy_version) BETWEEN 1 AND 32),
  terms_version TEXT NOT NULL CHECK (length(terms_version) BETWEEN 1 AND 32),
  accepted_at_ms INTEGER NOT NULL CHECK (accepted_at_ms > 0),
  over_18_confirmed INTEGER NOT NULL CHECK (over_18_confirmed = 1),
  PRIMARY KEY (uid, consent_revision, privacy_version, terms_version)
) STRICT;

CREATE TRIGGER health_legal_renewal_immutable BEFORE UPDATE ON health_legal_renewals
BEGIN SELECT RAISE(ABORT, 'legal-renewal-immutable'); END;

-- INSERT OR REPLACE cannot move the time of an existing proof.
CREATE TRIGGER health_legal_renewal_no_replace BEFORE INSERT ON health_legal_renewals
WHEN EXISTS (SELECT 1 FROM health_legal_renewals r
  WHERE r.uid = NEW.uid AND r.consent_revision = NEW.consent_revision
    AND r.privacy_version = NEW.privacy_version AND r.terms_version = NEW.terms_version)
BEGIN SELECT RAISE(ABORT, 'legal-renewal-immutable'); END;

-- Only the current active generation can be renewed, at the server time, and
-- never while a withdrawal or an account erasure is in progress.
CREATE TRIGGER health_legal_renewal_fence BEFORE INSERT ON health_legal_renewals
WHEN NEW.accepted_at_ms != (CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))
  OR NOT EXISTS (
    SELECT 1 FROM sync_subjects s
    JOIN auth_principals p ON p.uid = s.uid
    JOIN health_consent_acceptances a ON a.uid = s.uid AND a.consent_revision = s.consent_revision
    WHERE s.uid = NEW.uid AND s.status = 'active' AND s.consent_revision = NEW.consent_revision
      AND s.erased_before_revision = s.consent_revision - 1 AND s.fence_epoch = p.auth_epoch
      AND p.status = 'active' AND p.verified_at_ms > 0 AND p.verified_at_ms <= NEW.accepted_at_ms
      AND a.accepted_at_ms <= NEW.accepted_at_ms
      AND (a.privacy_version != NEW.privacy_version OR a.terms_version != NEW.terms_version)
      AND NOT EXISTS (SELECT 1 FROM health_erasure_jobs j WHERE j.uid = s.uid AND j.status != 'complete')
      AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_intents i WHERE i.uid = s.uid)
      AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_requests r WHERE r.uid = s.uid)
  )
BEGIN SELECT RAISE(ABORT, 'legal-renewal-fenced'); END;
