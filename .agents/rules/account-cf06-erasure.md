# Cancellazione account e inattività Kinde — candidato CF-06

**Quando leggere:** decisione di inattività, scheduler, erasure account, Kinde-last, lease, floor e recovery D1.

**Non inferire:** il codice candidato o un job accettato non prova cron attivo, cleanup completo o GO Production.

**Gate prima del collaudo umano (CRITICAL):** seguire in ordine il
[runbook operativo CF-06](../../docs/operations/cf06-deletion-receipt-and-reconciliation.md).
L'autorizzazione a creare e cancellare un account sintetico è distinta dalla
prontezza tecnica. Prima di chiedere al proprietario login o interventi in Kinde,
completare tutti i preflight automatici possibili: `main` e CI/CodeQL esatti,
ledger D1 effettivo rispetto al manifesto (readback 11/12 dopo SEC-3: app 0025/25, Recovery 0006/6; **checkpoint da riverificare**), Worker/binding/flag privati, M2M con
soli scope richiesti, segreti in custodia, quota, eventi firmati e protezione
dell'owner reale. Se un gate manca, **STOP**: niente account fittizio, cron,
DELETE o apertura Recovery. Non riutilizzare account o UID già presenti.

**Checkpoint storico Production 29–30/11/2026 (non inventario live):** il Worker temporaneo
`thelogbook-cf06-health-erasure-test-isolated` e le vecchie D1 di prova
sono **dismessi** (perimetro nella [guida operativa](../../docs/operations/current-guide.md));
restano due D1 Production, applicativa e Recovery separata. Recovery era
`sealed`/generazione 1 nel checkpoint citato, da riverificare
prima di qualsiasi operazione. Per l'ultimo checkpoint documentale usare la
[guida corrente](../../docs/operations/current-guide.md); per operare conta
solo il readback del provider competente. Nessun test-owner o cron remoto di prova va
ricreato, e nessun job/account deletion è autorizzato da questo contratto.
L'installazione del 29/11 con schedule ogni cinque minuti, UID di prova e Recovery
`open`/2 è **solo cronologia**, non il programma operativo corrente.

