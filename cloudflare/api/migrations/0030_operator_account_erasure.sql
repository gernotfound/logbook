-- Operator-ordered account erasure. The product owner starts it from the
-- Cloudflare Workflow; no public route, session or browser can create an order.
--
-- An order is both the suspension and the permanent register: it stores the
-- pseudonymous owner id, a closed reason and times, never an email or a Kinde
-- subject. Until it starts it changes neither the principal, its epoch nor any
-- fitness data, so cancelling it restores ordinary sign-in.
CREATE TABLE kinde_operator_erasure_orders (
  order_hash TEXT PRIMARY KEY CHECK (length(order_hash) = 64 AND order_hash NOT GLOB '*[^0-9a-f]*'),
  uid TEXT NOT NULL REFERENCES auth_principals(uid) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK (reason IN ('user-request', 'terms-violation', 'residual', 'other')),
  ordered_at_ms INTEGER NOT NULL CHECK (ordered_at_ms > 0),
  -- Seven days to cancel, except when the user asked for the erasure or when
  -- Kinde no longer has the identity (then: the interval between two lookups).
  execute_after_ms INTEGER NOT NULL CHECK (execute_after_ms = ordered_at_ms + CASE reason
    WHEN 'user-request' THEN 0 WHEN 'residual' THEN 3600000 ELSE 604800000 END),
  cancelled_at_ms INTEGER CHECK (cancelled_at_ms >= ordered_at_ms),
  started_at_ms INTEGER CHECK (started_at_ms >= execute_after_ms),
  absent_first_at_ms INTEGER CHECK (absent_first_at_ms >= ordered_at_ms),
  absent_confirmed_at_ms INTEGER CHECK (absent_confirmed_at_ms IS NULL
    OR (absent_first_at_ms IS NOT NULL AND absent_confirmed_at_ms >= absent_first_at_ms + 3600000)),
  completed_at_ms INTEGER CHECK (completed_at_ms >= ordered_at_ms),
  CHECK (cancelled_at_ms IS NULL OR (started_at_ms IS NULL AND completed_at_ms IS NULL))
) STRICT;

CREATE UNIQUE INDEX kinde_operator_erasure_orders_open_owner
  ON kinde_operator_erasure_orders(uid) WHERE cancelled_at_ms IS NULL;

-- SQLite cannot alter a CHECK. Rebuild the intent table and, because of the
-- foreign keys, its children: stage every row, drop children first, recreate
-- the reviewed definitions, reload, and only then restore the triggers, whose
-- fences would (correctly) refuse to replay historical decisions.
CREATE TABLE stage_0030_kinde_account_erasure_intents AS SELECT * FROM kinde_account_erasure_intents;
CREATE TABLE stage_0030_kinde_account_erasure_requests AS SELECT * FROM kinde_account_erasure_requests;
CREATE TABLE stage_0030_kinde_account_erasure_provider_progress AS SELECT * FROM kinde_account_erasure_provider_progress;
CREATE TABLE stage_0030_kinde_account_erasure_provider_events AS SELECT * FROM kinde_account_erasure_provider_events;
CREATE TABLE stage_0030_kinde_account_erasure_completions AS SELECT * FROM kinde_account_erasure_completions;
CREATE TABLE stage_0030_kinde_account_erasure_retries AS SELECT * FROM kinde_account_erasure_retries;

DROP TABLE kinde_account_erasure_completions;
DROP TABLE kinde_account_erasure_provider_events;
DROP TABLE kinde_account_erasure_provider_progress;
DROP TABLE kinde_account_erasure_retries;
DROP TABLE kinde_account_erasure_requests;
DROP TABLE kinde_account_erasure_intents;

