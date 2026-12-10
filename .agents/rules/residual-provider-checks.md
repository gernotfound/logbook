# Verifiche residue e dismissione — contratto specialistico

**Quando leggere:** esclusivamente incarichi sulle fixture legacy, Rules/indici, riconciliazione, IAM residuo o dismissione esplicita dei precedenti servizi. Non aprire per implementazione o debugging ordinario di Kinde/Cloudflare.
**Non inferire:** permission-denied non discrimina Auth, Rules o App Check; Emulator, provider live e Production sono prove distinte.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

**Perimetro legacy:** Firebase SDK e trasporti nelle fixture/test, Firestore Rules e indici con riconciliazione Production separata. Non sono funzionalità account fitness della PWA pubblica. Il progetto Vercel è eliminato, i sorgenti del suo deployment ritirati e il controllo M7 ne impedisce la reintroduzione; nessun ritiro implicito di Firebase o dei suoi dati.

**Frontend pubblico:** `src/main.tsx` monta guest e Kinde secondo `config/public-fitness-cutover.json`; `cloudflare/wrangler.jsonc`, `cloudflare/_headers` e `scripts/build-cloudflare-assets.mjs` governano il rilascio Static Assets. `firebase.json` conserva Rules e indici, non Hosting. Le verifiche del sito ritirato e dei provider sono distinte e hanno fonte in [Inventario e ritiro](#inventario-e-ritiro-dei-servizi-precedenti).

**Applicabilità:** `src/main.tsx` non monta `AuthProvider` Firebase; la fixture legacy `tests/fixtures/LegacyFirebaseAuthProvider.tsx` è isolata. Il fail-fast delle quattro env sotto descritto avviene **quando viene importato** `tests/fixtures/firebaseReplica/firebase.ts`, non nel normale bootstrap guest/Kinde. Il build Cloudflare impone le env Firebase client e App Check vuote; Vite rifiuta l'inclusione degli SDK legacy nel bundle. Le fixture specifiche conservano valori sintetici. Conservare guardrail e test finché necessari; non ricreare registrazioni Firebase o migrazioni pre-lancio.

**Classificazione npm.** `firebase` e `firebase-admin` servono alle fixture e agli emulatori e sono dichiarati in `devDependencies`. Il controllo delle dipendenze verifica che il lockfile li escluda dalle installazioni di produzione. La riconciliazione Firestore usa le API Google e la Firebase CLI pinnata nel workflow.

## Confine legacy e domini

Il vecchio Hosting e i precedenti helper Auth non sono target supportati dal frontend Kinde. Per stato effettivo del sito, allowlist Auth/OAuth/API key/reCAPTCHA, identità IAM e procedura di ritiro usare [Inventario e ritiro](#inventario-e-ritiro-dei-servizi-precedenti). Le vecchie schermate, istruzioni di cutover e osservazioni sulle quote restano nella cronologia Git e nell'[incidente #1036](https://github.com/gernotfound/logbook/issues/1036), non sono configurazioni da ripristinare.

**App Check:** l'esaurimento della quota reCAPTCHA/errore 429 non autorizza il downgrade dell'enforcement o il billing. Il client legacy fallisce chiuso quando il token App Check non è disponibile. Non ridurre le 25 API autorizzate della Browser key senza nuova decisione di prodotto e prove dei chiamanti. Nessuna configurazione di Firebase Auth o callback Firebase da aggiungere a `thelogbook.me`.

## Tre contratti di configurazione distinti

Non trattare tutte le variabili Firebase/App Check/Admin come un unico blocco obbligatorio. Esistono tre boundary differenti: client Firebase, App Check client e server trusted.

### Client Firebase — fail-fast minimo

`tests/fixtures/firebaseReplica/firebase.ts` controlla **quando il modulo viene importato** quattro variabili Firebase Web obbligatorie. Se una manca o è vuota, l'import fallisce con `Error` prima di `initializeApp`. Questo non avvia Firebase durante il bootstrap pubblico guest/Kinde, che non importa il provider legacy.

| Variabile | Stato corrente | Note |
|---|---|---|
| `VITE_FIREBASE_API_KEY` | MUST | Chiave API pubblica Firebase |
| `VITE_FIREBASE_AUTH_DOMAIN` | MUST nel modulo Firebase legacy | Vuota nel build pubblico e browser E2E; le fixture legacy la configurano esplicitamente. Non ripristinare il login Firebase o gli helper pubblici. |
| `VITE_FIREBASE_PROJECT_ID` | MUST | Project ID |
| `VITE_FIREBASE_APP_ID` | MUST | Config Firebase Web |

Realtime Database, Firebase Storage e Cloud Messaging non sono importati dal runtime: `VITE_FIREBASE_DATABASE_URL`, `VITE_FIREBASE_STORAGE_BUCKET` e `VITE_FIREBASE_MESSAGING_SENDER_ID` sono ritirati dal contratto client.

`VITE_ACCOUNT_DELETION_API_ORIGIN` è configurazione dei soli trasporti legacy Vercel. Il build Cloudflare impone origin vuoto e disabilita `VITE_ACCOUNT_INACTIVITY_TRACKING`, anche se valori preesistenti sono presenti nell'ambiente; la CSP pubblica non autorizza Vercel. `tests/fixtures/firebaseReplica/backendApi.ts` valida l'origin nei test e nei percorsi legacy conservati: **MUST NOT** ripiegare su un host hardcoded, né inviare richieste se manca la configurazione. Il deploy e lo smoke live sono prove separate.

**MUST:** l'accesso Vite alle env client resta statico (`import.meta.env.VITE_FIREBASE_API_KEY` ecc.). Non sostituirlo con `import.meta.env[key]`.

Le chiavi Firebase Web sono configurazione pubblica inclusa nel bundle client; la protezione dei dati dipende da Security Rules, autenticazione, App Check e configurazione backend.

## Eliminazione account in Firebase Authentication

Il lifecycle supportato è **server-mediated**: il job trusted elimina dati e chiave account prima di eliminare la Firebase Auth identity con Admin SDK (`tests/fixtures/firebaseReplica/server/accountDeletion/jobStore.ts`). **VERIFY provider:** la console Firebase Auth può consentire separatamente la cancellazione self-service degli utenti. Se è abilitata, una chiamata client SDK/API diretta può eliminare l'identità senza la prova di completamento del job trusted; il solo pulsante della PWA non è una protezione sufficiente. Trattare questa configurazione come rischio di dati orfani prima del rilascio pubblico, valutare disabilitazione della cancellazione self-service (non della registrazione) e verificare il percorso Admin e i failure path prima di qualunque cambiamento live. Lo stato osservato e il razionale operativo sono nel [registro servizi esterni](../../docs/operations/external-services-register.md). Non considerare la policy provider già corretta finché non è effettivamente cambiata e collaudata.

## App Check — reCAPTCHA Enterprise

Google Cloud può presentare reCAPTCHA Enterprise dentro il prodotto più ampio **Fraud Defense**. Nel contratto TheLogBook corrente non esiste una seconda integrazione applicativa Fraud Defense: il client usa esclusivamente `ReCaptchaEnterpriseProvider` tramite Firebase App Check. Non dichiarare attive funzioni Account/SMS/Transaction defense o API assessment dirette senza evidenza live e codice corrispondente.

- **Provider:** `ReCaptchaEnterpriseProvider` (NON `ReCaptchaV3Provider`).
- **Bootstrap provider:** `tests/fixtures/firebaseReplica/firebase.ts` inizializza il provider App Check prima di inizializzare Firestore. L'acquisizione del token resta asincrona e distinta dal bootstrap del provider.
- **Stato:** `tests/fixtures/firebaseReplica/appCheck.ts` distingue provider non inizializzato, disabled, unsupported, provider-ready, token-ready, token-error ed errore di inizializzazione.

Un provider senza token non è considerato App Check attivo.
- **Support check:** manuale su runtime browser (`window.crypto`, `window.fetch`).
- **Site key canonica:** `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`.
- **Compatibilità storica:** il cutover Production alla variabile canonica `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` risultava verificato il 2026-09-30; lo stato odierno va controllato nel provider.

I precedenti alias `VITE_RECAPTCHA_V3_SITE_KEY` e `VITE_RECAPTCHA_SITE_KEY` non fanno più parte del contratto runtime e non devono essere reintrodotti.
- **Semantica se manca la site key:** App Check entra in stato `disabled/fallback`; questa condizione **non** fa parte del fail-fast delle quattro env Firebase core e non impedisce `initializeApp` né il funzionamento locale/offline.
- **Token iniziale:** un failure di acquisizione porta a `token-error/fallback` e non viene dichiarato healthy. Non trasformare genericamente ogni `permission-denied` Firestore in “normale bootstrap noise”.

**MUST:** gli endpoint di status/recovery rifiutano header UID/ricevuta/device sintatticamente invalidi **prima** del consumo App Check, senza consultare lo stato account; i parametri formalmente validi richiedono sempre prova consumabile e verifica trusted dei documenti pertinenti. Il POST consenso verifica prima la correttezza sintattica e legale del comando JSON, senza usare la richiesta per modificare dati, poi autentica l'owner; solo le azioni autorizzate possono eseguire transizioni. Questi controlli riducono le verifiche inutili, ma non costituiscono rate limiting né attestano configurazioni provider live.

**MUST (contratto storico Firebase/Vercel, solo suite isolate):** le richieste sensibili al backend custom Vercel (cancellazione/recovery, consenso/diritti, revoca sessioni e chiave cloud) usavano token App Check limited-use; il server li verifica con `consume: true` e rifiuta token già consumati. I token standard restano appropriati per i servizi Firebase gestiti. Per gli endpoint autenticati, il backend rifiuta prima gli header mancanti, poi verifica e consuma l'attestazione App Check e **solo dopo** verifica il Firebase ID token con controllo di revoca: un'attestazione invalida non deve spendere letture Firebase Auth. Se l'Auth fallisce dopo l'attestazione, il token App Check rimane consumato e il client deve ottenerne uno nuovo per riprovare; nessun downgrade o riuso.

**VERIFY:** registrazione della site key, enforcement App Check e stato della configurazione in Firebase/Google Cloud sono esterni al repository e devono essere verificati in console quando rilevanti. Il precedente service account Firebase Admin Vercel necessitava del permesso per consumare App Check; dopo la cancellazione del progetto non ricrearlo per compatibilità. Prima di revocare eventuali ruoli/identità Google Cloud verificare l'ownership e ottenere mandato specifico.

**MUST:** nel percorso sync, un `permission-denied` osservato da `replicateJournal` resta `rejected` e non va mascherato. Retry bootstrap è accettabile solo quando la causa transitoria è identificata.

## Cifratura, consenso e privacy tecnica

Leggere [Archivio e cifratura](secure-storage.md) per ADK, `CLOUD_ACCOUNT_KEK_V1`, envelope cloud e limiti della custodia; [Consenso salute](health-consent.md) per registro trusted, diritti e generazioni; [Telemetria e privacy](telemetry-and-privacy.md) per assenza di monitoraggio esterno degli errori client. Analytics non fa parte del runtime.

## Firebase Admin — test e residui IAM

`tests/fixtures/firebaseReplica/server/accountDeletion/firebaseAdmin.ts` usa `FIREBASE_ADMIN_PROJECT_ID`, `FIREBASE_ADMIN_CLIENT_EMAIL` e `FIREBASE_ADMIN_PRIVATE_KEY` soltanto nel contratto server legacy verificato dai test. Non predisporli per il backend attuale, non committare valori e non esporli con `VITE_`. Eventuali service account o ruoli Google Cloud ancora esistenti richiedono censimento presso Google e autorizzazione distinta per la revoca.

## Contratto `.env.example`

Il template contiene placeholder Firebase/App Check necessari ai test isolati e riferimenti ai binding Cloudflare correnti. Non configurare endpoint, cron, chiavi o allowlist del provider eliminato. `CLOUD_ACCOUNT_KEK_V1` è server-only sul Worker privato e non va collocato nel template con un valore reale: la presenza di un commento non prova provisioning o recuperabilità.

## Firestore Security Rules

Le regole private di `/users/{uid}` e delle sottocollezioni richiedono sia la proprietà dell'UID sia il claim Firebase `email_verified == true` prima di verificare gli altri invarianti, inclusa l'assenza di una cancellazione account in corso. Un accesso privo del claim o con `false` viene negato; `global_catalog` continua a essere pubblico. I test dell'emulatore devono dichiarare esplicitamente `email_verified: true` per gli owner autorizzati e coprire il rifiuto delle sessioni non verificate.

Per il client, il documento root `users/{uid}` e `sync_control/state` sono solo `get`: non occorre enumerarli. I documenti `history_months`/`nutrition_months` sono accessibili con `get` per i singoli mesi; le query `list` necessarie a checkpoint e backup devono specificare `limit` positivo non superiore a 400 e non devono usare `offset`. Il client già usa cursori e pagine rispettivamente da 400 e 50 documenti. Questi limiti riducono singole interrogazioni abusive e letture saltate, ma **non** costituiscono un limite di frequenza né proteggono da richieste ripetute di un account autorizzato.

### Test e deploy sono operazioni diverse

Il gate repository corrente testa `firestore.rules` tramite Firebase Emulator (`npm run test:rules`, transitivamente incluso in `verify:m8`). Questo **non** deploya le Rules sul progetto Firebase.

**MUST:** una modifica a `firestore.rules` richiede test pertinenti e il gate canonico.

Il deploy Production non è un comando manuale successivo ai test. Dopo `Milestone Verification` riuscita su push a `main` (**Main Release Gate**: attestazione dell'albero del merge e della CI già superata dalla PR, più CodeQL sul branch predefinito), il workflow `.github/workflows/firebase-firestore-production.yml` riconcilia Rules e indici desiderati con lo stato live: applica soltanto le differenze necessarie tramite `--only firestore:rules,firestore:indexes` (senza `--force`) e verifica la convergenza. Usa un'identità Workload Identity Federation dedicata, distinta dal deployer Hosting. Se lo stato live non è determinabile, fallisce chiuso.

**MUST:** test emulator, modifiche documentali e PR non eseguono direttamente deploy Firestore. Il rilascio Production compete al workflow privilegiato, ammesso solo dopo il gate canonico riuscito sullo stesso SHA ancora corrente di `main`. Il frontend Cloudflare identity-only non dipende dal workflow Firestore.

**MUST:** non eseguire un deploy manuale parallelo per aggirare un workflow fallito, né dedurre lo stato Production dal gate emulator. Gli interventi straordinari richiedono diagnosi e procedura deliberata nel provider competente, non il vecchio comando isolato `firebase-tools deploy --only firestore:rules`.

I file `firebase.json`, `.firebaserc` e `firestore.indexes.json` definiscono il target dichiarato nel repository. I dettagli su riconciliazione, readiness degli indici e read-back live sono normati in `.agents/rules/ci-verification.md` e nella sezione CSP/deploy qui sotto.

### Account deletion

- **MUST:** il client non può eliminare direttamente `/users/{uid}`. Il root utente viene eliminato dal backend trusted del job account-deletion dopo la bonifica delle raccolte private e prima della cancellazione finale di Firebase Auth.
- **MUST:** il client non elimina fisicamente root, shard mensili o `sync_control/state`; le cancellazioni business usano tombstone e, dopo GC, empty shell cifrati/fenced. Le raccolte sconosciute restano negate ai client per default. Il cleanup fisico delle raccolte supportate è riservato ai job trusted Admin.
- `account_deletions/{uid}` resta server-only e costituisce la barriera cross-device durante una cancellazione in corso.

### Primo consenso sanitario trusted

Le Rules negano l'accesso business senza il record server-only attivo e la revisione corrente. Il contratto completo e la distinzione fra validazione Rules e GET trusted sono in [Consenso salute](health-consent.md); non attribuire alle Rules la validazione del business cifrato.

### Metadati `_sync`

Gli shard mensili correnti contengono il business dentro `_sealed`: le Firestore Rules verificano envelope, owner, consenso e protocollo pubblico, ma non possono contare le sessioni o le giornate cifrate. Non attribuire al formato corrente i vecchi limiti Rules di 256 sessioni/31 giornate plaintext. Dopo la decifratura, `monthlyIntegrity.ts` verifica identità, date e appartenenza al mese; i boundary autorevoli aggiungono i controlli di completezza e conservazione business. La validità delle date limita naturalmente le chiavi nutrizione alle giornate del mese. Prima della write, `sealCloudDocument` applica `checkDocSize` all'envelope cifrato serializzato con soglia prudenziale di 950.000 byte; è un guard client, distinto dal limite del provider.

Il Protocol 3 ammette nei causal clock cloud solo le 16 chiavi di slot replica `s00`–`s15`; le Rules rifiutano actor ID arbitrari e validano anche la coordinata dell'attuale writer come intero non negativo entro il safe integer. Il limite di 1000 espressioni delle Rules impedisce di validare nello stesso boundary tutte e 16 le coordinate senza bloccare write lecite: la validazione completa resta obbligatoria nel parser TypeScript prima di hydration e replay. Questa protezione riguarda i **metadati causali**; non verifica i valori di ogni stamp né gli identificativi business dinamici dei documenti mensili, che restano gestiti dai gateway applicativi.

Le Rules verificano gli invarianti top-level del protocollo che appartengono al boundary di autorizzazione. Sync Protocol 3 è la baseline del primo account reale: Protocol 1/2 non sono più accettati né migrati. Non esiste un percorso bootstrap Firestore business privo di causal metadata: prima di qualsiasi write business il client crea `users/{uid}/sync_control/state`; ogni documento root/mensile deve contenere `_schemaVersion: 1`, `_sync` Protocol 3 e `_sync.writer` (`slot`, `replicaId`, `generation`, `seq`) coerente con la replica attiva e con l'avanzamento atomico di `lastSeq`.

Ogni transazione business aggiorna anche `sync_control/state` con un `mutation.batchId` distinto per ogni `advance`, verificato da Rules tramite `get()`/`getAfter()`: il replay idempotente può ripetere `lastSeq` ma non riutilizzare `batchId`. Un documento persistito privo dei marker correnti è incompatibile e viene rifiutato fail-closed, mentre un documento realmente assente è una normale baseline vuota.

Le delete fisiche client-side dei documenti mensili sono sempre negate; la cancellazione fisica resta nel backend trusted di account deletion. `request.time` è la prova autorevole della lease; la validazione completa di Vector Clock/`FieldStamp` e la completezza del full checkpoint restano nel protocollo TypeScript e nei relativi test.

### Sintomo di Rules/Auth/App Check

`FirebaseError: Missing or insufficient permissions` / `permission-denied` può avere più cause (Rules, Auth, App Check, dominio/configurazione). Non classificare automaticamente l'errore come “Rules non deployate” o “App Check transitorio” senza discriminare la causa.

## Firebase Authentication — password policy e cutover

**Contratto storico nelle fixture di test (non è il login pubblico Kinde):** `tests/fixtures/firebaseAuth/passwordPolicy.ts` (contratto Firebase storico conservato solo nei test) richiede almeno **15 code point Unicode** per la creazione, il cambio o il collegamento di una password. Non esistono regole statiche di composizione (maiuscole/minuscole/cifre/simboli). Il flusso storico non applica `trim()`, non normalizza né tronca la credenziale: il login e la reautenticazione devono continuare ad accettare la password esistente senza applicare a posteriori i nuovi requisiti di creazione.

**Contratto Firebase Auth storico, verificato nelle fixture:** ogni nuova password che supera il minimo applicativo deve superare anche `validatePassword(auth, password)` sul server Firebase, **prima** della mutazione; il submit del flusso storico resta rifiutato se la policy remota non è verificabile. La risposta Firebase (e non una regex hardcoded) è fonte dei requisiti transitori di composizione e dei limiti massimi. I suggerimenti asincroni non autorizzano mai la mutazione e possono essere indisponibili; i rifiuti all'atto della write, anche se la policy è mutata dopo il controllo, restano autorevoli.

**Ultima evidenza esterna disponibile (10/11/2026, da riconfermare):** la configurazione Firebase Authentication Production riportata dal product owner prevede min 8, max 4096, quattro categorie obbligatorie, enforcement *Richiedi applicazione*, upgrade all'accesso disabilitato. Non considerarle cambiate dall'esistenza del branch o della PR; riconfermarle in console prima di un futuro cutover. Il piano operativo sequenziale e i controlli per registrazione, login, recupero, cambio credenziale e collegamento sono nel [registro servizi esterni](../../docs/operations/external-services-register.md). Il merge del client **non modifica** la policy del provider; il cutover della console resta un'operazione successiva e separata, previa verifica del deploy.

## Sicurezza domini

Per i soli servizi legacy ancora necessari, verificare e preservare le restrizioni effettive secondo [Servizi esterni](external-services.md#ritiro-servizi-e-allowlist). Non usare istruzioni Firebase Auth/Hosting per configurare il dominio Kinde.

Il workflow Firebase Hosting è ritirato dal repository. Non reintrodurlo; nessuna modifica a Firebase/GCP live è implicata.

Il workflow separato `.github/workflows/firebase-firestore-production.yml` gestisce esclusivamente Firestore Rules/indici. Dopo ogni gate canonico verde sul push a `main`, ricontrolla l'exact SHA e riconcilia lo stato desiderato di quello SHA con il provider live: se le Rules differiscono o manca un indice desiderato esegue il deploy, se gli indici desiderati o le exemption single-field sono già in una Long Running Operation coerente col target attende e verifica senza rilanciare mutazioni ridondanti, se Rules e indici sono già allineati termina senza mutazioni.

Il read-back delle exemption esplicite usa la lista database-wide `collectionGroups/-/fields` con il filtro canonico `indexConfig.usesAncestorConfig=false OR ttlConfig:*`, perché le wildcard collection-level `*` non vanno inferite da una scansione per singolo collection group. Poiché il JSON protobuf può omettere i booleani output-only quando valgono `false`, un override esatto con `indexes: []` è considerato esplicito se `usesAncestorConfig` non è `true`; richiedere che il campo `false` sia materialmente presente nel JSON produrrebbe un falso drift permanente.

Le operation di rimozione degli indici single-field vengono riconosciute solo quando il provider espone una `FieldOperationMetadata` attiva sul campo esatto con soli delta `REMOVE`; uno stato diverso resta drift e fallisce chiuso. Il confronto con il solo commit padre non è una baseline valida perché può perdere una modifica approvata ma non ancora distribuita. Il workflow usa una identità WIF dedicata, non usa `--force` e fallisce chiuso se non riesce a determinare lo stato live.

La verifica finale legge nuovamente Rules, indici e operation dal provider; le Rules devono coincidere con la sorgente dell'exact SHA, gli indici compositi desiderati devono essere `READY` e identici anche nella direzione del campo implicito/esplicito `__name__` e nei metadati di indice (`apiScope`, densità e `multikey`, con i default di Firestore Standard), quelli aggiuntivi non dichiarati devono risultare assenti e le exemption devono essere effettivamente applicate. Indici compositi inattesi bloccano il workflow prima del deploy: nessuna rimozione automatica è autorizzata, anche se esistono altre differenze. La finestra di convergenza del job è bounded a 35 minuti dentro il timeout complessivo di 45 minuti.

## Guardrail del provider ritirato

Il progetto Vercel è eliminato: `scripts/retired-deployment-boundary.mjs` e il contratto PWA M7 rifiutano la ricomparsa di configurazioni e Function legacy; non rimane alcun output o script di deployment Vercel. Non reinstallare alcuna dipendenza infrastrutturale per eseguire le vecchie procedure. La verifica di eventuali IAM/credenziali Google avviene separatamente.

## Sicurezza HTTP

Seguire la [regola dei servizi esterni](external-services.md#csp-e-deploy-frontend-cloudflare) per la policy frontend corrente.

## File di credenziali

**MUST:** `service-account.json` resta nel `.gitignore` e non va mai committato.

**MUST:** nessuna credenziale Firebase Admin privata deve essere copiata in Markdown, `.env.example`, codice client o test fixture committate.

## Inventario e ritiro dei servizi precedenti

**Unico origin pubblico supportato:** `thelogbook.me` su Cloudflare Static Assets. Il vecchio sito Firebase `thelogbook.web.app` (site ID `thelogbook`, progetto `logbook-db-98cc4`) non è un target di deploy, fallback o rollback. Un output CLI del 12/11/2026 indicava il sito disabilitato; il controllo browser del 09/12/2026 ha invece caricato la PWA legacy in due profili, distinta dal frontend Kinde. Nella stessa ricognizione risultavano pubblicate Rules Firestore, sette indici composti, enforcement App Check su Firestore/Auth/RTDB e pool WIF con entrambi i deployer. Sono evidenze datate, non attestazioni attuali; l'origine può essere servita anche da cache/SW. Considerare l'endpoint un consumer potenziale fino a verifica diretta del sito e delle protezioni; non è un obbligo di mantenerlo online. Non riattivare Hosting. Firebase Functions/Scheduler non fanno parte del target.

**Allowlist storiche:** il 12/11 la console Auth non mostrava più l'origin del vecchio sito; l'ultima schermata OAuth Web lo mostrava rimosso da origini e redirect, ma il salvataggio non era riconfermato. Non ripetere una rimozione prima del readback; domini Firebase predefiniti e helper email/action, API key e App Check richiedono verifiche indipendenti. Il modulo OAuth mostrava anche `thelogbook.me` e il callback Firebase `/__/auth/handler`: verificarne l'eventuale residuo sul vecchio client, senza confonderlo con Google→Kinde. Non ripristinare callback Firebase sul dominio Kinde.

**Ritiro separato (VERIFY-LIVE, GO specifico):** censire in console il site ID e gli endpoint assegnati (incluso il default del progetto, distinto), release e HTTP in profilo pulito senza SW/cache; verificare domini Auth, origini e callback OAuth, restrizioni referrer della Browser API key, reCAPTCHA/App Check, identità WIF/IAM e variabili/segreti GitHub per utilizzo effettivo. Separare OAuth Firebase dal login Google Kinde; preservare Search Console del dominio corrente. Non cancellare dati, chiavi o progetto, né rimuovere Rules/App Check mentre il vecchio endpoint è un consumer possibile. Il fresh start non richiede bridge, redirect o SW di migrazione per installazioni inesistenti. Dopo ogni ritiro autorizzato confermare il risultato sul provider e mantenere evidenza nella PR/issue. La [guida operativa](../../docs/operations/current-guide.md) e [#1063](https://github.com/gernotfound/logbook/issues/1063) governano il perimetro di rilascio, non la cronologia.

- Google Cloud può presentare reCAPTCHA Enterprise dentro il prodotto più ampio Fraud Defense. Il contratto Firebase legacy usa reCAPTCHA Enterprise tramite App Check; non dichiarare attive Account defense, SMS defense, transaction defense o API Fraud Defense dirette senza evidenza live.
- Le restrizioni Browser API key e la configurazione OAuth sono controlli di sicurezza esterni e devono essere riesaminati quando cambia l'origin canonico di deployment.
- **Decisione di prodotto 2026-11-10:** mantenere le **25 API già presenti nell'allowlist della Firebase Browser key**; non proporne o eseguirne la riduzione per mera pulizia. Un eventuale cambiamento necessita nuova decisione di prodotto motivata, verifica chiamanti/SDK e regressioni. Vedi [registro servizi esterni](../../docs/operations/external-services-register.md).
- **NOTE (T3):** il collegamento email/password tramite REST diretto a Firebase Identity Toolkit era esclusivo della scheda account legacy, ritirata dal frontend Kinde-first. Non ripristinarlo come fallback. Gli altri percorsi Firebase/App Check e le API trusted legacy mantengono i rispettivi gate finché non è verificata la parità Workers/D1.


## Divieto di riattivare il provider eliminato

Il progetto Vercel `logbook` è stato eliminato dal PO; readback del suo ID `404 Project not found` (08/12/2026). **MUST NOT** ricrearlo o usarlo per deploy/rollback. `scripts/retired-deployment-boundary.mjs` e M7 rifiutano nuovi file di deploy o Function legacy; nel repository non resta alcun build Vercel da eseguire. Eventuali credenziali/IAM Google e allowlist OAuth sono risorse distinte da censire presso i rispettivi provider prima di interventi autorizzati.

## Permessi e automazione residua

- **Riconciliazione Firestore ancora operativa:** `.github/workflows/firebase-firestore-production.yml` segue il gate su `main`, confronta Rules/indici live e può effettuare scritture Production soltanto per differenze autorizzate (anche tramite `scripts/retire-firestore-field-overrides.mjs`). Una run verde senza mutazioni non prova dismissione. Workflow e manifest Hosting sono ritirati; il confine Vercel eliminato è protetto da `scripts/retired-deployment-boundary.mjs` e M7. Nessun ritiro implicito di IAM o credenziali.
- **MUST:** non reintrodurre il deploy Firebase Hosting. L'eventuale ritiro della precedente identità WIF o dei ruoli `roles/firebasehosting.admin` e `roles/serviceusage.apiKeysViewer` richiede inventario e permesso specifico; la rimozione dal repository non revoca IAM.
- **MUST:** il deploy Firestore Production usa un service account WIF separato, senza chiavi private, con il minimo contratto corrente `roles/firebaserules.admin` + `roles/datastore.indexAdmin` + `roles/serviceusage.apiKeysViewer` + `roles/serviceusage.serviceUsageViewer`; non assegnare questi privilegi al deployer Hosting per comodità.
- **NOTE storica, progetto Vercel eliminato:** l'identità Firebase Admin del vecchio backend era separata e richiedeva `firebaseappcheck.appCheckTokens.verify` per i token App Check limited-use (`roles/firebaseappcheck.tokenVerifier` era il ruolo minimo dedicato). Verificare in Google Cloud eventuali ruoli e credenziali rimasti prima di revocarli con autorizzazione specifica; non assegnare nuovi privilegi per ripristinare il backend.

## Gate CI specifici ancora obbligatori

- NOTE: il progetto Vercel `logbook` è stato eliminato l'08/12/2026 (readback ID `404`). Nessun Vercel Deployment Check è una prova necessaria per questo progetto; restano bloccanti i gate GitHub/CodeQL e la catena Cloudflare effettiva.
- MUST: non reintrodurre il workflow Firebase Hosting né il manifest di deploy del sito ritirato.

- MUST: Firebase Firestore Production è un workflow separato, parte soltanto dopo lo stesso gate canonico su push a `main`, ricontrolla l'exact SHA e riconcilia sempre lo stato desiderato con il provider live; non usa il commit padre come proxy dell'ultimo stato distribuito.
- MUST: il deploy Firestore avviene solo quando la riconciliazione rileva Rules divergenti o configurazione indice desiderata realmente mancante/divergente; indici compositi già presenti ma non `READY` e field exemption già associate a una Long Running Operation attiva di soli delta `REMOVE` richiedono attesa/verifica senza un deploy ridondante, mentre uno stato live non determinabile è failure.
Il read-back globale degli indici compositi MUST rilevare anche indici in collection group rimossi dal manifest. Se il provider restituisce indici compositi inattesi, il workflow fallisce prima di ogni deploy, senza rimuoverli automaticamente: occorre un intervento distinto e verificato.
Il read-back delle exemption single-field MUST usare la lista esplicita database-wide `collectionGroups/-/fields` con filtro `indexConfig.usesAncestorConfig=false OR ttlConfig:*`; una lettura per singolo collection group non è un oracolo valido per le wildcard collection-level.
Il confronto MUST tollerare l'omissione JSON di `usesAncestorConfig: false` prevista dalla serializzazione protobuf, ma deve continuare a rifiutare `usesAncestorConfig: true` e qualunque override con indici residui.
- MUST: il deploy Firestore usa `--only firestore:rules,firestore:indexes`, non usa `--force`, autentica una identità WIF dedicata distinta dall'Hosting deployer e verifica il provider dopo la mutazione.
- MUST: le action privilegiate dei workflow Cloudflare e Firestore sono pin-nate a commit SHA immutabili; il commento di versione serve solo alla manutenzione/Dependabot.
- MUST: non reintrodurre Vercel Preview o integrazioni Git per il progetto eliminato. Il test M7 controlla l'assenza dei sorgenti di deploy ritirati; verifiche locali/CI non attestano Cloudflare Production.
- VERIFY: ruoli IAM Google Cloud e variabili/secret provisionati non sono dimostrati dalla configurazione repository se non esiste IaC/evidenza diretta.

## Invarianti delle fixture di replica cifrata

Questi vincoli riguardano soltanto i formati e gli oracoli storici effettivamente esercitati dalle suite isolate, non il trasporto D1. Gli endpoint di emissione chiavi/diritti ritirati non sono procedure operative; lo storico resta in Git.

**MUST:** i documenti `users/{uid}`, `history_months/{monthId}` e `nutrition_months/{monthId}` nel formato corrente contengono soltanto `_schemaVersion`, `_sync` pubblico (Protocol 3 / clock / writer, con `fields: {}`) e `_sealed` con nonce e payload XChaCha20-Poly1305. Sono cifrati **insieme** business e `_sync.fields` privato, autenticati anche UID, percorso, schema e coordinate causali esterne; qualunque versione ignota, ciphertext invalido, ADK sbagliata o tentativo di leggere plaintext è fail-closed senza alterare il journal. Firestore Rules **possono verificare struttura, controllo replica, owner/consenso ma non il contenuto cifrato**: Zod/integrità e merge semantico devono avvenire dopo la decifratura autentica sul client.

**MUST:** ottenere ADK prima del primissimo `sync_control/state`; `DB.loadCloudPayload` e `readAccountCloudDocument` rifiutano anche documenti root o shard apparentemente vuoti senza una ADK valida. Un documento business in chiaro non è mai una lettura cloud attendibile, nemmeno in test: le fixture di lettura devono riprodurre l'envelope `_sealed` reale. Il backend rifiuta nuove chiavi sopra root/shard/control preesistenti. Replica cloud, backup normale e rights-only richiedono la ADK. Assenza rete, Vercel non disponibile, quota o secret perduto non autorizzano downgrade plaintext né ack: la PWA conserva l'ultima copia e operazioni pendenti nel vault locale. La cancellazione sanitaria può distruggere la ADK solo nella transazione terminale verificata, mai prima dei dati cifrati; il segreto globale v1 richiede copia di sicurezza esterna indipendente e ripristino testato; non presumere che queste prove esistano perché la variabile è configurata nel provider.

**MUST per ogni modifica futura al contratto cifrato:** verificare insieme lettura/scrittura root e shard, backup/esportazione diritti dopo revoca, Firestore Rules restrittive, recovery PWA, `verify:m8`/CI equivalente exact-SHA, review e deploy/smoke pertinenti. Merge e CI non dimostrano da soli recuperabilità indipendente delle chiavi, assenza di errori nei flussi autenticati reali o garanzie di riservatezza ulteriori rispetto al modello di minaccia documentato.

## Invarianti delle fixture di consenso ed erasure

Solo per i test isolati del precedente contratto: non ricreare gli endpoint o il cron rimossi. Le prove e i percorsi correnti Kinde/D1 sono distinti.

**MUST:** le Rules negano l'accesso business finché manca `health_consent_withdrawals/{uid}`, `status: active`, `revision >= 1`, `uid` corrispondente al proprietario e la presenza dei campi `acceptedAt`, `privacyVersion`, `termsVersion`. Per rispettare il limite di 1.000 espressioni delle transazioni Protocol 3, la validazione semantica dei campi (timestamp ISO valido e versioni non vuote) è obbligatoria nel GET trusted e nel client, non attribuita alle Rules. Il record rimane server-only e la risposta invalida non può autorizzare la PWA. Il backend trusted registra il primo consenso esplicito tramite `POST /api/health-consent` (`accept-initial`, revision attesa zero, Firebase Auth + App Check limited-use). Il client verifica il contratto GET v2 e la sua epoch prima di qualsiasi lettura/scrittura cloud. L'assenza del record non è un consenso implicito; `legalConsent` sul root client non costituisce prova trusted. Registro repliche e `_sync.writer` richiedono `consentRevision` coerente; le collection private non supportate restano negate per impostazione predefinita.

**MUST:** `POST /api/health-consent` richiede il claim server-side `email_verified === true` per `accept-initial` e `reaccept`, che attivano il trattamento fitness. La verifica di UID, ID token non revocato e App Check limited-use consumato si applica anche a `GET` e alla revoca `withdraw`, ma il claim email non deve bloccare né la consultazione dello stato né la revoca dei propri consensi.

La cancellazione account e la consultazione dello stato della cancellazione dei dati salute non dipendono dal claim email verificata, ma conservano autenticazione valida, App Check e prove terminali. La registrazione di credenziali dispositivo Firebase è **ritirata** nel candidato CF-09: non descriverla come un diritto o un servizio attivo. Nel protocollo storico l'export Admin richiedeva UID derivato dal token, stato `withdrawn` attestato dal server e App Check, senza UID nel body: il relativo endpoint è ritirato nel candidato CF-09, non sostituito da una lettura diretta Firestore. I diritti post-revoca Kinde/D1 usano un Worker dedicato, con owner derivato dalla sessione, e dichiarano esplicitamente la copertura parziale dei documenti ancora disponibili.

**MUST (auto-erasure):** l'azione confermata di revoca account è seguita automaticamente dalla cancellazione dei dati applicativi tramite job trusted, mantenendo Firebase Auth. L'export è offerto **prima** della revoca, è facoltativo e non costituisce prerequisito. Il pulsante di cancellazione manuale e la sua riautenticazione restano disponibili solo nei percorsi separati che lo richiedono; non condizionano l'avvio del job automatico. Il server determina l'UID dal token verificato.

`health_data_erasures/{uid}` è un job amministrativo server-only, riprendibile con lease, pagine bounded e cron. L'export privilegiato durante la revoca non dichiara una copia cloud completa se un job di cancellazione salute è attivo: verifica revisione trusted e stato del job prima e dopo ogni pagina, e il client richiede un checkpoint conclusivo dopo l'ultima pagina. La riaccettazione aggiorna solo il registro server-only del consenso, non il root business fuori da `_sync`. Il job non cancella **Firebase Auth, il marker di consenso o il marker di revoca delle sessioni**. Elimina le collection business Firestore dell'account e il root, poi verifica l'assenza anche di collection inattese. Un residuo sconosciuto impedisce il completamento; una cancellazione parziale non equivale a successo. `recordHealthConsentReacceptance` rifiuta qualsiasi job non completato.

**MUST (TheLogBook 2.0.0, chiave cloud):** il job di cancellazione sanitaria mantiene `user_data_keys/{uid}` fino a quando TUTTE le raccolte note sono state cancellate e l'assenza di residui privati imprevisti è stata verificata. Una cancellazione parziale, un errore, un timeout o un lease perso **non** distruggono la ADK prima dei dati cifrati. Solo la transazione finale lease-fenced che registra `complete` e avanza l'epoch ritira il record della ADK; la verifica `localPurgeAuthorized` richiede anche l'assenza della ADK. Il job di cancellazione account completa cancella comunque la propria ADK come record top-level server-only. Prima della revoca il backup facoltativo può decifrare i dati con gli strumenti di esportazione autorizzati. Dopo la revoca il job è accodato automaticamente: non è previsto conservare la chiave al fine di consentire un futuro recupero dei dati.

**MUST:** al completamento il backend avanza **atomicamente** la revisione di consenso ancora `withdrawn` e registra `erasedBeforeRevision`. Una vecchia replica non può scrivere con la generazione cancellata. I retry dello stesso job sono idempotenti anche dopo l'avanzamento della revisione. La retention del job completo è 30 giorni; solo il cron con prova persistente dell'epoch può rimuoverlo. Dopo la rimozione, GET e retry espliciti devono riconoscere l'epoch di cancellazione già conclusa senza accodare un nuovo job, ma rifiutare la prova in presenza di chiave cloud, UID diverso, consenso riattivato o generazione successiva.

**MUST:** il client può cancellare IndexedDB, device-critical e chiavi soltanto dopo stato `complete` letto dal proprio endpoint trusted; per una nuova pulizia dei soli dati salute la prova della revisione corrente deve essere ripetuta **dentro il lock esclusivo dell'owner**, immediatamente prima del fence. Un purge già interrotto e fenced resta riprendibile senza richiedere una seconda prova sotto lock. Il purge locale resta fenced fino alla prova di rimozione delle copie cifrate. Dopo la pulizia, effettua sign-out **senza eliminare Firebase Auth**. Se la connessione, la verifica del server o la pulizia locale fallisce, nessun messaggio deve dichiarare cancellazione completa.

**MUST (retention sanitaria):** il cron scansiona in ordine le ricevute `health_data_erasures` `complete` con `purgeAfter` scaduto. Ogni invocazione limita sia le cancellazioni sia i record ispezionati (al massimo il doppio del budget di cancellazioni). La cancellazione richiede una prova transazionale valida dell'UID, della revisione/epoch e di `erasedBeforeRevision`. Se la prova manca, il job non viene cancellato: la transazione rinvia `purgeAfter` di sette giorni e conserva la ricevuta per un nuovo tentativo. Il rinvio impedisce che gli stessi record non eliminabili blocchino indefinitamente quelli successivi tra cron consecutivi; non è prova di cancellazione né autorizzazione ad attenuare i controlli.

## Verifiche residue su modello dati, catalogo e replica

Solo per modifiche al protocollo condiviso esercitato dalle suite isolate, verificare gli effettivi chiamanti e mantenere le regressioni. I controlli delle Rules riguardano il boundary esterno al ciphertext, non il business decifrato.

- `tests/fixtures/LegacyFirebaseAuthProvider.tsx` e `tests/fixtures/firebaseAuth/bootstrapAuthenticatedSession.ts`, `tests/fixtures/firebaseAuth/loadAuthenticatedData.ts`, `tests/fixtures/firebaseAuth/migrateGuestAccount.ts` — orchestrazione, bootstrap/hydration e merge guest→account quando il campo partecipa a quei flussi;

- `tests/fixtures/firebaseReplica/db.ts` e moduli DB correlati — boundary Firestore;

- `firestore.rules` — verificare soltanto eventuali effetti sui vincoli **esterni al ciphertext** (shape `_sealed`, `_sync` pubblico, owner/consenso, versione); non aggiungere validazione del campo business invisibile alle Rules;

- `tests/firebase/firestore_security_rules.test.ts` — testare l'envelope e i confini di autorizzazione, insieme ai test Zod/projection/integrità per il nuovo campo business;

## Struttura Firestore legacy — `global_catalog`

**Perimetro:** questa collezione e le sue Security Rules sono il contratto dell'adapter Firestore legacy (adapter ritirato nel candidato CF-09). Il [bootstrap pubblico](../../src/main.tsx) carica il catalogo soltanto da memoria, IndexedDB o seed tramite `getCachedCatalog()`; **non** avvia `syncStaticCatalog()` né una lettura Firestore. Le regole seguenti restano verificate dai test del vecchio backend, non attestano una fonte remota attiva nella PWA guest/Kinde. La pubblicazione del catalogo Static Assets segue un contratto separato e non è attivata da questo documento.

Il manifest indica i documenti dati della versione pubblicata; `exercises_v1` e `foods_v1` sono anche i riferimenti nominali del seed bundled, non un fallback da imporre a ogni pubblicazione. La forma è:

| Documento | Contenuto |
|---|---|
| `manifest` | Versione, data aggiornamento, `schemaVersion`, `docRefs` (punta ai documenti dati), `itemCounts` |
| valore di `docRefs.exercises` | `{ items: [...] }` — esercizi della versione pubblicata |
| valore di `docRefs.foods` | `{ items: [...] }` — alimenti della versione pubblicata |

### Regole Firestore

`global_catalog` consente al client soltanto `get` pubbliche di singoli documenti della collezione (`manifest` e riferimenti versionati). Query/`list`, accessi a sottocollezioni e scritture sono negati: il catalogo non richiede enumerazione e i documenti storici non devono essere scoperti tramite query. Questa restrizione riduce la superficie di abuso, **non** impedisce richieste ripetute a un documento noto né sostituisce App Check o i limiti di quota.

### Separazione della replica pura dal trasporto Firestore (18/11/2026)

`src/lib/sync/replicaProtocol.ts` definisce identità, registro, clock e controlli di causalità senza inizializzare Firebase né leggere il consenso da Firebase. Le operazioni **solo legacy Firestore** `claimReplicaCheckpoint()` e `retireExpiredReplicas()` vivono in `tests/fixtures/firebaseReplica/sync/firebaseReplicaProtocol.ts` e conservano il controllo della sessione/consenso nel callback transazionale e le Security Rules indipendenti. I chiamanti Firebase usano esplicitamente l'adapter; i bridge Kinde/D1 devono dipendere esclusivamente dal protocollo puro. Questa separazione non installa una replica D1, non trasferisce dati e non è un'autorizzazione al cutover.

**MUST (CRITICAL, manutenzione replica remote):** `claimReplicaCheckpoint` e `retireExpiredReplicas` devono ricevere dal chiamante Auth/guest→account un guard di sessione che includa UID, epoch Auth e generazione del consenso. Ricontrollarlo all'avvio e **dopo la lettura Firestore nella callback transazionale**, prima di ogni `transaction.set`. Una vecchia sessione non può registrare/rinnovare checkpoint né ritirare repliche dopo che ha perso l'autorizzazione, anche durante un retry SDK; il solo controllo nel chiamante dopo `await` non annulla una write remota già riuscita. Le Rules continuano a essere il fence server-side indipendente su owner, consenso e lease, ma non conoscono l'epoch Auth della scheda.

**MUST:** prima della consegna a Firestore, errori esplicitamente ritentabili del token App Check limited-use, errori Auth `auth/network-request-failed`, guasti di rete/timeout del trasporto ADK e risposte HTTP `408`, `429`, `500`, `502`, `503`, `504` mantengono il journal ritentabile dal controller foreground. Configurazione assente, identità/epoch/consenso non più correnti, rifiuti HTTP e payload chiave malformati restano fail-closed. Ricontrollare la sessione anche sul percorso di errore di rete; un wrapper non prova che il risultato complessivo sia sicuro.

## Invarianti delle fixture di storage e hydration

Solo per i test del precedente trasporto, non per l'implementazione D1. Conservare i contratti di cache, batch, source-of-truth e merge finché le relative suite sono obbligatorie.

**MUST:** la cache locale del client Firestore resta **memory-only**. La durabilità offline dei dati utente appartiene all'envelope IndexedDB owner-scoped di TheLogBook; non introdurre `persistentLocalCache()` come seconda copia persistente non gestita dal lifecycle di logout/cancellazione account.

4. `transactionWriter.ts` legge i documenti Firestore toccati, normalizza data schema + sync protocol, valida `_sync`, confronta `FieldStamp` remoto e operation locale, quindi esegue al massimo una write per documento toccato.

5. `replicateJournal.ts` drena lo stesso journal Envelope V5 verso Firestore in gruppi causali completi e bounded. In assenza di rete o dopo timeout sicuro, le operation restano durevoli nel journal.

**MUST:** una singola transazione sync può toccare al massimo 8 documenti business oltre a `sync_control/state`. Il limite è intenzionalmente conservativo rispetto al tetto Firestore di 10 MiB e al guardrail per-documento da 950.000 byte.

**MUST:** `transactionWriter` è l'unico writer client dei documenti business Firestore root/mensili. I vecchi helper diretti `syncHistoryMonths` / `syncNutritionMonths` sono ritirati: nessun percorso client può scrivere documenti business privi di `_schemaVersion` e `_sync` Protocol 3.

**MUST:** le letture Firestore che costruiscono `cloudDocuments` per la hydration (`root`, mesi nella finestra e scansione completa) devono provenire esplicitamente dal server: una risposta `getDoc()` con fallback alla cache in memoria non certifica assenza né freschezza del documento. Ogni lettura logica viene racchiusa tra due osservazioni server di `users/{uid}/sync_control/state`; la stessa versione ai due estremi attesta l'assenza di mutazioni business attraverso il writer Protocol 3 durante la scansione. Se cambia, ricominciare da zero una sola volta e poi fallire senza pubblicare evidenza incompleta; non confondere questa garanzia con una transazione Firestore su write amministrative esterne al protocollo. In caso di timeout/offline, interrompere l'acquisizione cloud senza pubblicare uno snapshot parziale; la riapertura e le mutazioni locali già autorizzate restano fondate sul vault IndexedDB.

**Ambito del flusso seguente:** questi passaggi descrivono la migrazione **legacy guest→Firebase/Firestore**, con `replicateJournal()` come trasporto. Il candidato **guest→Kinde/D1** richiede invece escrow, importazione account atomica, staging cifrato, receipt D1, ACK locale e readback/completion verificati; non riutilizzare i sette passaggi come una scorciatoia per dichiarare concluso il trasferimento o abilitare il fitness pubblico. Fonti: [Storage Cloudflare candidato](storage-cloudflare-candidate.md), `src/lib/auth/kindeCandidateGuestTransferD1Orchestrator.ts` e `src/lib/auth/kindeCandidateGuestTransferCompletion.ts`.

Al collegamento di un account, se esistono dati guest locali:

1. viene eseguita una scansione cloud `all`;
2. ogni documento viene version-normalizzato prima della composizione;
3. il risultato viene idratato nell'envelope autenticato;
4. `mergeUserData()` produce il dataset guest+cloud e lo valida;
5. `commitLocal()` genera le `SemanticOperation` dell'account autenticato;
6. `replicateJournal()` tenta il flush;
7. se l'esito è `local-pending`, il merged authenticated envelope resta la fonte locale.



## Ulteriori contratti test-only (solo quando il chiamante li esercita)

- [Ingressi e verifica email](account-legacy-entry.md).
- [Revoca sessioni ed erasure storiche](account-deletion-and-purge.md), distinguere le regole condivise di purge locale.
- [Diagnostica trasporto isolato](../../docs/BACKGROUND_SYNC_DEBUG.md).

## Riferimenti operativi

- [Registro dei servizi esterni](../../docs/operations/external-services-register.md): decisioni e configurazioni esterne da verificare direttamente nei provider.
