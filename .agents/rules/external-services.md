# Servizi esterni e configurazione fuori repository

**Quando leggere:** GitHub/ruleset, Cloudflare/Kinde, Google Cloud, IAM, domini e dismissioni.
**Non inferire:** configurazione nel repository, CI e deploy riusciti non certificano da soli quote, permessi o stato runtime del provider.

Questa regola disciplina i sistemi esterni la cui configurazione effettiva non è rappresentata integralmente dal repository Git.

Il perimetro e le fonti dei provider sono nel [registro servizi](../../docs/operations/external-services-register.md); gli eventi datati sono nelle PR/Git. Per il processo corrente leggere la [guida breve](../../docs/operations/current-guide.md). Schema, binding, schedule e deploy effettivi richiedono sempre verifica del provider, non un checkpoint precedente. Un deploy Worker non applica automaticamente migrazioni D1. I workflow dei database di prova ritirati e il bootstrap una tantum sono stati rimossi. Le transizioni SEC-3 e app fino a 0028 sono completate (ledger 28/6 e DDL attestati il 14/12; [run 0028](https://github.com/gernotfound/logbook/actions/runs/49371242917), stato dei Worker in #1063). Il workflow `cloudflare-d1-production-migrations.yml` resta manuale; il candidato online-first lo pinna alla 0029 non applicata. Non rieseguire la 0028. Per nuove migrazioni usare il repository secret `CLOUDFLARE_D1_API_TOKEN` solo dopo conclusione `success` dell'intera Milestone Verification su push trusted allo SHA esatto ancora HEAD di main, con Main Release Gate e CodeQL PASS. Se il dispatch è prematuro, il gate deve fermarsi prima delle scritture; ritentare lo stesso run soltanto dopo esito positivo e readback dello schema iniziale. La catena API può fallire in attesa della migrazione: dopo il readback dello schema finale riprendere il job fallito sullo SHA invariato, senza aggirare i gate. Non integrare altri commit durante questa transizione, perché invalidano il lease exact-main. In caso di esito ambiguo verificare ledger/DDL prima di ogni retry. **Decisione PO 14/12: token permanente dedicato e riutilizzabile**, D1 Edit/Write sul solo account pertinente, nessuna scadenza, nessun altro permesso. Sostituisce la rimozione dell'11/12. Non ricrearlo per ogni migration né revocarlo/rimuovere il secret a fine rilascio; ruotare in caso di esposizione, compromissione o cambio autorizzato. Il permesso account può raggiungere anche altre D1: il mandato SQL, i pin, il controllo dei target e il divieto di scrittura Recovery restano obbligatori. Non usare il token per operazioni ordinarie, Worker o letture quando basta D1 Read. Verificare disponibilità prima del dispatch; nessun valore in chat, Git o log. Il gate `release` del candidato richiede DDL/ledger 29/6; 0029 ha preflight `before-online-session` (28/6) e postflight `after-online-session` (29/6). Le fasi 0028 sono già concluse. Verificare sempre lo schema live, senza scritture Recovery. Nuove migrazioni richiedono GO puntuale, pin/manifest/gate aggiornati, preflight e readback separato delle D1 Production. Nessuna scrittura Recovery dal workflow applicativo. L'aggiornamento ordinario del runner CF-06 esistente è parte della catena API con admission v2, preflight strict e `--keep-vars`; non riutilizzare privilegi di bootstrap. [Guida](../../docs/operations/current-guide.md#sec-3--ciclo-consenso-rinnovato-integrato-e-distribuito). Il nome storico `isolated` dei Worker non autorizza nuove D1 di prova né scritture reali.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

## Stato operativo e fornitori target

- Kinde è il target per login email/password e Google e invii Auth. Il frontend usa il selettore versionato e, in modalità fitness, il confine pubblico v2 distinto da OAuth/sessione. Per l'accettazione funzionale restano da verificare configurazione effettiva, identità, sessioni, policy password ≥15, Google, reset/verifica email, sicurezza, quote Free, erasure e privacy.
- Per il rate limit OAuth il gateway costruisce un bucket solo con metadati della richiesta diretta Cloudflare. Inoltra il digest della rete al solo Worker Kinde privato; non inoltra indirizzo IP, header di attribuzione del chiamante o bucket alle API fitness. L'IPv6 usa il prefisso /64; la configurazione DNS/edge non deve sostituire l'indirizzo con Pseudo IPv4. Le richieste da Worker, senza metadati o da un gateway della versione precedente condividono un bucket separato, sempre limitato. I cap restano locali a Cloudflare e distinti per start/callback. Verificare attribuzione e disponibilità con readback Production e regressioni locali/CI prima del GO OAuth.
- Cloudflare (readback **30/11/2026**): `thelogbook-frontend` serviva Static Assets/Kinde identity-only al checkpoint e possiede il service binding privato `D1_API`; il residuo `D1_TEST_OWNER_SHA256` è stato rimosso dal provider con GO specifico del PO (30/11, ritiro controllato; [piano #1063](https://github.com/gernotfound/logbook/issues/1063)). Il binding **non** è autorizzazione a raggiungere le API fitness. In modalità `identity` il gateway rifiuta le route fitness; la modalità `fitness` richiede ammissione v2, Recovery e policy server-side. Il cutover successivo è registrato nella guida operativa. Le due D1 TheLogBook sono **Production app** e **Production Recovery indipendente** (`jurisdiction=eu`); nessuna D1 test remota. Il nome tecnico `-isolated` dei Worker privati non indica un ambiente di collaudo da ricreare. `jurisdiction=eu` non certifica residenza di email/Workers/log o conformità GDPR. Verificare di nuovo il provider prima di scritture o rilascio: [quadro operativo](../../docs/operations/current-guide.md).
- **MUST (deploy KEK privata):** da quando il secret `CLOUD_ACCOUNT_KEK_V1` è stato provisionato sul Worker `thelogbook-api-isolated`, ogni deploy automatico dell'API privata deve verificarne la presenza come binding `secret_text` **sia prima di qualsiasi scrittura al provider sia dopo il deploy**. La verifica legge solo il nome/tipo da Cloudflare e fallisce chiusa se assente, duplicato, sostituito da plaintext o non interrogabile. Non verifica il valore né prova restore, recuperabilità o autorizzazione del cloud fitness. Non inserire il segreto in CI o nel manifest Wrangler.
- **MUST (privacy frontend Cloudflare):** il provider non deve iniettare Web Analytics/RUM nel documento HTML. Nella verifica live 14/11 la zona `thelogbook.me` è in modalità `rum=manual`, con Web Analytics `auto_install=false` e ruleset `enabled=false`, dopo la correzione dell'iniezione automatica. Lo smoke confronta i byte del documento pubblicato con la build originale e deve restare bloccante; la policy di privacy è in [Telemetria](telemetry-and-privacy.md). Non eliminare dati storici del sito Analytics senza mandato dedicato.
- Conservare i controlli residui obbligatori finché non ne è provata la sostituzione; non riaprire i servizi ritirati.
- **Isolamento frontend:** la build pubblica ed E2E neutralizzano le configurazioni ereditate dei provider non supportati; la CSP limita script, frame e connessioni allo stesso origin, con `form-action` per il tenant Kinde. Lo smoke confronta la policy effettiva con l'artefatto. Preservare i guardrail e le suite obbligatorie.
- I servizi di posta dismessi non fanno parte della nuova architettura; i vecchi test sono rintracciabili solo nella cronologia Git, senza istruzioni attive concorrenti.

Ogni affermazione live va riletta presso il provider competente. [Registro](../../docs/operations/external-services-register.md).
## Fonte di verità

- **MUST:** codice/config repository e stato del provider esterno sono fonti di verità separate. Non dedurre la configurazione live dal solo repository.
- **MUST:** prima di cambiare un'integrazione esterna, verificare quando possibile lo stato live nel sistema competente: GitHub, Cloudflare/Kinde, Google Cloud o Google Search Console.
- **MUST:** per una modifica effettiva del provider, conservare motivo, data e readback nella PR/issue. Aggiornare il [registro servizi](../../docs/operations/external-services-register.md) solo se cambia il perimetro, il ruolo di un fornitore o una decisione operativa stabile; non ricreare un diario di checkpoint.
- **MUST:** distinguere gli stati `ACTIVE`, `LEGACY`, `OPTIONAL`, `EXTERNAL-ONLY` e `VERIFY-LIVE`. Un'impostazione riportata storicamente non prova lo stato runtime corrente.

## Boundary privacy del repository pubblico

Il repository è pubblico.

- **MUST NOT:** committare valori segreti, auth token, private key, credenziali service account, email personali, identificativi di fatturazione/account, username della workstation o path filesystem personali.
- **MUST:** documentare nomi e scopo delle environment variable, non i valori segreti.
- **MUST:** non tracciare snapshot `.env.production` o equivalenti con valori reali del deployment. Il contratto pubblico vive in `.env.example`; i valori Production vivono nel provider di deployment.
- **SHOULD:** evitare di duplicare nella documentazione identificativi/site key client pubblici quando nome e ruolo sono sufficienti.
- **MUST:** esempi e fixture di test usano identità e path sintetici.
- **MUST:** se un valore privato viene esposto, ruotarlo/revocarlo presso il provider e ripulire lo stato repository corrente dove praticabile; cancellare un messaggio o aggiungere un commit successivo non sostituisce la rotazione.

## Ritiro servizi e allowlist

- **MUST:** origin e domini di deployment ritirati vengono rimossi dalla configurazione applicativa e dalle allowlist esterne quando non sono più necessari.
- **MUST:** non mantenere autorizzato un vecchio origin per sola compatibilità storica se nessun runtime reale lo usa.
- **MUST:** il ritiro di un origin che ha ospitato una PWA deve considerare anche i Service Worker già installati: un redirect HTTP del root non basta se un worker legacy può ancora servire l'app shell dalla propria cache.
- **MUST (fresh start):** non mantenere Service Worker di ritiro per installazioni pre-lancio inesistenti. Nessun provider eliminato è un fallback di rollback; non autorizzare vecchi origin in Kinde/Cloudflare senza una necessità verificata.
- **MUST:** prima di eliminare una funzione generica di portabilità, dimostrare che sia specifica del provider ritirato. Il supporto generico a base path/subpath non è automaticamente codice legacy di deployment.
- **VERIFY:** restrizioni referrer API key, origin/redirect OAuth, domini autorizzati dal servizio di identità, domini reCAPTCHA/Fraud Defense e proprietà Search Console sono stato esterno.

- **MUST:** per interventi a DNSSEC/DS, HSTS o ripristino del Worker frontend, applicare i controlli in [DNS e recupero frontend](../../docs/operations/current-guide.md#dns-hsts-e-recupero-del-frontend-non-sono-rollback-d1), con GO mirato e verifica provider. Il rollback frontend non autorizza rollback D1, dismissioni o cancellazioni.

## CSP e deploy frontend Cloudflare

La CSP e gli header del frontend pubblico derivano da `cloudflare/_headers`, copiato da `scripts/build-cloudflare-assets.mjs` tra gli asset distribuiti; `cloudflare/wrangler.jsonc` definisce entrypoint e binding. L'esistenza dei file non certifica la versione servita dal provider.

Prima di modificare gli header della PWA Cloudflare leggere `cloudflare/_headers`, `scripts/build-cloudflare-assets.mjs`, `cloudflare/wrangler.jsonc` e i relativi test di smoke. Restano i seguenti vincoli:
1. verificare la configurazione effettiva del target;
2. **MUST:** il frontend Cloudflare limita script, connessioni e frame allo stesso origin; `form-action` ammette inoltre il tenant Kinde esplicito. Non autorizzare host estranei al target;
3. **MUST:** non introdurre wildcard `script-src`, `connect-src` Google API o CORS `*`;
4. verificare OAuth Kinde, guest offline, isolamento del candidato D1 e PWA; conservare le suite isolate obbligatorie. Lo smoke confronta la CSP effettiva con quella dell'artefatto.

Root app shell, `index.html`, manifest, service worker e Workbox devono essere esplicitamente revalidati/no-store; soltanto gli asset fingerprinted sotto `/assets/` sono immutable.

## Boundary dei provider

Per un incarico esplicito di dismissione o manutenzione delle verifiche residue, usare il [contratto dedicato](residual-provider-checks.md). Non aprirlo nei task ordinari Kinde/Cloudflare.

### GitHub / CodeQL / Snyk

- GitHub è la fonte di verità per repository, PR/ruleset e CI canonica.
- CodeQL fa parte di `Canonical Verification`. Snyk **non è un job attivo nei workflow correnti del repository**; un suo eventuale riutilizzo richiede verifica nel provider e non può sostituire da solo i controlli di sicurezza bloccanti.
- Ruleset e required check sono stato GitHub esterno: verificarli direttamente prima di cambiare nomi dei check o comportamento di merge.

### Analytics: Cloudflare Web Analytics Free autorizzato, altri provider ritirati

- **Decisione di prodotto 17/11/2026:** Cloudflare Web Analytics Free è autorizzato per visite e metriche aggregate di prestazioni, compatibilità e qualità della PWA. Il precedente divieto assoluto di pageview/analytics **non si applica a Cloudflare Web Analytics**, dopo le verifiche previste in [Telemetria e privacy](telemetry-and-privacy.md). L'attivazione futura richiede un nuovo mandato e i controlli previsti; la decisione non costituisce già deploy o raccolta attiva.
- Non attivare altre piattaforme Analytics o SDK di monitoraggio come effetto di questa decisione.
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