CREATE TABLE kinde_account_erasure_intents (
  uid TEXT PRIMARY KEY REFERENCES auth_principals(uid) ON DELETE RESTRICT,
  auth_epoch INTEGER NOT NULL CHECK (auth_epoch BETWEEN 1 AND 9007199254740990),
  receipt_hash TEXT NOT NULL UNIQUE CHECK (length(receipt_hash) = 64 AND receipt_hash NOT GLOB '*[^0-9a-f]*'),
  reauthenticated_at_ms INTEGER CHECK (reauthenticated_at_ms > 0 AND reauthenticated_at_ms % 1000 = 0),
  confirmed_at_ms INTEGER NOT NULL CHECK (confirmed_at_ms > 0),
  inactivity_generation INTEGER,
  inactivity_recorded_at_ms INTEGER,
  inactivity_eligible_at_ms INTEGER,
  operator_order_hash TEXT UNIQUE CHECK (
    length(operator_order_hash) = 64 AND operator_order_hash NOT GLOB '*[^0-9a-f]*'
  ),
  CHECK (
    (operator_order_hash IS NULL AND reauthenticated_at_ms IS NOT NULL AND inactivity_generation IS NULL
      AND inactivity_recorded_at_ms IS NULL AND inactivity_eligible_at_ms IS NULL
      AND confirmed_at_ms >= reauthenticated_at_ms AND confirmed_at_ms - reauthenticated_at_ms <= 300000)
    OR (operator_order_hash IS NULL AND reauthenticated_at_ms IS NULL AND inactivity_generation IS NOT NULL
      AND inactivity_recorded_at_ms IS NOT NULL AND inactivity_eligible_at_ms IS NOT NULL
      AND inactivity_generation >= 1 AND inactivity_recorded_at_ms > 0
      AND inactivity_eligible_at_ms >= inactivity_recorded_at_ms + 31536000000
      AND confirmed_at_ms >= inactivity_eligible_at_ms)
    OR (operator_order_hash IS NOT NULL AND reauthenticated_at_ms IS NULL
      AND inactivity_generation IS NULL AND inactivity_recorded_at_ms IS NULL
      AND inactivity_eligible_at_ms IS NULL)
  )
) STRICT;

CREATE TABLE kinde_account_erasure_requests (
  uid TEXT PRIMARY KEY REFERENCES kinde_account_erasure_intents(uid) ON DELETE RESTRICT,
  prior_auth_epoch INTEGER NOT NULL CHECK (prior_auth_epoch BETWEEN 1 AND 9007199254740990),
  receipt_hash TEXT NOT NULL UNIQUE CHECK (length(receipt_hash) = 64 AND receipt_hash NOT GLOB '*[^0-9a-f]*'),
  reauthenticated_at_ms INTEGER CHECK (reauthenticated_at_ms > 0 AND reauthenticated_at_ms % 1000 = 0),
  requested_at_ms INTEGER NOT NULL CHECK (requested_at_ms > 0 AND (
    reauthenticated_at_ms IS NULL OR
    (requested_at_ms >= reauthenticated_at_ms AND requested_at_ms - reauthenticated_at_ms <= 300000)
  ))
) STRICT;

CREATE TABLE kinde_account_erasure_provider_progress (
  uid TEXT PRIMARY KEY REFERENCES kinde_account_erasure_requests(uid) ON DELETE RESTRICT,
  lease_epoch INTEGER NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
  lease_token TEXT CHECK (lease_token IS NULL OR (length(lease_token) = 64 AND lease_token NOT GLOB '*[^0-9a-f]*')),
  lease_until_ms INTEGER NOT NULL DEFAULT 0 CHECK (lease_until_ms >= 0),
  present_at_ms INTEGER CHECK (present_at_ms > 0),
  delete_started_at_ms INTEGER CHECK (
    delete_started_at_ms IS NULL OR (present_at_ms IS NOT NULL AND delete_started_at_ms >= present_at_ms)
  ),
  delete_acknowledged_at_ms INTEGER CHECK (
    delete_acknowledged_at_ms IS NULL
      OR (delete_started_at_ms IS NOT NULL AND delete_acknowledged_at_ms >= delete_started_at_ms)
  )
) STRICT;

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

