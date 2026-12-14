# Cloudflare/Kinde — guida operativa

**Entrata:** [AGENTS.md](../../AGENTS.md) e il solo corpo della [#1063](https://github.com/gernotfound/logbook/issues/1063). Il registro di accettazione si consulta per ID pertinenti, non integralmente a ogni task. Questa guida conserva decisioni e procedure durevoli; stato, SHA e risultati dei lavori nel tracker. Per prove storiche usare Git/PR su richiesta, non come piano.

## Baseline e decisioni da non riaprire

- Cutover fitness pubblico autorizzato 12/12/2026 ([#1796](https://github.com/gernotfound/logbook/pull/1796)); guest + account Kinde fitness v2. Non ripetere attivazione, pilota owner-only, chiusura registrazioni o provisioning. Accettazione funzionale/operativa distinta; collaudo non distruttivo con owner di prova PO e dati fittizi. Il GO non autorizza trattamento reale di terzi o operazioni irreversibili. Archivi post-cutover non sacrificabili.
- Frontend pre-migrazione approvato: conservarne grafica, funzioni e navigazione, riusare presentazione con controller/writer distinti. [Design System](../../.agents/rules/design-system.md), [#1812](https://github.com/gernotfound/logbook/pull/1812). Correggere difformità effettive; niente redesign o UI parallele. Verificare su browser e dispositivi reali.
- Priorità: funzionalità, sicurezza essenziale e collaudo; approfondimenti E solo dopo, salvo blocker concreto. Nessuna nuova sottoscrizione/R2. Il consumo di altri progetti sullo stesso account va misurato; Piantee escluso dalla proiezione stabile una volta trasferito, non dal consumo reale condiviso.
- Catalogo globale alimenti/esercizi fuori perimetro anche in E; preservare librerie personali e dati custom, non modificare la predisposizione. Revisione legale separata, dossier e requisiti tecnici preservati. REST-3 ritirato; SYNC-4 escluso.
- Rollback storico D1, replay post-bookmark, census e barriera dedicata ritirati. Continuità minima Recovery e recuperabilità essenziale, RPO/RTO, pausa fail-closed e riparazione in avanti obbligatori; rollback solo codice compatibile. Copia cifrata locale Recovery differita E (PO 10/12, #1779 chiusa). [CF-08](cloudflare-d1-recovery.md).
- SEC-1C: corrispondenza della copia KEK verificata personalmente e dichiarata dal custode, accettata (05/12). Non ripetere A/B/C per routine, chiedere token/password o riaprire cerimonie senza fatti invalidanti e specifico GO. Non è prova crittografica live degli agenti né prova di recupero documentale; [registro custodia](cloudflare-d1-recovery.md#primo-campione-e-custodia).
- Provisioning completati: Recovery open/2, pin firmato indipendente e guard armed Kinde/AuthGate (10/12), CF-06 runner privato, M2M, chiave erasure e copia custode, webhook, enrollment/callback OAuth, writer foreground, cinque flag, tre cron, policy inattività enabled/2, ammissione privata v2 e aspettativa GitHub (11/12). Schema/ledger 26/6 attestato prima del cutover (12/12). Non ripetere provisioning, unseal, pin o migrazioni. Rileggere provider prima di operare; la configurazione non prova il lifecycle reale. [Runbook CF-06](cf06-deletion-receipt-and-reconciliation.md#provisioning-minimo-del-runner), [Recovery identity](cf03-recovery-identity-rollout.md), [prova cutover](https://github.com/gernotfound/logbook/issues/1063#issuecomment-7640496315).

## Confine del runtime pubblico

`config/public-fitness-cutover.json` governa bootstrap React, gateway e smoke; in `fitness` issuer Kinde fissato, ammissione privata v2 e allowlist, con prova trusted owner/sessione/consenso/Recovery prima degli effetti sensibili e delle risposte. `identity` resta modalità limitata, non target corrente. Nessun URL, storage o vecchio flag pilota concede accesso. Il gate v2 attesta enrollment/reauth/webhook Kinde, writer foreground API e runner con tre lane; non attenuarlo. I test hosted sintetici attraversano gateway v2, pin sintetico e D1 separate.

Guest locale indipendente. Account usa vault/ADK distinti, journal durevole e ACK reali; diritti, revoca, reaccept e cancellazione account distinti. Nessun purge dalla sola ricevuta: complete server e Recovery verificati, Kinde-last. Build senza provider ritirati, fixture o fallback. Catalogo legge cache/seed locali, refresh pubblico non attivato. Per implementazione leggere i contratti specialistici dalla mappa di AGENTS.

## C0/C4 — prova anonima del confine fitness a ogni rilascio

La CI Static Assets usa
`scripts/verify-cloudflare-fitness-ingress.mjs` dopo il deploy
del frontend. Sul dominio `https://thelogbook.me` esegue soltanto
**GET e HEAD anonimi** per tutte le route dell'allowlist
`PUBLIC_D1_ROUTES` e pretende lo stato previsto dal selettore (`404` in identity,
`405` in fitness), `no-store`, assenza di redirect e cookie. Non invia credenziali, richieste POST o dati sanitari, e non
modifica alcuna D1, binding, flag o route. La suite Node comprende
test di regressione su successo e fallimenti (200/302/405, caching,
cookie e risposta provider non valida). 

**Significato della prova:** attesta esclusivamente il comportamento
GET/HEAD senza sessione sul bordo raggiunto dalla CI, non tutte le
richieste POST/autenticate, edge location o il corretto funzionamento
sanitario. I test su `auth-proxy.mjs` continuano a presidiare i rifiuti
POST e gli header client; la verifica C4 completa richiede comunque
ammissione pubblica v2 trusted per ciascun owner/sessione, Recovery armata
con pin indipendente e lifecycle CF-06. Il controllo è già integrato;
**non è un meccanismo di attivazione** e la CI verde non equivale
all'accettazione funzionale del percorso pubblico.

## DNS, HSTS e recupero del frontend (non sono rollback D1)

Questi sono **vincoli operativi stabili**, non uno stato live né un'autorizzazione a cambiare Production. Una lettura del provider è necessaria prima di ogni intervento. Per DNS, HSTS, deploy/rollback del Worker e disponibilità del sito serve un **GO specifico**, con perimetro, versione target e piano di verifica. Il [rollback storico D1 è ritirato](cloudflare-d1-recovery.md): non confonderlo con il ripristino controllato di una versione del frontend.

- **DNSSEC:** la firma della zona Cloudflare e la pubblicazione del `DS` al parent `.me` tramite IONOS sono due operazioni con GO specifici distinti. `pending` non equivale a catena validata; se il DS è già presente, verificarne origine e congruenza invece di reinserirlo. Prima di ogni intervento leggere delega al parent, DS/TTL, DNSKEY e RRSIG da entrambi i nameserver autoritativi, ricalcolare Key Tag e digest e verificare resolver validanti indipendenti, HTTPS, MX, SPF, DKIM e DMARC. Ripetere i controlli dopo la pubblicazione e la convergenza delle cache; attestare DS corretto, catena valida, assenza di SERVFAIL, sito/posta e stato Cloudflare `active` separatamente. Non cambiare NS, record della posta, TXT di verifica o acquistare servizi senza mandato.
  - **Registrar:** seguire la [procedura IONOS con nameserver esterni](https://www.ionos.it/aiuto/domini/utilizzare-un-proprio-name-server/dnssec-con-name-server-esterni/). Prima del GO DS confermare stato Domain Guard, gratuità di inserimento/modifica/rimozione, compatibilità dei parametri e condizioni di recupero. Usare email a `supporto@ionos.it` (oggetto `Richiesta record DS manuale per provider DNS esterno`), indicando il dominio e rispettando il formato JSON richiesto da IONOS: `extensions.secDns.dsData[]` con `keyTag`, `alg`, `digestType` numerici, `digest` stringa e `keyData` contenente `flags`, `protocol`, `alg` numerici e `pubKey` stringa Base64. Rileggere i valori dal provider e confrontarli con le risposte DNS; non riutilizzare valori storici. La conferma del registrar e lo stato `active` del provider non sostituiscono il postflight DNS pubblico. Domain Guard, se attivo, richiede GO separato per disattivazione temporanea e successivo ripristino; nessuna sottoscrizione aggiuntiva. Non includere i valori DS in richieste puramente informative. Stato del lavoro e precedenti autorizzazioni: [#1063](https://github.com/gernotfound/logbook/issues/1063) e [PR #1636](https://github.com/gernotfound/logbook/pull/1636); non ripetere una firma già attiva.
  - **Recupero:** IONOS ha indicato assistenza H24 con escalation, ma non un SLA DNSSEC dedicato; la presa in carico ordinaria entro 48 ore non garantisce il ripristino entro tale tempo. Prima della pubblicazione valutare il canale urgente via email, le condizioni del registrar e il rischio di indisponibilità; se insufficienti, sospendere e sottoporre il rischio al PO. Un DS incoerente può causare `SERVFAIL`: correggerlo o rimuoverlo al parent e attendere la scadenza delle cache prima di disattivare la firma. Nessuna pubblicazione o correzione DS automatica.
- **HSTS:** prima di modificarlo, verificare certificato, HTTPS e redirect HTTP→HTTPS con path/query da rete esterna. Il browser può conservare la vecchia policy fino alla sua scadenza; spegnere HTTPS, togliere il proxy Cloudflare o modificare DNS non rimuove HSTS memorizzato. L'eventuale disattivazione richiede `Strict-Transport-Security: max-age=0` servito **via HTTPS funzionante**, GO e verifica sui client. Non introdurre `includeSubDomains` o preload per inerzia. Il rilascio del frontend include una prova read-only del redirect permanente HTTP→HTTPS con path/query invariati e di HSTS a 30 giorni senza preload/sottodomini; lo smoke non prova la catena DNSSEC o la posta.
- **Versione frontend:** un rollback Cloudflare di `thelogbook-frontend` riporta **gateway, binding e asset statici della versione selezionata**, non soltanto l'HTML. Prima del GO riconciliare il deployment attivo con SHA e build GitHub, version ID/percentuale, route, Custom Domain, `workers.dev`/preview e compatibilità di Kinde/API private. Verificare che i vecchi chunk hash richiesti dalle schede già aperte siano ancora disponibili (*version skew*); quando non lo sono, valutare un roll-forward compatibile invece di ripristinare un bundle incompatibile. Nessun rollback dei Worker privati, dei database, delle chiavi o del DNS come effetto collaterale.
- **Esecuzione e prova:** rileggere il deployment immediatamente prima di qualsiasi scrittura per evitare race con altri deploy. Dopo un intervento autorizzato verificare la versione effettivamente servita e uno smoke **byte-esatto sul build di quella versione** (HTML, JS/CSS, Service Worker, manifest, icone, MIME, headers, route e shortcut); distinguere test automatizzati da Safari/PWA fisici e dalla convergenza di tutti i PoP. Non svuotare IndexedDB/journal o forzare update delle schede per nascondere guasti; errore incerto = stop, preservazione dati e nuovo piano con GO. Conservare le prove nella PR/issue, non in un nuovo report Markdown.

Riferimenti tecnici: [Cloudflare DNSSEC](https://developers.cloudflare.com/dns/dnssec/), [HSTS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/http-strict-transport-security/), [Worker rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) e [version skew](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/). Le osservazioni del 2026 restano nella cronologia Git, non vanno eseguite come script operativi.

**Stato DNSSEC:** DS pubblicato, Cloudflare active e Google validato al 10/12 ([#1786](https://github.com/gernotfound/logbook/pull/1786)); non ripetere attivazione. Completare postflight autoritativo/secondo resolver/HTTPS/posta se pertinente. Costi di future modifiche/rimozione non esplicitamente confermati.

## Come riprendere un lavoro

1. Individuare nella #1063 la riga pertinente, il residuo, le prove riutilizzabili e il criterio specifico. Leggere HEAD/main, PR e run per ID; verificare delta. Non ripetere checkpoint conclusi.
2. Seguire chiamanti/test pertinenti; per ingresso pubblico partire da `src/main.tsx`, `KindeAccountSessionProvider`, `src/App.tsx`, `cloudflare/auth-proxy.mjs`. Registrare proprietà/SHA/ambiente, non dedurre runtime da codice/CI.
3. Prima del collaudo completare preflight non interattivo pertinente: Worker/binding/route/versioni, D1 app/Recovery schema/ledger, pin, segreti solo nome/tipo, flag, cron, IAM, quote, Kinde/email/Google. Rileggere il provider competente. Chiedere al PO solo la prova umana indispensabile dopo i controlli disponibili.

## Ordine vincolante per schema D1 e Worker Auth

1. **Preflight prima di ogni scrittura:** verificare `main` e CI exact-SHA, manifest SQL ed effettivo ledger di entrambe le D1 *Production* separatamente, schema/trigger reali, modalità e generazione Recovery effettive, pin indipendente, Worker privati, binding e flag. La presenza di SQL nel repository non prova la migrazione sul provider. Le migrazioni app 0021–0026 e Recovery 0006 sono già applicate; non rieseguire. Per nuove migrazioni verificare i rispettivi manifesti e ledger e ottenere autorizzazione specifica. La Recovery non riceve mai la migrazione applicativa.
2. **Migrazione e rilascio sono atti separati:** nuove migrazioni Production richiedono GO puntuale, pin/manifest aggiornati e postflight SQL prima di distribuire codice che le richieda. Il rilascio automatico autorizzato segue [CI/Release Gate](../../.agents/rules/ci-verification.md) con attestazioni API/AuthGate → Kinde privato → frontend e readback; nessun esito di un workflow precedente permette di saltare il preflight live o disattivare la barriera fitness.
3. **Guest → nuovo account:** il flusso di registrazione `/api/auth/kinde/register` deve legare unicamente il nuovo principal TheLogBook all'intento guest originale tramite prova server D1 immutabile e OIDC verificato. `prompt=create` da solo non prova la novità dell'account. Non importare dati in un principal preesistente, non convertire un login ordinario in trasferimento, non attribuire all'account il consenso guest. Recovery dopo perdita del callback/cookie richiede **lo stesso** UID/digest/intento e nuova prova trusted; rifiutare sessione revocata, owner diverso, stato o epoch divergenti.
4. **Dati locali e multi-batch:** prima dell'OAuth salvare l'intento durevole, proteggere dati guest, escrow AEAD, journal, bozze e timer; tutte le schede con codice aggiornato devono rispettare il fence IndexedDB. I vecchi Service Worker/schede e le modifiche RAM non osservabili sono rischi distinti, **non** coperti da un marker di `localStorage`. Ogni batch D1 cifrato richiede ricevuta autentica, ACK IndexedDB atomico, rilettura di owner/consenso/replica e confronto causale del prefisso, poi readback completo prima del marker `guestKindeCompletion`. Timeout, 429, scrittura ambigua, revoca o cambi owner mantengono le copie e bloccano la finalizzazione. Il primo journal dopo importazione è autonomo; nessun purge guest automatico.
5. **GO distinto:** l'apertura pubblica fitness è stata autorizzata il 12/12/2026 e integrata dalla #1796. Proseguire con le prove residue A–E della #1063, inclusi continuità Recovery, capacità Free, multi-scheda/multi-device, Safari/iOS, diritti e lifecycle. Non dedurre accettazione completa dal selettore, da CI o da una singola prova. Nessuna cancellazione account, rotazione di chiavi, schedulazione o scrittura di dati salute reali Production è autorizzata da questo paragrafo.

Per le verifiche di dettaglio usare [account guest](../../.agents/rules/account-kinde-candidate.md), [erasure](../../.agents/rules/account-cf06-erasure.md), [consenso salute](../../.agents/rules/health-consent.md), [replica](../../.agents/rules/storage-cloudflare-candidate.md), [Recovery](cloudflare-d1-recovery.md) e [#1063](https://github.com/gernotfound/logbook/issues/1063). Le vecchie PR e run CI rimangono in Git, ma non costituiscono una sequenza operativa attuale.

## Completamento della migrazione dopo il cutover

**Decisione PO 14/12 — account online-only, guest offline:** applicare il [contratto storage](../../.agents/rules/storage-and-sync.md#offline-e-riconnessione). Non ripristinare il writer offline account; non confondere recovery dei journal con editing offline né sessione unica con replica unica. Prima di intervenire sul Protocol 3, concludere sessione unica e online-only, poi misurare e studiare una semplificazione con equivalenza dimostrata. Lo stato di integrazione/distribuzione resta nella #1063; riesaminare testi pubblici prima del rilascio senza cambiare versioni legali automaticamente.

Seguire la tabella vigente della #1063: parità grafico-funzionale GO-1; Auth/trasferimento; sync, guest offline, account online con recovery delle interruzioni e dispositivi; diritti/lifecycle; Recovery e Free essenziali; accettazione tecnica e rilascio. C0–C5 sono categorie di prove residue, non un nuovo gate per ripetere il cutover. GO-5b separato, E dopo priorità funzionale. Nessuna spunta da solo merge/deploy.

## Entrare nel collaudo

Usare fixture sintetiche fedeli al percorso pubblico v2 e riusare prove valide. Collaudo Production non distruttivo autorizzato per owner di prova e dati fittizi. Due D1 Production, niente staging, stress, reset o restore di prova. Per revoca seguire GO-2 nel [registro](https://github.com/gernotfound/logbook/issues/1063#issuecomment-7353479258): fermarsi prima del POST che accoda erasure se manca specifico GO. Delete account, Recovery/chiavi, DNS, cron, billing e dismissioni richiedono permessi propri. Non ripetere il GO pubblico.

## Dove conservare le prove

La PR conserva diff, SHA, CI e prove puntuali; aggiornare in sede il corpo breve della #1063 e il solo criterio interessato quando cambia esito, blocco o decisione. Rileggere prima di scrivere e preservare aggiornamenti concorrenti. Non appendere cronache di versioni sostituite. Nei documenti canonici solo procedure, contratti e decisioni durevoli.

| Attività | Fonte |
|---|---|
| Rilascio, DNS/HSTS e recupero frontend | [Verifica CI](../../.agents/rules/ci-verification.md), [hosting](#dns-hsts-e-recupero-del-frontend-non-sono-rollback-d1), [servizi esterni](../../.agents/rules/external-services.md) |
| Kinde e posta | [Setup Kinde](kinde-auth-setup.md) |
| Recovery e cancellazione | [Recovery D1](cloudflare-d1-recovery.md), [guard Recovery](cf03-recovery-identity-rollout.md), [CF-06](cf06-deletion-receipt-and-reconciliation.md) |
| Quote e capacità | B1–B5 della #1063 e readback provider |
| Provenienza | Git/PR/CI, [registro servizi](external-services-register.md) |

## SEC-3 — ciclo consenso rinnovato (integrato e distribuito)

Migrazioni Recovery 0006 e app 0024–0026 applicate e attestate prima del cutover ([#1802](https://github.com/gernotfound/logbook/pull/1802), [#1806](https://github.com/gernotfound/logbook/pull/1806)); ledger 26/6. Non rieseguire transizioni storiche, workflow 0023 o fasi pre-release del verificatore. Nel candidato 0027, `scripts/verify-sec3-d1-migration.mjs release` richiede DDL/ledger 27/6 anche negli skip deploy; pin/binding separati. Il workflow manuale Production richiede GO specifico, SHA integrato e gate Main Release/CodeQL; preflight 26/6 e postflight 27/6 con nessun owner a sessione multipla. Non dichiarare 0027 applicata prima del readback. Se il rilascio automatico API si arresta sul ledger 26/6, riconciliare il deploy sul medesimo main verificato dopo la migration, senza aggirare il gate. Contratto multi-generazione in [consenso Kinde/D1](../../.agents/rules/health-cloudflare-candidate.md#sec-3--transazione-primaria-nuova-generazione-integrata-backend-distribuito): terminale pari, nuova prova dispari, epoch/ADK nuova, reauth e preparazione esplicita dispositivo; nessun riuso di journal. L'implementazione integrata e i test sintetici non attestano un ciclo Production completo.
