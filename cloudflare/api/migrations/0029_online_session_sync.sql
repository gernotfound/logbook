-- Additive Protocol 4 schema. Existing owners remain Protocol 3 until a
-- verified conversion switches their writer; no data reset or activation.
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
  document_count INTEGER NOT NULL CHECK (document_count BETWEEN 1 AND 8192),
  bulk_manifest_json TEXT,
  bulk_recovery_generation INTEGER,
  CHECK ((document_count<=8 AND bulk_manifest_json IS NULL AND bulk_recovery_generation IS NULL)
    OR (document_count>8 AND bulk_manifest_json IS NOT NULL AND json_valid(bulk_manifest_json)
      AND json_type(bulk_manifest_json)='array' AND json_array_length(bulk_manifest_json)=document_count
      AND length(CAST(bulk_manifest_json AS BLOB))<=1200000
      AND bulk_recovery_generation IS NOT NULL AND bulk_recovery_generation>=1)),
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


-- Independent SQL guards also protect against stale cleanup workers.
CREATE TRIGGER online_sync_erasure_data_fence BEFORE UPDATE OF phase ON health_erasure_jobs
WHEN NEW.phase='awaiting-keys'
  AND (EXISTS (SELECT 1 FROM online_sync_receipts r WHERE r.uid=NEW.uid)
    OR EXISTS (SELECT 1 FROM online_conversion_documents v WHERE v.uid=NEW.uid)
    OR EXISTS (SELECT 1 FROM online_bulk_documents v WHERE v.uid=NEW.uid)
    OR EXISTS (SELECT 1 FROM online_conversion_receipts v WHERE v.uid=NEW.uid))
BEGIN SELECT RAISE(ABORT,'online-receipts-not-erased'); END;

CREATE TRIGGER online_sync_erasure_finalization_fence BEFORE INSERT ON health_erasure_finalizations
WHEN EXISTS (SELECT 1 FROM online_sync_receipts r WHERE r.uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_conversion_documents v WHERE v.uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_bulk_documents v WHERE v.uid=NEW.uid)
    OR EXISTS (SELECT 1 FROM online_conversion_receipts v WHERE v.uid=NEW.uid)
BEGIN SELECT RAISE(ABORT,'online-receipts-not-erased'); END;


-- Bounded, restartable preparation. The V3 row is still authoritative until
-- the single conversion receipt transaction. Retain the exact old ciphertext
-- (including private conflict alternatives) after the switch, not a relabel.
CREATE TABLE online_conversion_documents (
  uid TEXT NOT NULL REFERENCES sync_subjects(uid) ON DELETE RESTRICT,
  path TEXT NOT NULL CHECK (path='' OR (
    (path GLOB 'history_months/[0-9][0-9][0-9][0-9]-[0-1][0-9]'
      OR path GLOB 'nutrition_months/[0-9][0-9][0-9][0-9]-[0-1][0-9]')
      AND substr(path,-2,2) BETWEEN '01' AND '12')),
  conversion_id TEXT NOT NULL CHECK (length(conversion_id) BETWEEN 16 AND 128),
  expected_revision INTEGER NOT NULL CHECK (expected_revision BETWEEN 0 AND 9007199254740990),
  source_revision INTEGER NOT NULL CHECK (source_revision BETWEEN 1 AND expected_revision),
  session_witness TEXT NOT NULL CHECK (length(session_witness)=64 AND session_witness NOT GLOB '*[^0-9a-f]*'),
  consent_revision INTEGER NOT NULL CHECK (consent_revision>=1 AND consent_revision%2=1),
  fence_epoch INTEGER NOT NULL CHECK (fence_epoch>=1),
  recovery_generation INTEGER NOT NULL CHECK (recovery_generation>=1),
  legacy_envelope_json TEXT NOT NULL CHECK (length(CAST(legacy_envelope_json AS BLOB)) BETWEEN 1 AND 950000 AND json_valid(legacy_envelope_json)),
  converted_envelope_json TEXT CHECK (converted_envelope_json IS NULL OR (
    length(CAST(converted_envelope_json AS BLOB)) BETWEEN 1 AND 950000 AND json_valid(converted_envelope_json))),
  PRIMARY KEY (uid,path)
);

