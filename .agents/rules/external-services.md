# Servizi esterni e configurazione fuori repository

**Quando leggere:** GitHub/ruleset, Cloudflare/Kinde, Firebase, Google Cloud, IAM, domini e dismissioni.
**Non inferire:** configurazione nel repository, CI e deploy riusciti non certificano da soli quote, permessi o stato runtime del provider.

Questa regola disciplina i sistemi esterni la cui configurazione effettiva non è rappresentata integralmente dal repository Git.

Il perimetro e le fonti dei provider sono nel [registro servizi](../../docs/operations/external-services-register.md); gli eventi datati sono nelle PR/Git. Per il processo corrente leggere la [guida breve](../../docs/operations/current-guide.md). Schema, binding, schedule e deploy effettivi richiedono sempre verifica del provider, non un checkpoint precedente. Un deploy Worker non applica automaticamente migrazioni D1. I workflow dei database di prova ritirati e il bootstrap una tantum sono stati rimossi. Il workflow `cloudflare-d1-production-migrations.yml` è manuale e main-only: al controllo del 04/12/2026 è pinnato alla sola migrazione additiva `0023` dell'applicativa Production, con SQL e manifest esatti, gate exact-SHA, preflight e readback separato delle due D1 Production. La D1 Recovery non deve ricevere alcuna scrittura da questo workflow. Il file non prova attivazione, permessi o GO a scritture; ogni migrazione successiva richiede revisione esplicita dei pin e dei gate prima di rendere di nuovo operativo lo stesso workflow. Il nome storico `isolated` dei Worker non autorizza nuove D1 di prova né scritture reali.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

## Stato operativo e fornitori target