CREATE TABLE kinde_account_erasure_completions (
  uid TEXT PRIMARY KEY REFERENCES kinde_account_erasure_requests(uid) ON DELETE RESTRICT,
  completed_at_ms INTEGER NOT NULL CHECK (completed_at_ms > 0),
  lease_epoch INTEGER NOT NULL CHECK (lease_epoch >= 1),
  lease_token TEXT NOT NULL CHECK (length(lease_token) = 64 AND lease_token NOT GLOB '*[^0-9a-f]*')
) STRICT;

CREATE TABLE kinde_account_erasure_retries (
  uid TEXT PRIMARY KEY REFERENCES kinde_account_erasure_intents(uid) ON DELETE CASCADE,
  failure_count INTEGER NOT NULL CHECK (failure_count BETWEEN 1 AND 7),
  retry_after_ms INTEGER NOT NULL CHECK (retry_after_ms BETWEEN 1 AND 9007199254740991)
) STRICT;

INSERT INTO kinde_account_erasure_intents (
  uid, auth_epoch, receipt_hash, reauthenticated_at_ms, confirmed_at_ms,
  inactivity_generation, inactivity_recorded_at_ms, inactivity_eligible_at_ms
) SELECT uid, auth_epoch, receipt_hash, reauthenticated_at_ms, confirmed_at_ms,
  inactivity_generation, inactivity_recorded_at_ms, inactivity_eligible_at_ms
FROM stage_0030_kinde_account_erasure_intents;

INSERT INTO kinde_account_erasure_requests (
  uid, prior_auth_epoch, receipt_hash, reauthenticated_at_ms, requested_at_ms
) SELECT uid, prior_auth_epoch, receipt_hash, reauthenticated_at_ms, requested_at_ms
FROM stage_0030_kinde_account_erasure_requests;

INSERT INTO kinde_account_erasure_provider_progress (
  uid, lease_epoch, lease_token, lease_until_ms, present_at_ms, delete_started_at_ms,
  delete_acknowledged_at_ms
) SELECT uid, lease_epoch, lease_token, lease_until_ms, present_at_ms, delete_started_at_ms,
  delete_acknowledged_at_ms
FROM stage_0030_kinde_account_erasure_provider_progress;

INSERT INTO kinde_account_erasure_provider_events (
  uid, event_id, event_at_ms, jwt_sha256, recorded_at_ms
) SELECT uid, event_id, event_at_ms, jwt_sha256, recorded_at_ms
FROM stage_0030_kinde_account_erasure_provider_events;

INSERT INTO kinde_account_erasure_completions (
  uid, completed_at_ms, lease_epoch, lease_token
) SELECT uid, completed_at_ms, lease_epoch, lease_token
FROM stage_0030_kinde_account_erasure_completions;

INSERT INTO kinde_account_erasure_retries (
  uid, failure_count, retry_after_ms
) SELECT uid, failure_count, retry_after_ms
FROM stage_0030_kinde_account_erasure_retries;

DROP TABLE stage_0030_kinde_account_erasure_intents;
DROP TABLE stage_0030_kinde_account_erasure_requests;
DROP TABLE stage_0030_kinde_account_erasure_provider_progress;
DROP TABLE stage_0030_kinde_account_erasure_provider_events;
DROP TABLE stage_0030_kinde_account_erasure_completions;
DROP TABLE stage_0030_kinde_account_erasure_retries;

-- Unchanged fences, except: the two inactivity triggers skip operator intents,
-- and the completion fence also accepts a confirmed absence from Kinde bound
-- to a started order. Every residue check still applies.
CREATE TRIGGER kinde_account_erasure_intent_fence
BEFORE INSERT ON kinde_account_erasure_intents
WHEN EXISTS (SELECT 1 FROM kinde_account_erasure_intents WHERE uid = NEW.uid OR receipt_hash = NEW.receipt_hash)
  OR NOT EXISTS (
    SELECT 1 FROM auth_principals p JOIN kinde_erasure_targets t ON t.uid = p.uid
    WHERE p.uid = NEW.uid AND p.status = 'active' AND p.auth_epoch = NEW.auth_epoch
  )
