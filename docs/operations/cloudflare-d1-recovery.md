# CF-08 — Recupero D1: scelta del metodo e prove richieste

**Stato: guida operativa di sicurezza, non procedura autorizzata di restore.**
Perimetro: backend Workers/D1 candidato, registro di revoca indipendente e
chiavi cloud. Fonte degli invarianti: `AGENTS.md`,
`.agents/rules/backup-and-portability.md`,
`.agents/rules/secure-storage.md` e [Recovery (#1063)](https://github.com/gernotfound/logbook/issues/1063).
Un esito `consistent-for-diagnostics-only` **non** è un via libera.

**Programma Production (30/11/2026):** la D1 applicativa e la D1 Recovery
indipendente sono entrambe Production, non ambienti di prova. Le esercitazioni
di perdita, restore, crash e owner concorrenti avvengono in SQLite/Worker
locali o CI con dati sintetici. Su Cloudflare sono consentiti soltanto
inventari e verifiche non distruttive; nessuna nuova D1 test/staging.
Un restore reale, anche per collaudo, richiede inventario, sicurezza
dimostrata e **GO specifico**, non derivabile da questa guida o da #1063.

**Manifesto legacy da non distribuire:** `cloudflare/recovery/wrangler.isolated.jsonc`
continua a descrivere la D1 isolata del **16/11/2026**, non la D1 Recovery
Production fresh start. È ancora letto dal test locale
`tests/cloudflare/cf08-independent-owner-fence.node.mjs`, che ne valida la
forma storica; la sua presenza nel repository **non** autorizza creazione,
riattivazione, migrazioni o collegamenti verso quella D1. Anche
`scripts/verify-cloudflare-recovery-d1-schema.mjs` conserva identificatori
storici: non usarlo come preflight del target Production. La coppia corrente
è nei manifesti dei Worker privati `cloudflare/api/wrangler.isolated.jsonc`
e `cloudflare/auth/wrangler*.isolated.jsonc`; verificare comunque i binding
sul provider prima di operare. Nessun workflow Production esaminato in
questa verifica distribuisce il manifesto Recovery legacy.

**Time Travel — readback limitato 04/12/2026:** entrambe le D1 Production
restituiscono un bookmark con il solo endpoint GET di Cloudflare, senza
eseguire alcun restore. Ciò prova la disponibilità **dell'API di bookmark**
nel momento della lettura, non la finestra storica effettivamente recuperabile,
una copia off-site, la recuperabilità della KEK, una barriera anti-rollback
né la sicurezza di un ripristino per più owner. I bookmark non sono
pubblicati nel repository.

## Fase B — inventario Production sigillata, senza abilitazione (01/12/2026)

Il verificatore storico `scripts/verify-cloudflare-recovery-d1-schema.mjs` controlla la
**D1 di collaudo del 16/11, oggi ritirata**: non usarlo come attestazione delle due D1
Production fresh start. Il preflight read-only del perimetro Recovery è
`node scripts/verify-cloudflare-production-recovery-preflight.mjs`, con
`CLOUDFLARE_ACCOUNT_ID` e un `CLOUDFLARE_API_TOKEN` limitato alle letture D1.
Il comando accetta solo metadata/bookmark GET e query D1 SQL `SELECT`, non
contiene operazioni di mutazione e non legge né stampa segreti, UID o ciphertext.

Il risultato `consistent-sealed-inventory-only` attesta **soltanto** l'inventario
non distruttivo e sigillato: target UUID distinti e previsti nei manifest,
giurisdizione EU, replica disabilitata, entrambi i ledger completi e confronto
esatto di nome, tipo, tabella e DDL degli oggetti di entrambe le D1 con il
risultato delle migrazioni applicate a SQLite in memoria, `sealed/generation=1`,
assenza di floor,
cutoff e deny, due letture del controllo Recovery uguali che racchiudono
l'inventario applicativo. All'interno di queste letture il verificatore confronta
**due aggregati applicativi** (chiavi wrapped, issuance, identità, documenti,
ricevute e somma delle revisioni sync): una scrittura osservabile durante
l'inventario deve bloccare il preflight. Questi contatori non sono una prova
di recuperabilità e non rilevano ogni modifica in-place, aggiornamento ABA
o scrittura fuori dalla finestra di lettura. Un mismatch, drift o errore API
fallisce chiuso. Le letture non creano uno snapshot
atomico cross-D1, non escludono un rollback ABA fra controlli e non attestano
custodia esterna, cold-restore KEK, pin, IAM o readiness di rollout. Se il
registro è già stato aperto, questo **preflight della sola baseline sigillata**
deve rifiutare l'esito: usare il piano fase-specifico CF-03/08, non modificarne
i limiti o correggere i dati Production per farlo passare.

**Checkpoint storico — readback eseguito il 01/12/2026 senza scritture:** API/AuthGate/Kinde con D1
app e Recovery indipendenti, secret `CLOUD_ACCOUNT_KEK_V1` presente per nome e
tipo sul Worker API, D1 app ledger 21/21, Recovery ledger 5/5,
`sealed/generation=1`, owner/cutoff/deny zero, ADK wrapped/issuance zero,
cron zero. Presenza del secret e dati zero **non provano** una copia indipendente
della medesima KEK; non c'è una ADK Production emessa con cui dimostrare un
ripristino storico. **Aggiornamento ledger:** la lettura del 03/12/2026 dopo la migrazione additiva 0022 ha confermato app **22/22** e Recovery **5/5**, non più 21/5; il checkpoint del 01/12 resta soltanto storico. La verifica della stessa KEK, pin e Recovery operativa rimane distinta. Il requisito SEC-1 resta aperto e va affrontato tramite
la procedura di custodia non delegabile, con GO specifico per qualsiasi
esercitazione operativa e senza condividere segreti in chat o GitHub.

**Checkpoint successivo — readback Cloudflare del 04/12/2026, solo letture:** D1 applicativa con **23 migrazioni** e ultimo record `0023_guest_registration_recovery.sql`, D1 Recovery ancora **5/5** con `sealed/generation=1`. Le coppie `21/5` e `22/5` sopra sono checkpoint storici, non condizioni per rilanciare SQL. La presenza dei due DB e dei binding non dimostra backup indipendenti, recuperabilità della KEK né alcuna autorizzazione al restore Production.

**Readback del 05/12/2026:** il confronto ha verificato **130 oggetti** nella D1
applicativa e **21** in Recovery, con ledger **23/5**. Il confronto esclude
gli oggetti interni SQLite e le tabelle gestite da Cloudflare `_cf_KV` e
`d1_migrations`. Il contenuto del ledger è verificato separatamente. La lettura
DDL e i conteggi aggregati non dimostrano l'integrità fisica, la storia
post-bookmark o la recuperabilità dei dati Production.

## Preflight delle fasi B/C: coerenza D1 + Worker, non un GO (01/12/2026)

Il controllo `node scripts/check-cloudflare-recovery-phase-d1.mjs inert`
richiede credenziali di sola lettura **separate** per Worker
(`CLOUDFLARE_API_TOKEN`) e D1 (`CLOUDFLARE_D1_READ_TOKEN`).
Per le fasi `pinned`, `auth-gate-only`, `armed`, impostare anche
`LOGBOOK_EXPECTED_RECOVERY_GENERATION` tratto da una fonte
autenticata indipendente. Il CLI **non** accetta più il solo valore
d'ambiente per le fasi aperte: prima di ogni richiesta provider verifica
un documento Ed25519 firmato dal custode esterno con
`LOGBOOK_RECOVERY_PIN_ATTESTATION_FILE`, usando la chiave pubblica
DER/SPKI base64 custodita indipendentemente
(`LOGBOOK_RECOVERY_PIN_TRUSTED_SPKI`) e un minimo monotono esterno
(`LOGBOOK_RECOVERY_MINIMUM_GENERATION`). Il file JSON contiene solo
`format`, `databaseId`, `generation` e `signatureBase64`, con
`format=thelogbook-cf08-recovery-pin-v1` e il database Recovery Production
canonico. Il messaggio firmato, UTF-8 byte per byte, è costituito da
`TheLogBook:CF08:recovery-pin:v1`, newline LF, UUID Recovery, LF,
generazione decimale canonica (almeno 2), LF finale. Il verificatore non
produce firme e non legge chiavi private.
Una firma valida **non dimostra** che la chiave pubblica sia quella del
custode, che il minimo sia stato conservato contro i rollback, che la
custodia/backup siano recuperabili o che un successivo restore sia sicuro.
Il custode deve attestare questi vincoli separatamente; non archiviare
materiale privato nel repository, nei runner o in Cloudflare.
La fase `inert` non richiede questa attestazione.

**Rilascio API/Kinde/frontend dopo l'attivazione:** anche
`scripts/check-cloudflare-release-recovery.mjs`, invocato dai workflow
privati, richiede ora `LOGBOOK_RECOVERY_MINIMUM_GENERATION` **separato**
da `LOGBOOK_RECOVERY_RELEASE_GENERATION`, oltre alla firma e alla chiave
pubblica autenticata. Il minimo è una copia operativa di un registro monotono
custodito indipendentemente: non inferirlo dal documento firmato, dalla D1
o dalla generazione attesa. Una firma valida su una generazione precedente
non può superare il controllo se il minimo originale è avanzato.
La semplice presenza della variabile GitHub non prova la custodia
anti-rollback del registro originale; il gate di rollout resta distinto.
Input parziali/malformati bloccano prima di leggere o modificare provider;
la fase sigillata `inert` resta senza input di pin. Nessuna nuova prova della
KEK è richiesta o autorizzata da questo intervento.

Il controllo usa esclusivamente `SELECT` sulla D1
Recovery Production canonica, con due letture che racchiudono la verifica
delle versioni attive di AuthGate e Kinde (inclusi pin e flag).
Il testimone aggregato include owner, somma `change_seq`, cutoff, cutoff
finalizzati e deny account, così un cambiamento osservabile delle decisioni
tra le letture blocca il readback anche con `mode/generation` invariati.
Le due credenziali devono essere distinte, con scope effettivi controllati
dall'operatore; questo non prova autenticità del pin o della storia esterna.
L'aggregazione richiede la lettura delle revisioni owner e può consumare
budget D1 proporzionale alla numerosità; errore/quota comporta STOP.
Non modifica la D1, i binding, i secret o il percorso fitness.

Il risultato di coerenza è marcato `operationalReadiness=not-attested`.
Controlla monotonia della generazione attesa e rifiuta pin assente,
replay di una generazione precedente, registry sigillato con guard armato,
cambiamento dello stato tra le due letture e indisponibilità del provider.
**Non** garantisce un snapshot atomico cross-D1, che i dati non cambino
tra due letture identiche (ABA), un backup indipendente completo o un
restore senza perdita di dati per altri owner. La baseline sigillata
continua a richiedere
`scripts/verify-cloudflare-production-recovery-preflight.mjs`,
che effettua inventario esteso di metadati, schema e migrazioni.

**Censimento read-only della D1 applicativa (`restore-census.mjs`, solo diagnostico):**
oltre a proprietari, consenso e cancellazioni, il doppio inventario confronta
metadati delle sessioni (hash token, epoch, scadenze e revoca), revisioni di
`sync_state`, ricevute hash-bound e percorso/revisione/dimensione dei documenti
cifrati. **Massimo 512 record per categoria**; record eccedenti, conteggi che
cambiano, risposte D1 incomplete o differenze fra letture determinano STOP.
Nessuna ADK e nessun dato sanitario in chiaro viene letto o restituito.
Queste verifiche intercettano solo scritture **osservabili durante la
scansione**. Una sessione, ricevuta o modifica nata dopo il bookmark, ma
scomparsa nel database riportato indietro, resta invisibile: nessun
censimento locale può ricostruire una storia esterna mancante. Anche un
risultato coerente resta `consistent-for-diagnostics-only`, non GO restore,
backup completo o prova di RPO nullo.

## REST-1 — writer D1 e continuità dopo il bookmark (audit del 05/12/2026)

**Perimetro verificato sul codice di `main 2c311cf0`:** moduli
`cloudflare/{auth,api,jobs,recovery}/*.mjs`, migrazioni D1 e test
`cf08-independent-owner-fence.node.mjs`,
`cf08-restore-preflight.node.mjs`. L'[inventario tabellare già
verificato](cloudflare-d1-data-inventory.json) copre classificazione,
colonne e collegamenti owner; **non è una cronologia delle scritture**.
Le migrazioni includono trigger che compiono operazioni implicite
(ad esempio l'emissione del marker ADK e la cancellazione terminale).
La tabella seguente censisce le famiglie principali di **writer
applicativi**, non pretende di attestare che non esistano ingressi
operatori, migrazioni manuali o scritture concorrenti esterne.

| Boundary e sorgenti verificati | Scritture che possono avvenire dopo il bookmark | Perché i floor Recovery non bastano |
| --- | --- | --- |
| **Kinde/Auth**: `auth/kinde-oauth-flow.mjs`, `auth/kinde-principal-provisioner.mjs`, `auth/session-issuer.mjs`, `auth/kinde-deletion-attempts.mjs`, `auth/kinde-deletion-webhook.mjs`, `auth/kinde-foreground-activity.mjs`, `api/logout-worker.mjs` | OAuth attempts, principal nuovo (anche guest-only), binding guest, sessioni e revoche, attività, callback di cancellazione | Principal identity-only e sessioni possono nascere/scomparire senza alcuna modifica al floor del consenso. La perdita del cookie non ricostruisce la decisione del provider. |
| **Salute/chiavi**: `api/consent-worker.mjs`, `api/cloud-key-store.mjs` e trigger `cloud_key_issue_marker` | Consenso, generazioni, richiesta revoca, ADK wrapped e marker immutabile | Un floor può bloccare la resurrezione di un consenso ritirato; non ricostruisce una ADK eliminata né un'ADK emessa dopo lo snapshot. |
| **Sync/repliche**: `api/d1-document-store.mjs`, `api/replica-maintenance.mjs` | Documenti ciphertext, `sync_state`, ricevute ACK, mutazioni CAS e lease/slot/clock delle repliche | Ripristinare la revisione precedente può perdere una scrittura confermata e rendere riutilizzabile una CAS già consumata, anche per un altro dispositivo/owner. |
| **Job account/erasure**: `jobs/health-erasure-worker.mjs`, `jobs/kinde-account-erasure-{requests,app-step,provider-step,scheduler}.mjs`, `jobs/kinde-erasure-target-store.mjs`, `jobs/kinde-inactivity-{dry-run,enqueue,enqueue-scheduler}.mjs` | Intenti, target, progressi, ricevute provider, checkpoint, cancellazioni fisiche e stato dei retry | La fonte esterna di deny tutela alcune decisioni terminali, ma non ricostruisce tutte le fasi dei job né un ACK di Kinde perduto con la D1 applicativa. |
| **Recovery indipendente**: `recovery/independent-owner-fence.mjs`, `recovery/account-erasure-denials.mjs`, `recovery/terminal-erasure-cutoff.mjs` e trigger SQL | Floor owner, deny account, cutoff e generazioni | Le due D1 sono transazioni e domini di guasto distinti: un controllo coerente dei floor non è un journal applicativo completo né uno snapshot atomico cross-D1. |

**Guardrail automatico sul codice candidato:**
`node scripts/check-cloudflare-recovery-writer-surface.mjs`
confronta i moduli mutanti e i target SQL letterali delle superfici
`cloudflare/api`, `auth`, `jobs` e `recovery` con una
mappa esplicita. Controlla inoltre il numero dei punti di accesso D1
(`prepare`, `exec`, `batch`, `withSession`) di tutti i moduli candidati
che già interrogano D1, inclusi quelli di sola lettura: una nuova query
costruita concatenando stringhe, non riconoscibile tramite il verbo SQL,
richiede comunque revisione quando introduce un punto di accesso.
Non aggiunge una nuova sorgente dati Production.
I writer dinamici di pulizia account/salute devono mantenere la derivazione
dalle allowlist già sottoposte a revisione. Il test
`cf08-recovery-writer-surface.node.mjs` impedisce che una nuova
tabella o un nuovo modulo writer letterale venga introdotto senza
aggiornare il perimetro di audit. La prova distinta
`cf06-d1-data-inventory.node.mjs` presidia schema, FK e
classificazione delle tabelle; le migrazioni/trigger vengono verificate
dalla baseline SQL del progetto. I writer sintetici
`cloudflare/cf00` sono esclusi soltanto perché il manifesto
testato li vincola a una D1 locale separata dalla Production.

La scansione dei punti di accesso conta sia chiamate tramite punto
(`db.prepare(...)`) sia accessi con chiave letterale
(`db['prepare'](...)`): una query generata in un nuovo modulo non deve
sfuggire al controllo solo per la forma dell'accesso. Le chiavi calcolate,
alias e invocazioni indirette rimangono limiti di questa euristica.

**Controllo aggiuntivo della sorgente revisionata:** per ciascuno dei 33
moduli con chiamate D1 censite, il gate conserva l'identificativo Git blob
dell'intero file. Anche quando le tabelle e i conteggi delle chiamate
rimangono uguali, una riscrittura SQL o delle verifiche di autorizzazione
ferma il gate finché il modulo non è riesaminato e la baseline aggiornata
esplicitamente (l'identificativo si ricava con `git hash-object` sul file).
La regressione cambia un predicato della sessione senza modificare i
conteggi, e richiede il rifiuto. Il controllo è volutamente conservativo:
anche modifiche non SQL in questi moduli comportano revisione.

**Limite del guardrail:** non è un parser semantico né una garanzia che
un modulo privo di chiamate D1 sintatticamente riconosciute sia innocuo:
alias, chiamate indirette, SQL generato fuori dal perimetro e operatori
possono sfuggire all'inventario iniziale. Il controllo statico non dimostra che un
provider, un operatore o SQL generato non aggiungano mutazioni; non osserva
richieste già ammesse o scritture fra D1, né garantisce che una sospensione
di route impedisca tutti i commit. Un esito verde resta
`operationalReadiness=not-attested`: non autorizza export,
Time Travel, apertura Recovery o pubblicazione fitness.

**Controprove già nel repository:** il test di rollback identity-only
perde un principal e una sessione introdotti dopo la copia; un secondo
test perde la sessione dell'altro owner; `replica/cancel` può tornare
eseguibile dopo rollback della sola D1 app. La regressione REST-2
aggiunta nel candidato successivo a `main 2c311cf0` attraversa il
**vero handler di commit cifrato candidato** con receipt e documento
su SQLite/schema corrente e confronta stato vivo e vecchia immagine:
anche in tal caso il census dei floor può rimanere
`consistent-for-diagnostics-only` dopo la perdita della ricevuta.
Questo esito non è un permesso di restore né un ACK sostitutivo.

**Conclusione tecnica (REST-1 ancora PARZIALE):** serve una fonte
autenticata indipendente delle **identità, sessioni, chiavi,
documenti e ricevute** create, mutate o cancellate dopo lo snapshot;
in alternativa, prova indipendente completa di **nessuna** di tali
scritture per l'intero intervallo, compresi job e richieste in volo.
Il semplice bitmap dei floor, un hash delle copie, un bookmark o due
SELECT uguali non soddisfano la condizione. In assenza di questa
provenienza e di una barriera cross-D1 verificata, **STOP su Time Travel
in place**; i dataset correnti non possono essere sostituiti per
«riparare» un solo owner. Non introdurre un secondo writer sanitario,
un archivio di token, cron, provider a pagamento o D1 Production test
per colmare la lacuna senza progetto, threat model, misure e mandato.

### REST-1 — confronto integrale di due coppie D1 SQLite a freddo (candidato)

`node scripts/check-cloudflare-recovery-sqlite-continuity.mjs
<app-checkpoint.sqlite> <recovery-checkpoint.sqlite> <app-corrente.sqlite> <recovery-corrente.sqlite>`

Con `LOGBOOK_EXPECTED_RECOVERY_GENERATION` fornita **fuori dalle copie**,
esamina due coppie locali **distinte** e a freddo (senza sidecar, symlink
o hardlink) con l'intero schema e ledger D1 corrente, `integrity_check`,
`foreign_key_check` e Recovery `sealed` alla stessa generazione esterna.
Confronta *tutte* le tabelle persistite, comprese
`auth_sessions`, `sync_documents`, `sync_receipts`, `_cf_KV`,
`d1_migrations`, `sqlite_sequence` e quelle dei job, utilizzando impronte
SHA-256 di ogni riga con tipi e lunghezze codificati. Le impronte delle
righe sono ordinate **in RAM**, non i contenuti SQL in file temporanei.
Schema, duplicati, contenuto, tipo e numero delle righe entrano nel
confronto; limite difensivo di 128 tabelle, 1.000.000 righe e 512 MiB
per scansione. Superamento limite, differenza, file cambiato o input
non integro: **STOP**. Il CLI non stampa record, UID, percorsi o digest.
I file di input devono rimanere non modificabili durante l'ispezione;
il controllo dello stato del filesystem resta puntuale.

Il solo esito positivo `offline-two-pair-content-equivalence-only`
(`operationalReadiness=not-attested`) significa che **queste quattro
immagini fornite** non mostrano divergenze di contenuto; non dimostra
che l'immagine chiamata «corrente» sia davvero successiva a tutte le
scritture, che il backup sia completo/autenticato, che ogni richiesta
in volo e job sia cessato, né che le due D1 siano state fotografate
atomicamente. In particolare, presentare quattro copie *dello stesso
vecchio stato* non garantisce continuità: la provenienza e la barriera
esterna vanno attestate separatamente. Una differenza rilevata non
autorizza alcun replay automatico e non prova quale stato sia più
recente. **Nessun restore Production viene abilitato.**

**REST-2 — confronto diagnostico con floor indipendente ([PR #1702](https://github.com/gernotfound/logbook/pull/1702), checkpoint 06/12/2026; integrazione verificabile su GitHub):**
`inspectRestoredOwnerFence` / `inspectRestoredOwnerCoverage` non
considerano più `consistent-for-diagnostics-only` uno stato applicativo
*avanzato* ma non attestato dalla D1 Recovery: stato account diverso,
revisione consenso, epoch o cutoff superiori sono un **blocco** anche
quando la monotonia numerica è rispettata. I veri stati del registro
`pending` e `blocked` vengono riconosciuti come prove di rifiuto,
non scartati come righe malformate; `deleted` senza precedente consenso
rimane rappresentabile soltanto nel registro indipendente. La regressione
copre mutazioni sintetiche e due owner. Il confronto esatto non autentica
la fonte, non dimostra l'assenza di scritture post-bookmark o una
quiescenza multi-Worker; è solo diagnostica fail-closed, **non** GO restore.

## REST-1/4 — custodia esterna di due archivi e testimone firmato (preparazione)

**Non è stato esportato alcun archivio Production.** Cloudflare espone
`POST /accounts/{account_id}/d1/database/{database_id}/export` per l'export
SQL: il provider avverte che durante l'operazione la D1 può non servire query
e che l'export richiede polling fino a completamento, pena cancellazione.
È un'operazione su Production da autorizzare separatamente dopo finestra,
piano di quiescenza e valutazione dei writer. Non usare il connettore
interattivo per caricare backup o valori sensibili in chat.

**Custodia, fuori da Cloudflare e GitHub:**
- Custode distinto dal servizio applicativo, con credenziali minime e
  controllo degli accessi; niente chiave privata Ed25519, KEK, dump SQL,
  ciphertext o dati degli account nei repository, nelle issue, nei runner CI
  o nei log dell'assistente.
- Esportare D1 applicativa e Recovery **nella stessa finestra di scritture
  verificate ferme** su tutti gli ingressi (AuthGate, Kinde, API, job, cron,
  login/sessioni/consenso/erasure). La D1 non fornisce transazione atomica
  fra database: senza barriera completa, documentabile e mantenuta sino
  al termine dei due export, la coppia non è uno snapshot coerente.
- Custodire almeno due copie cifrate in domini di guasto separati e
  autenticati, con procedura di decrittazione accessibile anche senza
  Cloudflare. Definire retention, revoca accessi, audit e prova periodica di
  recupero, senza duplicare la KEK nel pacchetto di backup.
- Il custode registra **fuori dalla timeline D1** una sequenza strettamente
  crescente di checkpoint (`checkpointSequence`, non la sola generazione),
  e un minimo monotono non retrocedibile. Ogni nuova coppia firmata deve
  avanzare tale minimo solo dopo persistenza, verifica e prova indipendente.
  Non estrarre il minimo dall'archivio sottoposto a controllo.
- Preservare separatamente bookmark, versione schema, SHA della release,
  stato di quiescenza, esito di recupero di chiavi e ADK, e prova della
  provenienza **completa** di entrambe le immagini. Il formato firmato
  sottostante NON attesta questi fatti.

`node scripts/verify-cloudflare-recovery-archive-integrity.mjs
<attestazione.json> <app-archivio-cifrato> <recovery-archivio-cifrato>`
usa solo file **già forniti dall'operatore**, localmente e senza rete, e
richiede:
- `LOGBOOK_RECOVERY_ARCHIVE_TRUSTED_SPKI`: chiave pubblica Ed25519 SPKI
  DER/base64 autenticata fuori da GitHub/Cloudflare;
- `LOGBOOK_RECOVERY_ARCHIVE_MINIMUM_SEQUENCE`: checkpoint minimo
  anti-rollback custodito indipendentemente;
- `LOGBOOK_EXPECTED_RECOVERY_GENERATION`: generazione esterna
  attesa del registro (la baseline sigillata è `1`).

L'attestazione JSON firmata contiene **esattamente**: `format`
(`thelogbook-cf08-archive-integrity-v1`), `appDatabaseId`,
`recoveryDatabaseId`, `recoveryGeneration` (decimale canonico),
`checkpointSequence` (decimale canonico), `app` e `recovery`
(ciascuno con `sha256` esadecimale lowercase e `bytes` intero positivo),
e `signatureBase64`. Il messaggio firmato, UTF-8 con LF, è la sequenza:
`TheLogBook:CF08:archive-integrity:v1`, UUID app, UUID Recovery,
generazione, checkpoint, SHA app, byte app, SHA Recovery, byte Recovery,
ognuno seguito da LF. La firma è Ed25519 sul messaggio, non su JSON
serializzato. I digest sono quelli dei **file cifrati** (non della D1
originale in chiaro). Questo schema evita di impegnare path locali,
ma non prova il metodo di cifratura o la disponibilità delle chiavi.
Un checkpoint firmato non è un pin di accesso per i Worker: il verificatore
di pin `verify-cloudflare-recovery-pin-attestation.mjs` ha scopo e dominio
di firma differenti.

L'esito positivo è soltanto `signed-archive-bytes-match-only` con
`operationalReadiness=not-attested`: il verificatore tiene aperti entrambi
i file fino al termine, richiede file regolari senza hardlink (`nlink=1`),
identità fisiche distinte, contenuti differenti e digest/stato stabili
durante la lettura. Il controllo verifica inoltre che il **percorso**
continui a individuare l'inode aperto: una sostituzione con `rename`
può lasciare invariato il descrittore mentre il nome punta ad altri
byte. I test esercitano questa sostituzione con un descrittore reale.
Il confronto dei due stati rimane puntuale: **non sostituisce la
quiescenza del filesystem né blocca rinomine concorrenti** fra controlli.
Questo blocca il riuso accidentale dello stesso archivio
sotto due nomi, **ma non certifica** che i due file provengano davvero dalle
rispettive D1 o siano copie indipendenti custodite fuori dal provider.
Firma e hash non provano che un
archivio sia completo, decrittabile o semanticamente restaurabile, che
i due snapshot siano atomici, che esistano copie offsite, o che
sessioni/identità/revisioni post-bookmark siano state registrate.
La prova con copie **sintetiche** in
`cf08-recovery-archive-integrity.node.mjs` attraversa schema SQLite
corrente, apertura a freddo, checksum e replay, senza toccare Production.

**Gate per riaprire accesso dopo un guasto:** snapshot completo e
decrittabile; storia indipendente di ogni decisione post-bookmark
(identity-only, sessioni, sync, ACK/CAS, erasure, wrapped ADK) o prova
autenticata che nessuna scrittura esista dopo lo snapshot; quiescenza
e rotazione/invalida-zione delle sessioni storiche con contratto
dimostrato; confronto owner A/B anche senza consenso; nessuna revoca
resuscitata; chiavi originali recuperabili; quota e RPO/RTO misurati.
Ad oggi una tale storia totale non esiste nel registro Recovery:
**un restore Time Travel di una D1 app già modificata rimane NO-GO**.
Non inventare ACK, migrare UID o riabilitare fitness per superare il
preflight. Serve un GO specifico sul piano concreto (target, finestra,
impatto, protezioni, recupero e STOP), non questo documento.

## REST-4 — verifica fisica e dello schema della coppia SQLite a freddo

Il verificatore `scripts/check-cloudflare-recovery-sqlite-snapshot.mjs`
opera **solo su due file SQLite locali gia' ricostruiti, in chiaro e
sotto controllo del custode**, non sui dump SQL remoti, ne' sui pacchetti
7z cifrati. Non esegue export, decrypt, import o upload e non accede
ai segreti. Usarlo esclusivamente nell'ambiente locale isolato del
custode, senza inviare i file a CI, chat, GitHub o provider esterni.

Comando in quell'ambiente:

```sh
LOGBOOK_EXPECTED_RECOVERY_GENERATION=3 node scripts/check-cloudflare-recovery-sqlite-snapshot.mjs /percorso/app.sqlite /percorso/recovery.sqlite
```

La generazione **deve provenire dall'autorita' esterna**, non essere
letta e accettata automaticamente dalla stessa copia sotto verifica.
**Usare solo due file SQLite checkpointed e chiusi**, senza writer attivi
o file ausiliari `-wal`, `-shm`, `-journal`: un lettore SQLite
`readOnly` può vedere modifiche committate presenti nel WAL anche se il
file principale non cambia. Il verificatore rifiuta questi sidecar prima
dell'apertura e durante il controllo finale di entrambi gli archivi;
non può però certificare l'assenza di una modifica transitoria fra le
due osservazioni, né la provenienza completa del file. I custodi devono
garantire la quiescenza nella procedura di copia.
Lo script apre entrambe le immagini in modalita' read-only, esclude
link simbolici e file identici, verifica `integrity_check` SQLite,
vincoli FK e schema completo contro tutte le migrazioni locali
applicativa/Recovery. Il readback Production mostra inoltre due tabelle
create dal provider, `_cf_KV` e `d1_migrations`: non si ignorano
indiscriminatamente. Il loro SQL deve corrispondere al DDL del provider
attualmente verificato, e tutte le righe ordinate di `d1_migrations`
(id e nome) devono corrispondere senza lacune ai **23/5** file
di migrazione correnti (applicativa/Recovery al checkpoint 05/12/2026);
il confronto effettivo è sempre con il manifest locale completo, non
con un numero fisso scritto nel runbook. Un dump che omette i metadati D1 fallisce chiuso: non
ricostruire artificialmente un registro di migrazioni per farlo passare.
Il formato interno del provider potrebbe cambiare e richiedere una
nuova verifica esplicita, senza allentare automaticamente il gate.
Richiede `recovery_control.mode='sealed'`
con generazione esatta; un registro aperto non prova quiescenza.
Per evitare falsi 'verdi' rifiuta schema mancante, extra, alterato,
D1 scambiate, copia danneggiata, generazione errata o file cambiato
durante la lettura. Non stampa dati degli utenti, chiavi o percorsi.

L'esito e' **sempre**
`offline-sqlite-physical-and-schema-integrity-only` con
`operationalReadiness=not-attested`; serve in aggiunta alla firma
degli archivi cifrati, non la sostituisce. Il test CI
`cf08-sqlite-cold-snapshot.node.mjs` dimostra sullo schema corrente
che una coppia SQLite **integra** puo' comunque avere perso un nuovo
principal identity-only creato dopo il bookmark, senza che
`integrity_check` o schema lo rivelino. Restano necessari:
provenienza e completezza SQL, finestra di quiescenza, prova delle
scritture post-snapshot, custodia e recupero chiavi, consistenza
cross-D1, revoche e sessioni, RPO/RTO e autorizzazione distinta.
Il file SQLite ricostruito e' in chiaro: non conservarlo come backup
definitivo; proteggere lo spazio di lavoro e la sua cancellazione
secondo il piano del custode ancora da approvare.

## Decisione tecnica sul tipo di recupero

| Caso | Capacità attuale | Condizione di sicurezza |
| --- | --- | --- |
| Rollback D1 completo con Time Travel | Cloudflare sovrascrive **in place** tutto il database e interrompe le query in corso; non è un restore selettivo | **NO-GO su dati condivisi** senza quiescenza verificata, inventario delle scritture successive, ripristino/riproduzione comprovata e autorizzazione specifica |
| Ripristino del solo owner A lasciando B intatto | Non è una funzione di Time Travel; non esiste una pipeline infrastrutturale approvata nel repository | Servirebbe una fonte indipendente, autenticata e coerente per A, con ciphertext/metadata/chiave e prova delle generazioni; verificare B byte-per-byte e lo stato del registro prima/dopo |
| Import di backup volontario sul dispositivo | Percorso di portabilità applicativo distinto dal recovery D1 | Parser/versioni, ownership, consenso attuale e commit/journal di quell'import; non ripristina identità, sessioni, consenso o la KEK |
| Perdita del binding KEK | La D1 conserva soltanto ADK *wrappate*; il nome del secret non ne prova il valore | Soltanto copia indipendente verificata della **stessa** KEK può recuperare le ADK ancora valide; secret assente/diverso: bloccare, non rigenerare |

## SEC-1 — Registro custodia e recuperabilità KEK (senza ripetere prove già accettate)

Questa sezione prepara una verifica, **non autorizza ad accedere, copiare,
esportare, sostituire o ruotare `CLOUD_ACCOUNT_KEK_V1`**. I test sintetici `tests/cloudflare/cf05-cloud-key-http.node.mjs` usano soltanto
una KEK fittizia e copie SQLite effimere della D1 applicativa e del registro
Recovery indipendente. Dopo la chiusura delle sorgenti, il Worker candidato
recupera l'ADK esistente, i documenti root e shard cifrati e la ricevuta
esatta: i ciphertext vengono verificati AEAD anche contro owner e path errati,
corruzione e cross-account. Il replay deve lasciare una sola ricevuta senza
creare una nuova issuance; con KEK assente, diversa o corrotta rifiuta ogni
rilascio e mantiene byte/ledger. Non prova una copia custodita fuori da
Cloudflare né l'identità della KEK Production.

### Esercitazione riproducibile con sole fixture

Il comando `node --test --test-name-pattern='REST-4/SEC-1' tests/cloudflare/cf05-cloud-key-http.node.mjs` genera chiavi casuali e dati fittizi locali. Non richiede credenziali. Il test usa il codice dei Worker con SQLite, un limiter simulato e sessioni emesse localmente. Il secondo processo riceve due archivi cifrati, le chiavi sintetiche necessarie e testimoni di confronto. Non riceve l'ADK di origine, sessioni in chiaro o chiavi di firma.

1. Verifica firma della coppia, sequenza minima, autenticità degli archivi, DDL, ledger e registro sigillato alla generazione 3. La chiave degli archivi è distinta dalla KEK.
2. Verifica la firma indipendente del pin 4. **Solo sulle copie temporanee** usa il preparatore SQLite per revocare tutte le sessioni storiche e rimuovere i tentativi OAuth login e riautenticazione non più utilizzabili, crea sessioni nuove e simula la riapertura. Registro sigillato, pin superato, altro owner e KEK errata devono impedire le rispettive operazioni.
3. Il gateway pilota, AuthGate e l'API rileggono la chiave esistente e i byte effettivi di root, storico e nutrizione. Il test verifica AEAD e ricevuta contro i testimoni, richiude l'ammissione e confronta righe di chiavi, emissioni, documenti e ricevute. La directory temporanea viene rimossa a fine test.

### Primo campione e custodia

**Registro delle evidenze SEC-1 (05/12/2026, aggiornato dopo la conferma del custode; fonte operativa canonica per C3):**

| Prova | Stato e fonte | Condizione per riaprirla |
| --- | --- | --- |
| **SEC-1A — recupero software** | **PASS su dati sintetici**, con KEK fittizia, due D1 SQLite isolate, ADK, documenti, ricevute, fallimenti e riapertura a freddo. [PR #1592](https://github.com/gernotfound/logbook/pull/1592), [CI exact-SHA #46490007490](https://github.com/gernotfound/logbook/actions/runs/46490007490); il test `REST-4/SEC-1` documenta il percorso esteso. Non è una prova sul secret live. | Solo per modifiche pertinenti a contratto crittografico, schema, recovery o codice che invalidino questi test; non a ogni PR o deploy. |
| **SEC-1B — disponibilità della copia esterna** | **CONFERMATA DAL PROPRIETARIO il 05/12/2026**: copia accessibile riservatamente fuori da Cloudflare, senza comunicare posizione o valore. È una dichiarazione del custode, non prova di custodia futura continua. | Solo se la copia diventa indisponibile, cambia custode/procedura o emergono evidenze contrarie; non richiedere nuove conferme di routine. |
| **SEC-1C — identità della KEK Production** | **VERIFICATA PERSONALMENTE E DICHIARATA DAL CUSTODE/PO** (05/12/2026): il proprietario comunica di aver già controllato più volte che la copia KEK è quella corretta e **non autorizza altre ripetizioni per routine**. **Limite della fonte:** gli agenti non hanno osservato una prova crittografica live SEC-1C né ricevuto evidenza verificabile indipendente; il binding `secret_text` conferma solo nome e tipo. La dichiarazione viene accettata operativamente senza trasformarla in un test tecnico PASS. | **NON ripetere** per passaggio di chat, nuova PR, aggiornamento `main` o C3 ancora parziale. Solo cambio/rotazione della KEK, copia persa o compromessa, nuova evidenza contraria o specifica richiesta successiva del PO possono riaprire la valutazione, senza automatismi. |
| **SEC-1D — ripristino documentale Production** | **NON COLLAUDATO / campione storico assente**: il readback D1 riporta zero ADK wrappate, issuance, documenti e ricevute. La prova sintetica non dimostra recupero di dati Production preesistenti. | Un solo collaudo circoscritto su campione autorizzato quando esiste davvero, senza creare dati sanitari per far passare il preflight. |

**Regola anti-duplicazione (decisione PO più recente del 05/12/2026):** non ripetere **A**, **B** né il confronto **C** dichiarato dal custode. **Non chiedere nuovi token Cloudflare, accesso remoto, copie della KEK o una cerimonia SEC-1C** per sanare un'assenza di log dell'agente. La distinzione tra attestazione del custode e prova live indipendente rimane documentata per audit; non basta a dichiarare il ripristino D1 o il GO fitness. SEC-1D (documenti), pin indipendente, journal post-bookmark, Recovery e gli altri gate C3 restano distinti. Qualsiasi nuova azione su chiavi, Worker, D1 o Recovery richiede necessità tecnica reale e relativo mandato.

### SEC-1C — meccanismo opzionale archiviato (non attivo, non ripetere per routine)

**Codice preparato, non raggiungibile in Production:** `cloudflare/api/sec1c-kek-proof.mjs` calcola una prova AEAD AES-256-GCM su **32 byte casuali di challenge**, con IV generato dal Worker e AAD dedicata al solo SEC-1C. Non utilizza UID, ADK, documenti, DB applicativa o Recovery; non cambia la KEK. Il confronto offline con la copia esterna è in `scripts/verify-cf05-sec1c-offline.mjs`, che usa l'oracle **indipendente** `scripts/cf05-sec1c-independent-verifier.mjs` (Node `aes-256-gcm`, non il codice WebCrypto del Worker). **Il Worker API ordinario `cloudflare/api/worker.mjs` resta invariato**: il bundle esplicitamente selezionabile `cloudflare/api/worker.sec1c.mjs` ri-esporta il Worker predefinito e aggiunge l'entrypoint nominato `Sec1cOperator` da `cloudflare/api/sec1c-operator-entrypoint.mjs`. Tale bundle non è richiamato dalla configurazione Wrangler Production e **non crea una route HTTP**. Il proxy pubblico e i manifest non contengono la route interna. L'entrypoint non è raggiungibile senza una distribuzione **specificamente autorizzata del bundle alternativo** e un service binding dichiarato con `entrypoint: "Sec1cOperator"` da un chiamante operatore autorizzato; nessuno dei due è configurato né distribuito. **Non è un endpoint già disponibile.**

Il modulo `cloudflare/api/sec1c-operator-handler.mjs` resta il gestore HTTP **esclusivamente dietro l'entrypoint nominato**. Il chiamante candidato `cloudflare/sec1c-private-service-caller.mjs` crea una richiesta verso il binding privato, limita i byte e valida la forma della risposta: non è un Worker operatore autenticato, non dispone di URL pubblica e **non può essere avviato da solo**. Richiede contemporaneamente **quattro secret binding temporanei**: `CF05_SEC1C_ENABLED=one-off`, `CF05_SEC1C_OPERATOR_SESSION`, `CF05_SEC1C_OPERATOR_PUBLIC_KEY` (ECDSA P-256) e `CF05_SEC1C_SESSION_EXPIRES_AT_MS`. Quest'ultimo impedisce l'uso se la pulizia si interrompe: scadenza verificata dal Worker, mai oltre 10 minuti; la challenge firmata dura al massimo 60 secondi. Il custode prepara in locale sessione e chiave pubblica tramite `prepareLocalSec1cOperator`, conservando la chiave privata **non esportabile solo nella memoria del processo**. Dopo il readback della configurazione, `signChallenge` crea e firma challenge e scadenza, avviando soltanto allora la finestra di 60 secondi; `createLocalSec1cChallenge` è la scorciatoia sintetica che esegue entrambe le fasi immediatamente; il Worker rifiuta firma/sessione/configurazione errata o scadenza oltre 60 secondi. Il gestore limita input e tempo, rifiuta cookie, Origin, Authorization e URL non esatta, e restituisce una sola risposta di prova `no-store`, senza valori segreti. La firma dimostra solo l'autorizzazione del challenge: la **provenienza dal vero Worker Production** andrà verificata separatamente sul canale privato e sul deployment/provider.

**Limite intenzionale:** senza scritture a un registro durevole, il Worker non può garantire matematicamente che un challenge non venga richiesto due volte, anche fra istanze o retry. La finestra temporale è limitata e la coppia operatore deve essere disabilitata/rimossa a fine cerimonia; non presentare questo protocollo come un rate limit persistente o una prova di invocazione strettamente una sola volta. Se un singolo utilizzo server-side attestato diventasse obbligatorio, progettare un gate durevole separato prima di abilitarlo, con autorizzazione esplicita alle relative scritture.

**Sequenza storica, NON da eseguire senza un nuovo fatto invalidante e una nuova autorizzazione specifica:** il precedente mandato del 05/12/2026 prevedeva una cerimonia privata, ma il PO ha successivamente confermato il proprio confronto e richiesto di **interrompere le ripetizioni**. La procedura sottostante resta solo come documentazione di un'opzione di emergenza; non è un gate operativo da pianificare, non implica permessi su DNS/IAM, D1, dati, account o fitness pubblico.

1. Verificare che `main`, CI, Worker API Production, route pubbliche (fitness 404), binding `secret_text`, D1 e Recovery coincidano con l'inventario live. La presenza del secret non prova l'identità della copia.
2. Il chiamante `cloudflare/sec1c-local-operator.mjs` è eseguito da **Wrangler locale esclusivamente su `127.0.0.1`**, con service binding `remote: true`, `service: "thelogbook-api-isolated"` e `entrypoint: "Sec1cOperator"`. L'autenticazione del canale al provider usa la credenziale Cloudflare **solo nel computer del custode**. Il file `cloudflare/sec1c-local-operator.jsonc` non dispone di route pubbliche, D1, preview o credenziali incorporate. L'API ordinaria resta in `worker.mjs`; solo la configurazione opt-in `cloudflare/api/wrangler.sec1c.jsonc` distribuisce il bundle alternativo senza nuove route. Identità e versione Worker vengono verificate tramite readback autenticato Cloudflare prima e dopo il campione. Una simulazione locale non è prova di compatibilità runtime né di provenienza; è richiesto un esito reale del binding.
3. Dal clone Git `main` **pulito, esatto e aggiornato** sul computer del custode, con Node/npm e credenziale Cloudflare limitata ai Worker configurata **localmente**, eseguire prima `npm run sec1c:preflight`: solo letture di GitHub/Cloudflare, verifica del `Main Release Gate` e di CodeQL sullo SHA esatto, binding, versioni e isolamento. Per repository privati o limiti delle API GitHub, impostare `GH_TOKEN` **solo sul computer locale**; l'operatore non lo inoltra a Wrangler. Dopo il PASS, `npm run sec1c:run` esegue un deploy esplicitamente opt-in, apre Wrangler locale con binding remoto, prepara sessione e chiave pubblica nella RAM, aggiunge i quattro secret binding temporanei (flag per ultimo), controlla il readback, firma e invia una challenge entro 60 secondi, registra il solo campione cifrato insieme a identità/versione osservata e rimuove il flag e gli altri secret. Se `main` è invariato, ripristina il normale bundle API. Il risultato della prova **non equivale** al confronto offline. Richiede `CLOUDFLARE_ACCOUNT_ID` e `CLOUDFLARE_API_TOKEN` sul dispositivo, **mai in chat**. Il token deve permettere Worker Read/Edit e la **lettura delle Workers Routes della zona** per la verifica di isolamento; non sono necessarie autorizzazioni per scrivere D1, DNS, IAM o billing. Configurare il token solo sul computer custodito e dismetterlo dopo la prova se creato appositamente. Non salvare chiavi private dell'operatore o la KEK nel provider. Se la procedura si interrompe, avviare `npm run sec1c:cleanup` e verificare il readback: il TTL protegge il fail-closed, ma **non sostituisce** la pulizia. In caso di conflitto o errore non forzare alcun rollback su versioni concorrenti.
4. Il custode trasferisce **solo challenge e prova non segreti** sul dispositivo isolato, verifica che la fonte sia quella attestata e avvia `node scripts/verify-cf05-sec1c-offline.mjs <challenge.json> <proof.json>` (equivalente allo script npm `sec1c:verify-offline`, registrato per la verifica dei file non orfani). La copia KEK viene inserita nella console locale con input nascosto; il programma restituisce **PASS/FAIL** senza pubblicarla. **I 60 secondi limitano solo l'emissione della prova nel Worker; la verifica offline di una prova già emessa può avvenire successivamente.** Non eseguire questo programma in CI, ChatGPT, browser, shell remota o su computer di terzi.
5. Registrare esclusivamente esito tipizzato, data, SHA del verificatore, versione Worker osservata e limiti. Un PASS dimostra la corrispondenza **di quella copia** con la KEK usata per produrre **quel campione**, non RPO/RTO, custodia continuativa, recupero di dati D1 o GO salute. Un FAIL implica STOP, conservazione della copia e nessuna rotazione/sostituzione automatica del secret.

**Limiti inderogabili:** niente nuovi endpoint pubblici, nuovi Worker di dominio, IAM, DNS, export/rotazione della KEK, account, dati sanitari, scritture D1/Recovery o stress Production. Non inviare token/KEK o i file di prova a ChatGPT/GitHub/CI. Prima della prima esecuzione serve CI exact-SHA e release del codice candidato verificata; la configurazione API ordinaria non abilita SEC-1C. Senza controlli provider completi o in caso di rollback dubbio, **STOP**; la disponibilità SEC-1B è già confermata e non va richiesta di nuovo senza motivo.

Prima di C6, **non confondere il confronto KEK già dichiarato dal custode con il recupero documentale**: nessun canale SEC-1C o token è da attivare nuovamente senza fatti invalidanti. La dichiarazione copre la decisione del custode sulla copia, **non** la dimostrazione di un restore Production, dei pin di Recovery o della disponibilità di dati reali. Per il recupero documentale usare solo i campioni eventualmente autorizzati e i gate indipendenti descritti sotto; non anticipare scritture sanitarie per produrre un testimone.

**Precondizioni per una richiesta di GO separata:**

1. Identificare tramite readback autorizzato, senza valori segreti, Worker API
   Production, secret binding `secret_text`, D1 app, D1 Recovery, ledger,
   generazione del registro, versioni Worker e stato delle route pubbliche.
   Il solo nome/tipo del binding attesta presenza, non integrità o recupero.
2. Riutilizzare la dichiarazione del custode del 05/12/2026 sulla disponibilità
   di una copia fuori da Cloudflare, senza richiederla nuovamente in assenza
   di fatti che la invalidino. Prima dell'operazione occorre **comunque**
   accertare custodia cifrata, autenticità della copia e disponibilità anche
   in caso di indisponibilità Cloudflare; la dichiarazione da sola non prova
   tali proprietà né la corrispondenza con il secret Production.
   Non incollare mai materiale, password, fingerprint della chiave o
   screenshot sensibili in issue, chat, runner CI o file Git. Una copia della
   D1 non è una copia della KEK.
3. Definire un owner di prova e una ADK **già emessa**, con documenti
   sintetici autenticati (root e shard) e prova della loro provenienza
   dalla medesima generazione. Il collaudo che scrive dati fittizi su
   Production appartiene all'unica campagna #1063 e necessita del suo GO
   operativo. Se mancano ciphertext/ADK preesistenti, la prova della copia
   riguarda soltanto i nuovi campioni e non attesta recuperabilità storica.
4. Approvare esplicitamente operatore, perimetro dei record sintetici,
   trasferimento protetto verso un ambiente effimero isolato, nessun accesso
   di rete dall'ambiente di prova, politica di audit senza byte segreti,
   distruzione controllata delle copie di lavoro e criterio STOP.

**Esecuzione proposta, solo dopo GO:** usare una copia *già custodita* e
autenticata della KEK in un ambiente di verifica isolato, senza esporla
all'agente, al repository, a GitHub Actions o ai log. Usare una copia
controllata dei soli envelope e ciphertext sintetici autorizzati, lasciando
inalterati Worker e D1 Production. Il verificatore deve attestare, senza
pubblicare chiavi o salute in chiaro: (a) identità della ADK recuperata
rispetto al testimone acquisito prima della simulazione di perdita;
(b) autenticazione AEAD di root e shard con owner/path/versioni corretti;
(c) diniego con copia errata/corrotta e secret assente, senza nuove chiavi,
INSERT, ACK o alterazione dei dati; (d) controllo del ledger di issuance e
del registro Recovery; (e) durata e SHA del verificatore. La corrispondenza
è una **prova crittografica di recupero per quegli envelope**, distinta
dall'attestazione amministrativa della custodia esterna e dal recupero
generale di dati non sincronizzati o già cancellati.

**STOP immediato:** copia indipendente assente/non autenticata, provenienza
incerta, versioni/ledger divergenti, sessione o revoca incoerenti, permessi
eccessivi, accesso inatteso a dati reali, errore AEAD, output sensibile,
impossibilità di distinguere errore da risposta persa o qualunque rischio
per i record Production. Non ritentare creando un'altra ADK, modificando
il secret live o facendo rollback Time Travel. Preservare l'originale,
tenere chiuse le route fitness, annotare soltanto esito tipizzato e
metadati non sensibili, tornare al PO per un nuovo GO. In mancanza della
stessa copia originaria, **il codice non può ricostruire la KEK**.

**SEC-4 — Rotation futura, separata:** l'envelope e la D1 correnti
accettano soltanto `keyVersion=1` e vietano UPDATE. Un'eventuale V2
richiede prima progettazione e autorizzazione: decoder multi-versione
fail-closed; KEK v1 e v2 custodite indipendentemente; nuovo formato e
migration additiva; rewrap per owner con CAS, checkpoint riprendibile e
verifica AEAD della stessa ADK dopo ogni write; test locali di crash fra
read/rewrap/commit/ACK, concorrenza, revoca ed erasure; inventario completo
dei key version prima del retirement. Non dismettere v1 prima della prova
che **nessun** envelope ancora recuperabile ne dipende. Nessuna di queste
operazioni è implementata o autorizzata dalla presente sezione.

Il test `diagnostic census cannot prove that a whole-D1 rollback preserved another owner session`
usa lo schema SQL reale e una sessione emessa dal boundary trusted: dopo uno
snapshot, la sessione dell'owner B è presente nella D1 attuale ma manca nello
snapshot precedente. Entrambi gli stati possono superare il censimento dei
*floor* di consenso: quel censimento non confronta sessioni, revisioni sync,
documenti cifrati o ogni altra mutazione di business. Il test è **solo SQLite
locale**, non prova un restore Cloudflare né la conservazione degli ACK.

## REST-2 — limite dimostrabile del restore post-bookmark (fixture, non collaudo live)

La regressione `cf08-independent-owner-fence.node.mjs` conserva la D1
applicativa prima della creazione di un secondo principal **identity-only**,
senza consenso salute. La registrazione successiva e una sessione trusted sono
presenti nella D1 corrente, ma assenti nella copia fisica precedente.
Il censimento della D1 corrente rifiuta il principal privo di copertura
indipendente, mentre quello della D1 precedente può ancora restituire
`consistent-for-diagnostics-only`: la D1 Recovery non contiene una prova
dell'esistenza del principal creato dopo il bookmark.

La regressione `cf08-restore-preflight.node.mjs` simula anche una
`replica/cancel` che ha prodotto `not-committed` avanzando la revisione
primaria. Dopo un rollback **fisico** della sola D1 applicativa, con
`RECOVERY_DB` e generazione invariati nella fixture, la richiesta originale
può nuovamente superare il confronto-and-swap e registrare la replica. Ciò
**non prova** che una route fitness sia pubblica o che un rollback sia
avvenuto su Cloudflare: riproduce il failure path sotto credenziali/consenso
sintetici e senza un nuovo pin anti-rollback.

**STOP operativo:** non attribuire a un censimento dei soli owner/floor o a
un precedente `not-committed` valore di prova dopo Time Travel. Prima di
qualsiasi riapertura servono una fonte autenticata indipendente delle identità,
sessioni e mutazioni post-bookmark, quiescenza del traffico, invalidazione
documentata di prove CAS/sessioni precedenti, una generazione Recovery
autenticamente avanzata, salvaguardia degli altri owner e recovery dei
journal senza ACK inventati. La disponibilità di bookmark o le regressioni
verdi non rendono supportato un restore completo o selettivo.

## Regole di blocco prima di qualsiasi prova provider

1. **GO e isolamento:** identificare account, database ID e binding reali
   delle due D1 Production; simulare gli scenari distruttivi solo in locale/CI
   senza nuovo provider D1 remoto. Nessuna creazione/cancellazione D1,
   scrittura, Time Travel restore, apertura del registro o modifica IAM/KEK
   derivano da questa guida. Un intervento Production effettivo richiede GO
   distinto e tutte le condizioni di sicurezza elencate di seguito.
2. **Fonti indipendenti:** attestare identità della D1 applicativa e del
   registro anti-resurrection *fuori* dal database da ripristinare. L'assenza
   o la storia incompleta di un deny/intent/cutoff impedisce il GO. Il
   registro `sealed` non equivale da solo a un blocco durevole di ogni writer.
3. **Quiescenza e causalità:** impedire nuovi commit/lease e verificare che
   siano cessate richieste in volo, job, ACK ambigui e scritture su entrambi
   i database. Una barriera solo applicativa o due scansioni non costituiscono
   uno snapshot atomico cross-D1.
4. **Confini del recupero:** nessun ripristino di credenziali, sessioni,
   consensi revocati, ADK eliminate o dati precedenti ai cutoff terminali.
   Non ricreare owner, receipt o chiavi per riempire assenze. Una revoca o
   cancellazione deve restare efficace anche dopo un rollback.
5. **Integrità e rollback:** mantenere un punto di ritorno indipendente e
   verificare l'intero inventario delle tabelle/trigger/versioni.
   Errore, quota esaurita, checksum/AEAD non verificabile, drift, owner B
   modificato o perdita di testimone comportano stop senza riapertura.
6. **Riabilitazione:** non basta `inspectRestoredD1Census()` positivo.
   Occorre prova esterna di completezza storica, isolamento IAM,
   riconciliazione di tutte le decisioni pendenti, sessioni/consensi attuali,
   chiavi recuperabili e dati degli altri owner invariati. Il protocollo
   di recovery che garantisca tali prove non è ancora implementato.

## Matrice di esercitazione locale/CI (REST-2 e REST-4)

Questa è una **checklist di prove da eseguire**, non esiti già ottenuti.
Ogni caso registra SHA GitHub, schema applicato alla fixture, owner A/B,
versioni delle chiavi, durata, errore e stato finale. Bookmark e righe D1
fatturate si registrano **solo se misurate sul provider pertinente**;
una fixture SQLite non le determina. Dati e segreti soltanto sintetici.

| Scenario | Oracle necessario |
| --- | --- |
| Owner A cancellato o con consenso revocato dopo il bookmark | Nessun recupero dell'accesso o dei ciphertext vietati; il floor indipendente resta monotono |
| Owner B scrive dopo il bookmark | Nessuna perdita silenziosa di documenti, sessioni, receipt o revisioni di B; un semplice census verde non basta |
| Identity-only con intento Kinde/deny non allineati | Rifiuto se intento pendente o decisione non presente nella fonte indipendente; nessun `complete` fittizio |
| Scritture concorrenti, lost ACK e crash in ogni fase | Stop/ripresa idempotente con prova durevole, senza commit parziali o duplicate acknowledgment |
| Sessione scaduta o owner/epoch cambiato | Nessun grant fitness, recupero chiave o replay basato su sessioni storiche |
| KEK assente, diversa, originale; ADK mancante o AEAD alterata | Assente/diversa/corruzione: fail-closed senza reissue. Originale: stessa ADK solo con gate correnti; nessun plaintext nei log |
| Censimento 512/513/1.000 owner e quota D1 rifiutata | Risultato limitato o bloccato con copertura verificata; mai report completo per scansione tronca |

## Capacità Free e obiettivi di recupero (REST-1 e REST-3)

**Fonti Cloudflare consultate il 28/11/2026:**
[Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/),
[limiti](https://developers.cloudflare.com/d1/platform/limits/),
[prezzi](https://developers.cloudflare.com/d1/platform/pricing/).
La disponibilità di Time Travel è automatica, con finestra **7 giorni Free**,
senza costo aggiuntivo del restore; non è un backup indipendente a lungo
termine. Cloudflare documenta **10 restore ogni 10 minuti per D1**.
I limiti Free pubblicati includono **10 database/account**, **500 MB per
database**, **5 GB complessivi**, **50 query D1 per invocazione Worker**,
**5 milioni di righe lette/giorno** e **100.000 righe scritte/giorno**.
Al raggiungimento dei limiti giornalieri, le query falliscono fino al reset;
non sono consentiti ACK o esiti di recupero presunti.

- La finestra di 7 giorni è il massimo **orizzonte di ritorno**, non un RPO
  garantito. RPO effettivo = modifiche definitivamente perse rispetto al
  checkpoint ripristinato; RTO = durata osservata fino al ripristino di
  integrità e accesso autorizzato. Entrambi restano da misurare e poi da
  concordare come obiettivi di prodotto; non usare numeri inventati.
- `MAX_OWNERS=512` in `restore-census.mjs` è un limite **diagnostico**.
  La suite verifica 512 ammessi e 513 bloccati; non è un limite di iscrizione.
  Il benchmark di 1.000 utenti richiesto da [fattibilità Free (#1063)](https://github.com/gernotfound/logbook/issues/1063)
  eccede la copertura attuale. La paginazione futura richiede una prova di
  completezza, snapshot/retry coerenti e budget righe; aumentare soltanto la
  costante sarebbe insicuro. Non anticipare il benchmark B4 completo prima
  del percorso fitness integrato previsto nella #1063.
- Nessun R2, Workers Paid, servizio di backup, retention extra o rotazione
  della KEK è approvato da questo documento. Se il requisito RPO/RTO non
  risultasse soddisfacibile senza nuove risorse, presentare opzioni al PO.
- `jurisdiction=eu` della D1 non prova la regione di elaborazione Workers,
  Kinde, email, log, copie o la conformità GDPR; per retention e valutazioni
  legali fare riferimento al [dossier compliance](../compliance/README.md).

**Condizione di uscita CF-08:** simulazione ripetibile su SQLite/Worker
locali/CI con prove complete su A/B, revoca/cancellazione, chiavi, crash e
quote; readback **non distruttivo** delle D1 Production e verifiche di
custodia della stessa KEK con procedure autorizzate. RPO/RTO reali restano
da misurare prima di promettere un recupero operativo. Un vero restore
Production richiede un'autorizzazione distinta da CI/documentazione e non è
prerequisito per iniziare lo sviluppo della normale PWA.


## CF-08 — continuità della generazione durante una richiesta (candidato)

Il guard indipendente restituisce la generazione del registro osservata nella stessa lettura primaria del floor. Il Worker privato mantiene tale valore dalla prima prova fino all'ultima risposta: letture, ricevute, replay, ADK e diritti non possono riusare una prova precedente dopo chiusura e riapertura di Recovery. Prima di un nuovo CAS sync/replica o dell'emissione ADK HTTP si ricontrolla la generazione (una lettura primaria Recovery aggiuntiva sul percorso di scrittura). Una scrittura già committata prima del cambio resta durevole, ma il vecchio chiamante non ottiene ACK o chiave. Le regressioni sintetiche simulano sealed→open con generazione avanzata, senza modificare D1 reali.

Anche il consenso iniziale conserva la stessa generazione da enrollment indipendente a commit applicativo, promozione del floor e risposta; una scrittura già committata non viene annullata, ma una richiesta della generazione precedente non può promuoverla. Una nuova lettura autenticata può riconciliare il pending secondo il contratto. Stato attivo e prova terminale ricontrollano la generazione dopo la rilettura primaria. La revoca resta distinta: non si rimuove il deny monotono per semplificare il recovery.

Questo è un fence delle operazioni in corso, non una barriera atomica fra le due D1, non invalida da solo tutte le sessioni storiche dopo un restore e non prova l'assenza di scritture successive al bookmark. REST-1/2, RPO/RTO, inventario degli altri writer, quiescenza provider, custodia indipendente e autorizzazioni operative rimangono aperti. Time Travel rimane la funzione nativa di ripristino; nessun export, restore, R2, Workflows, apertura fitness o modifica dei provider è autorizzato da questo incremento. SEC-1C non va ripetuto.

### REST-4 — invalidazione locale delle credenziali storiche (candidato)

`prepare-cloudflare-recovery-credentials.mjs` riusa SQLite nativo: due connessioni locali distinte, schema corrente esatto, Recovery sigillata alla generazione attesa, transazione applicativa unica. Revoca ogni sessione non ancora revocata (anche se scaduta o con data futura), conserva hash, guest witness e revoche pregresse, elimina soltanto i tentativi OAuth temporanei di login e riautenticazione per cancellazione. Non elimina decisioni o ricevute di cancellazione, principal, consensi, ADK, documenti o ricevute sync. La verifica di assenza di credenziali attive precede il commit. Nessun CLI distruttivo o percorso Worker: l'esercitazione usa copie sintetiche. Un nuovo login deve essere verificato dal provider; nessuna riattivazione della sessione guest storica. L'eventuale trasferimento guest rimasto interrotto resta bloccato dai contratti di ammissione esistenti, senza bypass.

La firma/pin e la provenienza delle copie sono prerequisiti del chiamante, non prove ottenute dal preparatore. La transazione locale non prova quiescenza dei writer D1 remoti, storia post-bookmark o assenza di callback già in volo; nessun unseal o restore Production autorizzato. REST-1/2 e C3/C5 restano aperti.

### CF-08 — tentativi OAuth e generazione indipendente (candidato)

Con l'opt-in identità, il digest dello state di login/registrazione Kinde è separato per generazione Recovery. Il callback verifica il pin prima del consumo SQL e nuovamente prima dello scambio del code. Una chiusura/riapertura rende inutilizzabili anche gli state storici ancora presenti, senza migrazione; l'ingresso inert non cambia. Le verifiche sul principal e sul cookie continuano a usare il deny e il pin esterni. Le regressioni sul Worker privato coprono state inert, seal prima del callback, cambio generazione dopo il consumo e login fresco. L'invalidazione offline resta necessaria per tutte le credenziali storiche, inclusa la riautenticazione di cancellazione. Questo non ferma un commit D1 già in volo e non prova quiescenza remota.

**Consolidamento dei controlli SQLite (candidato):** la verifica fisica e il confronto integrale delle copie riusano lo stesso testimone locale di file regolare, link, sidecar WAL/journal, inode, dimensione, modalità e tempi di modifica. Restano distinti il controllo di schema/ledger e l'uguaglianza semantica dei contenuti; entrambi mantengono gli esiti esclusivamente diagnostici. Le regressioni verificano sidecar, hardlink e symlink su entrambi i percorsi. Nessuna prova di quiescenza remota deriva da questi controlli.
