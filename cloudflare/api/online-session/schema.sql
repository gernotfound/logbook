-- Candidate only: exercised on the current D1 schema by synthetic tests.
-- Not in the migration ledger. No production activation until conversion,
-- readers, client intents, erasure, Recovery and release gates are complete.
ALTER TABLE sync_state ADD COLUMN write_protocol INTEGER NOT NULL DEFAULT 3
  CHECK (write_protocol IN (3,4));

CREATE TABLE online_sync_receipts (
  uid TEXT NOT NULL REFERENCES sync_subjects(uid) ON DELETE RESTRICT,
  batch_id TEXT NOT NULL CHECK (length(batch_id) BETWEEN 16 AND 128),
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  session_witness TEXT NOT NULL CHECK (length(session_witness) = 64 AND session_witness NOT GLOB '*[^0-9a-f]*'),
  expected_revision INTEGER NOT NULL CHECK (expected_revision BETWEEN 0 AND 9007199254740990),
  committed_revision INTEGER NOT NULL CHECK (committed_revision = expected_revision + 1),
  consent_revision INTEGER NOT NULL CHECK (consent_revision >= 1 AND consent_revision % 2 = 1),
  fence_epoch INTEGER NOT NULL CHECK (fence_epoch >= 1),
  document_count INTEGER NOT NULL CHECK (document_count BETWEEN 1 AND 8),
  PRIMARY KEY (uid,batch_id),
  UNIQUE (uid,committed_revision)
);

CREATE TRIGGER online_sync_receipt_fence BEFORE INSERT ON online_sync_receipts
BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM online_sync_receipts r WHERE r.uid=NEW.uid
      AND (r.batch_id=NEW.batch_id OR r.committed_revision=NEW.committed_revision)
  ) THEN RAISE(ABORT,'online-receipt-immutable') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM sync_state h
    JOIN sync_subjects s ON s.uid=h.uid
    JOIN sync_writable_cloud_key k ON k.uid=s.uid AND k.consent_revision=s.consent_revision
    JOIN auth_principals p ON p.uid=s.uid
    JOIN auth_sessions t ON t.uid=s.uid
    WHERE h.uid=NEW.uid AND h.write_protocol=4 AND h.revision=NEW.expected_revision
      AND s.status='active' AND s.consent_revision=NEW.consent_revision
      AND s.fence_epoch=NEW.fence_epoch AND p.status='active'
      AND p.auth_epoch=NEW.fence_epoch AND t.auth_epoch=p.auth_epoch
      AND t.revoked_at_ms IS NULL AND t.csrf_hash=NEW.session_witness
      AND t.issued_at_ms <= CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
      AND t.idle_expires_at_ms > CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
      AND t.absolute_expires_at_ms > CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
  ) THEN RAISE(ABORT,'online-write-fenced') END;
END;

CREATE TRIGGER online_sync_receipt_immutable BEFORE UPDATE ON online_sync_receipts
BEGIN SELECT RAISE(ABORT,'online-receipt-immutable'); END;
CREATE TRIGGER online_sync_receipt_no_active_delete BEFORE DELETE ON online_sync_receipts
WHEN EXISTS (SELECT 1 FROM sync_subjects s WHERE s.uid=OLD.uid AND s.status='active')
BEGIN SELECT RAISE(ABORT,'online-receipt-immutable'); END;

-- An upgraded owner cannot be written through the previous protocol, even
-- if an old browser possesses a still-current cookie and a valid replica.
CREATE TRIGGER online_sync_old_receipt_fence BEFORE INSERT ON sync_receipts
WHEN EXISTS (SELECT 1 FROM sync_state h WHERE h.uid=NEW.uid AND h.write_protocol=4)
BEGIN SELECT RAISE(ABORT,'online-protocol-required'); END;
CREATE TRIGGER online_sync_old_membership_fence BEFORE INSERT ON sync_replica_mutations
WHEN EXISTS (SELECT 1 FROM sync_state h WHERE h.uid=NEW.uid AND h.write_protocol=4)
BEGIN SELECT RAISE(ABORT,'online-protocol-required'); END;