BEGIN SELECT RAISE(ABORT, 'kinde-account-erasure-intent-fenced'); END;

CREATE TRIGGER kinde_account_erasure_intent_immutable
BEFORE UPDATE ON kinde_account_erasure_intents
BEGIN SELECT RAISE(ABORT, 'kinde-account-erasure-intent-immutable'); END;

CREATE TRIGGER kinde_account_erasure_intent_no_early_delete
BEFORE DELETE ON kinde_account_erasure_intents
WHEN NOT EXISTS (SELECT 1 FROM auth_principals WHERE uid = OLD.uid AND status = 'deleted')
BEGIN SELECT RAISE(ABORT, 'kinde-account-erasure-intent-retained'); END;

CREATE TRIGGER kinde_account_erasure_request_fence
BEFORE INSERT ON kinde_account_erasure_requests
WHEN EXISTS (SELECT 1 FROM kinde_account_erasure_requests WHERE uid = NEW.uid OR receipt_hash = NEW.receipt_hash)
  OR NOT EXISTS (
    SELECT 1 FROM auth_principals p JOIN kinde_account_erasure_intents i ON i.uid = p.uid
    WHERE p.uid = NEW.uid AND p.status IN ('active', 'disabled')
      AND p.auth_epoch = NEW.prior_auth_epoch AND p.auth_epoch >= i.auth_epoch
      AND i.receipt_hash = NEW.receipt_hash AND i.reauthenticated_at_ms IS NEW.reauthenticated_at_ms
      AND i.confirmed_at_ms = NEW.requested_at_ms
  )
BEGIN SELECT RAISE(ABORT, 'kinde-account-erasure-request-fenced'); END;

CREATE TRIGGER kinde_account_erasure_request_immutable
BEFORE UPDATE ON kinde_account_erasure_requests
BEGIN SELECT RAISE(ABORT, 'kinde-account-erasure-request-immutable'); END;

CREATE TRIGGER kinde_account_erasure_request_no_early_delete
BEFORE DELETE ON kinde_account_erasure_requests
WHEN NOT EXISTS (SELECT 1 FROM auth_principals WHERE uid = OLD.uid AND status = 'deleted')
BEGIN SELECT RAISE(ABORT, 'kinde-account-erasure-request-retained'); END;

CREATE TRIGGER kinde_account_erasure_provider_initial
BEFORE INSERT ON kinde_account_erasure_provider_progress
WHEN NEW.lease_epoch != 0 OR NEW.lease_token IS NOT NULL OR NEW.lease_until_ms != 0
  OR NEW.present_at_ms IS NOT NULL OR NEW.delete_started_at_ms IS NOT NULL OR NEW.delete_acknowledged_at_ms IS NOT NULL
  OR EXISTS (SELECT 1 FROM kinde_account_erasure_provider_progress WHERE uid = NEW.uid)
BEGIN SELECT RAISE(ABORT, 'kinde-account-erasure-provider-fenced'); END;

CREATE TRIGGER kinde_account_erasure_provider_no_delete
BEFORE DELETE ON kinde_account_erasure_provider_progress
BEGIN SELECT RAISE(ABORT, 'kinde-account-erasure-provider-immutable'); END;

CREATE TRIGGER kinde_account_erasure_provider_monotone
BEFORE UPDATE ON kinde_account_erasure_provider_progress
WHEN NEW.uid != OLD.uid
  OR NEW.lease_epoch < OLD.lease_epoch OR NEW.lease_epoch > OLD.lease_epoch + 1
  OR (NEW.lease_epoch = OLD.lease_epoch AND NEW.lease_token IS NOT OLD.lease_token)
  OR (OLD.present_at_ms IS NOT NULL AND NEW.present_at_ms IS NOT OLD.present_at_ms)
  OR (OLD.delete_started_at_ms IS NOT NULL AND NEW.delete_started_at_ms IS NOT OLD.delete_started_at_ms)
  OR (OLD.delete_acknowledged_at_ms IS NOT NULL AND NEW.delete_acknowledged_at_ms IS NOT OLD.delete_acknowledged_at_ms)