CREATE TABLE online_conversion_receipts (
  uid TEXT PRIMARY KEY REFERENCES sync_subjects(uid) ON DELETE RESTRICT,
  conversion_id TEXT NOT NULL CHECK (length(conversion_id) BETWEEN 16 AND 128),
  expected_revision INTEGER NOT NULL CHECK (expected_revision BETWEEN 0 AND 9007199254740990),
  committed_revision INTEGER NOT NULL CHECK (committed_revision=expected_revision+1),
  session_witness TEXT NOT NULL CHECK (length(session_witness)=64 AND session_witness NOT GLOB '*[^0-9a-f]*'),
  consent_revision INTEGER NOT NULL CHECK (consent_revision>=1 AND consent_revision%2=1),
  fence_epoch INTEGER NOT NULL CHECK (fence_epoch>=1),
  recovery_generation INTEGER NOT NULL CHECK (recovery_generation>=1),
  document_count INTEGER NOT NULL CHECK (document_count BETWEEN 0 AND 8192)
);

-- SQL checks the same current source row and live session at preparation and
-- again on the final transaction. Staged data never constitutes a diary.
CREATE TRIGGER online_conversion_stage_insert BEFORE INSERT ON online_conversion_documents
BEGIN
  SELECT CASE WHEN NEW.converted_envelope_json IS NULL OR NOT EXISTS (
    SELECT 1 FROM sync_state h JOIN sync_subjects s ON s.uid=h.uid
    JOIN sync_writable_cloud_key k ON k.uid=s.uid AND k.consent_revision=s.consent_revision
    JOIN auth_principals p ON p.uid=s.uid JOIN auth_sessions t ON t.uid=s.uid
    WHERE h.uid=NEW.uid AND h.write_protocol=3 AND h.revision=NEW.expected_revision
      AND s.consent_revision=NEW.consent_revision AND s.fence_epoch=NEW.fence_epoch
      AND p.auth_epoch=NEW.fence_epoch AND t.auth_epoch=p.auth_epoch
      AND t.revoked_at_ms IS NULL AND t.csrf_hash=NEW.session_witness
      AND t.issued_at_ms<=CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
      AND t.idle_expires_at_ms>CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
      AND t.absolute_expires_at_ms>CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
  )
    OR NOT EXISTS (SELECT 1 FROM sync_documents d WHERE d.uid=NEW.uid AND d.path=NEW.path
      AND d.revision=NEW.source_revision AND d.envelope_json=NEW.legacy_envelope_json)
    OR json_extract(NEW.legacy_envelope_json,'$._sync.protocolVersion') IS NOT 3
    OR json_extract(NEW.legacy_envelope_json,'$._sealed.version') IS NOT 1
    OR json_extract(NEW.legacy_envelope_json,'$._sync.writer.consentRevision') IS NOT NEW.consent_revision
    OR json_extract(NEW.converted_envelope_json,'$._sync.protocolVersion') IS NOT 4
    OR json_extract(NEW.converted_envelope_json,'$._sealed.version') IS NOT 2
    OR json_extract(NEW.converted_envelope_json,'$._sync.consentRevision') IS NOT NEW.consent_revision
    OR json_extract(NEW.converted_envelope_json,'$._sync.revision') IS NOT (NEW.expected_revision+1)
    THEN RAISE(ABORT,'online-conversion-fenced') END;
  SELECT CASE WHEN EXISTS (SELECT 1 FROM online_conversion_documents d
    WHERE d.uid=NEW.uid AND d.path=NEW.path AND d.conversion_id=NEW.conversion_id)
    THEN RAISE(ABORT,'online-conversion-stage-immutable') END;
END;

