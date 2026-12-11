# Archivio locale e cifratura cloud — TheLogBook

**Quando leggere:** vault device, provisioning, chiavi, envelope AEAD e disponibilità cloud.

**Non inferire:** cifratura locale e cloud hanno chiavi e failure path distinti; non sono E2EE né un backup indipendente.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

**Stato:** le integrazioni Cloudflare fitness sono candidate. Lo stato di rilascio documentato è nella [guida operativa](../../docs/operations/current-guide.md); le prove datate non certificano il provider corrente.

### Kinde — provisioning device vault dopo consenso trusted (18/11/2026, candidato)

`prepareKindeCandidateOwner()` verifica UID/epoch/revisione e ricevuta legale dal D1 prima di chiamare `createAndMigrateVault()`, che ora importa gli identificatori puri da `deviceStorageKeys.ts` senza caricare `deviceStorage` e il suo stato di consenso. Il Web Lock owner-scoped e i controlli/mirror preservano la stessa chiave dopo crash/retry, senza attribuzione di dati guest. Solo dopo la riapertura del vault e la riverifica di sessione+cookie avviene la hydration AEAD completa e il claim durevole; revoca/cancellazione locale o generazione consenso differente bloccano l'intero percorso. Una creazione del solo vault non è prova di data hydration, appartenenza replica, account fitness o ACK. Il percorso resta **non montato** nel provider pubblico e senza GO D1 Production.



## Boundary e fonti

| Boundary | Chiave e custodia | Fonte |
|---|---|---|
| Archivio device per owner | DEK casuale wrappata con CryptoKey AES-GCM non esportabile in IndexedDB | `secureArchiveKeys.ts`, `secureArchiveSession.ts`, `secureArchiveControlRecovery.ts` |
| Local Envelope e record device | XChaCha20-Poly1305 sincrono, chiave device sbloccata | `secureArchiveCipher.ts`, `secureArchiveRepository.ts`, `deviceStorage.ts` |
| Custodia ADK candidata Workers/D1 (fitness pubblico non attivo) | AES-256-GCM WebCrypto su ADK casuale e KEK secret v1 dedicata; registro D1 immutabile per consenso | `cloudflare/api/cloud-key-crypto.mjs`, `cloud-key-store.mjs`, migration `0007_cloud_key_custody.sql` |

I moduli client della tabella sono in `src/lib/sync/`. Nessuna passphrase, PIN o recovery code aggiuntivo nella UX ordinaria; i gate di identità e consenso non sono materiale crittografico.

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

**MUST:** una DEK per owner/device è wrappata con AES-GCM mediante `CryptoKey` non esportabile persistito in IndexedDB, dopo aver verificato l'owner e i gate pertinenti (generazione guest oppure Kinde/epoch/consenso). Il contenitore cifrato locale non deve essere associato a password, token o UID usati come chiavi. Alla ripresa offline, il runtime riapre automaticamente il vault *dello stesso browser/profilo*.

**MUST:** `localRepository` conserva la singola transazione `idb-keyval.update`, con cifratura e decifratura **sincrone**; `deviceStorage` conserva salvataggi sincroni e namespace `sealed:` separato dai vecchi writer. Ogni ciphertext usa AAD owner/key/version e nonce distinto.

**MUST:** il fresh start non converte più le copie **device-critical plaintext pre-lancio** (`workout`, `timer`, `draft:*`, `workout-intent:*`, ecc.) durante il provisioning: una copia non cifrata sospende l'attivazione senza cancellarla o creare una nuova DEK. Le copie `sealed:` autentiche, il mirror della DEK e lo stato `migrating` rimangono protetti e riprendibili dopo crash. Il provisioning non converte più envelope IndexedDB plaintext pre-lancio: se trova un record senza vault, non lo adotta, non lo modifica e non crea una nuova chiave.

Il gateway IndexedDB ordinario `secureArchiveRepository` richiede il controllo vault `active` e la DEK sbloccata per leggere o aggiornare un envelope: senza vault non restituisce plaintext né avvia scritture, preservando gli eventuali byte preesistenti. Il gateway sincrono `deviceStorage` richiede anch'esso un controllo vault `active` e la DEK sbloccata, sia per letture sia per scritture/cancellazioni; il controllo mancante non autorizza mai una scrittura o lettura plaintext. Una copia preesistente non autenticata o cifrata orfana resta invariata e blocca la lettura/scrittura ordinaria.

Un controllo sconosciuto/versione futura, AEAD invalida, conflitto fra schede o Web Lock mancante blocca la transizione. Logout e account deletion rimuovono la chiave **dopo** la prova di pulizia dei ciphertext; server deletion richiede prova `complete`.

**MUST (CRITICAL, inventario vault):** la scansione delle chiavi `localStorage` che autorizza un nuovo provisioning quando manca il controllo cifrato, o il completamento dell'attivazione corrente dopo un crash, deve rilevare modifiche osservabili fra due inventari completi (anche chiavi non dell'owner) e indici mancanti/duplicati. In caso di instabilità bloccare la transizione, non generare una nuova KEK e mantenere i record originali per il retry/recupero. Il doppio inventario rileva corse osservabili ma non è uno snapshot atomico cross-tab; una chiave cifrata orfana senza controllo non autorizza il provisioning automatico.

**VERIFY:** l'assenza di passphrase aggiuntiva limita la confidenzialità contro furto integrale del profilo browser o codice malevolo same-origin, che può raggiungere anche la wrapping key. Non è E2EE; dati solo offline possono andare persi se si perde il device/key. Non promettere recupero senza replica cloud.

## Custodia e lifecycle della chiave cloud

### Candidato CF-05 — custodia ADK Workers/D1, NON pubblicata

