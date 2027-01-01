-- One browser publishes at most one OAuth login at a time. A callback whose
-- attempt started earlier than the publication already recorded for that
-- browser must not mint a replacement session or Set-Cookie.
CREATE TABLE auth_oauth_publications (
  browser_hash TEXT PRIMARY KEY CHECK (length(browser_hash) = 64 AND browser_hash NOT GLOB '*[^0-9a-f]*'),
  attempt_issued_at_ms INTEGER NOT NULL CHECK (attempt_issued_at_ms > 0),
  attempt_state_hash TEXT NOT NULL CHECK (length(attempt_state_hash) = 64 AND attempt_state_hash NOT GLOB '*[^0-9a-f]*'),
  published_at_ms INTEGER NOT NULL CHECK (published_at_ms > 0)
) STRICT;
