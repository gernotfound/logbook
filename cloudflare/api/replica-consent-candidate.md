# API private — consenso, chiavi e diritti

**Quando leggere:** consenso, rights-only e chiavi. Le vecchie route di replica sono ritirate e rispondono 404. Per le operazioni account usare il [contratto P4](../../.agents/rules/account-online-sync.md).

**Non inferire:** test isolati o status 200 non attestano consenso cloud, dati accessibili o GO pubblico.

**Autorità normativa:** [`AGENTS.md`](../../AGENTS.md), [Storage P4](../../.agents/rules/account-online-sync.md), [Consenso candidato](../../.agents/rules/health-cloudflare-candidate.md); [indice API](README.md) per navigazione e [guida operativa](../../docs/operations/current-guide.md) per checkpoint e prove, senza ampliare il mandato.

**Stato:** specifica delle API private, non inventario live né autorizzazione Production. Il cutover fitness v2 è distribuito; il gateway pubblico same-origin inoltra soltanto le route abilitate dalla policy tramite `D1_API`, con ammissione trusted. Le route non ammesse restano chiuse. Binding, sessione, consenso, ADK e Recovery sono prove distinte; non ripristinare il blocco identity-only né esporre direttamente il Worker privato.

## T1 CF-05/06 — Rights-only precedence of independent account erasure

The recovery registry records account-erasure decisions independently of the
application's restored health-consent tables. An already-withdrawn health floor
does not change status when a later account-erasure denial is inserted. Both
`/v1/rights/scan` and `/v1/cloud-key/rights-export` therefore require
`recovery_account_erasure_denials` to be absent in the **same first-primary
query** as the withdrawn floor and terminal cutoff. An account decision
supersedes rights-only retrieval even with a still-valid restored app session,
original acceptance, pending health-erasure job and wrapped ADK. This remains
a private API behind the first-party v2 gateway, not an independent authorization or proof of terminal erasure.


## CF-05 rights-only encrypted document read

`POST /v1/rights/scan` is deliberately separate from the active-fitness
`/v1/sync/online/page` endpoint. After the original consent is withdrawn, an
authenticated current Kinde session may retrieve **ciphertext only** while the
original health-erasure job remains pending/processing and the independent
`RECOVERY_DB` still authorizes rights without an erasure cutoff. The private
AuthGate checks CSRF, owner and session even when email was subsequently marked
unverified. The D1 document adapter checks primary SQL consent/job/session
inside each bounded eight-document page transaction and the worker rechecks
both primary and independent registry before returning it. A finalizer or
restored old app snapshot must fail closed, never resurrect data.

The client `withKindeCandidateRightsCheckpoint` obtains an operation-scoped
existing ADK with purpose `rights-export`, reads every revision-pinned page,
authenticates every document with owner/path-bound AEAD, and delivers only a
complete checkpoint to an explicit consumer before zeroing ADK bytes. It does
not authorize sync, mutate IndexedDB, create or adopt an owner, or install a
fitness vault. A separate `prepareKindeCandidateRightsJson`
formats the authenticated checkpoint as a downloadable rights JSON;
`KindeCandidateRightsPanel` requires an explicit browser gesture to request
the download. This JSON is not a restorable backup; the panel is mounted in fitness mode under the rights-only guard. Device-only edits and drafts cannot be recovered from the cloud. Actual tenant/browser lifecycle still requires acceptance evidence.

## Private D1 API boundary

This API is private; only allowlisted routes are reachable through the first-party fitness v2 gateway. The device vault and IndexedDB journal remain the local persistence boundary.

- Local rollback in `rollback/` is destructive and for disposable databases only.
  Never apply it to user data.
- Local-only Wrangler configuration: wrangler.local.jsonc; placeholder database
  ID, workers.dev and preview URLs disabled, no domain route or public fixture.
  Do NOT replace the local placeholder with a remote database ID.
