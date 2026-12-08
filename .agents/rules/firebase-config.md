# Configurazione Firebase e backend trusted — TheLogBook

**Quando leggere:** env client/server, App Check, Firestore Rules/indici, WIF, CSP, domini e deployment.
**Non inferire:** permission-denied non discrimina Auth, Rules o App Check; Emulator, provider live e Production sono prove distinte.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

**Stato CF-09 (PR #1726 integrata, 08/12/2026):** i sorgenti di tutte le Function Vercel `api/*.ts` e il relativo cron sono ritirati da `main`. `vercel.json` conserva la sospensione Git e il build backend statico; restano i trasporti Firebase browser e il server/test storico, **non** funzionalità account fitness della PWA pubblica. Il workflow Firestore Production, Rules e indici non sono stati dismessi: non modificare dati o provider come conseguenza automatica del ritiro sorgenti. Il Worker erasure Kinde/D1 candidato non equivale a cron attivo o GO pubblico. Il progetto Vercel è stato poi eliminato dal PO, senza implicare dismissione di Firebase.

**Perimetro corrente verificato nel repository (04/12/2026):** `src/main.tsx` monta guest locale e Kinde identity-only, mentre il frontend pubblico è definito in `cloudflare/wrangler.jsonc`. Gli header/CSP degli Static Assets Cloudflare sono nella sorgente `cloudflare/_headers`, copiata in `dist/_headers` da `scripts/build-cloudflare-assets.mjs`. `firebase.json` conserva soltanto Rules e indici Firestore; il workflow e la configurazione Hosting sono ritirati dal repository. Al readback GitHub antecedente alla rimozione, il workflow Hosting era `disabled_manually`; il workflow Cloudflare Static Assets era attivo. Gli stati del provider e le risposte HTTP richiedono comunque verifiche live separate. **Non riabilitare Hosting Firebase o modificare i provider su queste sole evidenze.**

**Applicabilità verificata nel codice al 05/12/2026:** `src/main.tsx` monta `GuestOnlyAuthProvider` e `KindeAccountSessionProvider`, non `AuthProvider` Firebase; quest'ultimo resta nel repository per i percorsi legacy e i test. Il fail-fast delle quattro env sotto descritto avviene **quando viene importato** `src/lib/firebase.ts`: non è un obbligo di login Firebase o di inizializzazione dell'SDK nel normale bootstrap guest/Kinde. `scripts/build-cloudflare-assets.mjs` impone tutte le env Firebase client e App Check vuote: l'import accidentale fallisce prima di inizializzare il provider. Le fixture specifiche legacy conservano valori sintetici. Conservare guardrail e test finché referenziati, senza ricreare registrazioni Firebase o migrazioni di utenti pre-lancio. I deploy/provider sono verifiche distinte dal codice.

## Stato transitorio Hosting — 12/11/2026

Il proprietario ha fornito l'output CLI della **disattivazione del solo sito `thelogbook`** nel progetto `logbook-db-98cc4` e confermato di aver disabilitato il workflow GitHub `Firebase Hosting Production`. I riferimenti datati a `thelogbook.web.app` sono evidenze storiche, non una configurazione supportata. Il progetto Firebase e il site ID predefinito `logbook-db-98cc4` restano distinti. Il build Cloudflare non configura più Firebase Auth; i precedenti helper `firebaseapp.com` sono esclusi dal gateway pubblico. I permessi provider legacy richiedono inventario e verifica separati. Non cancellare Firebase Auth/Firestore/App Check né ridurre l'allowlist delle 25 API.

**Checkpoint console Auth 12/11/2026 (successivo):** schermata del proprietario in Authentication → Settings → Authorized domains con `localhost`, `logbook-db-98cc4.firebaseapp.com`, `logbook-db-98cc4.web.app` (Default) e `thelogbook.me` (Custom). `thelogbook.web.app` non appare più, rimosso su richiesta del proprietario. Questo non equivale a disattivare Firebase Hosting (site ID `thelogbook` disabilitato separatamente) né prova che Google OAuth, App Check, email action, API key e browser login funzionino sul dominio definitivo. Preservare i domini Firebase predefiniti finché necessari ai helper Auth; non autorizzare `workers.dev` permanentemente senza necessità misurata. Vedi [registro servizi](../../docs/operations/external-services-register.md) e [quadro Cloudflare](../../docs/operations/cloudflare-current-state.md). TLS minimo Cloudflare portato a 1.2 da dashboard owner; modalità Full e cutover G01 invariati.

**Checkpoint Google OAuth 12/11/2026 (successivo alla schermata Firebase Auth):** screenshot del client Web Google **Attivo**, con 4 origini JavaScript e 2 redirect: `thelogbook.web.app` è ancora presente in entrambi, mentre `thelogbook.me` e `https://thelogbook.me/__/auth/handler` mancano. Il proprietario ha ricevuto istruzioni per aggiungere i due valori in modo additivo, **salvataggio non confermato**. Non rimuovere ancora i callback precedenti né Firebase default; non confondere allowlist Auth con OAuth, App Check e API key. Nessun dato di client ID/secret nel repository. Vedi [registro servizi](../../docs/operations/external-services-register.md) e [quadro Cloudflare](../../docs/operations/cloudflare-current-state.md).

## Aggiornamento sicurezza 12/11/2026 — quota App Check e OAuth

L'email ufficiale Google Cloud sul progetto `logbook-db-98cc4` conferma **10.000 assessments gratuiti reCAPTCHA esauriti a novembre** e circa **12.813 azioni senza score** stimate, non equivalenti a richieste Firebase accettate. Senza fatturazione `CreateAssessment` fallisce 429 `RESOURCE_EXHAUSTED`; non inferire dal messaggio che l'enforcement Firebase consenta traffico non attestato. Il client usa `ReCaptchaEnterpriseProvider` e fallisce chiuso quando il token App Check è indisponibile. Non spegnere enforcement o attivare billing per workaround. Valutazione P0 del provider custom App Check/Turnstile con issuer server-side e protezioni antiabuso, senza assumere che sia già deployato.

Screenshot OAuth Web aggiornato: `https://thelogbook.me` e `https://thelogbook.me/__/auth/handler` presenti nel modulo; `thelogbook.web.app` rimosso dalle due allowlist su scelta del product owner. **Non ripristinare il vecchio Hosting o le sue autorizzazioni**. `logbook-db-98cc4.firebaseapp.com` è distinto e rimane necessario finché gli helper/action email non hanno un sostituto. Salvataggio provider dopo refresh, allowlist reCAPTCHA e login/App Check reali ancora da verificare; vedere [registro servizi](../../docs/operations/external-services-register.md) e [quadro Cloudflare](../../docs/operations/cloudflare-current-state.md).

## Tre contratti di configurazione distinti

Non trattare tutte le variabili Firebase/App Check/Admin come un unico blocco obbligatorio. Esistono tre boundary differenti: client Firebase, App Check client e server trusted.

### Client Firebase — fail-fast minimo

`src/lib/firebase.ts` controlla **quando il modulo viene importato** quattro variabili Firebase Web obbligatorie. Se una manca o è vuota, l'import fallisce con `Error` prima di `initializeApp`. Questo non avvia Firebase durante il bootstrap pubblico guest/Kinde, che non importa il provider legacy.

| Variabile | Stato corrente | Note |
|---|---|---|
| `VITE_FIREBASE_API_KEY` | MUST | Chiave API pubblica Firebase |
| `VITE_FIREBASE_AUTH_DOMAIN` | MUST nel modulo Firebase legacy | Vuota nel build pubblico e browser E2E; le fixture legacy la configurano esplicitamente. Non ripristinare il login Firebase o gli helper pubblici. |
| `VITE_FIREBASE_PROJECT_ID` | MUST | Project ID |
| `VITE_FIREBASE_APP_ID` | MUST | Config Firebase Web |

Realtime Database, Firebase Storage e Cloud Messaging non sono importati dal runtime: `VITE_FIREBASE_DATABASE_URL`, `VITE_FIREBASE_STORAGE_BUCKET` e `VITE_FIREBASE_MESSAGING_SENDER_ID` sono ritirati dal contratto client.

`VITE_ACCOUNT_DELETION_API_ORIGIN` è configurazione dei soli trasporti legacy Vercel. Il build Cloudflare impone origin vuoto e disabilita `VITE_ACCOUNT_INACTIVITY_TRACKING`, anche se valori preesistenti sono presenti nell'ambiente; la CSP pubblica non autorizza Vercel. `src/lib/backendApi.ts` valida l'origin nei test e nei percorsi legacy conservati: **MUST NOT** ripiegare su un host hardcoded, né inviare richieste se manca la configurazione. Il deploy e lo smoke live sono prove separate.

**MUST:** l'accesso Vite alle env client resta statico (`import.meta.env.VITE_FIREBASE_API_KEY` ecc.). Non sostituirlo con `import.meta.env[key]`.

Le chiavi Firebase Web sono configurazione pubblica inclusa nel bundle client; la protezione dei dati dipende da Security Rules, autenticazione, App Check e configurazione backend.

## Eliminazione account in Firebase Authentication

Il lifecycle supportato è **server-mediated**: il job trusted elimina dati e chiave account prima di eliminare la Firebase Auth identity con Admin SDK (`server/accountDeletion/jobStore.ts`). **VERIFY provider:** la console Firebase Auth può consentire separatamente la cancellazione self-service degli utenti. Se è abilitata, una chiamata client SDK/API diretta può eliminare l'identità senza la prova di completamento del job trusted; il solo pulsante della PWA non è una protezione sufficiente. Trattare questa configurazione come rischio di dati orfani prima del rilascio pubblico, valutare disabilitazione della cancellazione self-service (non della registrazione) e verificare il percorso Admin e i failure path prima di qualunque cambiamento live. Lo stato osservato e il razionale operativo sono nel [registro servizi esterni](../../docs/operations/external-services-register.md). Non considerare la policy provider già corretta finché non è effettivamente cambiata e collaudata.

## App Check — reCAPTCHA Enterprise

Google Cloud può presentare reCAPTCHA Enterprise dentro il prodotto più ampio **Fraud Defense**. Nel contratto TheLogBook corrente non esiste una seconda integrazione applicativa Fraud Defense: il client usa esclusivamente `ReCaptchaEnterpriseProvider` tramite Firebase App Check. Non dichiarare attive funzioni Account/SMS/Transaction defense o API assessment dirette senza evidenza live e codice corrispondente.

- **Provider:** `ReCaptchaEnterpriseProvider` (NON `ReCaptchaV3Provider`).
- **Bootstrap provider:** `src/lib/firebase.ts` inizializza il provider App Check prima di inizializzare Firestore. L'acquisizione del token resta asincrona e distinta dal bootstrap del provider.
- **Stato:** `src/lib/appCheck.ts` distingue provider non inizializzato, disabled, unsupported, provider-ready, token-ready, token-error ed errore di inizializzazione.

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

## Server trusted — Firebase Admin

`server/accountDeletion/firebaseAdmin.ts` richiede queste tre env quando inizializza Firebase Admin:

- `FIREBASE_ADMIN_PROJECT_ID`
- `FIREBASE_ADMIN_CLIENT_EMAIL`
- `FIREBASE_ADMIN_PRIVATE_KEY`

La private key supporta newline escaped (`\\n`) e viene normalizzata server-side.

La Function Vercel `api/account-deletion-cron.ts`, **ritirata dai sorgenti** nella PR #1726, richiedeva inoltre:

- `CRON_SECRET`

`CRON_SECRET` era un requisito specifico del cron storico, la cui route rispondeva 503 in assenza del segreto. Il progetto Vercel è eliminato: non esiste una route cron da attivare o un secret da riprovisionare. Non è una variabile necessaria al bootstrap del client Vite.

**MUST:** tutte queste credenziali/config server restano server-only, senza prefisso `VITE_`, e non devono essere inserite nel bundle client o committate con valori reali.

**NOTE storica / VERIFY per l'inventario IAM:** il repository documenta i nomi richiesti dal vecchio backend, non i valori effettivi degli environment Vercel ormai eliminati né gli eventuali ruoli Google Cloud residui. La replay protection App Check richiedeva `firebaseappcheck.appCheckTokens.verify` all'identità Admin Vercel (`roles/firebaseappcheck.tokenVerifier` era un possibile ruolo minimo). Verificare eventuali identità ancora esistenti direttamente in Google Cloud/Firebase prima di autorizzarne la revoca; non riattribuire i permessi a un backend eliminato.

## Contratto `.env.example`

`.env.example` documenta i boundary usando **solo placeholder non sensibili**:

- configurazione client Firebase/App Check (`VITE_*`);
- nomi delle env server trusted (`FIREBASE_ADMIN_*`, `CRON_SECRET`, `PUBLIC_APP_ORIGIN`, `PUBLIC_CANDIDATE_APP_ORIGIN`, `CLOUD_ACCOUNT_KEK_V1`);

**NOTE storica, non eseguibile dopo il ritiro del provider:** `PUBLIC_CANDIDATE_APP_ORIGIN` era un origin HTTPS aggiuntivo consentito dal vecchio backend Vercel, con controlli CORS/Auth/App Check equivalenti. Il progetto è eliminato: non esiste più una sua allowlist da modificare. Non autorizzare l'origin legacy presso Kinde o Cloudflare senza un nuovo requisito verificato.

La KEK è obbligatoria per il boundary cloud cifrato corrente, non per l'avvio locale del client. Un commento template non certifica provisioning o recuperabilità del secret.

**MUST:** il template non contiene chiavi private, token, email reali, project identifier privati o altri valori di produzione. La presenza dei nomi server nel template serve soltanto a rendere esplicito il contratto runtime; i valori reali del vecchio backend erano conservati nel progetto ora eliminato; questo non prova la revoca delle credenziali esterne.

**MUST:** non copiare una private key reale in `.env.example`, Markdown, issue, PR, fixture o codice client.

**MUST:** `.env.production` non è un file di configurazione versionato. Production riceve i valori dal provider di deployment; CI/E2E usa valori sintetici espliciti quando necessari.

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

**Contratto applicativo (codice del repository; contratto legacy, non login pubblico Kinde):** `src/lib/auth/passwordPolicy.ts` richiede almeno **15 code point Unicode** per la creazione, il cambio o il collegamento di una password. Non esistono regole statiche di composizione (maiuscole/minuscole/cifre/simboli). L'app non applica `trim()`, non normalizza né tronca la credenziale: il login e la reautenticazione devono continuare ad accettare la password esistente senza applicare a posteriori i nuovi requisiti di creazione.

**Contratto provider:** ogni nuova password che supera il minimo applicativo deve superare anche `validatePassword(auth, password)` sul server Firebase, **prima** della mutazione; il submit resta rifiutato se la policy remota non è verificabile. La risposta Firebase (e non una regex hardcoded) è fonte dei requisiti transitori di composizione e dei limiti massimi. I suggerimenti asincroni non autorizzano mai la mutazione e possono essere indisponibili; i rifiuti all'atto della write, anche se la policy è mutata dopo il controllo, restano autorevoli.

**Ultima evidenza esterna disponibile (10/11/2026, da riconfermare):** la configurazione Firebase Authentication Production riportata dal product owner prevede min 8, max 4096, quattro categorie obbligatorie, enforcement *Richiedi applicazione*, upgrade all'accesso disabilitato. Non considerarle cambiate dall'esistenza del branch o della PR; riconfermarle in console prima di un futuro cutover. Il piano operativo sequenziale e i controlli per registrazione, login, recupero, cambio credenziale e collegamento sono nel [registro servizi esterni](../../docs/operations/external-services-register.md). Il merge del client **non modifica** la policy del provider; il cutover della console resta un'operazione successiva e separata, previa verifica del deploy.

## Sicurezza domini

Se si cambia o si aggiunge un dominio di hosting:

1. verificare Firebase Auth → Authorized domains;
2. per Firebase Hosting su `web.app`, usare l'origin pubblico anche come `authDomain` Production e autorizzare `https://<origin>/__/auth/handler` nel client OAuth;
3. verificare le restrizioni applicabili della Browser API Key in Google Cloud.

Questi stati console sono **VERIFY**, non facts dimostrati dal repository.

## CSP e deploy frontend Cloudflare

La CSP e gli header del frontend pubblico derivano da `cloudflare/_headers`, copiato da `scripts/build-cloudflare-assets.mjs` tra gli asset distribuiti; `cloudflare/wrangler.jsonc` definisce entrypoint e binding. `firebase.json` non contiene più Hosting. L'esistenza dei file non certifica la versione servita dal provider.

Prima di modificare gli header della PWA Cloudflare leggere `cloudflare/_headers`, `scripts/build-cloudflare-assets.mjs`, `cloudflare/wrangler.jsonc` e i relativi test di smoke. Restano i seguenti vincoli:
1. verificare la configurazione effettiva del target, senza usare il file Firebase come fonte della CSP Cloudflare;
2. **MUST:** il frontend Cloudflare limita script, connessioni e frame allo stesso origin; `form-action` ammette inoltre il tenant Kinde esplicito. Non autorizzare Firebase, reCAPTCHA, Vercel o altri host legacy;
3. **MUST:** non introdurre wildcard `script-src`, `connect-src` Google API o CORS `*`;
4. verificare OAuth Kinde, guest offline, isolamento del candidato D1 e PWA; conservare i test App Check e Auth legacy separati finché i relativi contratti sono necessari. Lo smoke confronta la CSP effettiva con quella dell'artefatto.

Il workflow Firebase Hosting è ritirato dal repository. Non reintrodurlo; nessuna modifica a Firebase/GCP live è implicata.

Il workflow separato `.github/workflows/firebase-firestore-production.yml` gestisce esclusivamente Firestore Rules/indici. Dopo ogni gate canonico verde sul push a `main`, ricontrolla l'exact SHA e riconcilia lo stato desiderato di quello SHA con il provider live: se le Rules differiscono o manca un indice desiderato esegue il deploy, se gli indici desiderati o le exemption single-field sono già in una Long Running Operation coerente col target attende e verifica senza rilanciare mutazioni ridondanti, se Rules e indici sono già allineati termina senza mutazioni.

Il read-back delle exemption esplicite usa la lista database-wide `collectionGroups/-/fields` con il filtro canonico `indexConfig.usesAncestorConfig=false OR ttlConfig:*`, perché le wildcard collection-level `*` non vanno inferite da una scansione per singolo collection group. Poiché il JSON protobuf può omettere i booleani output-only quando valgono `false`, un override esatto con `indexes: []` è considerato esplicito se `usesAncestorConfig` non è `true`; richiedere che il campo `false` sia materialmente presente nel JSON produrrebbe un falso drift permanente.

Le operation di rimozione degli indici single-field vengono riconosciute solo quando il provider espone una `FieldOperationMetadata` attiva sul campo esatto con soli delta `REMOVE`; uno stato diverso resta drift e fallisce chiuso. Il confronto con il solo commit padre non è una baseline valida perché può perdere una modifica approvata ma non ancora distribuita. Il workflow usa una identità WIF dedicata, non usa `--force` e fallisce chiuso se non riesce a determinare lo stato live.

La verifica finale legge nuovamente Rules, indici e operation dal provider; le Rules devono coincidere con la sorgente dell'exact SHA, gli indici compositi desiderati devono essere `READY` e identici anche nella direzione del campo implicito/esplicito `__name__` e nei metadati di indice (`apiScope`, densità e `multikey`, con i default di Firestore Standard), quelli aggiuntivi non dichiarati devono risultare assenti e le exemption devono essere effettivamente applicate. Indici compositi inattesi bloccano il workflow prima del deploy: nessuna rimozione automatica è autorizzata, anche se esistono altre differenze. La finestra di convergenza del job è bounded a 35 minuti dentro il timeout complessivo di 45 minuti.

Root app shell, `index.html`, manifest, service worker e Workbox devono essere esplicitamente revalidati/no-store; soltanto gli asset fingerprinted sotto `/assets/` sono immutable.

**NOTE storica (progetto eliminato):** prima della dismissione era necessario distinguere il framework configurato nel progetto Vercel dall'output effettivo del deployment. Il `framework: null` dichiarato in `vercel.json` non prova da solo l'output Production, così come un'impostazione Vite nel dashboard non dimostra che il frontend sia stato pubblicato. Per modifiche al backend o al selettore deploy confrontare configurazione risolta, artefatti effettivamente serviti e comportamento HTTP autorizzato; non cambiare impostazioni sulla sola differenza nominale.

## Vercel — progetto eliminato; guardrail repository residuo

`vercel.json` imposta `git.deploymentEnabled=false` per tutti i branch, incluso `main`. Il progetto legacy è stato eliminato dal PO; il readback del suo ID, nello stesso team, restituisce `404 Project not found` l'08/12/2026. La rimozione dell'`ignoreCommand` legacy non riattiva il deploy Git. `framework: null`, `fluid: true` e il preparatore di output statico rimangono guard contro la pubblicazione della PWA; i precedenti deployment READY sono un checkpoint pre-eliminazione, non un servizio disponibile.

Non riattivare Vercel senza mandato specifico. Il selettore Git `scripts/vercel-ignore-build.mjs` è ritirato insieme all'`ignoreCommand`, perché il deployment Git è disabilitato. Il test M7 già obbligatorio `scripts/vercel-ignore-build-regressions.mjs` conserva il percorso storico ma verifica ora l'assenza del selettore, il blocco Git e l'output inerte, anziché invocare il vecchio deployment. Conservare il guardrail CI che rifiuta la reintroduzione di Function, cron, build frontend e selector legacy. Il progetto Vercel è già eliminato; la pulizia delle credenziali IAM esterne, di eventuali allowlist OAuth e dei residui Firebase richiede inventario e autorizzazioni distinte.
## Sicurezza HTTP

Gli header degli Static Assets Cloudflare derivano da `cloudflare/_headers` durante `scripts/build-cloudflare-assets.mjs`. `vercel.json` è oggi soltanto un guardrail di repository contro la reintroduzione del backend Vercel eliminato; `firebase.json` disciplina soltanto Firestore. Verificare gateway, artefatto `_headers` e risposte effettivamente servite; non inferire lo stato dei provider dal repository.

## File di credenziali

**MUST:** `service-account.json` resta nel `.gitignore` e non va mai committato.

**MUST:** nessuna credenziale Firebase Admin privata deve essere copiata in Markdown, `.env.example`, codice client o test fixture committate.

## Riferimenti operativi

- [Registro dei servizi esterni](../../docs/operations/external-services-register.md): decisioni e configurazioni esterne da verificare direttamente nei provider.
