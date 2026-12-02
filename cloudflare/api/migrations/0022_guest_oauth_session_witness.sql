-- Bind an explicit local guest reservation only to the same verified OAuth
-- callback and its newly issued session. Never a health consent or import grant.
ALTER TABLE auth_oauth_attempts ADD COLUMN guest_transfer_hash TEXT
  CHECK (guest_transfer_hash IS NULL OR (length(guest_transfer_hash)=64
    AND guest_transfer_hash NOT GLOB '*[^0-9a-f]*'));
ALTER TABLE auth_sessions ADD COLUMN guest_transfer_hash TEXT
  CHECK (guest_transfer_hash IS NULL OR (length(guest_transfer_hash)=64
    AND guest_transfer_hash NOT GLOB '*[^0-9a-f]*'));
-- Reusing the reservation against another session cannot silently overwrite
-- the successful callback, even when both logins identify the same owner.
CREATE UNIQUE INDEX auth_sessions_unique_guest_transfer
  ON auth_sessions(guest_transfer_hash) WHERE guest_transfer_hash IS NOT NULL;
