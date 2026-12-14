-- Use the existing verified application-account creation time only when no
-- foreground activity exists. Do not invent an activity marker or change data.
CREATE INDEX auth_principals_inactivity_by_verified ON auth_principals (verified_at_ms, uid)
WHERE status = 'active' AND typeof(verified_at_ms) = 'integer' AND verified_at_ms > 0;

DROP TRIGGER kinde_inactivity_intent_fence;
CREATE TRIGGER kinde_inactivity_intent_fence
BEFORE INSERT ON kinde_account_erasure_intents
WHEN NEW.reauthenticated_at_ms IS NULL AND (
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