- **B-01:** migration 0009 adds a shared
  active-owner/key grant and SQL fences for receipt insertion, replica mutation,
  direct document/replica writes and control revision advances. A valid grant
  needs an actual wrapped ADK row and an issuance marker matching uid, consent
  revision and issued timestamp, alongside active Auth, explicit consent and
  no unfinished erasure. A historical marker without the key is insufficient.
  Active receipts/causal ledger are immutable and direct SQL deletes are
  disallowed while the owner is active; bounded erasure DELETEs remain available
  after withdrawal, as does rights-only key release and eventual leased key
  deletion. Existing synthetic rows are not rewritten on migration. A keyless
  pre-existing replica cannot be silently provisioned or resumed: it requires
  separate authorized remediation, not an automatic reset. SQLite regression
  coverage uses all migrations, but neither real D1 enforcement nor authenticated
  end-to-end browser integration is certified by that test.
- **B-02:** migration 0010
  introduces an immutable owner-scoped `health_erasure_finalizations` terminal
  receipt, `health_erasure_jobs.completed_at_ms`,
  `health_erasure_jobs.erased_before_revision`,
  `health_erasure_jobs.key_disposition` and
  `sync_subjects.erased_before_revision`. Its value N fences all consent
  revisions **strictly below N**; it is independent of the technical CAS
  counter `sync_state.revision`, which is not incremented at erasure.
  The complete operation is a **single** `INSERT ... SELECT ... RETURNING`
  into `health_erasure_finalizations`. Supply the five job-lease arguments
  `uid, consent_revision, fence_epoch, lease_epoch, lease_token` in that
  order; compute the server timestamp, `consent_revision + 1`, current
  `sync_state.revision` and key disposition/issuance timestamp inside the
  INSERT SELECT from trusted D1 tables. The SQL tested contract is
  `FINALIZE` in `tests/cloudflare/cf06-atomic-erasure-finalization.node.mjs`;
  the D-owned job worker must use the same statement, not separate DELETE/UPDATE
  commands. The job must hold a still-valid lease while in
  `processing/awaiting-keys`; if that lease expires, D must re-claim that
  phase using the existing monotone lease epoch and a new token before retry.
  `0006`'s current scheduler only claims `phase='data'`: the finalizer
  must explicitly cover `awaiting-keys` without weakening its fencing.
  BEFORE INSERT verifies the lease, withdrawn subject, matching owner/epoch,
  empty documents/receipts/mutations/replicas and exact ADK/issuance match.
  The AFTER INSERT trigger deletes the wrapped ADK if issued, changes the job
  to `complete`, and advances the subject consent+epoch and durable erasure
  floor. Every required DELETE or UPDATE checks `changes()=1`; any failure
  aborts the **same SQLite statement**, removing all partial side effects
  including the tentative receipt. It is not an assumption about D1.batch().
  `destroyed` requires a present, exactly matching ADK+marker.
  `never-issued` requires neither an ADK nor that generation's issuance
  marker. Marker-present/key-missing is corruption and always blocks complete.
  Direct standalone key DELETE and direct job status=complete are fenced.
  The issuance marker is never removed; job receipts are immutable and survive
  optional completed-job retention separately.
  The runner must regard a zero-row RETURNING as non-completion. Following an
  ambiguous/lost SQL reply it must re-read from D1 **first-primary**, verify
  terminal receipt, matching owner/generation, job `complete`, withdrawn
  subject revision/epoch/floor, no ADK and no ciphertext/replica/ledger residue.
  Only that combined durable proof can be reported as `complete`. A timeout,
  status 409 or missing receipt is not success. No Kinde identity deletion or
  user-data migration is performed by this SQL.
- The database contains ciphertext envelopes and public causal metadata only.
  Root and monthly paths use cloud cipher v1 with P4 metadata.
- Account identity, consent and epoch remain provisioned only by a separate
  trusted service.
- AUTH_GATE must be a **private service binding** that verifies an actual
  session, verified email, health consent, rate gate before D1, and session-bound CSRF for writes.
  It returns uid, fenceEpoch, healthConsentRevision and csrfVerified. No
  caller-supplied UID or static header is accepted as an identity.
- API_ORIGIN must be an exact HTTPS origin. When missing, requests fail closed.
  Origin, session, consent, account fence and D1 CAS are distinct
  checks. No CORS wildcard or public debug endpoint is provided.