BEGIN SELECT RAISE(ABORT, 'kinde-account-erasure-provider-fenced'); END;

CREATE TRIGGER kinde_account_erasure_complete
AFTER INSERT ON kinde_account_erasure_completions
BEGIN
  UPDATE auth_principals SET status = 'deleted'
  WHERE uid = NEW.uid AND status = 'disabled';
  SELECT CASE WHEN changes() != 1 THEN RAISE(ABORT, 'kinde-account-erasure-completion-fenced') END;
  DELETE FROM kinde_erasure_targets WHERE uid = NEW.uid;
  SELECT CASE WHEN changes() != 1 THEN RAISE(ABORT, 'kinde-account-erasure-completion-fenced') END;
END;

CREATE TRIGGER kinde_account_erasure_completion_immutable_update
BEFORE UPDATE ON kinde_account_erasure_completions
BEGIN SELECT RAISE(ABORT, 'kinde-account-erasure-completion-immutable'); END;

CREATE TRIGGER kinde_account_erasure_completion_immutable_delete
BEFORE DELETE ON kinde_account_erasure_completions
BEGIN SELECT RAISE(ABORT, 'kinde-account-erasure-completion-immutable'); END;

CREATE TRIGGER kinde_inactivity_intent_freeze
AFTER INSERT ON kinde_account_erasure_intents
WHEN NEW.reauthenticated_at_ms IS NULL AND NEW.operator_order_hash IS NULL
BEGIN
  UPDATE auth_principals SET status = 'disabled'
  WHERE uid = NEW.uid AND status = 'active' AND auth_epoch = NEW.auth_epoch;
  SELECT CASE WHEN changes() != 1 THEN RAISE(ABORT, 'kinde-inactivity-intent-fenced') END;
END;

CREATE TRIGGER kinde_account_erasure_activity_terminal_fence
BEFORE INSERT ON kinde_account_erasure_completions
WHEN EXISTS (SELECT 1 FROM kinde_account_activity WHERE uid = NEW.uid)
BEGIN SELECT RAISE(ABORT, 'kinde-account-erasure-completion-fenced'); END;

CREATE TRIGGER kinde_account_erasure_retry_no_terminal
BEFORE INSERT ON kinde_account_erasure_retries
WHEN EXISTS (SELECT 1 FROM kinde_account_erasure_completions WHERE uid = NEW.uid)
BEGIN SELECT RAISE(ABORT, 'kinde-erasure-retry-terminal'); END;

CREATE TRIGGER kinde_account_erasure_retry_terminal_cleanup
AFTER INSERT ON kinde_account_erasure_completions
BEGIN DELETE FROM kinde_account_erasure_retries WHERE uid = NEW.uid; END;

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
        OR EXISTS (
          SELECT 1 FROM kinde_operator_erasure_orders o
          WHERE o.uid = x.uid AND o.cancelled_at_ms IS NULL AND o.started_at_ms IS NOT NULL
            AND o.absent_confirmed_at_ms <= NEW.completed_at_ms
            AND (x.delete_started_at_ms IS NULL OR o.absent_first_at_ms >= x.delete_started_at_ms)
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

CREATE TRIGGER kinde_inactivity_intent_fence
BEFORE INSERT ON kinde_account_erasure_intents
WHEN NEW.reauthenticated_at_ms IS NULL AND NEW.operator_order_hash IS NULL AND (
  NEW.confirmed_at_ms IS NOT
    (CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))
  OR NOT EXISTS (
    SELECT 1 FROM auth_principals p
    LEFT JOIN kinde_account_activity a ON a.uid = p.uid
    CROSS JOIN kinde_inactivity_control c
    WHERE p.uid = NEW.uid AND p.auth_epoch = NEW.auth_epoch AND p.status = 'active'
      AND typeof(COALESCE(a.last_recorded_at_ms, p.verified_at_ms)) = 'integer'
      AND COALESCE(a.last_recorded_at_ms, p.verified_at_ms) = NEW.inactivity_recorded_at_ms
      AND NEW.inactivity_recorded_at_ms > 0
      AND c.singleton = 1 AND c.mode = 'enabled' AND c.generation = NEW.inactivity_generation
  )
  OR EXISTS (
    SELECT 1 FROM auth_sessions t WHERE t.uid = NEW.uid AND t.auth_epoch = NEW.auth_epoch
      AND t.revoked_at_ms IS NULL AND t.issued_at_ms <= NEW.confirmed_at_ms
      AND t.idle_expires_at_ms > NEW.confirmed_at_ms AND t.absolute_expires_at_ms > NEW.confirmed_at_ms
  )
)
BEGIN SELECT RAISE(ABORT, 'kinde-inactivity-intent-fenced'); END;

