# API D1 cifrata — indice dei contratti

**Quando leggere:** route e policy HTTP, sessione Auth Gate, documenti cifrati, ACK, consenso e verifiche D1 isolate.

**Gerarchia:** questo è un **indice e una mappa dei contratti API**, non la fonte delle autorizzazioni. [`AGENTS.md`](../../AGENTS.md) e i [contratti specialistici](../../.agents/rules/account-lifecycle.md) regolano processo e invarianti; il codice delle route, le verifiche di GitHub e il provider determinano rispettivamente implementazione, integrazione e stato live.

**Stato di riferimento:** dopo il cutover autorizzato del 12/12/2026, il selettore versionato `fitness` inoltra le route inventariate al confine v2 e non espone direttamente i Worker privati. La modalità `identity` continua a negare le route fitness con 404. Per le sessioni usare il [contratto Auth corrente](auth-session-candidate.md#confine-pubblico-corrente); per rilascio, autorizzazioni e prove residue vedere la [guida corrente](../../docs/operations/current-guide.md) e [#1063](https://github.com/gernotfound/logbook/issues/1063). Worker privato distribuito, binding o selettore non dimostrano autorizzazione del singolo account o stato live: verificare il provider.

**Route authorization boundary:** `cloudflare/api-route-policy.mjs` is the shared allowlist and scope classification used by the public first-party D1 gateway, private `AUTH_GATE` and replica API's defensive checks of internal claims. It keeps `/v1/auth/logout` internal, distinguishes identity-only rights/withdrawal from verified-email fitness/initial consent, and marks routes that require CSRF. Its per-route byte ceilings reject excessive declared requests at the gateway and bound the replica and consent HTTP readers; empty-body routes retain their independent stream-draining guards. `Content-Length` is never proof of the actual stream length. Replica API JSON reads also have a 2-second per-read idle bound and 15-second total bound, matching the existing body-reader budget and browser cloud-request budget respectively. A timed-out body returns 408, while oversize and read failures remain fail-closed; cancellation is best-effort and never delays the response. The private Workers still own schema, session, owner, consent and recovery readbacks; a policy entry alone never grants access or publishes a Worker binding. Runtime-backed negative tests enforce the independently reviewed route set. A new route must be assigned exposure, scope and budget deliberately before either gateway can accept it.

**Account pubblici:** usare il [contratto P4](../../.agents/rules/account-online-sync.md), con una sessione attiva e senza registrazioni di repliche. Il Worker distribuito rifiuta claim, ritiro, stato e annullamento delle repliche, oltre ai vecchi percorsi di lettura e scrittura. Il limite di cinque membership e gli slot causali appartengono agli adattatori storici usati nelle sole prove isolate. Le migrazioni e i controlli di cancellazione conservano lo schema esistente.

## Guida alla lettura selettiva

| Boundary | Documento |
|---|---|
| Account/sessione Kinde, HTTP bridge e OAuth fidato | [Auth e sessione candidate](auth-session-candidate.md) |
| Dati cifrati, rights-only, consenso, schema e custodia chiavi | [Replica e consenso candidate](replica-consent-candidate.md) |
| Erasure CF-06 e osservazione attività identity-only | [Erasure e attività candidate](erasure-candidate.md) |

Queste sezioni conservano contratti e prove tecniche del candidato: leggere quelle pertinenti insieme ai gate di autorizzazione qui sotto. Per riprendere il lavoro usare la [guida operativa corrente](../../docs/operations/current-guide.md) e la [#1063](https://github.com/gernotfound/logbook/issues/1063). I checkpoint passati sono nella cronologia Git, non attestano il runtime corrente; verificare codice e provider prima di operare.

## One candidate API and trusted per-session logout (CF-03)

`wrangler.local.jsonc` is the single local-only API configuration. Its
`worker.mjs` entrypoint now dispatches encrypted sync, initial consent and
`POST /v1/auth/logout`. The redundant local CF-05 configuration was removed.
The config uses only placeholder D1, private AUTH_GATE, exact HTTPS origin and
legal-version values; no public Worker, route or provider migration is implied.

Logout requires the existing private session proof, session-bound CSRF,
same-origin POST and an empty body. A conditional D1 write revokes only
that session's hashed token at the current account epoch. Ambiguous write
outcomes require a primary read of that exact revoked token before returning
`signed-out` and expiring both host-only cookies. A failure never returns
false success or deletes another session. Logout also works before verified
email/initial consent; it does not grant fitness access.

This endpoint **does not** discard local ciphertext/journal, revoke other
devices, erase health data or close the account. A retry using an already
revoked cookie receives 401: the UI must never infer the previous call
succeeded without an authoritative response. The public Kinde frontend uses its separate logout route in both modes. Logout is not a fitness grant, erasure or cleanup receipt.


## Review: recheck the actual session at D1 transaction time

The internal `AUTH_GATE` now includes the SHA-256 digest of the current
opaque session in its **private** claims for sync routes as well as
identity-only routes. Neither the client nor its JSON body can supply this
value. Both ciphertext commits and replica membership mutations use
`cloudflare/auth/session-write-fence.mjs` inside the **first SQL INSERT**
of their atomic D1 batch: a revoked/expired session, changed account epoch,
disabled/unverified principal or mismatched owner forces the existing
`request_hash` CHECK to abort the complete batch. It cannot create
a document, receipt or new replica grant after a logout that committed
before this SQL statement. The original 0001..0004 schemas are unchanged.

**Read-side follow-up in the historical implementation increment:** snapshot, paginated scan, replica
control, historical receipts/status, checkpoint-clock validation and error
reconciliation now require the same live session hash in their authorizing
SQL query. Protected reads use `withSession('first-primary')`; multiple
SELECTs are batched in a single D1 transaction so no unauthenticated page
can escape after an earlier authorization query. A revoked/expired/foreign
token or a changed account epoch yields no business result or ACK. The
session hash never appears in the HTTP request body, response or log.

A revocation that commits **before the relevant D1 transaction** blocks
the next protected read or write. This is not an absolute guarantee that
an already-running response can be recalled if logout occurs *after* that
transaction's snapshot, or that committed receipts should be discarded.
Consent withdrawal/erasure, global logout and account deletion still need
their own transactional protocol. Tests here run against synthetic
SQLite, not the deployed Workers/D1 runtime; CPU, quotas, mobile recovery
and the actual frontend flow remain release blockers.

## Kinde identity proof — helper interni del percorso OAuth montato

`cloudflare/auth/kinde-token-verifier.mjs` verifica gli access token firmati, mentre `cloudflare/auth/kinde-login-proof.mjs` verifica anche ID token, email verificata, nonce server e identità del subject. **Questi helper non sono endpoint pubblici autonomi**, né verificano da soli state/PKCE, creano principal o emettono sessioni. Diversamente dal checkpoint iniziale, sono ora **chiamati dal flusso OAuth Kinde collegato**: `kinde-login-proof.mjs` importa il verificatore access token, `kinde-principal-provisioner.mjs` importa il login proof, `kinde-oauth-flow.mjs` usa il provisioner e `kinde-http-worker.mjs` espone l'handler al gateway limitato di `cloudflare/auth-proxy.mjs`. La PWA monta `KindeAccountSessionProvider` nella modalità selezionata dal build; `identity` non concede accesso fitness.

La presenza dei chiamanti nel codice e del routing pubblico non dimostra da sola quali versioni siano distribuite o il funzionamento del tenant Kinde: verificarli sul provider competente. Gli audience dei token rimangono distinti. Non emettere sessioni da UID o email verification dichiarati dal client; conservare i fence D1 separati di owner, consenso e revoca. Le route fitness sono negate con 404 in modalità identity; in fitness richiedono il distinto confine di ammissione v2, indipendentemente da questi helper.