CREATE TRIGGER online_conversion_stage_update BEFORE UPDATE ON online_conversion_documents
BEGIN
  SELECT CASE WHEN NEW.uid!=OLD.uid OR NEW.path!=OLD.path
    THEN RAISE(ABORT,'online-conversion-fenced') END;
  SELECT CASE WHEN NEW.converted_envelope_json IS NOT NULL AND (
    NEW.converted_envelope_json IS NULL OR NOT EXISTS (
    SELECT 1 FROM sync_state h JOIN sync_subjects s ON s.uid=h.uid
    JOIN sync_writable_cloud_key k ON k.uid=s.uid AND k.consent_revision=s.consent_revision
    JOIN auth_principals p ON p.uid=s.uid JOIN auth_sessions t ON t.uid=s.uid
    WHERE h.uid=NEW.uid AND h.write_protocol=3 AND h.revision=NEW.expected_revision
      AND s.consent_revision=NEW.consent_revision AND s.fence_epoch=NEW.fence_epoch
      AND p.auth_epoch=NEW.fence_epoch AND t.auth_epoch=p.auth_epoch
      AND t.revoked_at_ms IS NULL AND t.csrf_hash=NEW.session_witness
      AND t.issued_at_ms<=CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
      AND t.idle_expires_at_ms>CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
      AND t.absolute_expires_at_ms>CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
  )
    OR NOT EXISTS (SELECT 1 FROM sync_documents d WHERE d.uid=NEW.uid AND d.path=NEW.path
      AND d.revision=NEW.source_revision AND d.envelope_json=NEW.legacy_envelope_json)
    OR json_extract(NEW.legacy_envelope_json,'$._sync.protocolVersion') IS NOT 3
    OR json_extract(NEW.legacy_envelope_json,'$._sealed.version') IS NOT 1
    OR json_extract(NEW.legacy_envelope_json,'$._sync.writer.consentRevision') IS NOT NEW.consent_revision
    OR json_extract(NEW.converted_envelope_json,'$._sync.protocolVersion') IS NOT 4
    OR json_extract(NEW.converted_envelope_json,'$._sealed.version') IS NOT 2
    OR json_extract(NEW.converted_envelope_json,'$._sync.consentRevision') IS NOT NEW.consent_revision
    OR json_extract(NEW.converted_envelope_json,'$._sync.revision') IS NOT (NEW.expected_revision+1)
    OR (NEW.conversion_id=OLD.conversion_id AND (
      NEW.expected_revision!=OLD.expected_revision OR NEW.source_revision!=OLD.source_revision
      OR NEW.session_witness!=OLD.session_witness OR NEW.consent_revision!=OLD.consent_revision
      OR NEW.fence_epoch!=OLD.fence_epoch OR NEW.recovery_generation!=OLD.recovery_generation
      OR NEW.legacy_envelope_json!=OLD.legacy_envelope_json
      OR NEW.converted_envelope_json IS NOT OLD.converted_envelope_json
    ))) THEN RAISE(ABORT,'online-conversion-fenced') END;
  -- The only nulling is post-switch disposal of the duplicate V4 staging
  -- ciphertext. Old V3 bytes and all scope fields remain immutable.
  SELECT CASE WHEN NEW.converted_envelope_json IS NULL AND (
    OLD.converted_envelope_json IS NULL
    OR NEW.conversion_id!=OLD.conversion_id OR NEW.expected_revision!=OLD.expected_revision
    OR NEW.source_revision!=OLD.source_revision OR NEW.session_witness!=OLD.session_witness
    OR NEW.consent_revision!=OLD.consent_revision OR NEW.fence_epoch!=OLD.fence_epoch
    OR NEW.recovery_generation!=OLD.recovery_generation OR NEW.legacy_envelope_json!=OLD.legacy_envelope_json
    OR NOT EXISTS (SELECT 1 FROM online_conversion_receipts r JOIN sync_state h ON h.uid=r.uid
      JOIN sync_documents d ON d.uid=h.uid AND d.path=OLD.path
      WHERE r.uid=OLD.uid AND r.conversion_id=OLD.conversion_id
        AND h.write_protocol=4 AND h.revision=r.committed_revision
        AND d.revision=r.committed_revision AND d.envelope_json=OLD.converted_envelope_json)
  ) THEN RAISE(ABORT,'online-conversion-fenced') END;
END;

