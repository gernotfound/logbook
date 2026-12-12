# CF-08 — Continuità, sicurezza e recuperabilità essenziale

**Perimetro corrente (PO 06/12/2026):** consultare la decisione in [AGENTS.md](../../AGENTS.md). Il rollback storico D1 completo/selettivo è ritirato; le diagnostiche rimaste nel codice non costituiscono un piano di implementazione. Il registro Recovery resta una risorsa di sicurezza, non un database di backup. Continuità essenziale, custodia chiavi e valutazione del rischio rimangono obbligatorie.

**Stato: guida operativa di sicurezza; rollback storico D1 non supportato.** Il [rollout del guard identità](cf03-recovery-identity-rollout.md) è completato in fase armed; usare i gate e il readback del provider corrente. Il cutover fitness v2 è stato autorizzato e distribuito il 12/12. Il preflight sealed/1 e le prove a freddo qui sotto riguardano la baseline storica o fixture sintetiche, non una nuova apertura da eseguire. Continuità delle decisioni irreversibili e recuperabilità essenziale restano da attestare per l'accettazione funzionale completa e per eventuali nuove operazioni protette.
Perimetro: backend Workers/D1 candidato, registro di revoca indipendente e
chiavi cloud. Fonte degli invarianti: `AGENTS.md`,
`.agents/rules/backup-and-portability.md`,
`.agents/rules/secure-storage.md` e [Recovery (#1063)](https://github.com/gernotfound/logbook/issues/1063).

**Programma Production (30/11/2026):** la D1 applicativa e la D1 Recovery
indipendente sono entrambe Production, non ambienti di prova. Le esercitazioni
di perdita, restore, crash e owner concorrenti avvengono in SQLite/Worker
locali o CI con dati sintetici. Su Cloudflare sono consentiti soltanto
inventari e verifiche non distruttive; nessuna nuova D1 test/staging.
Nessun ripristino storico D1 è previsto; le prove locali di immagini obsolete sono regressioni negative, non una procedura da attivare.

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

Il controllo `npm run verify:cloudflare:identity-recovery -- <fase>` (fase corrente `armed`, non `inert`)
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

## REST-1 — ritiro degli strumenti di rollback storico

Le diagnostiche di census/preflight storico e confronto integrale di due coppie SQLite erano destinate a un protocollo di rollback mai attivato e sono ritirate dal candidato #1707. Il controllo statico dei writer e dei moduli D1 rimane un gate di revisione delle mutazioni: non è una barriera di rollback, non attesta quiescenza, e conserva la verifica obbligatoria di `verify:m8` senza eccezioni. Rimossi dal suo inventario esclusivamente il census e i relativi riferimenti. Le prove storiche nelle PR #1700/#1702 mostrano perché un rollback può perdere scritture confermate e decisioni indipendenti; mantenere i test negativi sui guard effettivi. Le verifiche di schema/ledger, integrità delle singole copie, inventario delle tabelle di erasure e guard runtime non dipendono da quei diagnostici.

## REST-1/4 — integrità e custodia di eventuali copie per incidenti (non rollback)

**Nessun export Production eseguito o autorizzato.** Le verifiche qui mantenute sono diagnostiche di integrità, utili soltanto se la strategia di continuità essenziale approvata richiederà copie indipendenti. Non prescrivono un ciclo di export, snapshot storici, replay, doppio writer o ripristino. L'export SQL D1 è un'operazione provider con possibili interruzioni delle query: se necessario, valutare separatamente impatto, permessi, provenienza e consistenza dei dati, senza trasformarlo in un lavoro di rollback.

Per eventuali copie autorizzate: custodia cifrata e autenticata, credenziali minime, retention e distruzione controllata, recuperabilità delle chiavi indipendente dal provider. Non duplicare la KEK nel pacchetto di backup; nessun segreto, dump o dato utente in GitHub, CI, chat o log. Se si usa il formato firmato esistente, il minimo `checkpointSequence` e la chiave pubblica trusted devono provenire da una fonte indipendente; non dedurli dagli archivi. Firma e hash non attestano completezza, coerenza cross-D1, disponibilità delle chiavi o recuperabilità operativa.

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
Firma e hash non provano completezza, decrittabilità, consistenza cross-D1 o custodia esterna. Non costituiscono un percorso di rollback.
La prova con copie **sintetiche** in
`cf08-recovery-archive-integrity.node.mjs` attraversa schema SQLite
corrente, apertura a freddo, checksum e replay, senza toccare Production.

**Gate per riaprire accesso dopo un guasto:** verificare identità e integrità del dato corrente, chiavi, sessioni/owner, consenso e decisioni irreversibili, disponibilità e limiti del provider. Non usare un archivio storico per riaprire accessi. Se non è possibile attestare il dato corrente, bloccare e preservare le evidenze; valutare il recupero sicuro con il responsabile e il PO. Nessuna firma o confronto di snapshot autorizza un Time Travel. La recuperabilità essenziale e gli obiettivi RPO/RTO devono essere valutati prima del GO, senza inferire recuperabilità da questi strumenti.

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
provenienza e integrità del dato corrente, custodia e recupero chiavi,
consistenza cross-D1, revoche e sessioni, RPO/RTO e autorizzazione distinta.
Il replay delle scritture post-snapshot non è un requisito attivo.
Il file SQLite ricostruito e' in chiaro: non conservarlo come backup
definitivo; proteggere lo spazio di lavoro e la sua cancellazione
secondo il piano del custode ancora da approvare.

## Decisione tecnica sul tipo di recupero

| Caso | Capacità attuale | Condizione di sicurezza |
| --- | --- | --- |
| Rollback D1 completo con Time Travel | Cloudflare sovrascrive **in place** tutto il database e interrompe le query in corso; non è un restore selettivo | **NON SUPPORTATO** per decisione PO; non è una funzione da implementare o collaudare |
| Ripristino del solo owner A lasciando B intatto | Non è una funzione di Time Travel; non esiste una pipeline infrastrutturale approvata nel repository | **NON SUPPORTATO** come recupero storico server-side. L'import volontario utente resta distinto |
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
2. Verifica la firma indipendente del pin 4. **Solo sulle copie sintetiche temporanee** la fixture invalida le credenziali precedenti, crea sessioni nuove e simula la riapertura. Registro sigillato, pin superato, altro owner e KEK errata devono impedire le rispettive operazioni.
3. Il gateway pilota, AuthGate e l'API rileggono la chiave esistente e i byte effettivi di root, storico e nutrizione. Il test verifica AEAD e ricevuta contro i testimoni, richiude l'ammissione e confronta righe di chiavi, emissioni, documenti e ricevute. La directory temporanea viene rimossa a fine test.

### Primo campione e custodia

**Registro delle evidenze SEC-1 (05/12/2026, aggiornato dopo la conferma del custode; fonte operativa canonica per C3):**

| Prova | Stato e fonte | Condizione per riaprirla |
| --- | --- | --- |
| **SEC-1A — recupero software** | **PASS su dati sintetici**, con KEK fittizia, due D1 SQLite isolate, ADK, documenti, ricevute, fallimenti e riapertura a freddo. [PR #1592](https://github.com/gernotfound/logbook/pull/1592), [CI exact-SHA #46490007490](https://github.com/gernotfound/logbook/actions/runs/46490007490); il test `REST-4/SEC-1` documenta il percorso esteso. Non è una prova sul secret live. | Solo per modifiche pertinenti a contratto crittografico, schema, recovery o codice che invalidino questi test; non a ogni PR o deploy. |
| **SEC-1B — disponibilità della copia esterna** | **CONFERMATA DAL PROPRIETARIO il 05/12/2026**: copia accessibile riservatamente fuori da Cloudflare, senza comunicare posizione o valore. È una dichiarazione del custode, non prova di custodia futura continua. | Solo se la copia diventa indisponibile, cambia custode/procedura o emergono evidenze contrarie; non richiedere nuove conferme di routine. |
| **SEC-1C — identità della KEK Production** | **VERIFICATA PERSONALMENTE E DICHIARATA DAL CUSTODE/PO** (05/12/2026): il proprietario comunica di aver già controllato più volte che la copia KEK è quella corretta e **non autorizza altre ripetizioni per routine**. **Limite della fonte:** gli agenti non hanno osservato una prova crittografica live SEC-1C né ricevuto evidenza verificabile indipendente; il binding `secret_text` conferma solo nome e tipo. La dichiarazione viene accettata operativamente senza trasformarla in un test tecnico PASS. | **NON ripetere** per passaggio di chat, nuova PR, aggiornamento `main` o C3 ancora parziale. Solo cambio/rotazione della KEK, copia persa o compromessa, nuova evidenza contraria o specifica richiesta successiva del PO possono riaprire la valutazione, senza automatismi. |
| **SEC-1D — ripristino documentale Production** | **NON COLLAUDATO / campione storico assente**: il readback D1 riporta zero ADK wrappate, issuance, documenti e ricevute. La prova sintetica non dimostra recupero di dati Production preesistenti. | Un solo collaudo circoscritto su campione autorizzato quando esiste davvero, senza creare dati sanitari per far passare il preflight. |

**Regola anti-duplicazione (decisione PO più recente del 05/12/2026):** non ripetere **A**, **B** né il confronto **C** dichiarato dal custode. **Non chiedere nuovi token Cloudflare, accesso remoto, copie della KEK o una cerimonia SEC-1C** per sanare un'assenza di log dell'agente. La distinzione tra attestazione del custode e prova live indipendente rimane documentata per audit; non basta a dichiarare il ripristino D1 o il GO fitness. SEC-1D (recuperabilità documentale), pin indipendente, sicurezza Recovery e gli altri gate C3 restano distinti. La storia post-bookmark non è più un requisito di implementazione. Qualsiasi nuova azione su chiavi, Worker, D1 o Recovery richiede necessità tecnica reale e relativo mandato.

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

Il test `an obsolete database image loses a second owner session despite unchanged independent health floors` dimostra su SQLite e sessioni reali del boundary trusted che una copia obsoleta può perdere la sessione dell'owner B senza alterare i floor sanitari. Il censimento storico è stato ritirato; la regressione negativa conserva l'evidenza del rischio.

## REST-2 — prove negative da conservare (rollback storico non supportato)

Le fixture `cf08-independent-owner-fence.node.mjs` e `cf08-restore-preflight.node.mjs` hanno mostrato che il rollback fisico della sola D1 app può nascondere identità/sessioni o ACK successivi, oppure riabilitare un CAS annullato senza cambiare il floor indipendente. Queste prove motivano il ritiro del rollback storico: non sono un invito a costruire un replay. Conservare le regressioni pertinenti a fail-closed, revoca/erasure, isolamento, lease, lost ACK e dati corrotti; non eliminare i test di sicurezza insieme a un percorso operativo ritirato.

## Regole di blocco prima di qualsiasi prova provider

- Identificare target e permessi; app D1 e Recovery sono entrambe Production, non ambienti di prova. Nessun reset, restore storico, nuova risorsa, unseal, modifica IAM/KEK o cancellazione deriva da questa guida.
- In un incidente: chiudere gli ingressi sensibili e sospendere nuovi job quando le prove non sono disponibili; non confondere pausa/fail-closed con annullamento di effetti in volo. Preservare dati ed evidenze, riconciliare decisioni durevoli e riparare in avanti con il pin e i floor correnti. Nessuna riattivazione di account, consenso o ADK eliminati; nessun ACK o complete inventato.
- Verificare schema/ledger, integrità, isolamento, disponibilità delle chiavi, diritti, versioni e quote. Guasto, drift, perdita di prova o dati incoerenti bloccano riapertura, non autorizzano inizializzazione vuota.
- Definire con il PO obiettivi di disponibilità e recuperabilità adeguati al rischio, capacità effettiva del provider, escalation e procedura di incidente; validare con fixture locali/CI e verifiche non distruttive autorizzate. Nessun Time Travel come rollback software. Una futura strategia che richieda immagini storiche necessita di una nuova decisione di prodotto e di un protocollo sicuro prima di qualunque operazione reale.

## Continuità essenziale prima del cutover

**Limite già dimostrato, non nuova regressione:** `CF-08 limitation: an intact older Recovery image can match the pin but lack a later irreversible denial` in `tests/cloudflare/cf08-independent-owner-fence.node.mjs` prova che una copia integra con la stessa generazione può perdere un deny successivo e superare il controllo del pin. Un pin firmato, i conteggi stabili e un readback riuscito non sono una prova di conservazione delle future decisioni. Non eliminare la regressione negativa né riaprire il rollback storico per aggirarla.

**Protezione complementare, non backup:** le decisioni già accettate nel D1 applicativo corrente conservano il blocco del consenso o del principal anche se il solo registro Recovery perde le righe successive nella stessa generazione. La regressione sintetica `current application D1 denies accepted erasure decisions after isolated Recovery record loss` esercita i Worker privati HTTP e AuthGate reali in modalità v2 (fixture SQLite), due decisioni (revoca sanitaria e richiesta cancellazione account accettata), una Recovery SQLite integra ma precedente alle decisioni, rifiuto di chiavi/sync/scritture e sessione account, più un owner estraneo che ottiene chiave, controllo e commit con lo stesso payload valido. Non esercita il gateway pubblico in questa regressione; le suite hosted dedicate coprono quel confine. Non è un'operazione Production né una funzione di ripristino. Il caso con decisione incompleta cross-D1 o perdita di tutte le testimonianze resta distinto: nessuna prova di RPO 0, nessuna autorizzazione automatica C3/C5 o C6. Conservare il controesempio precedente; il backup locale resta E.

**Decisione interrotta con Recovery corrente:** la regressione sintetica `fitness v2 preserves an independent erasure block and can reconcile a rejected application commit` forza in SQLite il rifiuto del job applicativo dopo il blocco indipendente. Il gateway v2 rifiuta ADK, controllo sync e commit agli owner interessati, mentre un owner estraneo può effettuare il commit. A fitness sospeso, lo stesso owner può ripetere la revoca sanitaria e lo stesso intento durevole può proseguire all’accettazione account. Le prove si fermano ai job applicativi registrati, senza cancellazione terminale.

**Blocco applicativo prima dell'accodamento:** con app `0026_stage_health_withdrawal.sql` il percorso sanitario registra `withdrawn` sulla revisione dispari corrente prima di scrivere il deny indipendente. L'assenza del job indica una richiesta interrotta che blocca l'accesso e resta fuori dalla coda. La regressione esercita la perdita isolata della testimonianza Recovery dopo questo blocco e verifica il rifiuto di chiave, letture e nuovi commit. Lo stato di revoca confermata richiede ancora il job e il deny. La cancellazione account accettata può prendere in carico il blocco e le relative operazioni. Il confronto in sola lettura include anche il blocco senza job. Se entrambe le testimonianze vengono perse, la decisione può restare indimostrabile.

**Transizione app 0026 completata il 12/12/2026 (checkpoint, non procedura da rieseguire):** su mandato specifico PO è stata applicata solo `0026_stage_health_withdrawal.sql`, che sostituisce due trigger e mantiene il percorso di accodamento dal precedente Worker. Schema/ledger attestati 25/6 → 26/6 e conteggi invariati, Recovery open/2. [Prova e integrazione #1806](https://github.com/gernotfound/logbook/issues/1063#issuecomment-7640299444). Il comando `node scripts/verify-sec3-d1-migration.mjs before-withdrawal` riguarda la baseline storica 25/6; `release` verifica 26/6. Il gate pin/binding resta distinto; future migrazioni richiedono un nuovo mandato specifico e i relativi pin e preflight.

**Preflight 11/12/2026, sole letture:** UUID D1 distinti, EU, replica di lettura disabilitata, bookmark accessibili (non stampati); ledger 23/5 coerenti con il candidato, inventario 130/21 oggetti confrontato con le dichiarazioni delle migrazioni e le successive aggiunte di colonne (confronto sorgente/DDL, non `integrity_check` fisico). Audit Logs v2 Cloudflare consultati per le due risorse dal 29/11 fino alle 08:40 UTC dell'11/12, senza operazioni restore/delete/undelete osservate nelle pagine ottenute. Le voci `database.query` non attestano da sole l'assenza di mutazioni SQL; l'assenza di eventi non prova continuità futura. Il gate combinato di rilascio ha verificato `armed (recovery-d1-and-workers)` e la catena identity-only è riuscita; C3/C5 non sono per questo PASS.

**Minimo privilegio rilevante al divieto di restore:** l'11/12/2026, su autorizzazione specifica PO, è stato revocato il token account `thelogbook-d1-migrations` (unico ruolo `D1 Write` a livello account, che comprende anche il ripristino storico), dopo aver verificato la migrazione 0023 completata e l'assenza di workflow schema in corso o in coda. Readback Cloudflare: token assente, altri quattro token account invariati per ID/stato/policy, cinque versioni Worker attive invariate al 100%, ledger 23/5, Recovery open/2 e policy inattività enabled/2. Nessuna scrittura D1. Il workflow manuale schema usa `CLOUDFLARE_D1_API_TOKEN`, non il normale deploy né il gate combinato: il corrispondente repository secret GitHub è stato rimosso dal PO l'11/12/2026, con verifica nella console Actions Secrets: assente `CLOUDFLARE_D1_API_TOKEN`, presenti i tre secret Cloudflare ordinari. Non ricreare credenziali permanenti di scrittura: per future migrazioni predisporre credenziali limitate alla finestra autorizzata, con revoca e rimozione del secret dopo readback. Conservare i token Worker e D1 Read. I token a livello utente non sono leggibili dalla connessione corrente. Audit manuale sulle operazioni D1 prima delle transizioni critiche e in caso di incidente; automazione e hardening non indispensabili restano E. La riduzione del privilegio non elimina una perdita silenziosa lato provider.

**Transizione SEC-3 completata (11/12/2026):** schema app 25 / Recovery 6, 135/26 oggetti conformi, FK pulite, Recovery open/2, un principal e nessun dato sanitario/erasure al readback. Migrazioni autorizzate e applicate una sola volta nella sequenza Recovery 0006, app 0024, app 0025; non ripeterle. Il gate `node scripts/verify-sec3-d1-migration.mjs release` verifica DDL e ledger completi prima del rilascio privato; il gate pin/binding resta distinto. La release #1802 è stata verificata in Production identity-only. Vedere [SEC-3](current-guide.md#sec-3--ciclo-consenso-rinnovato-integrato-e-distribuito). Nessuna nuova prova di recuperabilità storica o RPO zero.

**Confronto delle decisioni correnti durante il triage:** con il pin indipendente e le credenziali di sola lettura già previste per la fase armed, eseguire `node scripts/check-cloudflare-recovery-phase-d1.mjs armed --review-decisions`. Usarlo prima della ripresa in avanti, quando i writer sono fermi o la loro quiescenza è già attestata. Il controllo confronta fino a 64 decisioni per D1 e ripete le letture. Per la salute confronta owner, revisione, epoca, fase e cutoff, compresi quelli finalizzati delle generazioni precedenti: una riaccettazione avanza il floor corrente senza eliminare le testimonianze delle revoche precedenti. Un cutoff non finalizzato senza il floor corrispondente resta incerto. Il confronto non costituisce una prova di un grant né di integrità storica completa. Per gli account distingue intento, richiesta accettata e presenza del deny dello stesso owner. La verifica del digest esatto resta al percorso di riconciliazione CF-06. L’output contiene solo conteggi, limite ed esito del confronto.

Un solo registro con testimonianza, un cutoff non confermato o una differenza di fase richiedono rilettura e classificazione tramite le prove correnti del runbook. Un intento o un blocco senza richiesta accettata può essere una transizione ancora da riconciliare. Se le letture cambiano o eccedono il limite, il confronto non produce un risultato utilizzabile e il report richiede una lettura mirata. Un inventario vuoto va registrato come assenza di campioni. Anche due letture coerenti lasciano `operationalReadiness=not-attested`, perché la perdita silenziosa della stessa decisione in entrambi i registri resta indistinguibile da una decisione mai registrata. Il controllo usa le due D1 esistenti, tramite credenziali di sola lettura, e non modifica il normale gate di rilascio.

**Pausa e ripresa (procedura di incidente, non autorizzazione a modificare Production):**

1. Per fermare nuovi job scheduled usare `CF06_ERASURE_RUN_ENABLED=disabled` sul runner; per fermare l'ammissione fitness usare `CF07_PUBLIC_FITNESS_ACCESS=disabled` su API e AuthGate, non rimuovere i flag per ricadere nella configurazione inerte o nel pilota. Per fermare i marker usare `CF06_FOREGROUND_ACTIVITY_ENABLED=disabled` su API. I diritti e la revoca restano distinti dal fitness quando la Recovery è attestabile.
2. Se non è attestabile il registro, non concedere neppure nuove autorizzazioni identità: il valore esplicito `CF08_IDENTITY_RECOVERY_FENCE=disabled` su AuthGate e Kinde HTTP fallisce chiuso; sospendere anche il percorso di cancellazione manuale con `CF06_MANUAL_DELETION_ENABLED=disabled`. Conservare i pin e le prove. Il webhook registra soltanto ricevute firmate del provider: preservare le ricevute degli effetti già iniziati quando la D1 applicativa è affidabile, senza interpretarle come prova di cancellazione completa. Se anche quella D1 è incerta, sospendere le scritture e preservare le evidenze secondo l'incidente.
3. I flag riguardano nuove esecuzioni e non certificano la quiescenza. Un'eventuale transizione del registro a sealed per invalidare anche prove già emesse richiede autorizzazione specifica, incremento monotono della generazione, custodia indipendente del pin e readback; nessun restore, reset o ricostruzione automatica. Verificare tutte le versioni attive e i confini coinvolti, non aggirare il gate di rilascio strict durante una configurazione parziale. Preservare journal, ricevute, decisioni irrevocabili e prove dei provider, anche per operazioni già in volo.
4. Riprendere soltanto dopo aver provato la continuità del dato corrente, riconciliato gli esiti incerti e, se necessario, attestato un nuovo pin monotono indipendente prima di riaprire i percorsi. Nessun semplice reset dei flag costituisce questa prova. I test sintetici dei guard e della propagazione della generazione coprono il comportamento applicativo; non attestano un arresto atomico tra servizi né la continuità contro perdita silenziosa nella stessa generazione. Nessuna prova distruttiva in Production.

**Obiettivi da concordare col PO:** nessuna perdita tollerata delle decisioni irreversibili (obiettivo RPO 0, non attestazione di recuperabilità); nessuna promessa di recupero per dati cloud di cui non esiste prova corrente o copia supportata. Per guasti transitori riprendere appena provata la coerenza, senza un tempo garantito di ripristino in caso di perdita definitiva; fissare il target operativo RTO prima del GO. Il backup locale Recovery rimane differito in E; non considerare questa strategia una prova di RPO/RTO o una deroga ai gate C3/C5. Nessun nuovo servizio, costo o restore introdotto.

## Matrice di esercitazione locale/CI (REST-2 e REST-4)

| Scenario | Oracle necessario |
| --- | --- |
| Revoca, cancellazione e richieste in volo | Deny/floor monotoni, niente accesso o riemissione chiavi, lease e ricevute vere |
| Guasto, quota, crash, lost ACK, retry | Journal durevole, nessun falso ACK o perdita silenziosa durante il normale funzionamento |
| Sessione scaduta, owner/epoch/generazione cambiati | Nessun grant precedente, nessun effetto attribuito a un'altra sessione |
| KEK assente/diversa/originale, ADK mancante o AEAD alterata | Fail-closed senza reissue o sovrascrittura; stessa ADK solo con chiave e gate correnti |
| Copie sintetiche, schema/ledger e isolamento A/B | Nessuna falsa prova di disponibilità o ricomparsa di dati cancellati |

Le prove negative su rollback obsoleto rimangono utili per la sicurezza; non esiste un criterio di successo per il rollback storico. Nessun carico distruttivo in Production.

## Capacità Free e obiettivi di recupero (REST-1 e REST-4)

Time Travel è una capacità nativa e una retention del provider: [documentazione D1](https://developers.cloudflare.com/d1/reference/time-travel/), [limiti](https://developers.cloudflare.com/d1/platform/limits/), [prezzi](https://developers.cloudflare.com/d1/platform/pricing/). Non è un servizio di ripristino storico supportato da TheLogBook; la retention applicabile e i rischi per la cancellazione restano da valutare. Per quote e piano effettivo usare i dati **attuali del provider** e i gate B1–B5 della [#1063](https://github.com/gernotfound/logbook/issues/1063), non le stime storiche. Il limite storico di 512 owner del census non è un limite utenti e non richiede più un progetto di paginazione/benchmark per restore. Nessun R2, Workers Paid, nuovo servizio di backup o rotazione KEK approvati.

**Condizione di uscita CF-08:** prova delle protezioni effettivamente utilizzate, custodia e recuperabilità delle chiavi secondo SEC-1, continuità e gestione degli incidenti coerenti con disponibilità/riservatezza/integrità dei dati e art. 32 GDPR. Definire e misurare, quando applicabile, perdita ammissibile e tempo di recupero (RPO/RTO) per la strategia essenziale; nessun valore o accettazione del rischio impliciti. L'assenza del rollback storico non dimostra recuperabilità adeguata. Fitness pubblico aperto dal 12/12; C3/C5 e accettazione della continuità restano parziali.

## CF-08 — continuità della generazione durante una richiesta (candidato)

Il guard indipendente restituisce la generazione del registro osservata nella stessa lettura primaria del floor. Il Worker privato mantiene tale valore dalla prima prova fino all'ultima risposta: letture, ricevute, replay, ADK e diritti non possono riusare una prova precedente dopo chiusura e riapertura di Recovery. Prima di un nuovo CAS sync/replica o dell'emissione ADK HTTP si ricontrolla la generazione (una lettura primaria Recovery aggiuntiva sul percorso di scrittura). Una scrittura già committata prima del cambio resta durevole, ma il vecchio chiamante non ottiene ACK o chiave. Le regressioni sintetiche simulano sealed→open con generazione avanzata, senza modificare D1 reali.

Anche il consenso iniziale conserva la stessa generazione da enrollment indipendente a commit applicativo, promozione del floor e risposta; una scrittura già committata non viene annullata, ma una richiesta della generazione precedente non può promuoverla. Una nuova lettura autenticata può riconciliare il pending secondo il contratto. Stato attivo e prova terminale ricontrollano la generazione dopo la rilettura primaria. La revoca resta distinta: non si rimuove il deny monotono per semplificare il recovery.

Il candidato trasmette inoltre la generazione già verificata da AuthGate nella risposta privata di autorizzazione. L'API configurata v2 e il writer foreground rifiutano una prova assente o malformata e vincolano i successivi controlli di sync, ACK, chiavi, consenso, diritti e attività alla generazione originaria. Una chiusura e riapertura fra il successo di AuthGate e la prima lettura del Worker API non rinnova il permesso, anche se una successiva attestazione vede il nuovo pin. Nessuna nuova variabile provider e nessuna generazione esposta al browser; fixture di confine verificano il rifiuto prima della scrittura, il mantenimento delle ricevute e la ripresa con una richiesta nuova. Il controllo non rileva da solo perdite nella stessa generazione.

Questo fence conserva valore per pausa, errore, revoca e cambio generazione, senza costituire una transazione atomica cross-D1. Il progetto di barriera globale e replay per rollback storico è ritirato. REST-1/2 riformulati per continuità essenziale, RPO/RTO e sicurezza restano aperti; nessun export, restore, R2, Workflows, apertura fitness o modifica provider autorizzati. SEC-1C non va ripetuto.

### REST-4 — isolamento delle credenziali nelle fixture sintetiche

La sola fixture `tests/cloudflare/cold-credential-fixture.mjs` riusa SQLite nativo: due connessioni locali distinte, schema corrente esatto, Recovery sigillata alla generazione attesa, transazione applicativa unica. Revoca ogni sessione non ancora revocata (anche se scaduta o con data futura), conserva hash, guest witness e revoche pregresse, elimina soltanto i tentativi OAuth temporanei di login e riautenticazione per cancellazione. Non elimina decisioni o ricevute di cancellazione, principal, consensi, ADK, documenti o ricevute sync. La verifica di assenza di credenziali attive precede il commit. Nessun CLI distruttivo o percorso Worker: l'esercitazione usa copie sintetiche. Un nuovo login deve essere verificato dal provider; nessuna riattivazione della sessione guest storica. L'eventuale trasferimento guest rimasto interrotto resta bloccato dai contratti di ammissione esistenti, senza bypass.

La firma/pin e la provenienza delle copie sono prerequisiti della fixture, non prove ottenute dall'invalidazione. Non esiste uno script operativo per preparare un rollback D1. Nessun unseal o restore Production autorizzato. C3/C5 restano aperti.

### CF-08 — tentativi OAuth e generazione indipendente (candidato)

Con l'opt-in identità, il digest dello state di login/registrazione Kinde è separato per generazione Recovery. Il callback verifica il pin prima del consumo SQL e nuovamente prima dello scambio del code. Una chiusura/riapertura rende inutilizzabili anche gli state storici ancora presenti, senza migrazione; l'ingresso inert non cambia. Le verifiche sul principal e sul cookie continuano a usare il deny e il pin esterni. Le regressioni sul Worker privato coprono state inert, seal prima del callback, cambio generazione dopo il consumo e login fresco. L'invalidazione offline nella prova sintetica include anche la riautenticazione di cancellazione; non è un procedimento di rollback Production. Questo non ferma un commit D1 già in volo e non prova quiescenza remota.

**Integrità delle copie SQLite (candidato):** rimane la verifica fisica e dello schema/ledger della singola coppia, con controlli su file regolare, link, sidecar WAL/journal, inode, dimensione, modalità e tempi di modifica. Le regressioni conservano i casi hardlink/symlink per entrambi i database. Il confronto integrale di coppie storiche è stato ritirato; nessuna prova di disponibilità o recuperabilità operativa deriva dalla sola integrità.
