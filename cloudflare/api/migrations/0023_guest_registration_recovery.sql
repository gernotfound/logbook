-- Durable, server-bound recovery of a guest registration admitted to a
-- new Kinde-backed LogBook principal. The principal and this receipt MUST
-- be inserted in one D1 batch; the original callback may then be retried
-- only with the same opaque guest intent and a new verified OIDC proof.
CREATE TABLE kinde_guest_registration_bindings (
  uid TEXT PRIMARY KEY REFERENCES auth_principals(uid) ON DELETE RESTRICT,
  guest_transfer_hash TEXT NOT NULL UNIQUE CHECK (
    length(guest_transfer_hash) = 64
    AND guest_transfer_hash NOT GLOB '*[^0-9a-f]*'
  )
) STRICT;

CREATE TRIGGER kinde_guest_registration_insert_fence
BEFORE INSERT ON kinde_guest_registration_bindings
WHEN NOT EXISTS (
  SELECT 1 FROM auth_principals
  WHERE uid = NEW.uid AND status = 'active' AND auth_epoch = 1
    AND verified_at_ms > 0
)
BEGIN SELECT RAISE(ABORT, 'kinde-guest-registration-not-new'); END;

CREATE TRIGGER kinde_guest_registration_immutable_update
BEFORE UPDATE ON kinde_guest_registration_bindings
BEGIN SELECT RAISE(ABORT, 'kinde-guest-registration-immutable'); END;

CREATE TRIGGER kinde_guest_registration_immutable_delete
BEFORE DELETE ON kinde_guest_registration_bindings
BEGIN SELECT RAISE(ABORT, 'kinde-guest-registration-immutable'); END;