**MUST (chiavi Cloudflare):** la ADK cloud per account è generata casualmente nel Worker, senza derivarla da Kinde, token, password, KEK o DEK device. Il codec WebCrypto `cloud-key-crypto.mjs` usa AES-256-GCM con nonce 96-bit casuale, tag 128-bit, AAD UID/versione, encoding base64 canonico e formato stretto v1. La KEK `CLOUD_ACCOUNT_KEK_V1` da 32 byte deve essere un **secret binding Workers indipendente da ogni chiave dei sistemi precedenti**, non una variabile Vite; nessun secret è creato o pubblicato da questo incremento. Perdita/rotazione arbitraria della KEK impedisce il recupero dei ciphertext: una copia indipendente sicura e un restore verificato sono obbligatori prima del GO.

**MUST (provisioning):** `cloud-key-store.mjs` accetta soltanto claims provenienti dal vero AuthGate privato, con CSRF verificato; tutte le operazioni rileggono sessione, principal, email verified, consenso/epoch e stato cancellazione dalla D1 primaria **nella SELECT/INSERT**, e ripetono il controllo dopo la decifratura. La creazione è una singola INSERT condizionale che richiede consenso attivo, revisione replica 0 per il primo consenso oppure CAS esatto della precedente erasure terminale per una nuova generazione, assenza totale di ciphertext/repliche/ricevute/job non conclusi e di precedente issuance per la stessa generazione. La migrazione candidata 0025 condivide la prova di partenza della nuova generazione fra INSERT e trigger; non azzera il CAS. L'envelope della generazione 1 conserva l'AAD supportato, dalla generazione 3 l'AAD autentica UID e revisione senza fallback. Il boundary store verifica la prova indipendente corrente anche per chiamanti trusted delle nuove generazioni, prima dell'emissione e dopo apertura della chiave. Il digest della nuova accettazione primaria deve corrispondere al witness Recovery; un floor con soli contatori non basta. Il trigger SQL registra nello stesso commit `cloud_key_issuance(uid, consent_revision)` in forma permanente. Un account senza chiave ma già emesso, o con dati cloud presenti, è **corrotto/incompleto, non vuoto**: non creare una nuova ADK. Concorrenza o ACK ambiguo richiedono lettura primaria del winner, mai restituzione del candidato non provato.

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


**MUST (adapter browser Workers candidato):** `cloudflareAccountKeyCandidate.ts` acquisisce la ADK soltanto per una singola operazione online, senza cache o persistenza della chiave. Il chiamante cattura UID Kinde, epoch Auth locale e revisione consenso; il guard obbligatorio deve riconoscere anche A→B→A. La risposta JSON `no-store`, limitata in dimensione e tempo, deve attestare esattamente UID, fence epoch server, revisione consenso e scopo `sync`/`rights-export` attesi, oltre al formato e ai 32 byte in base64 canonico. Un errore di rete non scavalca un guard obsoleto; risposte malformate o di un altro owner/scopo sono terminali. Il buffer decodificato viene azzerato se l'ultimo guard fallisce; il chiamante azzera la chiave dopo l'operazione. La sola acquisizione non sblocca vault, idrata dati, registra una replica o autorizza ACK. HTTP 503 indica indisponibilità non discriminata, non prova che KEK/configurazione siano recuperabili con un retry. L'adapter e gli endpoint restano candidati non collegati all'AuthProvider pubblico.


**MUST (CF-05/06, codice `0009/0010` integrato 15/11/2026):** una scrittura replica richiede wrapped ADK presente e marker issuance coerente; il solo marker non autorizza mutazioni. La finalizzazione sanitaria, dopo drain bounded delle tabelle, richiede una sola `INSERT ... SELECT ... RETURNING` SQL lease-fenced che elimina ADK, registra prova terminale immutabile e stato job `complete`/barriera `erased_before_revision` **atomicamente**. `RETURNING` vuoto è contesa; ACK perso/ambiguo richiede lettura D1 primaria di job, prova, stato, residui e chiave, non successo presunto. `never-issued` è diverso da marker presente ma ADK mancante; il marker resta durevole. Il runner D-02a ha eseguito 8/8 test finalizzatore sintetici.

**Checkpoint storico NON-GO (15/11/2026, non baseline provider corrente):** le dieci migrazioni `0001`–`0010` erano state applicate alla D1 EU di prova `thelogbook-cf02-eu-isolated-20261113`, successivamente dismessa. Il readback del 30/11 conferma invece due **nuove D1 Production**, applicativa e Recovery, non la validità dell'antico ledger. La presenza dello schema o del binding `CLOUD_ACCOUNT_KEK_V1` per nome/tipo non prova accesso fitness, corretta custodia della stessa KEK o cold-restore. Non dichiarare E2EE né recupero di dati rimasti solo offline dopo perdita totale del profilo device; verificare i gate attuali sul provider pertinente.

## Integrazioni da preservare

- Il journal offline usa esclusivamente la chiave device; un errore ADK non può trasformare un commit locale durevole in un ACK cloud.
- Ripresa dopo crash e fase persistita `migrating` riguardano l'attivazione del vault corrente, non una conversione di plaintext pre-lancio.
- Bozze e testimoni seguono [Bozze e stato device](device-drafts.md); purge e chiavi seguono [Ciclo account](account-lifecycle.md).
- Backup JSON/CSV volontari sono file in chiaro secondo [Portabilità](backup-and-portability.md); non confonderli con il ciphertext at-rest.
- Per il modello di minaccia e le prove richieste: [specifica archivio locale](../../docs/architecture/secure-local-archive-design.md).
- Gate canonico e verifiche su candidato esatto seguono [Verifica CI](ci-verification.md); collaudi autenticati, recupero indipendente KEK e quote live sono evidenze separate.