CREATE TRIGGER online_sync_account_completion_residue_fence BEFORE INSERT ON kinde_account_erasure_completions
WHEN EXISTS (SELECT 1 FROM online_sync_receipts WHERE uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_bulk_documents WHERE uid=NEW.uid)
  OR EXISTS (SELECT 1 FROM online_conversion_receipts WHERE uid=NEW.uid)
BEGIN SELECT RAISE(ABORT,'online-receipts-not-erased'); END;

-- Order lifecycle. All times come from the database clock.
CREATE TRIGGER kinde_operator_erasure_order_fence
BEFORE INSERT ON kinde_operator_erasure_orders
WHEN NEW.ordered_at_ms IS NOT
    (CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))
  OR NEW.cancelled_at_ms IS NOT NULL OR NEW.started_at_ms IS NOT NULL
  OR NEW.absent_first_at_ms IS NOT NULL OR NEW.absent_confirmed_at_ms IS NOT NULL
  OR NEW.completed_at_ms IS NOT NULL
  OR NOT EXISTS (
    SELECT 1 FROM auth_principals p
    JOIN kinde_erasure_targets t ON t.uid = p.uid
    LEFT JOIN kinde_account_erasure_intents i ON i.uid = p.uid
    WHERE p.uid = NEW.uid AND (
      (p.status = 'active' AND i.uid IS NULL)
      -- An erasure already decided can stall when Kinde lost the identity first.
      OR (NEW.reason = 'residual' AND p.status = 'disabled' AND i.uid IS NOT NULL)
    )
  )
BEGIN SELECT RAISE(ABORT, 'kinde-operator-erasure-order-fenced'); END;

-- Suspension is atomic with the order: end live sessions, then refuse new ones.
CREATE TRIGGER kinde_operator_erasure_order_suspend
AFTER INSERT ON kinde_operator_erasure_orders
BEGIN
  UPDATE auth_sessions SET revoked_at_ms = MAX(issued_at_ms, NEW.ordered_at_ms)
  WHERE uid = NEW.uid AND revoked_at_ms IS NULL;
END;

CREATE TRIGGER auth_session_operator_erasure_insert_fence
BEFORE INSERT ON auth_sessions
WHEN EXISTS (SELECT 1 FROM kinde_operator_erasure_orders WHERE uid = NEW.uid AND cancelled_at_ms IS NULL)
BEGIN SELECT RAISE(ABORT, 'account-suspended-for-erasure'); END;

CREATE TRIGGER auth_session_operator_erasure_update_fence
BEFORE UPDATE ON auth_sessions
WHEN NEW.revoked_at_ms IS NULL
  AND EXISTS (SELECT 1 FROM kinde_operator_erasure_orders WHERE uid = NEW.uid AND cancelled_at_ms IS NULL)
BEGIN SELECT RAISE(ABORT, 'account-suspended-for-erasure'); END;