CREATE TRIGGER online_conversion_stage_no_active_delete BEFORE DELETE ON online_conversion_documents
WHEN EXISTS (SELECT 1 FROM sync_subjects s WHERE s.uid=OLD.uid AND s.status='active')
BEGIN SELECT RAISE(ABORT,'online-conversion-fenced'); END;

CREATE TRIGGER online_conversion_receipt_immutable BEFORE UPDATE ON online_conversion_receipts
BEGIN SELECT RAISE(ABORT,'online-conversion-immutable'); END;
CREATE TRIGGER online_conversion_receipt_no_active_delete BEFORE DELETE ON online_conversion_receipts
WHEN EXISTS (SELECT 1 FROM sync_subjects s WHERE s.uid=OLD.uid AND s.status='active')
BEGIN SELECT RAISE(ABORT,'online-conversion-immutable'); END;

CREATE TRIGGER online_conversion_receipt_fence BEFORE INSERT ON online_conversion_receipts
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM sync_state h JOIN sync_subjects s ON s.uid=h.uid
    JOIN sync_writable_cloud_key k ON k.uid=s.uid AND k.consent_revision=s.consent_revision
    JOIN auth_principals p ON p.uid=s.uid JOIN auth_sessions t ON t.uid=s.uid
    WHERE h.uid=NEW.uid AND h.write_protocol=3 AND h.revision=NEW.expected_revision
      AND s.consent_revision=NEW.consent_revision AND s.fence_epoch=NEW.fence_epoch
      AND p.auth_epoch=NEW.fence_epoch AND t.auth_epoch=p.auth_epoch
      AND t.revoked_at_ms IS NULL AND t.csrf_hash=NEW.session_witness
      AND t.issued_at_ms<=CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
      AND t.idle_expires_at_ms>CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
      AND t.absolute_expires_at_ms>CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
  )
    OR EXISTS (SELECT 1 FROM online_conversion_receipts r WHERE r.uid=NEW.uid)
    OR NEW.document_count!=(SELECT count(*) FROM sync_documents d WHERE d.uid=NEW.uid)
    OR NEW.document_count!=(SELECT count(*) FROM online_conversion_documents d WHERE d.uid=NEW.uid)
    OR (NEW.document_count>0 AND NOT EXISTS (SELECT 1 FROM sync_documents d WHERE d.uid=NEW.uid AND d.path=''))
    OR EXISTS (
      SELECT 1 FROM online_conversion_documents v LEFT JOIN sync_documents d ON d.uid=v.uid AND d.path=v.path
      WHERE v.uid=NEW.uid AND (
        d.path IS NULL OR d.revision!=v.source_revision OR d.envelope_json!=v.legacy_envelope_json
        OR v.conversion_id!=NEW.conversion_id OR v.expected_revision!=NEW.expected_revision
        OR v.session_witness!=NEW.session_witness OR v.consent_revision!=NEW.consent_revision
        OR v.fence_epoch!=NEW.fence_epoch OR v.recovery_generation!=NEW.recovery_generation
        OR v.converted_envelope_json IS NULL
      )
    )
    OR COALESCE((SELECT sum(length(CAST(legacy_envelope_json AS BLOB))) FROM online_conversion_documents WHERE uid=NEW.uid),0)>67108864
    OR COALESCE((SELECT sum(length(CAST(converted_envelope_json AS BLOB))) FROM online_conversion_documents WHERE uid=NEW.uid),0)>67108864
    THEN RAISE(ABORT,'online-conversion-fenced') END;
END;

-- No direct protocol upgrade, even for an empty account. The receipt is
-- inserted by the guarded conversion operation and owns the whole switch.
CREATE TRIGGER online_conversion_switch_fence BEFORE UPDATE OF write_protocol ON sync_state
WHEN OLD.write_protocol=3 AND NEW.write_protocol=4
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM online_conversion_receipts r WHERE r.uid=OLD.uid
      AND r.expected_revision=OLD.revision AND r.committed_revision=NEW.revision
      AND r.document_count=(SELECT count(*) FROM sync_documents d WHERE d.uid=OLD.uid)
      AND r.document_count=(SELECT count(*) FROM online_conversion_documents v WHERE v.uid=OLD.uid)
      AND NOT EXISTS (
        SELECT 1 FROM sync_documents d LEFT JOIN online_conversion_documents v ON v.uid=d.uid AND v.path=d.path
        WHERE d.uid=OLD.uid AND (v.path IS NULL OR v.conversion_id!=r.conversion_id
          OR d.revision!=NEW.revision OR d.envelope_json IS NOT v.converted_envelope_json)
      )
  ) THEN RAISE(ABORT,'online-conversion-fenced') END;
