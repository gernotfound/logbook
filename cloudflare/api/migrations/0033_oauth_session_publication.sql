-- One browser publishes at most one OAuth login at a time. The callback
-- records a one-use claim instead of session cookies, so a delayed older
-- response cannot overwrite a session that a newer tab already claimed.
ALTER TABLE auth_oauth_attempts ADD COLUMN start_seq INTEGER NOT NULL DEFAULT 1
  CHECK (start_seq > 0);

CREATE TABLE auth_oauth_browser_starts (
  browser_hash TEXT PRIMARY KEY CHECK (length(browser_hash) = 64 AND browser_hash NOT GLOB '*[^0-9a-f]*'),
  start_seq INTEGER NOT NULL CHECK (start_seq > 0)
) STRICT;

CREATE TABLE auth_oauth_publications (
  browser_hash TEXT PRIMARY KEY CHECK (length(browser_hash) = 64 AND browser_hash NOT GLOB '*[^0-9a-f]*'),
  start_seq INTEGER NOT NULL CHECK (start_seq > 0),
  attempt_state_hash TEXT NOT NULL CHECK (length(attempt_state_hash) = 64 AND attempt_state_hash NOT GLOB '*[^0-9a-f]*'),
  published_at_ms INTEGER NOT NULL CHECK (published_at_ms > 0)
) STRICT;

CREATE TABLE auth_oauth_session_claims (
  claim_hash TEXT PRIMARY KEY CHECK (length(claim_hash) = 64 AND claim_hash NOT GLOB '*[^0-9a-f]*'),
  browser_hash TEXT NOT NULL CHECK (length(browser_hash) = 64 AND browser_hash NOT GLOB '*[^0-9a-f]*'),
  attempt_state_hash TEXT NOT NULL CHECK (length(attempt_state_hash) = 64 AND attempt_state_hash NOT GLOB '*[^0-9a-f]*'),
  uid TEXT NOT NULL CHECK (length(uid) >= 1 AND length(uid) <= 128)
    REFERENCES auth_principals(uid) ON DELETE RESTRICT,
  guest_transfer_hash TEXT CHECK (guest_transfer_hash IS NULL OR (length(guest_transfer_hash) = 64
    AND guest_transfer_hash NOT GLOB '*[^0-9a-f]*')),
  session_token_hash TEXT NOT NULL CHECK (length(session_token_hash) = 64
    AND session_token_hash NOT GLOB '*[^0-9a-f]*'),
  csrf_token_hash TEXT NOT NULL CHECK (length(csrf_token_hash) = 64
    AND csrf_token_hash NOT GLOB '*[^0-9a-f]*'),
  expires_at_ms INTEGER NOT NULL CHECK (expires_at_ms > 0)
) STRICT;
CREATE INDEX auth_oauth_session_claim_expiry ON auth_oauth_session_claims (expires_at_ms);
