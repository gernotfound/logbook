# API private — Auth Gate, sessioni e OAuth Kinde candidati

**Quando leggere:** token e session issuer, route HTTP Kinde, trusted redirect, SameSite/CSRF, owner e proof-of-session.

**Non inferire:** la route candidata o un Worker privato distribuito non concedono fitness account pubblico.

**Autorità normativa:** [`AGENTS.md`](../../AGENTS.md), [Ciclo account](../../.agents/rules/account-lifecycle.md), [Auth candidate](../../.agents/rules/account-kinde-candidate.md); [indice API](README.md) per navigazione e [guida operativa](../../docs/operations/current-guide.md) per checkpoint e prove, senza ampliare il mandato.

## Confine pubblico corrente

Il bootstrap monta `GuestOnlyAuthProvider` e `KindeAccountSessionProvider`; il gateway inoltra le route Kinde attraverso `KINDE_HTTP` e le route D1 ammesse attraverso `D1_API`, con `AUTH_GATE` privato. Modalità pubblica fitness v2 dal 12/12; identity nega fitness. Ledger/schema 27/6 attestati il 14/12 dopo 0027, Recovery armed; non ripetere migrazioni, provisioning o apertura. Provider e prove residue: [guida operativa](../../docs/operations/current-guide.md) e [#1063](https://github.com/gernotfound/logbook/issues/1063).

## CF-03 private session gate

Migration `0003_auth_session_gate.sql` adds owner-scoped Auth principals and only
SHA-256 hashes of 32-byte random session/CSRF tokens. This schema is a **fresh-start baseline**, not an account migration. Verify the applied ledger on the current provider.

`cloudflare/auth/session-gate.mjs` accepts only internal POSTs on its exact origin: `/__internal/authorize` and admission witnesses selected by `api-route-policy.mjs`. The public v2 path uses `/__internal/fitness-authorize`; the pilot witness is retained only for private fixture/limited-mode contracts, not public admission. The gate must not be exposed directly on workers.dev or a custom route. It rejects missing configuration, invalid/duplicated cookie, expired/revoked session, disabled account and stale account epoch; fitness additionally requires verified email, active current consent and exact primary/Recovery fence. Identity-only rights, withdrawal and logout follow the distinct route policy and must not lose their permission solely because health consent was withdrawn or email verification changed. The second SQL fence inside protected reads and write batches also
requires the actual active subject, current odd revision, matching immutable acceptance and preceding erased barrier. Removing the acceptance after the private gate cannot authorize a ciphertext read, mutation or historical receipt. SEC-3 supports subsequent generations; never restore a fixed revision-1 predicate. It performs one primary SQL read joining session, principal and
consent, and validates a session-bound CSRF header on mutations. An
approximate Cloudflare rate-limit binding must approve before the D1 query,
otherwise no trusted claim is returned. Rate limiting is per-session and
per-location; global anonymous flood defense, password/email/Google antiabuse
and Free quota measurements remain CF-00/07 requirements.

Only the trusted Kinde flow may mint/revoke sessions and synchronize `auth_epoch` with `sync_subjects.fence_epoch`. Never seed synthetic sessions in Production or treat tests as real authentication. Session/consent/logout, recovery, edge abuse controls and runtime verification remain distinct.

## CF-03 trusted session issuance (private helper)

Migration `0027_single_account_session.sql` enforces one unrevoked application session per account in the same SQL statement that issues a credential. An unsuccessful insert or guest rotation must not revoke the incumbent. Existing multiple sessions are consolidated deterministically to the latest valid issuance, without touching replica membership, consent, keys or owner epoch. Explicit logout and expiry are not recoverable by guest rotation; a superseded guest intent requires fresh verified OIDC proof of the same immutable binding. Production migration was authorized and attested on 14/12: ledger 27/6, zero owners with multiple unrevoked sessions. See #1063; verify live before further changes. Do not rerun 0027. Physical authenticated collaudo remains open.

`cloudflare/auth/session-issuer.mjs` is a private helper used by the trusted Kinde flow **after** verified identity proof. It does not authenticate the supplied UID and therefore **MUST
NEVER** be exposed as a public route or invoked from a user-provided UID.
A single conditional D1 `INSERT ... SELECT` requires an active,
email-verified principal and copies its current `auth_epoch` atomically;
zero affected rows, malformed D1 results and unknown write outcomes fail
closed without returning cookie headers. Auth epoch increments invalidate
already issued sessions in the separate private session gate.

An authenticated session uses a cryptographically random 32-byte opaque
token in a `__Host-logbook_session` cookie (`Secure; HttpOnly; SameSite=Lax;
Path=/`); its CSRF companion is also a random session-bound 32-byte token,
stored in a `__Host-logbook_csrf` host-only Secure/Lax cookie readable by
the same-origin PWA for `X-CSRF-Token`. D1 contains only SHA-256 token hashes.
The companion cookie survives reload and works across same-origin tabs,
without persisting the HttpOnly session token in JavaScript or IndexedDB.
Ordinary logout revokes the exact session on the primary and confirms identity denial; it must not emit Set-Cookie deletions of the shared names. A delayed response could otherwise erase a newer login. Revoked credentials are inert until normal expiry or replacement. Preserve local pending journal. The client can retain one domain-separated digest of the ended CSRF witness, solely for cross-tab invalidation and explicit local guest entry if identity cannot be observed; it is not an account grant or a server proof. Recovery and deletion retain their separate gates. The returned `setCookies` from issuance are for the trusted Auth response only; never log, echo or cache them.

Issuance is possible before the first health consent, but the separate
`AUTH_GATE` still blocks every sync operation until the trusted consent
record is active. Kinde OAuth is wired; Node/SQLite tests do not validate provider CPU, OAuth or email delivery.

## CF-03 trusted OAuth

`cloudflare/auth/kinde-oauth-flow.mjs` contains the server-only start/callback pair using Kinde Authorization Code + S256 PKCE. The first-party gateway routes `POST /api/auth/kinde/start` and `GET /api/auth/kinde/callback`; verify tenant callbacks independently.
The start request requires a same-origin `Origin` and an injected trusted
abuse limiter. D1 migration `0008_kinde_oauth_attempts.sql` stores only
a hash of the state, a browser-binding cookie hash, and short-lived
server-held verifier/nonce (10 minutes). Callback performs one atomic
`DELETE ... RETURNING` on the primary before any token exchange.
The browser cannot supply its own nonce, verifier, UID or redirect. Signed
verified email/ID+access token proof, owner provisioning and the existing
conditional D1 session issuer run in sequence. Access/ID tokens never reach
the browser or enter the D1 account tables.

The state is intentionally **not retryable** on token-provider timeout,
signature failure or ambiguous response. A crashed callback can leave a
short-lived unused principal/session, never an authorized response. Browser
binding is reused across concurrent tabs. The start handler prunes at most
16 expired attempts before each new state; independent low-traffic retention remains to be verified. Perimeter rate limits, audience, confidential client/PKCE, actual tenant lifecycle, account linking, multi-device, Safari and Free quota need separate evidence; do not reinstall the existing gateway.

## CF-03 HTTP bridge

`cloudflare/auth/kinde-http-worker.mjs` composes the already-tested
Kinde code+PKCE exchange with a same-origin HTTP boundary and the existing
D1 session/CSRF gate. The gateway is wired through the private binding; the session does not itself grant fitness.

Core endpoints (same HTTPS origin as the PWA; complete allowlist in gateway/policy):
- `POST /api/auth/kinde/start` (navigation, no body; Origin and
  Fetch Metadata checked). Returns 303 to Kinde hosted login and sets a
  host-only HttpOnly browser-binding cookie.
- `GET /api/auth/kinde/callback` (Kinde browser redirect; state,
  browser cookie, signed tokens and verified email checked).
- `POST /api/auth/session` (same-origin, no body). Uses the
  **private** AUTH_GATE with the identity-only route and returns only the
  verified owner ID, current epoch, email verification and consent revision.
  Never exposes the D1 token hash or provider access/ID tokens.
- `POST /api/auth/logout` (same-origin, no body, session-bound
  X-CSRF-Token). Reuses the existing conditional D1 session revoker. It
  revokes **only one application session**, not the Kinde SSO session, and
  never erases the local vault/journal.

A mandatory AUTH_RATE_LIMITER binding applies a conservative
location-scoped start/callback cap with server-generated fixed keys
(no untrusted IP/header is treated as an identity). This is **not**
a provider-wide rate limit or a substitute for WAF/Turnstile,
request quotas and abuse measurements. Missing DB, AUTH_GATE, provider
configuration or rate binding fail closed. An isolated local-only
Wrangler config is at `cloudflare/auth/wrangler.kinde.local.jsonc`;
it contains placeholders, no live route and no Client Secret. Configure
real secret **only** in a separately authorized Workers deployment.

Tests in `cf03-kinde-http-worker.node.mjs` traverse signed
OIDC/PKCE -> stored D1 principal/session -> private gate -> session status
-> CSRF-protected logout, plus failures. This does not validate the
Kinde tenant, a deployed Worker, mobile Safari, or the production frontend
lifecycle. For acceptance, verify Kinde API Audience and the Back-end web application authorization, exact callback URL and
confidential client+PKCE, password≥15 including reset, email verification,
Google, account linking, Kinde SSO logout, session concurrency and revocation,
device vault, consent/erasure, provider CPU/Free and privacy.


