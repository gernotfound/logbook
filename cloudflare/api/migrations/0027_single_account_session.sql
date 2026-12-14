-- One unrevoked application session per account. Keep session history and
-- guest witnesses; neither the principal epoch nor replica membership changes.
ALTER TABLE auth_sessions ADD COLUMN superseded_by_login INTEGER NOT NULL DEFAULT 0
  CHECK (superseded_by_login IN (0, 1)
    AND (superseded_by_login = 0 OR revoked_at_ms IS NOT NULL));

-- Preserve only the newest still-authorized session per owner. The stable hash
-- tie-breaker is necessary when two issuances share the same D1 millisecond.
WITH clock(now_ms) AS (
  SELECT CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
), valid AS MATERIALIZED (
  SELECT t.token_hash, ROW_NUMBER() OVER (
    PARTITION BY t.uid ORDER BY t.issued_at_ms DESC, t.token_hash DESC
  ) AS rank
  FROM auth_sessions t JOIN auth_principals p ON p.uid = t.uid CROSS JOIN clock
  WHERE t.revoked_at_ms IS NULL AND p.status = 'active'
    AND p.verified_at_ms > 0 AND p.verified_at_ms <= clock.now_ms
    AND t.auth_epoch = p.auth_epoch AND t.issued_at_ms <= clock.now_ms
    AND t.idle_expires_at_ms > clock.now_ms AND t.absolute_expires_at_ms > clock.now_ms
)
UPDATE auth_sessions
SET revoked_at_ms = MAX(issued_at_ms, (SELECT now_ms FROM clock)),
    superseded_by_login = CASE WHEN token_hash IN (SELECT token_hash FROM valid) THEN 1 ELSE 0 END
WHERE revoked_at_ms IS NULL AND token_hash NOT IN (SELECT token_hash FROM valid WHERE rank = 1);

-- AFTER the successful insert: failed INSERTs and guest UPSERTs with an
-- unsatisfied WHERE clause must not disconnect the incumbent. D1 serializes
-- the statement (including triggers), so competing issuances cannot coexist.
CREATE TRIGGER auth_session_replace_on_insert
AFTER INSERT ON auth_sessions
WHEN NEW.revoked_at_ms IS NULL
BEGIN
  UPDATE auth_sessions SET revoked_at_ms = MAX(issued_at_ms, NEW.issued_at_ms),
    superseded_by_login = CASE WHEN auth_epoch = NEW.auth_epoch
      AND issued_at_ms <= NEW.issued_at_ms AND idle_expires_at_ms > NEW.issued_at_ms
      AND absolute_expires_at_ms > NEW.issued_at_ms THEN 1 ELSE 0 END
  WHERE uid = NEW.uid AND token_hash != NEW.token_hash AND revoked_at_ms IS NULL;
END;

-- A fresh verified callback for the SAME immutable guest intent can replace
-- a session superseded by another login, but never revive its old credentials
-- or undo an explicit logout. Other updates cannot transfer session ownership.
CREATE TRIGGER auth_session_replacement_guard
BEFORE UPDATE ON auth_sessions
WHEN NEW.uid != OLD.uid
  OR (OLD.revoked_at_ms IS NOT NULL AND NEW.revoked_at_ms IS NULL AND NOT (
    OLD.superseded_by_login = 1 AND NEW.superseded_by_login = 0
    AND OLD.guest_transfer_hash IS NOT NULL AND NEW.guest_transfer_hash IS OLD.guest_transfer_hash
    AND NEW.auth_epoch = OLD.auth_epoch
    AND NEW.token_hash != OLD.token_hash AND NEW.csrf_hash != OLD.csrf_hash
    AND NEW.issued_at_ms >= OLD.revoked_at_ms
    AND NEW.issued_at_ms < OLD.idle_expires_at_ms AND NEW.issued_at_ms < OLD.absolute_expires_at_ms
  ))
  OR (OLD.revoked_at_ms IS NOT NULL AND NEW.revoked_at_ms IS NOT NULL
    AND NEW.superseded_by_login != OLD.superseded_by_login)
BEGIN SELECT RAISE(ABORT, 'auth-session-replacement-fence'); END;

CREATE TRIGGER auth_session_replace_on_guest_rotation
AFTER UPDATE OF revoked_at_ms ON auth_sessions
WHEN OLD.revoked_at_ms IS NOT NULL AND NEW.revoked_at_ms IS NULL
BEGIN
  UPDATE auth_sessions SET revoked_at_ms = MAX(issued_at_ms, NEW.issued_at_ms),
    superseded_by_login = CASE WHEN auth_epoch = NEW.auth_epoch
      AND issued_at_ms <= NEW.issued_at_ms AND idle_expires_at_ms > NEW.issued_at_ms
      AND absolute_expires_at_ms > NEW.issued_at_ms THEN 1 ELSE 0 END
  WHERE uid = NEW.uid AND token_hash != NEW.token_hash AND revoked_at_ms IS NULL;
END;