END;

CREATE TRIGGER online_conversion_apply AFTER INSERT ON online_conversion_receipts
BEGIN
  UPDATE sync_documents SET
    envelope_json=(SELECT v.converted_envelope_json FROM online_conversion_documents v
      WHERE v.uid=sync_documents.uid AND v.path=sync_documents.path),
    revision=NEW.committed_revision
  WHERE uid=NEW.uid;
  SELECT CASE WHEN changes()!=NEW.document_count THEN RAISE(ABORT,'online-conversion-fenced') END;
  UPDATE sync_state SET revision=NEW.committed_revision,write_protocol=4
  WHERE uid=NEW.uid AND revision=NEW.expected_revision AND write_protocol=3;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'online-conversion-fenced') END;
  UPDATE online_conversion_documents SET converted_envelope_json=NULL WHERE uid=NEW.uid;
  SELECT CASE WHEN changes()!=NEW.document_count THEN RAISE(ABORT,'online-conversion-fenced') END;
END;

-- Residual ciphertext or receipts from a restored/inconsistent primary must
-- block renewed consent, new key issuance and account completion, even if an
-- earlier finalization receipt survives. These checks do not authorize erasure.
CREATE TRIGGER online_sync_reaccept_residue_fence BEFORE INSERT ON health_consent_acceptances
WHEN NEW.consent_revision>1 AND (
  EXISTS (SELECT 1 FROM online_sync_receipts WHERE uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_conversion_documents WHERE uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_bulk_documents WHERE uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_conversion_receipts WHERE uid=NEW.uid))
BEGIN SELECT RAISE(ABORT,'online-receipts-not-erased'); END;

CREATE TRIGGER online_sync_reactivation_residue_fence BEFORE UPDATE OF status ON sync_subjects
WHEN OLD.status!='active' AND NEW.status='active' AND (
  EXISTS (SELECT 1 FROM online_sync_receipts WHERE uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_conversion_documents WHERE uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_bulk_documents WHERE uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_conversion_receipts WHERE uid=NEW.uid))
BEGIN SELECT RAISE(ABORT,'online-receipts-not-erased'); END;

CREATE TRIGGER online_sync_key_residue_fence BEFORE INSERT ON cloud_account_keys
WHEN EXISTS (SELECT 1 FROM online_sync_receipts WHERE uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_conversion_documents WHERE uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_bulk_documents WHERE uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_conversion_receipts WHERE uid=NEW.uid)
BEGIN SELECT RAISE(ABORT,'online-receipts-not-erased'); END;

CREATE TRIGGER online_sync_account_completion_residue_fence BEFORE INSERT ON kinde_account_erasure_completions
WHEN EXISTS (SELECT 1 FROM online_sync_receipts WHERE uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_conversion_documents WHERE uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_bulk_documents WHERE uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_conversion_receipts WHERE uid=NEW.uid)
BEGIN SELECT RAISE(ABORT,'online-receipts-not-erased'); END;