CREATE TRIGGER online_sync_no_protocol_downgrade BEFORE UPDATE OF write_protocol ON sync_state
WHEN OLD.write_protocol=4 AND NEW.write_protocol!=4
BEGIN SELECT RAISE(ABORT,'online-protocol-required'); END;

-- Active revision advances (including the old direct cancellation UPDATE)
-- require the new receipt and all its documents in the same D1 batch.
CREATE TRIGGER online_sync_revision_fence BEFORE UPDATE OF revision ON sync_state
WHEN OLD.write_protocol=4
  AND EXISTS (SELECT 1 FROM sync_subjects s WHERE s.uid=OLD.uid AND s.status='active')
  AND NOT EXISTS (
    SELECT 1 FROM online_sync_receipts r WHERE r.uid=OLD.uid
      AND r.expected_revision=OLD.revision AND r.committed_revision=NEW.revision
      AND r.document_count=(SELECT count(*) FROM sync_documents d WHERE d.uid=OLD.uid AND d.revision=NEW.revision)
  )
BEGIN SELECT RAISE(ABORT,'online-write-fenced'); END;

CREATE TRIGGER online_sync_document_insert_fence BEFORE INSERT ON sync_documents
WHEN EXISTS (SELECT 1 FROM sync_state h WHERE h.uid=NEW.uid AND h.write_protocol=4)
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM sync_state h JOIN online_sync_receipts r ON r.uid=h.uid
    WHERE h.uid=NEW.uid AND r.expected_revision=h.revision AND r.committed_revision=NEW.revision
      AND json_extract(NEW.envelope_json,'$._sync.protocolVersion')=4
      AND json_extract(NEW.envelope_json,'$._sync.revision')=NEW.revision
      AND json_extract(NEW.envelope_json,'$._sync.consentRevision')=r.consent_revision
      AND json_extract(NEW.envelope_json,'$._sealed.version')=2
  ) THEN RAISE(ABORT,'online-document-fenced') END;
END;

CREATE TRIGGER online_sync_document_update_fence BEFORE UPDATE ON sync_documents
WHEN EXISTS (SELECT 1 FROM sync_state h WHERE h.uid=OLD.uid AND h.write_protocol=4)
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM sync_state h JOIN online_sync_receipts r ON r.uid=h.uid
    WHERE h.uid=OLD.uid AND NEW.uid=OLD.uid AND NEW.path=OLD.path
      AND r.expected_revision=h.revision AND r.committed_revision=NEW.revision
      AND json_extract(NEW.envelope_json,'$._sync.protocolVersion')=4
      AND json_extract(NEW.envelope_json,'$._sync.revision')=NEW.revision
      AND json_extract(NEW.envelope_json,'$._sync.consentRevision')=r.consent_revision
      AND json_extract(NEW.envelope_json,'$._sealed.version')=2
  ) THEN RAISE(ABORT,'online-document-fenced') END;
END;


-- Candidate lifecycle fence: a legacy erasure runner must never attest key
-- destruction while new receipt evidence survives. Full bounded cleanup and
-- independent terminal proof remain required before migration activation.
CREATE TRIGGER online_sync_erasure_data_fence BEFORE UPDATE OF phase ON health_erasure_jobs
WHEN NEW.phase='awaiting-keys'
  AND EXISTS (SELECT 1 FROM online_sync_receipts r WHERE r.uid=NEW.uid)
BEGIN SELECT RAISE(ABORT,'online-receipts-not-erased'); END;

CREATE TRIGGER online_sync_erasure_finalization_fence BEFORE INSERT ON health_erasure_finalizations
WHEN EXISTS (SELECT 1 FROM online_sync_receipts r WHERE r.uid=NEW.uid)
BEGIN SELECT RAISE(ABORT,'online-receipts-not-erased'); END;