- Migration 0002 fences reused replica identities against the immutable mutation ledger even after their original slot is replaced. Do not recreate the retired test D1; verify the current Production ledger and HTTP enforcement independently.
- The SQL subject fence prevents consent/epoch rollback, same-generation
  reactivation and revival of a deleted UID. It does not itself erase data,
  prove backup anti-resurrection, or implement CF-05/06.
- The SQL adapter must enforce document writes and fencing at the trusted boundary. The public fitness path uses this adapter; functional, negative and actual Auth acceptance evidence remain distinct.

For disposable local D1 only, Wrangler can apply the versioned migration with
its local database command. The node:test suite uses a transactional SQLite
adapter and is not evidence of remote D1 performance, IAM or quota.


## CF-05 — consent boundary

`cloudflare/api/consent-worker.mjs` accepts identity-only requests
`POST /v1/consent/status`, `POST /v1/consent/initial` and
`POST /v1/consent/withdraw`.
These routes are allowed through the public fitness v2 boundary under their distinct route/session policies.
The private `AUTH_GATE` accepts these routes only with a valid, non-revoked
host-only session. The first-accept mutation additionally requires session
CSRF, verified email, exact legal versions and three explicit booleans
(`acceptedHealthData`, `acceptedTerms`, `confirmsOver18`). The first two
reuse the active UI acceptance contract; age confirmation is an additional
explicit requirement. The server uses its own clock. With no existing
consent the status is `unregistered` with `revision: 0`, not implicit
acceptance. Responses preserve the client fields `revision`, ISO
`acceptedAt`, `privacyVersion` and `termsVersion`, with `fenceEpoch` for
the new session boundary.

Migration `0004_initial_consent.sql` stores the immutable first acceptance
receipt and joins it to `sync_subjects` and `sync_state` in a single D1
batch. The initial insert revalidates the still-live auth session and account
epoch **within the SQL transaction** so a revocation between the AuthGate
and writer cannot silently authorize processing. A late failure rolls back
the entire grant; the caller must reread status after a lost response, not
invent an ACK or create a new owner. The sync gate requires an active odd consent revision, matching immutable acceptance, previous erased barrier and current legal versions. The current session remains checked in primary SQL, including expiry and revocation. A previous legal receipt is not a fitness grant; SEC-3 never relabels revision 1 as a later generation.
The independent `RECOVERY_DB` must be open before pending enrollment and
must prove the same active generation before the API reports `active`.
If the application batch committed but the registry transition failed, a
CSRF-verified status request from a verified session with current legal documents
may promote the existing pending floor from primary proof. A missing floor
cannot be enrolled from a restored application snapshot.
Reacceptance uses the separate SEC-3 proof below and cannot reuse a previous generation as authorization.

`cloudflare/api/wrangler.local.jsonc` is the unified local-only API
configuration. The legal versions used by the Worker must match `src/lib/legalVersions.ts` at release. Missing or inconsistent provider
configuration denies acceptance.

Migration `0005_health_withdrawal_queue.sql` introduces a durable, owner-
and revision-scoped `health_erasure_jobs` record. The strictly validated
withdrawal intent `{ action: "withdraw", expectedRevision: r,
confirmsErasure: true }` (r = current active odd revision) requires the private current Auth session and
CSRF but does not require the email to remain verified. The primary D1
first sets `sync_subjects.status = 'withdrawn'` for the exact odd consent
revision, epoch and current session. Without a matching job this is a
durable access block. It prevents key release and sync and cannot start
erasure or attest a withdrawal receipt. The independent D1 then records
the deny for the same subject. A single conditional SQL INSERT rechecks
the current session, account status and consent proof before queuing the
job. Migration `0026_stage_health_withdrawal.sql` lets the queue trigger
complete this transition, preserves atomic queueing from active for older
writers and allows accepted account deletion to take over an intent.
A replay or lost ACK
returns the authenticated withdrawal result for revision r with `fenceEpoch` and `deletionStatus: pending|processing` only when primary D1 confirms the user's still-valid session,
withdrawn grant and pending job, and the independent registry confirms the
withdrawal. The deny CAS, primary readback before queueing, promotion and final
receipt retain the same open Recovery generation. A seal/reopen invalidates the
in-flight proof without undoing durable effects. Read-only status of the original
withdrawn revision also requires the matching current job and independent deny
before and after its primary proof; a blocked floor can prove a queued decision
but cannot release rights. An interruption leaves any committed block in
place for an explicit, authorized retry. Auth epoch advances may not hide the
right to withdraw; the old consent fence is preserved as job metadata.
No withdrawal request may claim erasure `complete`: its ACK covers the durable
withdrawal and pending job, not terminal deletion. The separate erasure runner/finalizer handles terminal erasure; the
`POST /v1/cloud-key/rights-export` endpoint releases only an existing ADK under
owner/session/independent-withdrawal checks. Key release is **not** a
complete rights-only archive export, a final erasure receipt or proof that
the lifecycle has run on Production. Missing migrations, an unavailable D1
or an ambiguous readback must still fail closed.