- Kinde è il target per login email/password e Google e invii Auth. Il frontend pubblica soltanto il gateway OAuth/sessione **identity-only**, senza concedere accesso ai dati fitness. Per un GO account restano da verificare configurazione effettiva, identità, sessioni, policy password ≥15, Google, reset/verifica email, sicurezza, quote Free, erasure e privacy.
- Per il rate limit OAuth il gateway costruisce un bucket solo con metadati della richiesta diretta Cloudflare. Inoltra il digest della rete al solo Worker Kinde privato; non inoltra indirizzo IP, header di attribuzione del chiamante o bucket alle API fitness. L'IPv6 usa il prefisso /64; la configurazione DNS/edge non deve sostituire l'indirizzo con Pseudo IPv4. Le richieste da Worker, senza metadati o da un gateway della versione precedente condividono un bucket separato, sempre limitato. I cap restano locali a Cloudflare e distinti per start/callback. Verificare attribuzione e disponibilità con readback Production e regressioni locali/CI prima del GO OAuth.
- Cloudflare (readback **30/11/2026**): `thelogbook-frontend` serve Static Assets/Kinde identity-only e possiede il service binding privato `D1_API`; il residuo `D1_TEST_OWNER_SHA256` è stato rimosso dal provider con GO specifico del PO (30/11, ritiro controllato; [piano #1063](https://github.com/gernotfound/logbook/issues/1063)). Il binding **non** è autorizzazione a raggiungere le API fitness. Il codice rifiuta incondizionatamente le route fitness al bordo; il nuovo deployment dopo la rimozione del secret richiede conferma HTTP separata. Le due D1 TheLogBook sono **Production app** e **Production Recovery indipendente** (`jurisdiction=eu`); nessuna D1 test remota. Il nome tecnico `-isolated` dei Worker privati non indica un ambiente di collaudo da ricreare. `jurisdiction=eu` non certifica residenza di email/Workers/log o conformità GDPR. Verificare di nuovo il provider prima di scritture o rilascio: [quadro operativo](../../docs/operations/current-guide.md).
- **MUST (deploy KEK privata):** da quando il secret `CLOUD_ACCOUNT_KEK_V1` è stato provisionato sul Worker `thelogbook-api-isolated`, ogni deploy automatico dell'API privata deve verificarne la presenza come binding `secret_text` **sia prima di qualsiasi scrittura al provider sia dopo il deploy**. La verifica legge solo il nome/tipo da Cloudflare e fallisce chiusa se assente, duplicato, sostituito da plaintext o non interrogabile. Non verifica il valore né prova restore, recuperabilità o autorizzazione del cloud fitness. Non inserire il segreto in CI o nel manifest Wrangler.
- **MUST (privacy frontend Cloudflare):** il provider non deve iniettare Web Analytics/RUM nel documento HTML. Nella verifica live 14/11 la zona `thelogbook.me` è in modalità `rum=manual`, con Web Analytics `auto_install=false` e ruleset `enabled=false`, dopo la correzione dell'iniezione automatica. Lo smoke confronta i byte del documento pubblicato con la build originale e deve restare bloccante; la policy di privacy è in [Telemetria](telemetry-and-privacy.md). Non eliminare dati storici del sito Analytics senza mandato dedicato.
- Firebase Auth/Firestore/App Check: preservare le protezioni necessarie fino a sostituzione verificata; Hosting non è un target di rilascio, stato live nella sezione [Firebase / Google Cloud](#firebase--google-cloud).
- **Riconciliazione Firestore ancora operativa:** `.github/workflows/firebase-firestore-production.yml` segue il gate su `main`, confronta Rules/indici live e può effettuare scritture Production soltanto per differenze autorizzate (anche tramite `scripts/retire-firestore-field-overrides.mjs`). Una run verde senza mutazioni non prova dismissione. Workflow e manifest Hosting sono ritirati; il confine Vercel eliminato è protetto da `scripts/retired-deployment-boundary.mjs` e M7. Nessun ritiro implicito di IAM o credenziali.
- **Residui di build/allowlist:** il build Cloudflare e le build browser E2E impongono configurazione Firebase client, App Check e origin Vercel vuoti, e attività Firebase disabilitata. La CSP consente script, frame e connessioni solo same-origin e lo smoke confronta la policy effettiva con l'artefatto; il redirect form Kinde resta consentito. Gli SDK, i trasporti legacy, gli enforcement Firestore e i test isolati rimangono fino a ritiro verificato. Il codice non prova il deploy o la dismissione dei provider.
- I servizi di posta dismessi non fanno parte della nuova architettura; i vecchi test sono rintracciabili solo nella cronologia Git, senza istruzioni attive concorrenti.

Ogni affermazione live va riletta presso il provider competente. [Registro](../../docs/operations/external-services-register.md).
## Fonte di verità

- **MUST:** codice/config repository e stato del provider esterno sono fonti di verità separate. Non dedurre la configurazione live dal solo repository.
- **MUST:** prima di cambiare un'integrazione esterna, verificare quando possibile lo stato live nel sistema competente: GitHub, Cloudflare/Kinde, Firebase/Google Cloud, Snyk o Google Search Console.
- **MUST:** per una modifica effettiva del provider, conservare motivo, data e readback nella PR/issue. Aggiornare il [registro servizi](../../docs/operations/external-services-register.md) solo se cambia il perimetro, il ruolo di un fornitore o una decisione operativa stabile; non ricreare un diario di checkpoint.
- **MUST:** distinguere gli stati `ACTIVE`, `LEGACY`, `OPTIONAL`, `EXTERNAL-ONLY` e `VERIFY-LIVE`. Un'impostazione riportata storicamente non prova lo stato runtime corrente.

## Boundary privacy del repository pubblico

Il repository è pubblico.

- **MUST NOT:** committare valori segreti, auth token, private key, credenziali service account, email personali, identificativi di fatturazione/account, username della workstation o path filesystem personali.
- **MUST:** documentare nomi e scopo delle environment variable, non i valori segreti.
- **MUST:** non tracciare snapshot `.env.production` o equivalenti con valori reali del deployment. Il contratto pubblico vive in `.env.example`; i valori Production vivono nel provider di deployment.
- **SHOULD:** evitare di duplicare nella documentazione identificativi/site key client pubblici quando nome e ruolo sono sufficienti.
- **MUST:** esempi e fixture di test usano identità e path sintetici.
- **MUST:** non reintrodurre il deploy Firebase Hosting. L'eventuale ritiro della precedente identità WIF o dei ruoli `roles/firebasehosting.admin` e `roles/serviceusage.apiKeysViewer` richiede inventario e permesso specifico; la rimozione dal repository non revoca IAM.
- **MUST:** il deploy Firestore Production usa un service account WIF separato, senza chiavi private, con il minimo contratto corrente `roles/firebaserules.admin` + `roles/datastore.indexAdmin` + `roles/serviceusage.apiKeysViewer` + `roles/serviceusage.serviceUsageViewer`; non assegnare questi privilegi al deployer Hosting per comodità.
- **NOTE storica, progetto Vercel eliminato:** l'identità Firebase Admin del vecchio backend era separata e richiedeva `firebaseappcheck.appCheckTokens.verify` per i token App Check limited-use (`roles/firebaseappcheck.tokenVerifier` era il ruolo minimo dedicato). Verificare in Google Cloud eventuali ruoli e credenziali rimasti prima di revocarli con autorizzazione specifica; non assegnare nuovi privilegi per ripristinare il backend.
- **MUST:** se un valore privato viene esposto, ruotarlo/revocarlo presso il provider e ripulire lo stato repository corrente dove praticabile; cancellare un messaggio o aggiungere un commit successivo non sostituisce la rotazione.

## Ritiro servizi e allowlist

- **MUST:** origin e domini di deployment ritirati vengono rimossi dalla configurazione applicativa e dalle allowlist esterne quando non sono più necessari.
- **MUST:** non mantenere autorizzato un vecchio origin per sola compatibilità storica se nessun runtime reale lo usa.
- **MUST:** il ritiro di un origin che ha ospitato una PWA deve considerare anche i Service Worker già installati: un redirect HTTP del root non basta se un worker legacy può ancora servire l'app shell dalla propria cache.
- **MUST (fresh start):** non mantenere Service Worker di ritiro per installazioni pre-lancio inesistenti. Nessun provider eliminato è un fallback di rollback; non autorizzare vecchi origin in Kinde/Cloudflare senza una necessità verificata.
- **MUST:** prima di eliminare una funzione generica di portabilità, dimostrare che sia specifica del provider ritirato. Il supporto generico a base path/subpath non è automaticamente codice legacy di deployment.
- **VERIFY:** restrizioni referrer API key, origin/redirect OAuth, domini autorizzati Firebase Auth, domini reCAPTCHA/Fraud Defense e proprietà Search Console sono stato esterno.

- **MUST:** per interventi a DNSSEC/DS, HSTS o ripristino del Worker frontend, applicare i controlli in [DNS e recupero frontend](../../docs/operations/current-guide.md#dns-hsts-e-recupero-del-frontend-non-sono-rollback-d1), con GO mirato e verifica provider. Il rollback frontend non autorizza rollback D1, dismissioni o cancellazioni.

## Boundary dei provider

### Firebase / Google Cloud

**Unico origin pubblico supportato:** `thelogbook.me` su Cloudflare Static Assets. Il vecchio sito Firebase `thelogbook.web.app` (site ID `thelogbook`, progetto `logbook-db-98cc4`) non è un target di deploy, fallback o rollback. Un output CLI del 12/11/2026 indicava il sito disabilitato; il controllo browser del 09/12/2026 ha invece caricato la PWA legacy in due profili, distinta dal frontend Kinde. Nella stessa ricognizione risultavano pubblicate Rules Firestore, sette indici composti, enforcement App Check su Firestore/Auth/RTDB e pool WIF con entrambi i deployer. Sono evidenze datate, non attestazioni attuali; l'origine può essere servita anche da cache/SW. Considerare l'endpoint un consumer potenziale fino a verifica diretta del sito e delle protezioni; non è un obbligo di mantenerlo online. Non riattivare Hosting. Firebase Functions/Scheduler non fanno parte del target.

**Allowlist storiche:** il 12/11 la console Auth non mostrava più l'origin del vecchio sito; l'ultima schermata OAuth Web lo mostrava rimosso da origini e redirect, ma il salvataggio non era riconfermato. Non ripetere una rimozione prima del readback; domini Firebase predefiniti e helper email/action, API key e App Check richiedono verifiche indipendenti. Il modulo OAuth mostrava anche `thelogbook.me` e il callback Firebase `/__/auth/handler`: verificarne l'eventuale residuo sul vecchio client, senza confonderlo con Google→Kinde. Non ripristinare callback Firebase sul dominio Kinde.

**Ritiro separato (VERIFY-LIVE, GO specifico):** censire in console il site ID e gli endpoint assegnati (incluso il default del progetto, distinto), release e HTTP in profilo pulito senza SW/cache; verificare domini Auth, origini e callback OAuth, restrizioni referrer della Browser API key, reCAPTCHA/App Check, identità WIF/IAM e variabili/segreti GitHub per utilizzo effettivo. Separare OAuth Firebase dal login Google Kinde; preservare Search Console del dominio corrente. Non cancellare dati, chiavi o progetto, né rimuovere Rules/App Check mentre il vecchio endpoint è un consumer possibile. Il fresh start non richiede bridge, redirect o SW di migrazione per installazioni inesistenti. Dopo ogni ritiro autorizzato confermare il risultato sul provider e mantenere evidenza nella PR/issue. La [guida operativa](../../docs/operations/current-guide.md) e [#1063](https://github.com/gernotfound/logbook/issues/1063) governano il perimetro di rilascio, non la cronologia.

- Seguire `.agents/rules/firebase-config.md` per contratti env client/server, App Check e Rules.
- Google Cloud può presentare reCAPTCHA Enterprise dentro il prodotto più ampio Fraud Defense. Il contratto Firebase legacy usa reCAPTCHA Enterprise tramite App Check; non dichiarare attive Account defense, SMS defense, transaction defense o API Fraud Defense dirette senza evidenza live.
- Le restrizioni Browser API key e la configurazione OAuth sono controlli di sicurezza esterni e devono essere riesaminati quando cambia l'origin canonico di deployment.
- **Decisione di prodotto 2026-11-10:** mantenere le **25 API già presenti nell'allowlist della Firebase Browser key**; non proporne o eseguirne la riduzione per mera pulizia. Un eventuale cambiamento necessita nuova decisione di prodotto motivata, verifica chiamanti/SDK e regressioni. Vedi [registro servizi esterni](../../docs/operations/external-services-register.md).
- **NOTE (T3):** il collegamento email/password tramite REST diretto a Firebase Identity Toolkit era esclusivo della scheda account legacy, ritirata dal frontend Kinde-first. Non ripristinarlo come fallback. Gli altri percorsi Firebase/App Check e le API trusted legacy mantengono i rispettivi gate finché non è verificata la parità Workers/D1.


### Divieto di riattivare il provider eliminato

Il progetto Vercel `logbook` è stato eliminato dal PO; readback del suo ID `404 Project not found` (08/12/2026). **MUST NOT** ricrearlo o usarlo per deploy/rollback. `scripts/retired-deployment-boundary.mjs` e M7 rifiutano nuovi file di deploy o Function legacy; nel repository non resta alcun build Vercel da eseguire. Eventuali credenziali/IAM Google e allowlist OAuth sono risorse distinte da censire presso i rispettivi provider prima di interventi autorizzati.

### GitHub / CodeQL / Snyk

- GitHub è la fonte di verità per repository, PR/ruleset e CI canonica.
- CodeQL fa parte di `Canonical Verification`. Snyk **non è un job attivo nei workflow correnti del repository**; un suo eventuale riutilizzo richiede verifica nel provider e non può sostituire da solo i controlli di sicurezza bloccanti.
- Ruleset e required check sono stato GitHub esterno: verificarli direttamente prima di cambiare nomi dei check o comportamento di merge.

### Analytics: Cloudflare Web Analytics Free autorizzato, altri provider ritirati

- **Decisione di prodotto 17/11/2026:** Cloudflare Web Analytics Free è autorizzato per visite e metriche aggregate di prestazioni, compatibilità e qualità della PWA. Il precedente divieto assoluto di pageview/analytics **non si applica a Cloudflare Web Analytics**, dopo le verifiche previste in [Telemetria e privacy](telemetry-and-privacy.md). L'attivazione futura richiede un nuovo mandato e i controlli previsti; la decisione non costituisce già deploy o raccolta attiva.
- Google Analytics 4/Firebase Analytics, Vercel Analytics e Speed Insights restano ritirati: non reintrodurli come effetto di questa decisione.
- **MUST:** escludere dati sanitari, dati di account/sessione, URL sensibili, eventi individuali e report automatici di errori client. Verificare che la soluzione rispetti le quote Cloudflare Free, non introduca costi e conservi i gate privacy/CI. La limitazione dell'iniezione edge non vieta una futura integrazione manuale revisionata; preservare gli smoke byte-esatti.
- **NOTE:** l'assenza di SDK dal codice non prova l'erasure presso i vecchi provider; non è motivo per riattivare servizi dismessi.

### Monitoraggio errori esterno

Non esistono dipendenze di Error Monitoring nel runtime o nella build frontend. Non reintrodurre SDK, invii client, credenziali dedicate o caricamenti automatici di source map senza nuova decisione di prodotto. I controlli tecnici di integrità, gestione errori e recupero restano locali oppure propri dei servizi infrastrutturali necessari.

### Google Search Console

- Search Console è un sistema di verifica/indicizzazione, non una dipendenza runtime dell'app.
- Mantenere coerenti URL Production canonico, metodo di verifica, `robots.txt` e `sitemap.xml`.
- Non rimuovere file/meta di verifica solo perché l'indicizzazione è già riuscita: la proprietà potrebbe dover essere riverificata in futuro.

## Review richiesta quando cambia un provider

Prima di sostituire, rimuovere o riconfigurare materialmente un servizio esterno:

1. identificare chiamanti e dipendenza runtime correnti;
2. verificare la configurazione live del provider;
3. identificare impatto dati/privacy/sicurezza;
4. identificare assunzioni su quota/free tier e comportamento in failure;
5. aggiornare codice/config/test;
6. aggiornare questa regola se cambia un invariante;
7. se cambia il perimetro stabile dei fornitori, aggiornare `docs/operations/external-services-register.md`; conservare motivo, data e prove dei singoli interventi nella PR/issue, non nel registro come checkpoint ripetuti.

## Documenti collegati

- [Registro dei servizi esterni](../../docs/operations/external-services-register.md): decisioni e stato da rivalidare in console.
