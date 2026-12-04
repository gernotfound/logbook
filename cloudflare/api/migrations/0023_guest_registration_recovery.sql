-- Durable, server-bound recovery of a guest registration admitted to a
-- new Kinde-backed LogBook principal. The principal and this receipt MUST
-- be inserted in one D1 batch (deferred FK, with the binding first);
-- an existing principal cannot acquire a witness. The callback may be retried
-- only with the same opaque guest intent and a new verified OIDC proof.
CREATE TABLE kinde_guest_registration_bindings (
  uid TEXT PRIMARY KEY REFERENCES auth_principals(uid)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  guest_transfer_hash TEXT NOT NULL UNIQUE CHECK (
    length(guest_transfer_hash) = 64
    AND guest_transfer_hash NOT GLOB '*[^0-9a-f]*'
  )
) STRICT;

CREATE TRIGGER kinde_guest_registration_insert_fence
BEFORE INSERT ON kinde_guest_registration_bindings
WHEN EXISTS (SELECT 1 FROM auth_principals WHERE uid = NEW.uid)
BEGIN SELECT RAISE(ABORT, 'kinde-guest-registration-not-new'); END;

CREATE TRIGGER kinde_guest_registration_immutable_update
BEFORE UPDATE ON kinde_guest_registration_bindings
BEGIN SELECT RAISE(ABORT, 'kinde-guest-registration-immutable'); END;

-- Purge pseudonymous guest intent only at terminal account erasure.
CREATE TRIGGER kinde_guest_registration_retained_until_terminal
BEFORE DELETE ON kinde_guest_registration_bindings
WHEN NOT EXISTS (
  SELECT 1 FROM auth_principals WHERE uid = OLD.uid AND status = 'deleted'
)
BEGIN SELECT RAISE(ABORT, 'kinde-guest-registration-retained'); END;

CREATE TRIGGER kinde_guest_registration_purge_after_erasure
AFTER UPDATE OF status ON auth_principals
WHEN OLD.status != 'deleted' AND NEW.status = 'deleted'
BEGIN
  DELETE FROM kinde_guest_registration_bindings WHERE uid = NEW.uid;
END;