-- Cancelled and completed orders are immutable. At most one order executes at
-- a time. A residual order starts only after two absences an hour apart; a
-- later sighting may clear them, never backdate them.
CREATE TRIGGER kinde_operator_erasure_order_monotone
BEFORE UPDATE ON kinde_operator_erasure_orders
WHEN NEW.order_hash != OLD.order_hash OR NEW.uid != OLD.uid OR NEW.reason != OLD.reason
  OR NEW.ordered_at_ms != OLD.ordered_at_ms OR NEW.execute_after_ms != OLD.execute_after_ms
  OR OLD.cancelled_at_ms IS NOT NULL OR OLD.completed_at_ms IS NOT NULL
  OR (NEW.cancelled_at_ms IS NOT NULL AND NEW.cancelled_at_ms IS NOT
    (CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER)))
  OR (NEW.started_at_ms IS NOT OLD.started_at_ms AND (
    OLD.started_at_ms IS NOT NULL
    OR NEW.started_at_ms IS NOT
      (CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))
    OR (NEW.reason = 'residual' AND NEW.absent_confirmed_at_ms IS NULL)
    OR EXISTS (SELECT 1 FROM kinde_operator_erasure_orders o
      WHERE o.order_hash != NEW.order_hash AND o.started_at_ms IS NOT NULL AND o.completed_at_ms IS NULL)
  ))
  OR (NEW.absent_first_at_ms IS NOT NULL AND NEW.absent_first_at_ms IS NOT OLD.absent_first_at_ms
    AND NEW.absent_first_at_ms IS NOT
      (CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER)))
  OR (NEW.absent_confirmed_at_ms IS NOT NULL AND NEW.absent_confirmed_at_ms IS NOT OLD.absent_confirmed_at_ms
    AND NEW.absent_confirmed_at_ms IS NOT
      (CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER)))
  OR (NEW.completed_at_ms IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM kinde_account_erasure_completions c
    WHERE c.uid = NEW.uid AND c.completed_at_ms = NEW.completed_at_ms
  ))
BEGIN SELECT RAISE(ABORT, 'kinde-operator-erasure-order-fenced'); END;

CREATE TRIGGER kinde_operator_erasure_order_no_delete
BEFORE DELETE ON kinde_operator_erasure_orders
BEGIN SELECT RAISE(ABORT, 'kinde-operator-erasure-order-retained'); END;

CREATE TRIGGER kinde_operator_erasure_order_complete
AFTER INSERT ON kinde_account_erasure_completions
BEGIN
  UPDATE kinde_operator_erasure_orders SET completed_at_ms = NEW.completed_at_ms
  WHERE uid = NEW.uid AND cancelled_at_ms IS NULL;
END;

-- Only a started order may record an operator intent; like inactivity, the
-- intent has no reauthentication and disables the account in the same write.
CREATE TRIGGER kinde_operator_intent_fence
BEFORE INSERT ON kinde_account_erasure_intents
WHEN NEW.operator_order_hash IS NOT NULL AND (
  NEW.confirmed_at_ms IS NOT
    (CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))
  OR NOT EXISTS (
    SELECT 1 FROM kinde_operator_erasure_orders o
    WHERE o.order_hash = NEW.operator_order_hash AND o.uid = NEW.uid
      AND o.started_at_ms <= NEW.confirmed_at_ms AND o.completed_at_ms IS NULL
  )
)
BEGIN SELECT RAISE(ABORT, 'kinde-operator-intent-fenced'); END;

CREATE TRIGGER kinde_operator_intent_freeze
AFTER INSERT ON kinde_account_erasure_intents
WHEN NEW.operator_order_hash IS NOT NULL
BEGIN
  UPDATE auth_principals SET status = 'disabled'
  WHERE uid = NEW.uid AND status = 'active' AND auth_epoch = NEW.auth_epoch;
  SELECT CASE WHEN changes() != 1 THEN RAISE(ABORT, 'kinde-operator-intent-fenced') END;
END;