**Current acceptance boundary:** public fitness v2 is deployed. Rights-only export, terminal erasure, reacceptance, KEK recoverability, account deletion, actual session/consent lifecycle, multi-device recovery and capacity still require independent evidence ([lavori ancora aperti](../../docs/operations/current-guide.md#lavori-ancora-aperti)). No pre-launch data transfer, no new cutover, no destructive Production fixtures.

## CF-05 — candidate ADK/KEK custody in Workers/D1 (historical implementation baseline)

- `migrations/0007_cloud_key_custody.sql` adds `cloud_account_keys` and a
  **per-owner, per-consent** immutable issuance record. The issuance trigger
  runs within the same D1 transaction as the first key insert; missing wrapped
  bytes after issuance can never be silently re-provisioned for that generation.
- `cloud-key-crypto.mjs` uses Workers WebCrypto AES-256-GCM to wrap only a
  **random 32-byte account ADK**, with a random 12-byte IV, owner/version AAD,
  canonical base64 fields and authenticated 16-byte tag. The separate Workers
  secret is named `CLOUD_ACCOUNT_KEK_V1` on the private API Worker. The custodian's SEC-1C confirmation is already accepted; do not repeat it for routine work. Recoverability remains distinct from name/type readback and custody declaration. No previous-provider key is imported.
- `cloud-key-store.mjs` is an internal boundary, **not a user-facing key API**.
  Its caller must obtain trusted claims from private AuthGate with verified
  email, CSRF and rate admission. A D1 primary SQL statement rechecks current
  auth session, consent version, epoch, owner and erasure status for reads and
  first-key conditional insert. On lost write replies or competing provisioners,
  the store re-reads and unwraps only the persisted winner. The session is
  checked again after asynchronous decrypt. A rights-export may read an
  existing ADK after withdrawal for the matching erasure generation; it NEVER
  provisions a new ADK.
- SQL blocks blind key overwrites and key deletion unless the account is
  withdrawn and an erasure worker holds an active `awaiting-keys` lease.
  The issuance marker survives erasure for anti-rekey; separate completed-job
  and independent terminal proof remain required. Historical D1 restore is not supported.
- `tests/cloudflare/cf05-cloud-key-custody.node.mjs` exercises the actual
  WebCrypto codec, D1/SQLite triggers, private AuthGate, lost response,
  concurrent issuance, wrong KEK/AAD, missing key, revocation and rights-only.
  These synthetic tests do not prove Kinde login or recovery of the actual
  stored KEK.

## CF-05 HTTP key boundary

The *same* candidate `cloudflare/api/worker.mjs` dispatches three
exact HTTPS same-origin POST routes with **empty request bodies**:

- `/v1/cloud-key/sync`: requires a valid active session, current verified
  health consent/legal versions, a session-bound CSRF token and the private
  `AUTH_GATE`. The first key issuance is conditional on fresh empty D1
  sync state and a single durable issuance marker. A readback of the stored
  winner is required; an ambiguous SQL write is never an ACK.
- `/v1/cloud-key/recovery-inspect`: requires the same verified, active,
  CSRF-bound fitness session and independent recovery fence as `sync`, but
  reads only the existing primary-issued ADK. Missing or inconsistent key
  records fail closed without an INSERT or issuance; the distinct response
  purpose restricts the client to read-only export and inspection, not sync.
- `/v1/cloud-key/rights-export`: requires the same authenticated
  CSRF-bound session but may read the existing ADK after an authorized
  health-consent withdrawal with a pending/processing erasure job. It must
  not provision a new key or reactivate fitness writes.

These routes call `cloud-key-store.mjs`, which verifies D1 PRIMARY
principal/session/consent/erasure before and after WebCrypto unwrap. The
response (only when proven) is JSON
`{format:'thelogbook-account-data-key',version:1,key:'<canonical base64>',uid,fenceEpoch,consentRevision,purpose}`.
UID, server Auth epoch and consent revision come from the private AuthGate claims
revalidated by the custodian; purpose is selected by the actual handler route.
Responses use no-store/no-cache and no CORS. The authenticated browser receives
its UID as the response-owner fence; wrapped-key ciphertext and Kinde tokens
are never returned. Worker-local ADK bytes are wiped in `finally`. This
cannot prevent intentional access by the authenticated browser; the key
is an online capability and must not be persisted alongside the independent
device vault.

Test `tests/cloudflare/cf05-cloud-key-http.node.mjs` calls the
actual top-level API + private AuthGate + consent handlers + store on
synthetic SQLite schema, covering owner isolation, concurrent/repeat
issuance, withdrawn rights-only, invalid CSRF/origin/body, expiry,
revocation and unavailable KEK/D1/rate gate. It runs in the M7 gate.

`src/lib/sync/cloudflareAccountKeyCandidate.ts` implements the candidate browser
adapter without persistent cache or vault/journal writes.
It checks a captured Kinde UID, server epoch, consent revision and operation
purpose against the complete response; its caller supplies the local Auth
generation guard, including A→B→A. Same-origin cookie/CSRF requests have a
12-second deadline and a 1024-byte JSON response cap, including streamed bodies.
Malformed headers/encoding, owner/generation/purpose mismatch and stale guards
fail closed; transient transport/HTTP failures remain distinguishable. HTTP 503
does not prove that a KEK/configuration problem is transient. Decoded bytes are
wiped on a late guard failure; the caller must wipe a returned ADK after its one
operation. The shared material codec/error is independent of either Auth backend.
Vitest integration calls this adapter through the actual Worker/AuthGate and
SQLite fixture shared with the Node HTTP suite: wrapped winner, lost response,
owner isolation, AEAD and unverified rights-only recovery are synthetic proofs,
not live Kinde, durable journal ACK, restore or public activation.

The private API uses `DB`, `RECOVERY_DB`, `AUTH_GATE` and the KEK secret. The frontend has a private `D1_API` binding, not the KEK; the public v2 gateway does not confer any grant by itself. Verify the current provider and distinct scope/owner/consent/Recovery guards. Do not reintroduce the old identity-only block or expose the private Worker directly.

### SEC-3: nuova accettazione (backend privato distribuito)

`POST /v1/consent/reaccept` usa lo stesso boundary identity-only verificato e CSRF del primo consenso, ma `action: 'accept-new'`, `expectedRevision` pari terminale e nuova acceptance esplicita. Restituisce esclusivamente `{ kind: 'reauthentication-required' }`; nessun grant, chiave o ACK fitness. Lo status della nuova sessione può promuovere il witness esatto dopo preflight ammissione. Withdraw accetta la revisione dispari corrente, non una revisione storica; se la primaria ha committato ma il witness non esiste ancora, arma direttamente blocked. Le migrazioni 0024–0026 e Recovery 0006 sono applicate; il percorso è montato in modalità fitness v2. Consultare la guida operativa e il gate `verify-sec3-d1-migration.mjs release`; non rieseguire migrazioni e non inferire GO o collaudo reale.

### Rinnovo dei testi legali

`POST /v1/consent/renew` usa lo stesso boundary e CSRF, `action: 'accept-legal-update'`, `expectedRevision` dispari corrente e acceptance completa con le versioni pubblicate. Richiede il consenso attivo e il fence Recovery corrispondente; registra la prova in `health_legal_renewals` (0032) e restituisce lo status con `legalRenewal`, lasciando invariata la prima accettazione. Ripetere la richiesta non crea una seconda prova; una revoca iniziata prevale.
