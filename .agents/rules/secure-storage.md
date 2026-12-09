# Archivio locale e cifratura cloud — TheLogBook

**Quando leggere:** vault device, provisioning, chiavi, envelope AEAD e disponibilità cloud.

**Non inferire:** cifratura locale e cloud hanno chiavi e failure path distinti; non sono E2EE né un backup indipendente.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

**Stato:** le integrazioni Cloudflare fitness sono candidate e i trasporti Firebase citati sono legacy. Lo stato di rilascio documentato è nella [guida operativa](../../docs/operations/current-guide.md); il [quadro Cloudflare](https://github.com/gernotfound/logbook/blob/40f941bdd57e1f6e20dd66363317f1a1000dd1c5/docs/operations/cloudflare-current-state.md) conserva checkpoint datati e non certifica il provider corrente.

### Kinde — provisioning device vault dopo consenso trusted (18/11/2026, candidato)

`prepareKindeCandidateOwner()` verifica UID/epoch/revisione e ricevuta legale dal D1 prima di chiamare `createAndMigrateVault()`, che ora importa gli identificatori puri da `deviceStorageKeys.ts` senza caricare `deviceStorage` e il suo consenso Firebase. Il Web Lock owner-scoped e i controlli/mirror preservano la stessa chiave dopo crash/retry, senza attribuzione di dati guest. Solo dopo la riapertura del vault e la riverifica di sessione+cookie avviene la hydration AEAD completa e il claim durevole; revoca/cancellazione locale o generazione consenso differente bloccano l'intero percorso. Una creazione del solo vault non è prova di data hydration, appartenenza replica, account fitness o ACK. Il percorso resta **non montato** nel provider pubblico e senza GO D1 Production.



## Boundary e fonti

| Boundary | Chiave e custodia | Fonte |
|---|---|---|
| Archivio device per owner | DEK casuale wrappata con CryptoKey AES-GCM non esportabile in IndexedDB | `secureArchiveKeys.ts`, `secureArchiveSession.ts`, `secureArchiveControlRecovery.ts` |
| Local Envelope e record device | XChaCha20-Poly1305 sincrono, chiave device sbloccata | `secureArchiveCipher.ts`, `secureArchiveRepository.ts`, `deviceStorage.ts` |
| Documenti business cloud Firebase legacy | ADK casuale per UID, acquisita online e non persistita nel browser | `cloudAccountKeyAccess.ts`, `cloudDocumentCipher.ts` |
| Custodia ADK legacy Firebase/Vercel (emittente ritirato dal repository, PR #1725) | AES-256-GCM Node con KEK server-only v1 (contratto storico, non endpoint attivo nel codice corrente) | Vecchi `server/cloudKeys/accountKeyEnvelope.ts` e `accountDataKey.ts` rimossi; rimangono cleanup e Rules Firestore |
| Custodia ADK candidata Workers/D1 (fitness pubblico non attivo) | AES-256-GCM WebCrypto su ADK casuale e KEK secret v1 dedicata; registro D1 immutabile per consenso | `cloudflare/api/cloud-key-crypto.mjs`, `cloud-key-store.mjs`, migration `0007_cloud_key_custody.sql` |

I moduli client della tabella sono in `src/lib/sync/`. Nessuna passphrase, PIN o recovery code aggiuntivo nella UX ordinaria; i gate di identità e consenso (Firebase/guest nel legacy, Kinde/D1 nel candidato) non sono materiale crittografico.

## Recuperabilità per scenario

| Scenario | Copia eventualmente disponibile | Comportamento richiesto |
|---|---|---|
| Rete o backend chiavi indisponibili, vault device già attivo | Envelope e journal cifrati dello stesso profilo | Lavoro locale senza ACK cloud o downgrade plaintext |
| Profilo browser perso, cloud integro e ADK recuperabile dal backend trusted | Solo dati business già sincronizzati | Nuovo accesso con i gate account; bozze e pending esclusivamente locali non recuperabili |
| KEK globale `CLOUD_ACCOUNT_KEK_V1` persa o cambiata | Ciphertext cloud presente, ADK non recuperabile | Fail-closed; soltanto una copia indipendente verificata della **stessa** KEK può ripristinare la decifratura |
| Vault device illeggibile o ciphertext alterato | Byte locali esistenti, recuperabilità incerta | Preservare originali; bloccare provisioning, letture e purge non autorizzati |
| Consenso revocato | Dati cifrati non ancora cancellati | Niente fitness cloud; soltanto rights-only autorizzato per ADK già esistente |

La tabella descrive invarianti, non lo stato delle verifiche. Per SEC-1, il proprietario ha confermato il 05/12/2026 la **disponibilità riservata della copia esterna** e ha successivamente **dichiarato di averne verificato personalmente, più volte, la corrispondenza con la KEK Production**. È una verifica **attestata dal custode e accettata come decisione operativa del PO**, non una prova crittografica live osservata dagli agenti; i test cold-restore restano sintetici e non dimostrano il recupero di documenti Production. **Non chiedere di ripetere SEC-1C**, né di creare token o condividere la chiave, in assenza di rotazione/sostituzione, perdita, compromissione o evidenze concretamente contrarie. Lo stato distinto A–D e i trigger di riesame sono nel [registro operativo](../../docs/operations/cloudflare-d1-recovery.md#primo-campione-e-custodia).

**Verifica sintetica cold-restore CF-05 (19/11/2026):** una regressione
con il Worker/AuthGate e lo schema D1 corrente copia separatamente su
file SQLite temporanei il database applicativo e il registro di sicurezza.
Dopo aver chiuso le connessioni originali, nuove istanze recuperano le
stesse ADK account soltanto con la KEK sintetica originaria; secret
assente o diverso negano la risposta senza riscrivere gli envelope
o l'issuance. La revoca successiva conserva il diniego fitness e
il solo accesso rights consentito. È una prova di ripristino **software**
con dati sintetici, non della copia segreta Cloudflare del proprietario
né della corrispondenza con il secret live. La copia operativa della KEK
non può essere certificata leggendo il nome del binding e non deve
comparire in CI, GitHub, chat o output diagnostici.


### Escrow guest→Kinde cifrato nell'owner account — candidato CF-03

Il solo marker guest non era recuperabile dopo il cambio flag. Ora un
secondo record `guest-kinde-account-escrow` è creato solo dopo la
sessione OAuth Kinde verificata e consenso account autonomo, sotto la
**DEK device dell'account**. Il formato è owner-bound, lossless,
strict e create-only; non eredita il consenso guest, non usa UID
come materiale crittografico, non genera D1 ACK e non è una
licenza per fare purge. Un replay identico non cambia il ciphertext.
Se l'escrow è ancora presente, il marker guest non può essere
ritirato: una cancellazione esplicita, owner-bound e con Web Lock
rimuove prima la copia account con readback, senza alterare guest.

`ownerLocalPurge` cancella la nuova chiave IndexedDB, verificando
l'assenza del record **prima** di eliminare key/mirror/control.
La nuova creazione vault (anche con fence `purge-complete` ancora
registrato) blocca la presenza di ciphertext escrow
senza controllo recuperabile e la ripresa `migrating` ne convalida
AEAD, owner e formato. Un guest ancora attivo non abilita
`isKindeAccountLocalFitnessClear()`: la preparazione account
scrive **solo** escrow senza account business o journal.
L'importazione account business+journal+marker in un singolo commit IndexedDB
è già implementata nel **candidato non pubblico**: segue escrow AEAD,
controllo D1 pristine, sessione/consenso account e witness dell'intento.
Il successivo invio D1 richiede staging durevole, receipt reale, ACK
atomico locale, readback integrale e prova `guestKindeCompletion`; una
copia escrow o un checkpoint osservato **non** costituiscono
trasferimento completo o autorizzazione di purge. Contratto dei passaggi
in [Storage Cloudflare candidato](storage-cloudflare-candidate.md) e
[guida corrente](../../docs/operations/current-guide.md).

## Recuperabilità al cambio di modalità guest→account (candidato, non pubblico)

L'escrow account viene preparato con una DEK indipendente **prima**
del possibile cambio di modalità. Il nuovo helper candidato
`selectKindeGuestAccountModeCandidate` (invocato **solo** da
`KindeCandidateGuestTransitionGate`, UI candidata non pubblica)
non distrugge il vault guest e non cancella la sua generazione:
l'unico pivot persistito è il flag browser `logbook_is_guest=false`.
In caso di crash prima del pivot l'ospite rimane attivo; dopo il pivot
la coppia escrow account/marker guest rimane disponibile per la
ripresa del journal D1 account e l'eventuale ritorno offline.
Quest'ultimo usa `reopenOriginalKindeGuestViewCandidate`: riprende
**solo** la generazione originaria e il suo vault AEAD, sotto lock,
con verifica del digest completo; la prenotazione resta presente e
gli editor guest rimangono congelati. I due risultati prescrivono un
reload applicativo prima di riaprire UI e dati business. Non
sostituiscono né ammettono una migrazione senza consenso account
trusted, né giustificano purge o D1 ACK. I writer di versioni PWA precedenti non sono esclusi da un fence
atomico globale; continuità UX con provider reali, crash/reload,
Safari/iOS e modifiche RAM non osservabili restano gate pre-GO.

## Vault locale e provisioning

**MUST:** il vault `logbook:v2:${owner}:secure-vault-control` esiste in tre stati distinti: assente, `migrating`, `active`. Controlli corrotti/versioni future, una chiave IndexedDB persa o un record non autenticato **non sono** assenza dati. Nessun nuovo provisioning sopra ciphertext preesistente.

**MUST:** il controllo DEK wrappato in `localStorage` possiede un mirror owner-scoped in IndexedDB.
Il bootstrap, sotto lo stesso Web Lock di provisioning/purge, verifica entrambe le copie e può recuperare un controllo solo realmente mancante previa decifratura autenticata con la KEK non esportabile.
Corruzione, versione futura e divergenza di epoch/DEK sono fail-closed.
Le fasi `migrating` → `active` vanno pubblicate nel mirror e poi nel controllo sincrono, con verifica e recovery a crash; durante il purge il mirror è eliminato solo dopo tutte le copie cifrate, prima della KEK.
La seconda copia del wrapped control NON è backup indipendente da IndexedDB/KEK.

**MUST:** una DEK per owner/device è wrappata con AES-GCM mediante `CryptoKey` non esportabile persistito in IndexedDB, dopo aver verificato l'owner e i gate pertinenti (Firebase o guest generation nel legacy; Kinde/epoch/consenso nel candidato). Il contenitore cifrato locale non deve essere associato a password, token o UID usati come chiavi. Alla ripresa offline, il runtime riapre automaticamente il vault *dello stesso browser/profilo*.

**MUST:** `localRepository` conserva la singola transazione `idb-keyval.update`, con cifratura e decifratura **sincrone**; `deviceStorage` conserva salvataggi sincroni e namespace `sealed:` separato dai vecchi writer. Ogni ciphertext usa AAD owner/key/version e nonce distinto.

**MUST:** il fresh start non converte più le copie **device-critical plaintext pre-lancio** (`workout`, `timer`, `draft:*`, `workout-intent:*`, ecc.) durante il provisioning: una copia non cifrata sospende l'attivazione senza cancellarla o creare una nuova DEK. Le copie `sealed:` autentiche, il mirror della DEK e lo stato `migrating` rimangono protetti e riprendibili dopo crash. Il provisioning non converte più envelope IndexedDB plaintext pre-lancio: se trova un record senza vault, non lo adotta, non lo modifica e non crea una nuova chiave.

Il gateway IndexedDB ordinario `secureArchiveRepository` richiede il controllo vault `active` e la DEK sbloccata per leggere o aggiornare un envelope: senza vault non restituisce plaintext né avvia scritture, preservando gli eventuali byte preesistenti. Il gateway sincrono `deviceStorage` richiede anch'esso un controllo vault `active` e la DEK sbloccata, sia per letture sia per scritture/cancellazioni; il controllo mancante non autorizza mai una scrittura o lettura plaintext. Una copia preesistente non autenticata o cifrata orfana resta invariata e blocca la lettura/scrittura ordinaria.

Un controllo sconosciuto/versione futura, AEAD invalida, conflitto fra schede o Web Lock mancante blocca la transizione. Logout e account deletion rimuovono la chiave **dopo** la prova di pulizia dei ciphertext; server deletion richiede prova `complete`.

**MUST (CRITICAL, inventario vault):** la scansione delle chiavi `localStorage` che autorizza un nuovo provisioning quando manca il controllo cifrato, o il completamento dell'attivazione corrente dopo un crash, deve rilevare modifiche osservabili fra due inventari completi (anche chiavi non dell'owner) e indici mancanti/duplicati. In caso di instabilità bloccare la transizione, non generare una nuova KEK e mantenere i record originali per il retry/recupero. Il doppio inventario rileva corse osservabili ma non è uno snapshot atomico cross-tab; una chiave cifrata orfana senza controllo non autorizza il provisioning automatico.

**VERIFY:** l'assenza di passphrase aggiuntiva limita la confidenzialità contro furto integrale del profilo browser o codice malevolo same-origin, che può raggiungere anche la wrapping key. Non è E2EE; dati solo offline possono andare persi se si perde il device/key. Non promettere recupero senza replica cloud.

## Disponibilità e formato cloud — percorso Firebase/Vercel legacy

Questi invarianti descrivono il protocollo cloud storico Firebase e i suoi chiamanti legacy. L'emittente ADK Vercel e i due helper server sono **ritirati dal repository nel taglio CF-09 (PR #1725)**: i paragrafi su richiesta/emissione ADK Firebase sono storia tecnica, non requisiti per riattivare un endpoint; restano attivi i gate di pulizia/residui Firestore e i test indipendenti. Il client Firebase non è montato nella PWA pubblica. **Non** attestano che il provider Vercel sia dismesso né autorizzano fitness Kinde. La custodia Workers/D1 ha gate e KEK distinti, descritti nella sezione CF-05 sottostante.

**Contratto storico (emittente Firebase ritirato):** il vecchio frontend otteneva una ADK casuale per-account soltanto online, da un endpoint Vercel che richiede Firebase Auth, email verificata, App Check limited-use e consenso trusted attivo. L'ADK viene wrappata dal server con AES-256-GCM usando `CLOUD_ACCOUNT_KEK_V1` in env protetto, mai derivata dall'identità utente o dalla DEK locale. Il record `user_data_keys/{uid}` è server-only; la ADK nel browser non è persistita. Il vault IndexedDB e il journal offline restano cifrati con la DEK device indipendente, utilizzabili senza Vercel.

**MUST:** i documenti `users/{uid}`, `history_months/{monthId}` e `nutrition_months/{monthId}` nel formato corrente contengono soltanto `_schemaVersion`, `_sync` pubblico (Protocol 3 / clock / writer, con `fields: {}`) e `_sealed` con nonce e payload XChaCha20-Poly1305. Sono cifrati **insieme** business e `_sync.fields` privato, autenticati anche UID, percorso, schema e coordinate causali esterne; qualunque versione ignota, ciphertext invalido, ADK sbagliata o tentativo di leggere plaintext è fail-closed senza alterare il journal. Firestore Rules **possono verificare struttura, controllo replica, owner/consenso ma non il contenuto cifrato**: Zod/integrità e merge semantico devono avvenire dopo la decifratura autentica sul client.

**MUST:** ottenere ADK prima del primissimo `sync_control/state`; `DB.loadCloudPayload` e `readAccountCloudDocument` rifiutano anche documenti root o shard apparentemente vuoti senza una ADK valida. Un documento business in chiaro non è mai una lettura cloud attendibile, nemmeno in test: le fixture di lettura devono riprodurre l'envelope `_sealed` reale. Il backend rifiuta nuove chiavi sopra root/shard/control preesistenti. Replica cloud, backup normale e rights-only richiedono la ADK. Assenza rete, Vercel non disponibile, quota o secret perduto non autorizzano downgrade plaintext né ack: la PWA conserva l'ultima copia e operazioni pendenti nel vault locale. La cancellazione sanitaria può distruggere la ADK solo nella transazione terminale verificata, mai prima dei dati cifrati; il segreto globale v1 richiede copia di sicurezza esterna indipendente e ripristino testato; non presumere che queste prove esistano perché la variabile è configurata nel provider.

## Custodia e lifecycle della chiave cloud

### Implementazione Firebase/Vercel legacy (progetto eliminato, contratto storico)

**Decisione storica di prodotto 24/10/2026:** nessun servizio a pagamento, nuova billing account o upgrade Firebase Spark→Blaze; la proposta Cloud KMS e il progetto GCP separato furono ritirati. All'epoca il modello era Firebase Spark + backend Vercel. La successiva decisione di fresh start ha scelto **Kinde + Cloudflare Workers/D1** e il backend Vercel risultava sospeso al checkpoint; il progetto è stato poi eliminato l'08/12/2026. Non ripristinarlo per deduzione da questa nota. Restano vietati billing e upgrade non autorizzati. **VERIFY:** piano, quote e termini correnti dei provider prima di nuovi utilizzi, soprattutto commerciali; non presumere idoneità o disponibilità illimitata a €0.

Nel vecchio backend l'Account Data Key (ADK) era una chiave casuale distinta per UID; il modulo ora ritirato `server/cloudKeys/accountKeyEnvelope.ts` usava AES-256-GCM di Node.js per cifrare **soltanto la ADK**, con nonce casuale, AAD legato all'UID e envelope stretto/versionato in `user_data_keys/{uid}`. La chiave globale wrapping `CLOUD_ACCOUNT_KEK_V1` è un secret server-only Vercel di **32 byte casuali in base64 canonico**. Non è derivata da UID, password, token Firebase o chiave Firebase Admin; nessuna chiave business/ADK è committata. Il backend è trusted e può materialmente recuperare la ADK: **non è zero-knowledge E2EE**.

**Vincolo storico della custodia Vercel (non applicabile a nuovi dati Kinde/D1):** il segreto non poteva essere inserito in repository, CI, issue, chat, log o bundle browser; era richiesta una copia identica indipendente da Vercel, verificarne il ripristino in ambiente isolato, proteggere l'accesso alle variabili e assicurare che una modifica/redeploy non lo rigeneri. La perdita del segreto senza copia rende irrecuperabili tutti i documenti cloud cifrati dagli account protetti. `CLOUD_ACCOUNT_KEK_V1` mancante, malformato o diverso deve causare **fail-closed** senza creare un'altra ADK sopra documenti esistenti. Mai ruotare questa chiave senza un processo versionato che riavvolga e verifichi **tutti** gli envelope account prima di dismettere la vecchia. Il nome della variabile contiene `V1` proprio per impedire sostituzioni silenziose.

Il browser acquisisce la ADK per una singola operazione **online** autenticata da Firebase ID token + App Check limited-use; non la persiste in IndexedDB. Offline funziona il vault locale indipendente già esistente. **Nel percorso cloud Firebase storico** la ADK era richiesta prima dei caricamenti root/mensili autenticati, della migrazione guest→account, del drain del journal e del backup normale/rights-only; il writer transazionale cifra business e metadati causali riservati, e le Rules cloud rifiutano documenti business in chiaro. Gli esiti storici di CI/deploy, registrati nel [registro esterno](../../docs/operations/external-services-register.md), sono distinti dal collaudo autenticato multi-dispositivo e dalla prova di custodia/ripristino indipendente della KEK. Non dedurre queste prove dalla presenza della variabile server.

La richiesta storica, ora ritirata dal repository, `POST /api/cloud-key` richiedeva Firebase ID token verificato e non revocato, claim email verificata, App Check limited-use consumabile, origin HTTPS allowlisted, consenso trusted `active` e assenza di deletion/erasure in corso. Anche il vecchio `POST /api/cloud-key?purpose=rights-export` (già ritirato) recuperava una **chiave già esistente** durante consenso `withdrawn`, senza creare nuove chiavi; il reader `api/health-consent-export.ts` era il trasporto paginato distinto, ora ritirato nel candidato CF-09. Il client Firebase di backup rimasto rifiuta il consenso locale diverso da `active` **prima** di inizializzare App Check o contattare Firebase; la riaccettazione server avvenuta altrove non aggira il consenso locale né crea un export post-revoca. L'eventuale ADK ordinaria richiede comunque consenso online verificato e revisione della sessione corrente. Nel candidato CF-09 la funzione `requireRightsExportAccountDataKey` e il selettore `purpose=rights-export` sono stati rimossi anche da `tests/fixtures/firebaseReplica/sync/cloudAccountKeyAccess.ts`, non soltanto dal server: l'unica richiesta legacy ancora modellata è la sync con consenso cloud scrivibile e revisione stabile. Questa non è una riattivazione della Function `/api/cloud-key`, che resta ritirata; nessun export Firebase dopo revoca è ancora autorizzato nel codice. Le chiavi e gli export rights-only Kinde/D1 seguono invece gli scope Worker separati, con ricevute e copertura parziale esplicite.

L'identità arriva **esclusivamente** dal token Firebase; le chiavi sono server-only in `user_data_keys/{uid}` e non accessibili alle Security Rules client; il vecchio formato cloud non deve essere convertito o sovrascritto dalla sola presenza di una nuova chiave. La cancellazione account ora cancella e verifica il record della chiave nel job trusted. La cancellazione dei soli dati sanitari conserva la chiave durante retry e pagine non ancora verificate; la rimuove atomicamente nel commit finale della cancellazione completa e controlla che manchi prima di autorizzare il purge locale.

**MUST per ogni modifica futura al contratto cifrato:** verificare insieme lettura/scrittura root e shard, backup/esportazione diritti dopo revoca, Firestore Rules restrittive, recovery PWA, `verify:m8`/CI equivalente exact-SHA, review e deploy/smoke pertinenti. Merge e CI non dimostrano da soli recuperabilità indipendente delle chiavi, assenza di errori nei flussi autenticati reali o garanzie di riservatezza ulteriori rispetto al modello di minaccia documentato.

### Candidato CF-05 — custodia ADK Workers/D1, NON pubblicata

**MUST (chiavi Cloudflare):** la ADK cloud per account è generata casualmente nel Worker, senza derivarla da Kinde, token, password, KEK o DEK device. Il codec WebCrypto `cloud-key-crypto.mjs` usa AES-256-GCM con nonce 96-bit casuale, tag 128-bit, AAD UID/versione, encoding base64 canonico e formato stretto v1. La KEK `CLOUD_ACCOUNT_KEK_V1` da 32 byte deve essere un **secret binding Workers distinto dal valore live Vercel**, non una variabile Vite; nessun secret è creato o pubblicato da questo incremento. Perdita/rotazione arbitraria della KEK impedisce il recupero dei ciphertext: una copia indipendente sicura e un restore verificato sono obbligatori prima del GO.

**MUST (provisioning):** `cloud-key-store.mjs` accetta soltanto claims provenienti dal vero AuthGate privato, con CSRF verificato; tutte le operazioni rileggono sessione, principal, email verified, consenso/epoch e stato cancellazione dalla D1 primaria **nella SELECT/INSERT**, e ripetono il controllo dopo la decifratura. La creazione è una singola INSERT condizionale che richiede il primo consenso attivo, revisione replica 0, assenza totale di ciphertext/repliche/ricevute/job non conclusi e di precedente issuance per la stessa generazione. Il trigger SQL registra nello stesso commit `cloud_key_issuance(uid, consent_revision)` in forma permanente. Un account senza chiave ma già emesso, o con dati cloud presenti, è **corrotto/incompleto, non vuoto**: non creare una nuova ADK. Concorrenza o ACK ambiguo richiedono lettura primaria del winner, mai restituzione del candidato non provato.

Il trigger di prima emissione e la view che autorizza le scritture replica
usano millisecondi interi come il Worker. Il consenso registrato nello stesso
millisecondo è valido e ogni timestamp futuro resta escluso. Il ledger e
le definizioni SQL effettive vanno verificate sulla D1 applicativa Production
con ledger/hash e readback autorizzati; i casi distruttivi restano su fixture
SQLite locali/CI, senza creare D1 remote di prova.

**MUST (fence indipendente per ADK fitness):** l'endpoint Worker /v1/cloud-key/sync richiede la stessa prova primaria e lo stesso registro CF-08 usati dalle route replica. Verificarli prima del provisioning e dopo la decifratura, prima di costruire la risposta con la chiave. Se la seconda verifica fallisce, non rilasciare la chiave e azzerare il buffer. Un'ADK già emessa rimane cifrata nella D1 per la riconciliazione. La prova HTTP del percorso rights-only resta distinta.

**MUST (ADK di sola ispezione CF-04):** `POST /v1/cloud-key/recovery-inspect`
usa gli stessi gate attivi, incluso il registro indipendente prima e dopo
la decifratura, ma accetta esclusivamente un envelope ADK già emesso e
autenticato nella D1 primaria. Non genera chiavi, non esegue INSERT né
rilascia una risposta `sync`: il purpose distinto viene validato dal client.
Sessione o consenso revocati, mismatch di issuance, KEK errata o record assente
sono errori fail-closed; il chiamante azzera la chiave dopo un solo preflight.
Questa capacità privata non è una concessione di replay o di accesso pubblico.

**MUST (rights-only e revoca):** la lettura `rights-export` dopo `withdrawn` usa esclusivamente ADK esistente e sessione ancora valida, con job di erasure per la generazione corrente. Non crea chiavi; nessun recupero ADK per principal disabilitato, sessione revocata o identità cancellata. La chiave è immutabile nella baseline e la sua cancellazione SQL è consentita soltanto con lease valido di erasure nello stato `awaiting-keys`; il registro issuance non viene cancellato. Rewrap/versione successiva, finalizzazione di CF-06, backup/restore anti-resurrection, nuova accettazione del consenso e integrazione UI richiedono gate separati: non trattare `awaiting-keys` come `complete`.

Il Worker candidato verifica anche il registro D1 indipendente aperto prima e dopo l'apertura della chiave. Il registro deve provare la revoca della stessa generazione sanitaria, anche quando l'epoch della sessione Auth è avanzata. Un blocco provvisorio o un floor più recente sospende il rilascio. In caso di revoca committata solo sul D1 applicativo, il retry autorizzato della revoca riconcilia il registro prima dell'export.
La barriera di erasure nel registro indipendente chiude il rilascio per
quella generazione prima della finalizzazione della chiave. Resta efficace
anche se si ripristina una D1 applicativa che conteneva ancora l'ADK e se
la pubblicazione della generazione terminale è in ritardo.

**CF-05 — HTTP candidato non distribuito (14/11/2026):** l'entrypoint
`cloudflare/api/worker.mjs` inoltra `POST /v1/cloud-key/sync`
e `POST /v1/cloud-key/rights-export` al modulo
`cloud-key-worker.mjs`. Entrambi richiedono origin HTTPS esatto,
corpo assente, cookie host-only e CSRF verificato dal service binding privato
`AUTH_GATE`; il recupero rights-only usa il percorso identity-only
ma è ancora soggetto al vincolo dell'ADK esistente e al job di erasure
attivo verificato sulla D1 primaria. Il Worker non prende UID o chiavi
dal chiamante. La risposta positiva espone **solo al browser autenticato**
la ADK in base64, indispensabile alla cifratura lato client, con cache
disabilitata; il buffer server viene azzerato. Test HTTP Node/SQLite
attraversano gli handler reali. Non equivale a endpoint pubblico,
custodia KEK provisionata né recovery remoto dimostrato.


**MUST (adapter browser Workers candidato):** `cloudflareAccountKeyCandidate.ts` acquisisce la ADK soltanto per una singola operazione online, senza dipendenze Firebase, cache o persistenza della chiave. Il chiamante cattura UID Kinde, epoch Auth locale e revisione consenso; il guard obbligatorio deve riconoscere anche A→B→A. La risposta JSON `no-store`, limitata in dimensione e tempo, deve attestare esattamente UID, fence epoch server, revisione consenso e scopo `sync`/`rights-export` attesi, oltre al formato e ai 32 byte in base64 canonico. Un errore di rete non scavalca un guard obsoleto; risposte malformate o di un altro owner/scopo sono terminali. Il buffer decodificato viene azzerato se l'ultimo guard fallisce; il chiamante azzera la chiave dopo l'operazione. La sola acquisizione non sblocca vault, idrata dati, registra una replica o autorizza ACK. HTTP 503 indica indisponibilità non discriminata, non prova che KEK/configurazione siano recuperabili con un retry. L'adapter e gli endpoint restano candidati non collegati all'AuthProvider pubblico.


**MUST (CF-05/06, codice `0009/0010` integrato 15/11/2026):** una scrittura replica richiede wrapped ADK presente e marker issuance coerente; il solo marker non autorizza mutazioni. La finalizzazione sanitaria, dopo drain bounded delle tabelle, richiede una sola `INSERT ... SELECT ... RETURNING` SQL lease-fenced che elimina ADK, registra prova terminale immutabile e stato job `complete`/barriera `erased_before_revision` **atomicamente**. `RETURNING` vuoto è contesa; ACK perso/ambiguo richiede lettura D1 primaria di job, prova, stato, residui e chiave, non successo presunto. `never-issued` è diverso da marker presente ma ADK mancante; il marker resta durevole. Il runner D-02a ha eseguito 8/8 test finalizzatore sintetici.

**Checkpoint storico NON-GO (15/11/2026, non baseline provider corrente):** le dieci migrazioni `0001`–`0010` erano state applicate alla D1 EU di prova `thelogbook-cf02-eu-isolated-20261113`, successivamente dismessa. Il readback del 30/11 conferma invece due **nuove D1 Production**, applicativa e Recovery, non la validità dell'antico ledger. La presenza dello schema o del binding `CLOUD_ACCOUNT_KEK_V1` per nome/tipo non prova accesso fitness, corretta custodia della stessa KEK o cold-restore. Non dichiarare E2EE né recupero di dati rimasti solo offline dopo perdita totale del profilo device; verificare i gate attuali sul provider pertinente.

## Integrazioni da preservare

- Il journal offline usa esclusivamente la chiave device; un errore ADK non può trasformare un commit locale durevole in un ACK cloud.
- Ripresa dopo crash e fase persistita `migrating` riguardano l'attivazione del vault corrente, non una conversione di plaintext pre-lancio.
- Bozze e testimoni seguono [Bozze e stato device](device-drafts.md); purge e chiavi seguono [Ciclo account](account-lifecycle.md).
- Backup JSON/CSV volontari sono file in chiaro secondo [Portabilità](backup-and-portability.md); non confonderli con il ciphertext at-rest.
- Nel percorso Firebase legacy, App Check, env, Rules e deploy seguono [Configurazione Firebase](firebase-config.md); non sono i gate Workers/D1. Per il modello di minaccia e le prove richieste: [specifica archivio locale](../../docs/architecture/secure-local-archive-design.md).
- Gate canonico e verifiche su candidato esatto seguono [Verifica CI](ci-verification.md); collaudi autenticati, recupero indipendente KEK e quote live sono evidenze separate.