-- A bulk upload is only an unconfirmed copy of the immutable device intent.
-- Each bounded stage is fenced to the same owner, revision, session and
-- manifest hash. Only the receipt transaction can publish its documents.
CREATE TABLE online_bulk_documents (
  uid TEXT NOT NULL REFERENCES sync_subjects(uid) ON DELETE RESTRICT,
  path TEXT NOT NULL CHECK (path='' OR (
    (path GLOB 'history_months/[0-9][0-9][0-9][0-9]-[0-1][0-9]'
      OR path GLOB 'nutrition_months/[0-9][0-9][0-9][0-9]-[0-1][0-9]')
      AND substr(path,-2,2) BETWEEN '01' AND '12')),
  batch_id TEXT NOT NULL CHECK (length(batch_id) BETWEEN 16 AND 128),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  session_witness TEXT NOT NULL CHECK (length(session_witness)=64 AND session_witness NOT GLOB '*[^0-9a-f]*'),
  expected_revision INTEGER NOT NULL CHECK (expected_revision BETWEEN 0 AND 9007199254740990),
  consent_revision INTEGER NOT NULL CHECK (consent_revision>=1 AND consent_revision%2=1),
  fence_epoch INTEGER NOT NULL CHECK (fence_epoch>=1),
  recovery_generation INTEGER NOT NULL CHECK (recovery_generation>=1),
  document_count INTEGER NOT NULL CHECK (document_count BETWEEN 9 AND 8192),
  envelope_json TEXT NOT NULL CHECK (json_valid(envelope_json)),
  envelope_hash TEXT NOT NULL CHECK (length(envelope_hash)=64 AND envelope_hash NOT GLOB '*[^0-9a-f]*'),
  envelope_bytes INTEGER NOT NULL CHECK (envelope_bytes BETWEEN 1 AND 950000 AND envelope_bytes=length(CAST(envelope_json AS BLOB))),
  PRIMARY KEY (uid,path)
);

CREATE TRIGGER online_bulk_stage_fence BEFORE INSERT ON online_bulk_documents
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM sync_state h JOIN sync_subjects s ON s.uid=h.uid
    JOIN sync_writable_cloud_key k ON k.uid=s.uid AND k.consent_revision=s.consent_revision
    JOIN auth_principals p ON p.uid=s.uid JOIN auth_sessions t ON t.uid=s.uid
    WHERE h.uid=NEW.uid AND h.write_protocol=4 AND h.revision=NEW.expected_revision
      AND s.consent_revision=NEW.consent_revision AND s.fence_epoch=NEW.fence_epoch
      AND p.auth_epoch=NEW.fence_epoch AND t.auth_epoch=p.auth_epoch
      AND t.revoked_at_ms IS NULL AND t.csrf_hash=NEW.session_witness
      AND t.issued_at_ms<=CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
      AND t.idle_expires_at_ms>CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
      AND t.absolute_expires_at_ms>CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
  ) OR EXISTS (SELECT 1 FROM online_sync_receipts r WHERE r.uid=NEW.uid AND r.batch_id=NEW.batch_id)
    OR json_extract(NEW.envelope_json,'$._sync.protocolVersion') IS NOT 4
    OR json_extract(NEW.envelope_json,'$._sync.revision') IS NOT (NEW.expected_revision+1)
    OR json_extract(NEW.envelope_json,'$._sync.consentRevision') IS NOT NEW.consent_revision
    OR json_extract(NEW.envelope_json,'$._sealed.version') IS NOT 2
    OR EXISTS (SELECT 1 FROM online_bulk_documents d WHERE d.uid=NEW.uid AND (
      d.batch_id!=NEW.batch_id OR d.request_hash!=NEW.request_hash
      OR d.session_witness!=NEW.session_witness OR d.expected_revision!=NEW.expected_revision
      OR d.consent_revision!=NEW.consent_revision OR d.fence_epoch!=NEW.fence_epoch
      OR d.recovery_generation!=NEW.recovery_generation OR d.document_count!=NEW.document_count
      OR (d.path=NEW.path AND (d.envelope_hash!=NEW.envelope_hash OR d.envelope_json!=NEW.envelope_json))
    ))
    OR (NOT EXISTS (SELECT 1 FROM online_bulk_documents d WHERE d.uid=NEW.uid AND d.path=NEW.path)
      AND ((SELECT count(*) FROM online_bulk_documents d WHERE d.uid=NEW.uid)>=NEW.document_count
        OR COALESCE((SELECT sum(envelope_bytes) FROM online_bulk_documents d WHERE d.uid=NEW.uid),0)+NEW.envelope_bytes>67108864))
    THEN RAISE(ABORT,'online-bulk-fenced') END;
