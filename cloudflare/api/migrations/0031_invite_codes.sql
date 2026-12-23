-- Personal invite codes. The product owner creates and revokes them from the
-- Cloudflare Workflow; no public route can create, list or revoke a code.
--
-- Only a digest and the last four characters are stored: enough to recognize
-- a code in the list, never to use it. One code admits one account. The
-- deferred FK lets a single transaction link the code BEFORE it creates the
-- principal, so no principal can exist merely because an OAuth login worked.
CREATE TABLE invite_codes (
  invite_id INTEGER PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE CHECK (length(code_hash) = 64 AND code_hash NOT GLOB '*[^0-9a-f]*'),
  code_suffix TEXT NOT NULL CHECK (length(code_suffix) = 4 AND code_suffix NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  created_at_ms INTEGER NOT NULL CHECK (created_at_ms > 0),
  first_entered_at_ms INTEGER CHECK (first_entered_at_ms >= created_at_ms),
  revoked_at_ms INTEGER CHECK (revoked_at_ms >= created_at_ms),
  uid TEXT UNIQUE REFERENCES auth_principals(uid) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  linked_at_ms INTEGER CHECK (linked_at_ms >= created_at_ms),
  CHECK ((uid IS NULL) = (linked_at_ms IS NULL)),
  CHECK (revoked_at_ms IS NULL OR uid IS NULL)
) STRICT;

-- A revocation or a link is final, and a spent code never becomes new again.
CREATE TRIGGER invite_codes_final_state
BEFORE UPDATE ON invite_codes
WHEN NEW.invite_id IS NOT OLD.invite_id OR NEW.code_hash IS NOT OLD.code_hash
  OR NEW.code_suffix IS NOT OLD.code_suffix OR NEW.created_at_ms IS NOT OLD.created_at_ms
  OR (OLD.first_entered_at_ms IS NOT NULL AND NEW.first_entered_at_ms IS NOT OLD.first_entered_at_ms)
  OR (OLD.revoked_at_ms IS NOT NULL AND NEW.revoked_at_ms IS NOT OLD.revoked_at_ms)
  OR (OLD.revoked_at_ms IS NOT NULL AND NEW.uid IS NOT NULL)
  OR (OLD.uid IS NOT NULL AND (NEW.uid IS NOT OLD.uid OR NEW.linked_at_ms IS NOT OLD.linked_at_ms))
BEGIN SELECT RAISE(ABORT, 'invite-code-state-is-final'); END;

CREATE TRIGGER invite_codes_no_delete
BEFORE DELETE ON invite_codes
BEGIN SELECT RAISE(ABORT, 'invite-code-is-retained'); END;