**Autorità:** [Ciclo account](account-lifecycle.md) e [`AGENTS.md`](../../AGENTS.md); per i gate di migrazione seguire la [#1063](https://github.com/gernotfound/logbook/issues/1063) e verificare sul provider le condizioni del passo CF-06.

Il runner Production è stato provisionato inerte e privato il 10/12/2026; configurazione lifecycle e tre cron autorizzati e riletti l'11/12. I checkpoint account e inattività sono avanzati; la lane salute e il ciclo completo restano da collaudare. Non ripetere bootstrap, token o attivazione già eseguita; consultare il runbook e il provider prima di operare. Il gate pubblico v2 attesta il flag `CF06_FOREGROUND_ACTIVITY_ENABLED=enabled` sul Worker API insieme alla policy inattività abilitata e alle lane del runner: non autorizzare la cancellazione per inattività se manca il writer dei marker. [Contratto operativo](../../docs/operations/cf06-deletion-receipt-and-reconciliation.md#provisioning-minimo-del-runner).

## Contratto e checkpoint del candidato

**Stato operativo 11/12:** runner CF-06 esistente, tre cron e flag attivi, admission v2 configurata; codice aggiornato con #1802 e readback strict riuscito. I checkpoint precedenti di codice non schedulato o flag non configurati descrivono lo stato antecedente, non istruzioni per un nuovo bootstrap. Per stato live, aggiornamenti ordinari e permessi vedere il [runbook CF-06](../../docs/operations/cf06-deletion-receipt-and-reconciliation.md#provisioning-minimo-del-runner). Nessuna cancellazione terminale Production è attestata.

La UI fitness candidata avvia la cancellazione account con conferma esplicita, CSRF e sessione fissata, poi verifica l’archivio prima di navigare alla riautenticazione Kinde. La ricevuta è leggibile anche dopo la fine della sessione su richiesta del browser. Un esito privo di prova non autorizza alcun purge locale. In modalità fitness il bootstrap può montare la gestione account; il flag Worker per la cancellazione manuale resta separato. Il cutover non autorizza prove distruttive.

**Guard browser candidato 07/12/2026 — verifica di parità con il Worker:** `requestKindeCandidateAccountDeletion` accetta il link di riautenticazione solo se contiene gli **11 parametri OAuth esatti** emessi da `authorizeUrl` nel Worker: `state`, `nonce` e `code_challenge` monouso nel formato canonico da 32 byte; `response_type=code`, `client_id`, `audience`, `scope=openid email profile`, `redirect_uri` di cancellazione first-party, `code_challenge_method=S256`, `prompt=login`, `max_age=0`. Rifiuta assenze, duplicati, parametri aggiuntivi, issuer/porta/callback estranei e prove malformate; anche dopo la risposta ricontrolla cookie CSRF e sessione catturata. Il Worker rimane l'unica fonte della prova persistita e dell'`auth_time` firmato: la validazione della URL è un confine sintattico client, **non** una prova di riautenticazione o autorizzazione alla cancellazione. Test positivi e negativi sul client e prove OAuth/SQL Worker rimangono separati; non abilita flag, cron, DELETE provider o cleanup locale.

**Enrollment del riferimento Kinde (candidato 30/11/2026):** il callback
OAuth verificato può ora chiamare `createKindeErasureTargetWriter` prima di
emettere la sessione, recuperando UID/epoch dalla lettura primaria del
principal. Il Worker HTTP costruisce l'encoder AES-256-GCM non esportabile
soltanto con `CF06_DELETION_ENROLLMENT_ENABLED=enabled`, `KINDE_ERASURE_KEY_B64`
canonico e `KINDE_ERASURE_KEY_ID`; un errore di key/configurazione, readback,
owner o riferimento già salvato impedisce il nuovo login. La chiave non viene
esposta al client né salvata in D1; il subject cifrato è immutabile e vincolato
alla coppia owner/tenant. **Il flag e il secret non sono nel manifesto Production:**
il deploy esistente continua il login identity-only senza scrivere target.
Questo step non implementa i percorsi pubblici di conferma/riautenticazione,
la receipt di recovery, il job di cancellazione live o il cron. Prima di
attivarli servono configurazione separata del secret, protezione delle rotazioni,
prove di provider/Recovery e GO specifico.
I trigger di deployment privato devono includere entrambe le dipendenze
`kinde-erasure-target.mjs` e `kinde-erasure-target-store.mjs` nella closure
statica del Kinde HTTP Worker; il controllo `cf02-api-isolation` e il piano
di deployment main-only lo verificano su entrambi i Worker pertinenti.

**Conferma manuale candidata (30/11/2026):**
`confirmKindeManualErasure` compone il callback di riautenticazione già
verificato, l'intento immutabile nel D1 applicativo e la richiesta di deny
indipendente in Recovery. Richiede entrambe le D1 e un pin di generazione
trusted esterno al database ripristinabile; verifica il registro aperto prima
di consumare lo state OAuth e dopo la prova Kinde. Un guasto dopo l'intento
conserva la decisione per il runner, ma non restituisce un falso successo.
L'esito `accepted` attesta la richiesta e il deny, **non** la cancellazione
completa dei dati o dell'identità Kinde. L'ingresso HTTP **solo privato**
del Worker Kinde gestisce ora start/callback con CSRF trusted sullo start,
target cifrato già registrato, Recovery aperta e pin esatto prima del redirect
OAuth. `CF06_MANUAL_DELETION_ENABLED=enabled` è l'opt-in aggiuntivo: il
manifest Kinde dichiara `RECOVERY_DB`. Il gateway enumera start, callback
e status della cancellazione. Il Worker privato restituisce 404 con il
flag di cancellazione spento. Con il flag attivo, start e callback richiedono
anche binding indipendente, pin esatto e registro aperto. Verificare la
configurazione distribuita prima di un collaudo autorizzato.
Il callback restituisce soltanto richiesta in elaborazione, revoca sessione,
CSRF e cookie OAuth, conservando una ricevuta di recupero già emessa
prima del redirect; non dichiara `complete`.
Conferma UI, enrollment, rotazione/custodia reale della chiave,
binding provider Recovery, continuità/GO operativo e smoke reali restano
gate separati. I trigger di deploy di entrambi i Worker privati devono
coprire anche le dipendenze transitive del nuovo ingresso.

**Ricevuta e recupero CF-06 (candidato 30/11/2026):** ogni avvio di
riautenticazione genera una nuova capacità browser casuale, custodita in
cookie `__Host-` HttpOnly di 45 giorni prima di raggiungere Kinde; il
digest SHA-256 è già legato al browser nello state OAuth persistito ed è
riusato come `receipt_hash` immutabile all'accettazione. Nessun token raw
raggiunge D1 o JavaScript. Un secondo avvio invalida l'associazione del
primo tentativo sul browser, senza dichiarare completate decisioni
precedenti. `GET /api/auth/kinde/deletion/status` non richiede sessione
attiva e non muta job: da hash del cookie e lettura primaria restituisce
soltanto `recorded` (intento), `processing` (richiesta + principal disabilitato
e deny Recovery esatto) oppure `complete` (prova terminale SQL + deny Recovery
esatto), più riferimento minimizzato e timestamp solo per `complete`.
Il client candidato riceve a start un digest della capacità, privo di valore
come credenziale. Prima della navigazione lo registra con l’owner autenticato.
La finalizzazione locale richiede che la risposta terminale restituisca lo
stesso digest dopo aver verificato il cookie e la prova D1/Recovery. Prima e
durante la pulizia si ricontrollano assenza di sessione Kinde concorrente,
stato guest e marker originale. Un errore conserva la prova locale per il retry.
Per credenziale assente, corruzione o generazione Recovery diversa ritorna
404/503 senza inferire erasure. Cookie perso/scaduto o cambio dispositivo
richiedono supporto, non un purge locale. Dopo un DELETE Kinde dal quale
si perde l'ACK, l'assenza al GET produce `provider-reconciliation-required`:
nessun secondo DELETE su identità assente, completamento fittizio o
riattivazione; serve evidenza provider indipendente e ulteriore protocollo
di riconciliazione prima del GO. Entrambi i Worker accettano la chiave
precedente **solo** per decifrare target con ID corrispondente mentre i
nuovi enrollment usano quella corrente, senza re-wrapping dei target.
Custodia, rotazione effettiva e retention restano preflight manuali.
Il candidato 0021 può usare un evento `user.deleted` firmato dal tenant Kinde,
collegato al subject esatto dopo l'inizio del DELETE, quale evidenza
indipendente alternativa al solo ACK HTTP perduto. La prova SQL è immutabile
e non conserva payload o profilo; non sostituisce GET esatto di assenza,
cleanup/chiavi, Recovery, owner/epoch e lease coerenti. Senza evento valido
resta non terminale. La nuova route richiede un flag privato esplicito,
assente da Production; il codice non migra D1 né registra il webhook.
Dettagli: [runbook ricevuta e recovery](../../docs/operations/cf06-deletion-receipt-and-reconciliation.md).

### CF-06 — Cancellazione account e inattività candidate

La cancellazione account è distinta dalla sola revoca salute. Riferimento Kinde da identità OIDC verificata, cifrato con chiave dedicata e vincolato all'owner; mai collegamento per email. La riautenticazione dedicata usa state/PKCE/nonce monouso, sessione/owner originari e prova temporale firmata effettiva. Lo state è digerito con dominio distinto e generazione Recovery esterna catturata all'avvio: un tentativo precedente alla riapertura (anche se non scaduto) non può essere consumato. L'avvio richiede guard identità attivo e prova AuthGate della stessa generazione; il callback la ricontrolla prima del consumo, dopo discovery e prima del token exchange, prima di registrare l'intento. Nessun fallback ai digest precedenti, nessuna migrazione; l'utente ripete la conferma in una nuova richiesta. Inoltre: se discovery non attesta il supporto richiesto, negare, senza emissione di sessione normale. L'intento durevole precede il deny indipendente; la richiesta accettata blocca accesso e accoda erasure sanitaria se necessaria. Per la decisione manuale o da inattività e per la sua accettazione, un INSERT senza effetti richiede zero righe modificate e rilettura primaria senza la riga richiesta. Una scrittura dichiarata applicata seguita da una rilettura mancante o contraddittoria è un esito ambiguo; il recupero richiede la prova esatta. La prova di pulizia applicativa, ADK e floor indipendente precede l'eliminazione Kinde, sotto lease D1 corrente. ACK ambiguo o sola assenza non provano completamento. Pulire anche il marker attività del solo owner. Se il primo consenso ha committato solo nel D1 applicativo, il runner account riconcilia il floor indipendente `pending` direttamente a `blocked` (mai `active`) soltanto con richiesta esatta accettata, prova consenso, job sanitario della stessa generazione e deny indipendente esatto; readback dopo ACK incerto. Un registro sealed, mancante o incoerente resta bloccante. Le operazioni account catturano la generazione aperta del registro: deny e riconciliazione pending→blocked la verificano nel CAS e nel readback, i passi applicativi e le prove Management la confrontano prima degli effetti e prima di confermare. Un cambio invalida la prova, senza annullare un deny durevole o inventare un ACK provider. Un DELETE già inviato non può essere ritirato: se la risposta non è attestabile, conservare il target e lo stato non terminale. La pausa non annulla effetti in corso; non esiste una transazione cross-D1/provider. Il rollback storico D1 non è supportato. Il passo account seleziona la prima tabella auth non vuota dalla allowlist con un'unica lettura scoped e cancella al massimo un chunk: se concorrente e zero righe, retry senza attestare pulizia. Il floor terminale già esatto è provato dalla lettura primaria post-prova applicativa, sotto la generazione catturata dal chiamante; un avanzamento richiede invece CAS e nuova rilettura. La regressione del ciclo scheduler + GET/DELETE e finalizzazione conta le query su entrambe le D1 (budget candidato ≤45), non misura CPU, righe fatturate o runtime provider.

`runOneKindeAccountErasureStep` è un dispatcher candidato non schedulato: legge un intento per tick in ordine di UID, anche se già finalizzato, senza scansioni illimitate di righe completate. Riprende l'accettazione da un intento durevole senza sessione browser, poi delega ai passi applicativi e, soltanto con dipendenze Management esplicite, al passo provider esistente. `blocked` non è un ACK e non impedisce di avanzare al successivo UID. `runKindeAccountErasureSweepTick` persiste il cursore in 0014 con lease SQL di 60 secondi ed epoch/token esatti; lo aggiorna solo dopo il passo owner e ne verifica la rilettura primaria. A fine scansione torna a null; un crash o una risposta di claim persa conserva il punto precedente. Il lease dello scheduler protegge il cursore, non autorizza una cancellazione né sostituisce le fence per owner; i passi possono essere ripetuti. Il nuovo schema non abilita alcun trigger Cloudflare. L'ingresso scheduled candidato richiede `CF06_ERASURE_RUN_ENABLED=enabled`. La modalità `account-application` esegue un tick dello scheduler senza dipendenze Management; `health` (anche se omessa) conserva il percorso sanitario. La modalità `alternating-application` usa il contatore monotono 0015 per assegnare atomicamente un turno prima di ogni passo (dispari salute, pari account). Valori di modalità non riconosciuti mantengono la pausa prima di leggere i binding. Un claim ambiguo non avvia lavoro; una successiva assegnazione può avanzare indipendentemente dall'esito precedente. Un tick non esegue entrambe le pipeline; il contatore non è una fence owner né una prova di cancellazione. Il manifesto rimane privo di flag, trigger e route. Il dispatcher processa anche decisioni di inattività già durevoli; non avvia lo scanner, non monta endpoint e non attiva il cron. Nel runner sanitario i job eleggibili sono ordinati per `MAX(requested_at_ms, lease_until_ms)` e poi richiesta/UID: un job tentato rientra alla scadenza del suo lease, dietro a chi era già eleggibile da prima. Non si prolunga né si riusa il lease per il backoff. La selezione usa l'indice `health_erasure_runnable` (fase/stato/scadenza lease) prima del join per owner: niente scansione dei subject estranei ai job eleggibili. L'ordinamento di fairness e i predicati di ownership restano invariati; il sort delle righe eleggibili non è una prova di costo O(1). Restano da verificare backoff adattivo, quote e attivazione; la fairness di selezione non prova avanzamento in caso di guasto globale.

L'attività online candidata usa `recordKindeForegroundActivity` dopo Auth Gate, CSRF/rate gate e sessione primaria corrente; timestamp SQL, nessuna falsa attività offline/background. Il boundary HTTP candidato `POST /v1/account/activity` accetta esclusivamente JSON vuoto, sessione identity-only anche senza consenso salute, con CSRF e rate gate; richiede flag server esatto `CF06_FOREGROUND_ACTIVITY_ENABLED=enabled` (assente dal manifesto), due D1 distinte, registro aperto e assenza di deny account prima e dopo il marker, nella stessa generazione recovery. Restituisce soltanto outcome, no-store; non dimostra presenza umana dal solo HTTP e non attribuisce attività a login, refresh, sync o background. Il reporter client candidato conserva in RAM una sola richiesta in corso per istanza legata al witness CSRF, usa cooldown monotono di 10 minuti dopo ricevuta esatta e 1 minuto dopo esito non attestato; senza timer, listener, storage o retry automatico. Gli esiti skipped/unavailable non sono osservazioni server. Solo la schermata candidata con opt-in esplicito usa il click browser trusted (anche da attivazione da tastiera). L’osservatore riusa il reporter tra refresh della stessa sessione e invalida la callback precedente; cambio del cookie, owner o epoch impedisce il riuso. Login, eventi di rete e refresh non inviano marker. Il cooldown client non estende la finestra SQL né prova attività non inviata. Prima dell'attivazione servono eventi foreground espliciti, prove browser, schema, quote e privacy. Aggregazione conservativa 10 minuti. `readKindeInactivityCandidates` è dry-run bounded (pagina indicizzata di massimo 16 marker prima del join e del filtro sul principal, anche se disabilitati), non accoda/disabilita. Il cursore segue l'ultima riga SQL letta anche quando nessun candidato è eleggibile; l'ordine delle scadenze UTC non è sempre quello dei marker (29 febbraio). Il candidato `runKindeInactivityDryRunTick` conserva il checkpoint diagnostico 0016 con coppia timestamp/UID, lease SQL di 60 secondi ed epoch/token esatti. Avanza anche nelle pagine senza candidati; a fine sweep torna a null, al cambio della policy o generazione recovery ricomincia dal principio. Una risposta persa richiede readback esatto; un claim ambiguo o una pausa non avanzano la scansione. Restituisce soltanto conteggio e fine sweep, non UID o marker. Il cursore dry-run non è prova di eleggibilità né checkpoint riutilizzabile per cancellazioni; il futuro scanner distruttivo dovrà verificare e processare ogni candidato con budget separato. Scadenza 12 mesi calendari UTC con margine; owner senza marker esclusi. La 0013 inizializza il controllo paused; ogni cambio generazione invalida selezioni precedenti. Il candidato `recordKindeInactivityErasureIntent` rivalida atomicamente UID, epoch, marker, scadenza, generazione, target cifrato e assenza di sessione corrente. L'origine inattività è distinta dalla riautenticazione (NULL, evidenza marker/generazione/scadenza UTC); il trigger disabilita il principal nello stesso commit e impedisce riattivazione, senza ancora cancellare dati. Il digest indipendente distingue le origini; il runner verifica la prova esatta del deny. Per un nuovo intento automatico serve una generazione recovery aperta esplicitamente autorizzata da configurazione trusted esterna al D1 ripristinabile: mai rileggerla e riarmare automaticamente lo scanner dopo un cambio generazione o incidente. La ricevuta v2 lega owner, epoch, marker, scadenza, generazione della policy e generazione recovery; verifica quest'ultima prima del commit e dopo il readback. Una decisione di inattività di una generazione precedente può proseguire soltanto se il deny indipendente esatto era già durevole; altrimenti resta bloccata, senza nuova cancellazione. Un freeze applicativo committato durante un cambio generazione non è un ACK e richiede riconciliazione operativa, non uno sblocco implicito. Prima di riabilitare lo scanner dopo un incidente o cambio generazione verificare la continuità dei marker attività e le decisioni durevoli; in assenza di prova mantenerlo in pausa. Pausa blocca nuovi intenti ma non annulla un intento durevole già autorizzato; ACK perso richiede rilettura primaria. Le migrazioni 0012/0013 non applicate sono state rinominate per rifiutare il ledger della variante precedente. L'ingresso candidato `inactivity-dry-run` richiede opt-in esatto e pin recovery esterno canonico; non accoda e non entra nelle lane di erasure. Lo step candidato `scanKindeInactivityEnqueueStep` legge una pagina bounded e tenta una sola decisione con `recordKindeInactivityErasureIntent`; non salta il suffisso non processato, ricontrolla policy e pin recovery prima e dopo e non restituisce progressi dopo un esito ambiguo. Il suo cursore lega entrambe le generazioni; lo scheduler candidato `runKindeInactivityEnqueueTick` lo mantiene con checkpoint 0017 e lease SQL separati da 0016. Il lease esatto ancora valido è verificato nella SQL dell'intento quando chiamata dallo scheduler; l'ACK del cursore richiede readback esatto. Un claim perso non avvia lavoro, un lease scaduto non avanza e non autorizza un nuovo freeze. Un `recorded` attesta solo l'intento e il freeze, non deny indipendente, cleanup o completamento. Lo scanner distruttivo non è montato. Nessun cron o nuova rotta live, né autorizzazione a cancellare account reali. Rif. [audit operativo unico #1063](https://github.com/gernotfound/logbook/issues/1063).

**Aggiornamento candidato CF-06 (25/11/2026):** l'ultima frase del checkpoint sopra, «scanner distruttivo non montato», descriveva lo stato antecedente. La modalità scheduled `inactivity-enqueue` richiama ora il checkpoint 0017 **solo** con `CF06_ERASURE_RUN_ENABLED=enabled`, `CF06_INACTIVITY_ENQUEUE_ENABLED=enabled`, selezione esatta della modalità e pin recovery esterno canonico. Le due abilitazioni sono indipendenti; il manifesto non espone alcuna di esse né cron/route. Un tick decide al massimo un owner e non esegue cleanup, deny indipendente o Kinde Management. Modalità diagnostica e contatori di altre lane restano isolati. Questa possibilità nel codice non autorizza l'attivazione su provider o account reali; servono i preflight sulla continuità dei marker, quote, privacy e GO.

**Failure di quota D1 (candidato):** un errore di quota prima, durante o dopo la decisione non autorizza un esito `checkpointed` senza il readback esatto. L'intento può essere stato committato prima del failure: non annullare il freeze né inventare un ACK; alla ripresa, lo scheduler deve riconciliare lease/cursore e intento già persistito senza duplicarlo. La suite sintetica CF-06 inietta un guasto D1 persistente a ogni boundary SQL e riprende dopo la scadenza del lease. Queste regressioni non misurano righe/CPU reali del piano Free e non sostituiscono il preflight del provider.

**Retry per owner (candidato 0020):** dopo un esito account non progressivo, il lease dello scheduler può registrare un'attesa crescente per UID, fino a un'ora, nell'orologio SQL. Il dispatcher salta la chiamata owner durante l'attesa ma non cancella intenti, deny o prove. Progresso reale azzera il retry; la ricevuta terminale elimina il marker tramite trigger. Un aggiornamento retry non attestato impedisce l'avanzamento del checkpoint e non autorizza ACK di cancellazione. Il manifesto non introduce cron o flag; per la configurazione live vedere il runbook. Lo stato di backoff non è un'autorizzazione e non prova il consumo D1 Free live.

**Continuità della scansione account (candidato):** lo scheduler cattura la generazione recovery aperta prima del lease e la trasmette a accettazione, cleanup e passo Kinde. Poiché il dispatcher trasforma i guasti isolabili per owner in `blocked`, lo scheduler verifica separatamente la stessa generazione dopo il passo e, dopo l'eventuale aggiornamento del retry e checkpoint, prima della risposta. Un seal/reopen o un registro indisponibile non sono un blocco per-owner recuperabile con checkpoint positivo. Un effetto o cursore già committato dopo una risposta persa resta durevole, ma non concede ACK terminale; il rollback storico D1 è ritirato per decisione PO 06/12; un incidente richiede pausa, riconciliazione e riparazione in avanti, non riapertura da snapshot.

**Pin recovery comune agli ingressi scheduled CF-06 (candidato 26/11/2026):** la generazione catturata dalla scansione account e dalle lane sanitarie deriva ora obbligatoriamente da `CF06_RECOVERY_GENERATION`, non soltanto dallo stato `open` leggibile nel registro recovery ripristinabile. Il pin è decimale canonico, positivo e safe integer; sua assenza o malformazione pausa prima di leggere D1, mentre il pin obsoleto fallisce chiuso prima dell'assegnazione del turno e dei lease applicativi. Vale anche per dry-run ed enqueue inattività, senza più una variabile separata. Per continuare dopo seal/reopen serve una nuova autorizzazione operativa esterna e la verifica di continuità, sessioni, lease e decisioni correnti; cambiare il numero da solo non abilita alcun job. Manifesto, cron e provider restano disabilitati; non è prova di GO.

**Trasporto Management Kinde candidato (30/11/2026):** la modalità scheduled distinta `account-provider` richiede contemporaneamente `CF06_ERASURE_RUN_ENABLED=enabled`, `CF06_PROVIDER_ERASURE_ENABLED=enabled`, `CF06_ERASURE_RUN_MODE=account-provider` e il pin Recovery canonico; nessuno è nel manifesto. Il preflight verifica issuer tenant Kinde, credenziali M2M server-only (`KINDE_MANAGEMENT_CLIENT_ID` e `KINDE_MANAGEMENT_CLIENT_SECRET`), chiave AES-256-GCM non esportabile e relativo ID (`KINDE_ERASURE_KEY_B64`, `KINDE_ERASURE_KEY_ID`) prima di leggere D1. La chiave è importata solo per decifrare il riferimento già registrato, mai esposta o trasmessa al provider. Lo scambio `client_credentials` all'endpoint tenant avviene **solo dopo** la prova di pulizia applicativa e il claim lease del singolo owner, richiedendo esattamente gli scope `read:users delete:users`; risposte HTTP, redirect, MIME, scadenza, scope e corpo malformati o ambigui bloccano il passo senza creare una ricevuta. La successiva GET/DELETE rivalida la fence indipendente immediatamente prima della rete e resta soggetta ai controlli di ACK e readback già documentati. Questa connessione nel codice non abilita alcun cron, account deletion Production o chiave Management reale: custodia/rotazione secret, quote token/API, continuity, smoke e GO separati restano indispensabili. La modalità `account-application` e l'alternanza mantengono esclusivamente la pulizia locale.

**Checkpoint storico del collaudo dismesso (29/11/2026):** il manifesto
`cloudflare/jobs/wrangler.test-owner.jsonc` e l'entrypoint
`health-erasure-test-owner-worker.mjs`, rimossi dall'albero corrente perché
esclusivi del Worker dismesso (recuperabili nella cronologia Git), erano
**separati** dal candidato generale. Il proprietario ne aveva autorizzato
l'attivazione solo per il suo account di prova e dopo preflight. Il loro unico tick `health-only`
richiede il secret `CF06_TEST_OWNER_UID`, la modalità e il flag esatti,
pin recovery esterno e scadenza breve: assenza/malformed/expiry pausa
prima di D1. Entrambe le selezioni, job sanitario e retry del cutoff
indipendente, sono limitate per UID **nella SQL**, non tramite una verifica
successiva al DELETE. Non avviano erasure account o inattività; nessuna
nuova route pubblica. Il `wrangler.isolated.jsonc` generale rimane
unscheduled. La vecchia configurazione Git non provava installazione o esecuzione;
la dismissione del Worker e della schedule è registrata nel readback
successivo. Non ricreare il test-owner né il suo helper: le protezioni generali
di erasure, owner e Recovery restano obbligatorie.

L'[inventario D1](../../docs/operations/cloudflare-d1-data-inventory.json) classifica le tabelle applicative e recovery, distingue cancellazione fisica, prove mantenute e protezioni contro stato obsoleto. La suite `cf06-d1-data-inventory.node.mjs` applica tutte le migrazioni, confronta tabelle e colonne (incluse quelle generate), catene FK dei proprietari e allowlist esplicite; rifiuta strutture non censite e nuovi discendenti sanitari assenti dalla prova di assenza degli orfani. `sync_subjects` è un root sanitario separato dal principal Auth, non una prova autonoma di identità; le negazioni account in Recovery sono indipendenti e intenzionalmente senza FK applicativa. La classificazione segue la policy della tabella, ma nessuna nuova colonna, relazione o DELETE è autorizzata automaticamente. Classificare non autorizza DELETE; la durata delle prove e la minimizzazione richiedono giustificazione documentata e verifica delle condizioni normative applicabili. Non usare questo inventario per generare cancellazioni.