END;

CREATE TRIGGER online_bulk_stage_immutable BEFORE UPDATE ON online_bulk_documents
BEGIN SELECT RAISE(ABORT,'online-bulk-immutable'); END;

-- Manifest membership and exact digests are checked in the same SQL
-- transaction as publication. A successful stage or count alone is not ACK.
CREATE TRIGGER online_bulk_receipt_fence BEFORE INSERT ON online_sync_receipts
WHEN NEW.document_count>8
BEGIN
  SELECT CASE WHEN NEW.document_count!=(SELECT count(*) FROM online_bulk_documents d WHERE d.uid=NEW.uid)
    OR NEW.document_count!=(SELECT count(DISTINCT json_extract(value,'$.path')) FROM json_each(NEW.bulk_manifest_json))
    OR EXISTS (SELECT 1 FROM online_bulk_documents d WHERE d.uid=NEW.uid AND (
      d.batch_id!=NEW.batch_id OR d.request_hash!=NEW.request_hash
      OR d.expected_revision!=NEW.expected_revision OR d.session_witness!=NEW.session_witness
      OR d.consent_revision!=NEW.consent_revision OR d.fence_epoch!=NEW.fence_epoch
      OR d.recovery_generation!=NEW.bulk_recovery_generation OR d.document_count!=NEW.document_count
      OR NOT EXISTS (SELECT 1 FROM json_each(NEW.bulk_manifest_json) m
        WHERE json_extract(m.value,'$.path')=d.path AND json_extract(m.value,'$.hash')=d.envelope_hash)
    ))
    OR (NOT EXISTS (SELECT 1 FROM sync_documents d WHERE d.uid=NEW.uid AND d.path='')
      AND NOT EXISTS (SELECT 1 FROM online_bulk_documents d WHERE d.uid=NEW.uid AND d.path=''))
    OR NEW.document_count+(SELECT count(*) FROM sync_documents d WHERE d.uid=NEW.uid
      AND NOT EXISTS (SELECT 1 FROM online_bulk_documents b WHERE b.uid=d.uid AND b.path=d.path))>8192
    OR COALESCE((SELECT sum(envelope_bytes) FROM online_bulk_documents d WHERE d.uid=NEW.uid),0)
      +COALESCE((SELECT sum(length(CAST(envelope_json AS BLOB))) FROM sync_documents d WHERE d.uid=NEW.uid
        AND NOT EXISTS (SELECT 1 FROM online_bulk_documents b WHERE b.uid=d.uid AND b.path=d.path)),0)>67108864
    THEN RAISE(ABORT,'online-bulk-fenced') END;
END;

CREATE TRIGGER online_bulk_apply AFTER INSERT ON online_sync_receipts
WHEN NEW.document_count>8
BEGIN
  INSERT INTO sync_documents(uid,path,envelope_json,revision)
    SELECT uid,path,envelope_json,NEW.committed_revision FROM online_bulk_documents
    WHERE uid=NEW.uid AND batch_id=NEW.batch_id
    ON CONFLICT(uid,path) DO UPDATE SET envelope_json=excluded.envelope_json,revision=excluded.revision;
  SELECT CASE WHEN changes()!=NEW.document_count THEN RAISE(ABORT,'online-bulk-fenced') END;
  UPDATE sync_state SET revision=NEW.committed_revision
    WHERE uid=NEW.uid AND revision=NEW.expected_revision AND write_protocol=4;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'online-bulk-fenced') END;
END;

-- Once another authoritative revision exists, the staged ciphertext can no
-- longer commit. The original intent remains in the encrypted device vault.
-- Withdrawal uses only the bounded erasure runner, never this cleanup.
CREATE TRIGGER online_bulk_discard_superseded AFTER UPDATE OF revision ON sync_state
WHEN NEW.revision>OLD.revision AND EXISTS (SELECT 1 FROM sync_subjects s WHERE s.uid=NEW.uid AND s.status='active')
BEGIN
  DELETE FROM online_bulk_documents WHERE uid=NEW.uid AND expected_revision<NEW.revision;
END;
