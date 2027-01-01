# CF-06 — Ricevuta account Kinde, recupero e preflight

**Baseline:** schema e ledger attestati nella [guida operativa](current-guide.md); [prove #1063](https://github.com/gernotfound/logbook/issues/1063). Verificare lo stato corrente; non ripetere migrazioni, provisioning, unseal o pin. Ledger e cutover non autorizzano cancellazioni Production o DELETE su Kinde.

## Baseline operativa

Nessuna nuova migrazione di utenti o dati pre-lancio. Recovery è armed; il provisioning CF-06 è concluso. Le verifiche riguardano il percorso corrente e i residui effettivi, non la ripetizione del rollout.

**Lifecycle configurato e percorso pubblico montato; collaudo end-to-end reale parziale.** Questo documento riguarda la cancellazione completa dell'account; revoca dei soli dati salute, esportazione e pulizia del dispositivo sono operazioni distinte. Contratto normativo: [CF-06](../../.agents/rules/account-cf06-erasure.md). Registro servizi: [inventario](external-services-register.md).

## Ordine di attivazione e collaudo — STOP prima di chiedere login

**Regola di processo:** il GO a testare con un account fittizio non è una prova
che Production sia pronta. Prima di richiedere l'accesso umano a Chrome/Kinde
o creare un'identità, eseguire autonomamente tutto il preflight verificabile.
Non riusare l'account reale già registrato. Nessuno degli step di lettura sotto
autorizza per deduzione il successivo step di scrittura.

1. **Base e perimetro (senza scritture):** verificare SHA corrente di `main`,
   `Canonical Verification`/CodeQL, ruleset, PR e manifesti; inventariare
   le due D1 EU Production, Worker privati, assenza di Worker/cron test-owner,
   Kinde Production, webhook/slot e scope Management. Fermarsi in caso di
   assenza di prova o drift. Inventariare le quote prima di configurare job.
2. **Schema Production:** verificare UUID, ledger e DDL di entrambe le D1 con `node scripts/verify-sec3-d1-migration.mjs release` e [guida operativa](current-guide.md). Solo credenziali di lettura. Drift o errore: STOP, niente SQL/reset/riparazioni manuali. Lo schema non autorizza cancellazioni.
3. **Prontezza dei Worker e dei provider:** controllare
   attestazioni dei Worker, binding `RECOVERY_DB` nel Kinde HTTP, percorsi
   HTTP privati, custodia e restore della chiave erasure, M2M con soli
   `read:users delete:users`, JWKS, registrazione `user.deleted`, limiti e
   riconciliazione degli eventi mai ricevuti. Ogni cambio di permessi,
   secret, webhook, Recovery o schedule è una modifica Production distinta,
   con inventario, autorizzazione pertinente, readback e strategia di pausa.
   Non abilitare l'account runner generalista sui dati di altri owner.
4. **Solo quando i gate precedenti sono verdi:** identificare un'unica
   identità sintetica (indirizzo e dati fittizi, nessun account preesistente),
   autorizzare le precise scritture della prova e soltanto ora richiedere
   l'eventuale intervento umano in Kinde/Chrome. Isolare l'owner prima di
   ogni DELETE, raccogliere ricevuta, webhook firmato, status dopo logout,
   ACK perso e prove di assenza Kinde/Recovery senza esporre identificativi.
5. **Chiusura:** verificare la cancellazione definitiva della sola identità
   sintetica, l'assenza di dati di prova e la conservazione delle prove
   autorizzate; disabilitare eventuali trigger/permessi temporanei senza alterare la configurazione ordinaria, verificare le due D1 e
   i Worker, conservare nella PR/issue le prove con SHA, run, readback e data
   secondo la [guida operativa](current-guide.md#dove-conservare-le-prove),
   quindi aggiornare [cancellazione account: lavori aperti](current-guide.md#lavori-ancora-aperti).

## Provisioning minimo del runner

**Configurazione dedicata già eseguita (10–11/12/2026, checkpoint non GO).** Risultati delle letture dirette della console Kinde e dell'API Cloudflare; la custodia è attestata dal PO. Conservare questo quadro anche dopo la chiusura del tracker.

| Componente | Configurazione verificata |
| --- | --- |
| Tenant Kinde Production | Applicazione OAuth ordinaria `TheLogBook` (Back-end web) con i due callback esatti di [login e riautenticazione cancellazione](kinde-auth-setup.md#google-oauth-e-callback), riletti dopo il salvataggio; M2M separata `TheLogBook Account Lifecycle`, autorizzata alla sola Management API con esattamente `read:users` e `delete:users`. |
| Worker `thelogbook-cf06-health-erasure-isolated` | `DB` applicativa e `RECOVERY_DB` indipendente; secret_text `KINDE_ISSUER` (tenant `https://thelogbook.kinde.com`), `KINDE_MANAGEMENT_CLIENT_ID`, `KINDE_MANAGEMENT_CLIENT_SECRET`, `KINDE_ERASURE_KEY_B64`, `KINDE_ERASURE_KEY_ID`. Modalità `CF06_ERASURE_RUN_MODE=production-lifecycle`, pin `CF06_RECOVERY_GENERATION=2` e opt-in `CF06_PROVIDER_ERASURE_ENABLED=enabled` e `CF06_INACTIVITY_ENQUEUE_ENABLED=enabled` (plain_text) configurati e riletti l'11/12; interruttore generale `CF06_ERASURE_RUN_ENABLED=enabled` e tre Cron Trigger esatti di `production-lifecycle` configurati con mandato PO e riletti l'11/12; nessun endpoint pubblico diretto. |
| Worker `thelogbook-cf03-kinde-http-isolated` | Stessi due secret erasure per enrollment/lettura del target; nessuna credenziale Management. `CF06_KINDE_WEBHOOK_ENABLED=enabled`, `CF06_DELETION_ENROLLMENT_ENABLED=enabled` e `CF06_MANUAL_DELETION_ENABLED=enabled` (plain_text), riletti sulla versione attiva al 100%; guard e pin Recovery, segreti e UUID D1 preesistenti conservati. Enrollment e percorso manual deletion configurati, non ancora collaudati. |
| Worker `thelogbook-api-isolated` | `CF06_FOREGROUND_ACTIVITY_ENABLED=enabled` (plain_text) configurato e riletto l'11/12 sulla versione attiva al 100%; `CLOUD_ACCOUNT_KEK_V1` come secret_text e binding D1 invariati. `CF07_PUBLIC_FITNESS_ACCESS=enabled` (plain_text) aggiunto alla configurazione privata. Writer dei marker predisposto, collaudo del click reale ancora necessario. |
| Worker `thelogbook-cf03-auth-gate-isolated` | `CF07_PUBLIC_FITNESS_ACCESS=enabled` (plain_text), guard e pin Recovery preesistenti invariati. Admission privata predisposta su API e AuthGate, non equivale alla pubblicazione del frontend. |
| Chiave erasure | 32 byte CSPRNG generati localmente dal custode, codifica Base64, dedicata e distinta dalla KEK salute. Il PO ha conservato una copia indipendente con identificativo e riferito esito `True` del confronto ordinale dopo recupero dall'archivio. I due Worker sono stati configurati dal PO con la stessa coppia chiave/ID; l'API conferma nomi e tipo, non i valori. |
| Webhook Kinde | `TheLogBook Account Deletion`, abilitato, unico evento `user.deleted`, endpoint `https://thelogbook.me/api/auth/kinde/deletion/event`. JWKS del tenant raggiungibile in Chrome, chiave pubblica RSA/RS256 per firma. |
| D1 | Per ledger e schema usare la [guida operativa](current-guide.md) e il readback live. Controllo inattività `enabled/2` e Recovery `open/2` già configurati. Rileggere lo stato corrente; non ripetere attivazione o migrazioni. |
| Piano | Cloudflare Workers/D1 Free e Kinde Free confermati nelle rispettive console. Nessuna sottoscrizione aggiuntiva. Per limiti e verifica di capacità vedere il [registro servizi](external-services-register.md). |

Runner e Kinde HTTP privati, una versione attiva al 100%, `workers.dev` e preview disabilitati; tre cron, flag, pin e credenziali già predisposti. `LOGBOOK_PUBLIC_FITNESS_ADMISSION=enabled` configurata e riletta. I readback combinati strict e il rilascio sono riusciti; le invocazioni scheduled a coda vuota risultavano riuscite, non attestano un ciclo di cancellazione. Residui: token/scope Management effettivi, equivalenza delle chiavi senza esposizione, decrypt/enrollment tramite callback reale, marker foreground reale, reauth, consegna webhook, cancellazione e quote/CPU effettive. Non ripetere bootstrap o provisioning: rileggere il provider. Vedere [continuità essenziale](cloudflare-d1-recovery.md#continuità-essenziale-e-accettazione-finale).

Il Worker è già creato; il token amministrativo temporaneo e il secret di provisioning sono stati rimossi. Non eseguire `cloudflare-erasure-bootstrap.yml` su un Worker esistente. Per i normali aggiornamenti il runner precede il codice dipendente nella catena API (SEC-3): token Editor ordinario, `--keep-vars`, manifest senza trigger per preservare cron configurati, preflight/postflight strict di binding, flag, cron e isolamento. Fallimento = STOP, non nuova creazione o ampliamento IAM. Una futura risorsa assente richiede diagnosi e mandato separato; nessun D1 Write, DNS o billing impliciti.

La modalità runtime `production-lifecycle` collega un solo tick a ciascuno dei tre Cron Trigger: `*/2 * * * *` salute, `1-59/2 * * * *` account/provider, `17 * * * *` inattività. Una stringa non prevista non avvia lavoro; i due opt-in irreversibili, il pin e i lease preesistenti restano obbligatori. Non sommare tre pipeline nella stessa invocazione (limite Free di 50 query D1). Il ritmo è una configurazione iniziale da verificare rispetto a quote, backlog e CPU reali; nessun cron è inserito nel manifest di bootstrap. Cron e variabili sono già configurati: verificarli senza duplicare writer. La verifica di rilascio v2 richiede le tre lane, enrollment e cancellazione Kinde, `CF06_FOREGROUND_ACTIVITY_ENABLED=enabled` **solo sul Worker API** (writer dei marker di attività), binding D1 esatti, i secret della chiave dedicata corrente e due readback coerenti del controllo inattività su D1 applicativa (`enabled`, generazione monotona ≥2); i soli cron e flag non bastano. Il controllo è già stato portato a `enabled/2`; non ripetere la transizione. La configurazione non prova uguaglianza delle copie, scope Management, webhook reale o tick di erasure riusciti. La rotazione con chiave precedente resta un intervento separato. Per sospendere nuovi tick usare l'interruttore generale e verificare readback; per sospendere solo nuove decisioni di inattività usare il controllo D1 con incremento monotono della generazione, su mandato specifico. Una pausa non annulla effetti già committati o richieste provider in corso.

## Ricevuta consultabile senza sessione

L’avvio JSON consegna anche il digest della ricevuta. La PWA lo conserva con l’owner già verificato, prima di navigare, senza cancellare le ricevute precedenti. La verifica della ricevuta a sessione chiusa avvia la pulizia del solo archivio associato quando il Worker restituisce lo stesso digest su `complete`. Lo stato generico resta consultabile senza marker. Non conferisce il permesso di purgare un archivio. I controlli di sessione, guest e marker sono ripetuti sotto il lock di pulizia. La capacità resta nel cookie HttpOnly.

1. `POST /api/auth/kinde/deletion/start`, soltanto dopo conferma del proprietario e CSRF/sessione/rate gate, genera un token casuale di 32 byte per il **singolo tentativo**. Prima del redirect Kinde lo memorizza in due cookie `__Host-` Secure, HttpOnly, SameSite=Lax: prova OAuth di cinque minuti e ricevuta di 45 giorni. Non passa in query string, JavaScript, D1, log o risposta JSON.
   La PWA usa un POST vuoto con CSRF in header e `Accept: application/json`, riceve l’URL OAuth già vincolato dal Worker e naviga dopo aver verificato sessione, destinazione e durabilità dell’archivio. I consumatori della navigazione conservano il 303. I due cookie rimangono HttpOnly in entrambi i casi. La pagina di callback HTML offre il ritorno alla PWA e lo stato della ricevuta è richiesto esplicitamente, anche senza sessione.
2. Lo state OAuth nel D1 applicativo lega l'hash SHA-256 di quel token al session hash, UID ed epoch originari; il digest dello state è separato per generazione Recovery, senza nuove colonne. L'avvio richiede la prova privata della stessa generazione di AuthGate e il guard identità attivo. Il callback rifiuta un tentativo precedente anche dopo una riapertura con il nuovo pin; prima del token exchange e della conferma rivalida il registro. Un tentativo obsoleto scade senza generare intenti, deny o purge e richiede una nuova conferma. Il callback ri-autenticato consuma lo state monouso e inserisce **l'hash**, mai il token, nell'intento immutabile. Un secondo tentativo rinnova la prova OAuth di cinque minuti: una callback della scheda precedente non può usare la prova nuova. Le ricevute già emesse restano nel cookie HttpOnly, così una richiesta successiva non nasconde una capacità precedente. Anche se la risposta del callback si perde, il cookie della ricevuta era già nel browser.
3. `GET /api/auth/kinde/deletion/status` legge l'hash del cookie. Se il client invia il digest della ricevuta, seleziona quel token fra quelli conservati; senza digest usa la ricevuta più recente. Rifiuta esplicite origini esterne e `Sec-Fetch-Site` cross-site; può accettare i browser che omettono tali header per una lettura senza side effect, protetta da SameSite e dalla same-origin policy. Applica un rate gate **separato** da login/callback; **non richiede la sessione ormai disattivata**. Il risultato `no-store` espone soltanto `state` e un riferimento tecnico di 16 cifre esadecimali, più il timestamp per `complete`: nessun UID, email, target Kinde, dati salute o secret.

| Stato | Prova richiesta | Cosa NON prova |
|---|---|---|
| `recorded` | Intento immutabile nel D1 primario; principal ancora attivo | Non prova deny indipendente, accettazione o cancellazione |
| `processing` | Richiesta coerente, principal disabilitato e deny esatto nel registro Recovery indipendente | Non prova cancellazione sanitaria, delle chiavi o Kinde |
| `complete` | Completamento SQL immutabile, principal `deleted`, target cifrato ritirato e deny Recovery esatto | Non prova il purge di ogni browser offline né dei backup del provider |
| `404` o `503` | Credenziale non riconosciuta oppure prova indisponibile/incoerente | **Mai** interpretare come account cancellato o assente |

Il cookie dura al massimo 45 giorni per quel profilo browser: cancellazione cookie, profilo perso, nuovo dispositivo o oltre scadenza **non** consentono un recupero automatico. Le prove D1 non vanno eliminate per far apparire una ricevuta. In caso di stato non consultabile, conservare gli eventuali marker e ciphertext locali e contattare l'assistenza attraverso il processo Privacy, senza includere il token nella richiesta. La conservazione del cookie e delle prove D1 va sottoposta a verifica privacy/retention prima del GO. Una risposta generica senza il digest dell’avvio mostra lo stato senza autorizzare la pulizia del dispositivo.

## DELETE Kinde incerto: non inventare l'ACK

Il job scrive `present_at_ms` e `delete_started_at_ms` **prima** della chiamata Management. Se arriva il `DELETE` attestato, conserva `delete_acknowledged_at_ms`; con un successivo GET esatto `absent`, le prove di cancellazione applicativa e Recovery e il lease corrente, il trigger può emettere `complete`.

Se la chiamata DELETE restituisce timeout, 429, corpo incompleto o perde la risposta:

- il job conserva il target cifrato, l'intento, le fence e la sessione disabilitata; nessuna ricevuta terminale;
- un GET successivo che trova ancora l'identità può consentire un nuovo tentativo sotto lease/fence, dopo backoff;
- un GET esatto `absent` con `delete_started_at_ms` già presente produce `provider-reconciliation-required`, **non** un secondo DELETE e non `complete`. L'assenza può dipendere da una cancellazione avvenuta o da un intervento esterno, senza un ACK indipendente.

**Trigger webhook introdotti nella 0021 (app 0023):** Kinde documenta webhook `user.deleted` firmati come JWT `application/jwt` con chiave pubblica del tenant su `/.well-known/jwks`. L'ingresso `POST /api/auth/kinde/deletion/event` e il suo flag privato separato `CF06_KINDE_WEBHOOK_ENABLED=enabled` sono configurati in Production dal 11/12/2026; il collaudo di consegna reale resta distinto. Non registrare o cambiare un webhook senza inventario e GO specifico. L'ingresso autentica il JWT RS256 rispetto all'issuer configurato, controlla tipo, formato, età/timestamp dell'evento e associa l'esatto subject all'UID già derivato. Solo se il DELETE risulta precedentemente avviato per quello stesso owner disabilitato registra una prova SQL **immutabile**: UID, ID evento, orario firmato, hash del JWT; mai il token, subject, email o profilo in chiaro. Duplicati identici restituiscono 200 anche dopo risposta D1 persa; eventi estranei o anteriori vengono ignorati senza creare un account.

Il trigger SQL 0021 ammette questa prova firmata al posto dell'ACK HTTP mancante, **non** al posto dei vincoli di completamento esistenti. Il job deve rileggere Kinde con GET esatto `absent`, riverificare cancellazione applicativa/ADK, deny indipendente e generazione Recovery, lease ed epoch correnti. Se il webhook manca, è invalido o non è correlabile, resta `provider-reconciliation-required`; non esiste inserimento manuale di un falso ACK. La regressione sintetica attraversa il gateway e il Worker con JWT firmato, altro owner, token alterato, evento vecchio, duplicato, scrittura D1 con risposta persa e finalizzazione senza secondo DELETE. **La prova locale non certifica il comportamento dei webhook reali** né l'ordine o la consegna dei loro eventi: servirà un account sintetico autorizzato e inventariato. [Kinde webhook e firma](https://docs.kinde.com/integrate/webhooks/add-manage-webhooks/) · [Evento, retry e idempotenza](https://docs.kinde.com/integrate/webhooks/about-webhooks/).

**Procedura operativa sicura:** mantenere le lane in pausa prima di intervenire, preservare D1/Recovery e inventariare il solo owner autorizzato senza stampare subject/cookie/credenziali. Verificare slot webhook disponibile, destinazione HTTPS esatta, firma/JWKS del tenant, contatori dei fallimenti e disponibilità delle quote. Dopo aver riverificato sul provider lo schema applicativo effettivo e i trigger introdotti dalla `0021`, abilitare prima il flag sul Worker privato e **solo con GO separato** registrare su Kinde esclusivamente l'evento `user.deleted`; la semplice route pubblica è priva di effetto senza flag e firma valida. Non usare il vecchio Audit log Kinde Free, che non documenta la cancellazione, come ACK autonomo. Se webhook perso o scaduto, conservare lo stato non terminale. Dopo sette esiti non risolti l'evento cron del runner fallisce con `kinde-erasure-operator-required` e l'account viene ricontrollato ogni 6 ore: usare `residui` e poi `elimina` ([cancellazione ordinata](#cancellazione-ordinata-dal-titolare)), oppure l'assistenza con evidenza provider indipendente. Lo stesso errore, senza un residuo, indica un intento illeggibile da diagnosticare. [Audit Kinde](https://docs.kinde.com/manage-users/view-activity/view-audit-log/).

## Cancellazione ordinata dal titolare

**Stato 23/12/2026: 0030 applicata ([readback](https://github.com/gernotfound/logbook/actions/runs/51309101415)), Workflow distribuito, interruttore assente (nessun nuovo ordine possibile). Il 23/12 due residui di prova, già assenti da Kinde, sono stati eliminati con esito terminale verificato. Resta la prova del passo 5 con un’identità ancora presente su Kinde.** [Contratto](../../.agents/rules/account-cf06-erasure.md). Serve al PO per eliminare account e dati di altri utenti da Cloudflare, senza pagine nella PWA.

**Non eliminare utenti dalla dashboard Kinde:** Kinde deve essere l'ultima. Un'eliminazione manuale lascia dati cifrati e chiavi in D1 (un "residuo").

### Uso

Cloudflare → Workflows → `thelogbook-elimina-account` → avvio manuale, incollando una richiesta JSON. Il risultato compare nell'output dell'istanza.

| Richiesta | Effetto |
| --- | --- |
| `{"azione":"controlla","utente":"kp_…"}` | Sola lettura: stato, email mascherata, numero di documenti cifrati e richiesta già pronta con il codice. `utente` accetta l'ID Kinde o l'ID interno `k_…`, mai l'email. |
| `{"azione":"residui"}` | Sola lettura: account con dati ma assenti da Kinde, 16 per volta (`dopo` per continuare). |
| `{"azione":"elimina","utente":"…","codice":"…","motivo":"…"}` | Blocca subito l'accesso e programma l'eliminazione. Motivi: `richiesta-utente` (nessuna attesa), `violazione` e `altro` (7 giorni). Per i residui il motivo è automatico. |
| `{"azione":"annulla","utente":"…"}` | Prima dell'avvio: riapre l'accesso, nessun dato cancellato. Se l'account era già in cancellazione, annulla solo l'ordine: la decisione precedente resta valida. |
| `{"azione":"riprendi","utente":"…"}` | Segue di nuovo un'eliminazione già ordinata, se l'istanza si è fermata. |
| `{"azione":"registro"}` | Ultimi 100 ordini: motivo, date, esito. |

- Un account per avvio; una sola eliminazione in esecuzione alla volta. Il codice vale 30 minuti.
- **Avviso all'utente (PO 23/12/2026):** per `violazione` e `altro`, subito dopo l'ordine inviare a mano dalla casella privacy un'email con blocco, motivo, data prevista e possibilità di chiedere copia dei dati entro i 7 giorni. Il Workflow non invia email e mostra l'indirizzo solo mascherato: leggere quello completo in Kinde, senza modificare l'utente.
- **Richiesta di copia:** nessuno strumento del gestore esporta il diario. Usare `annulla` prima della scadenza, far esportare i dati all'utente dall'app, poi ripetere l'ordine: decorrono altri 7 giorni. Per dati non coperti dall'export vedere la [procedura diritti](../compliance/data-subject-rights-procedure.md).
- `eliminato` è l'unico esito che attesta la cancellazione completa: prova terminale SQL, principal `deleted`, nessun documento o target e deny Recovery esatto. `serve-verifica` lascia l'account bloccato: usare `riprendi`, poi diagnosticare.
- Terminare un'istanza non annulla l'ordine: usare `annulla`. Un ordine già avviato prosegue nelle lane pianificate.
- Input e output delle istanze restano visibili nella dashboard per la retention Workflows del piano. L'archivio durevole è il registro in D1.
- Se una D1 applicativa più vecchia venisse ricaricata, un ordine successivo alla copia non sarebbe presente: confrontare il registro prima di riaprire. Un account già avviato resta chiuso dal deny Recovery.

### Attivazione — ogni passo richiede un GO distinto

1. Merge. La catena di rilascio si ferma al controllo dello schema finché la 0030 non è applicata: è previsto.
2. Migrazione 0030 con `cloudflare-d1-production-migrations.yml`. Ricostruisce sei tabelle CF-06 conservandone le righe; il postflight verifica schema, sessioni e che nessun account chiuso abbia perso decisione o prova. Il codice precedente resta compatibile con il nuovo schema. Preferire un momento senza cancellazioni in corso.
3. Rilascio ordinario. Verificare che il token di deploy possa creare il Workflow; un rifiuto = STOP, senza ampliare IAM implicitamente. Rileggere Worker, cron, flag e Workflow.
4. `controlla` e `residui` (sola lettura), poi `CF06_OPERATOR_ERASURE_ENABLED=enabled` sul Worker runner.
5. Prova completa con un account fittizio del PO (`richiesta-utente`); solo dopo, i residui, uno alla volta con conferma del PO.
6. Rimuovere l'interruttore quando non serve.

## Custodia, rotazione e quote

- `KINDE_MANAGEMENT_CLIENT_ID` e `KINDE_MANAGEMENT_CLIENT_SECRET`: esclusivamente secret privati per il Worker scheduled, M2M `TheLogBook Account Lifecycle` separato dall'OAuth ordinario, scope esatti `read:users delete:users`; non mettere i valori in codice, GitHub, frontend, issue o log. La richiesta token avviene solo per un owner già eleggibile dopo cleanup applicativo. L'audience Management è `issuer + /api`; i permessi effettivi vengono verificati nel JWT RS256 (`iss`, `aud` unico, `azp`, `gty`, tempi e `scope` esatto), non inferiti dal parametro inviato o dalla risposta OAuth senza `scope`. Una risposta con scope esplicito divergente è rifiutata. Il JWKS del tenant è richiesto solo nel percorso provider: [contratto Management scopes](https://docs.kinde.com/developer-tools/kinde-api/about-m2m-scopes/) e [claim M2M](https://docs.kinde.com/machine-to-machine-applications/about-m2m/token-structure-and-claims-for-m2m-applications/).
- `KINDE_ERASURE_KEY_B64` e `KINDE_ERASURE_KEY_ID`: chiave corrente AES-256-GCM dedicata al solo riferimento cifrato del subject, separata dalla KEK sanitaria. Conservare la **stessa** chiave in custodia indipendente con prova di ripristino: un nuovo valore non decifra i target già memorizzati. Per una rotazione, mantenere il vecchio materiale **sia nel Worker Kinde HTTP sia nel Worker scheduled** come `KINDE_ERASURE_PREVIOUS_KEY_B64` e `KINDE_ERASURE_PREVIOUS_KEY_ID`: il login di un owner già registrato deve verificare il vecchio target, mentre i nuovi enrollment usano solo la chiave corrente. Il runtime accetta esclusivamente ID corrente o precedente e rifiuta combinazioni parziali, identiche o malformate. Non ritirare la chiave precedente finché **ogni** target di quel `key_id` è stato concluso e verificato, o mentre sono pendenti incidenti/restore. Non esiste re-encryption in-place dei target immutabili; per una seconda rotazione serve prima drenare la prima generazione.
- Un tick scheduled processa al massimo un owner; il percorso provider esegue al massimo un token exchange, un read JWKS bounded per la chiave e un GET e un DELETE Management e usa lease e backoff SQL per UID fino a un'ora (6 ore in attesa di riconciliazione). Il GET ricevuta fa una query primaria indicizzata e una prova Recovery quando necessario. Il test di scenario ha contato al massimo 45 query D1 nell'invocazione provider; **non** certifica righe fatturate, consumi reali, CPU o concorrenza provider.
- Cloudflare documenta **50 query D1 per invocazione Free** e blocco delle query al superamento dei limiti giornalieri di righe lette/scritte; Kinde restituisce 429 per frequenza/concorrenza e documenta `RateLimit-Reset`. Il job non deve ritentare in modo serrato una risposta incerta o riattivare account: preservare stato e riprendere solo con nuovo lease e prove. Prima del GO misurare piani, righe, budget per giorno, alert e preflight. Fonti: [D1 limits](https://developers.cloudflare.com/d1/platform/limits/), [Cloudflare quota enforcement](https://developers.cloudflare.com/changelog/product-group/developer-platform/8/), [Kinde rate limits](https://docs.kinde.com/developer-tools/kinde-api/api-rate-limits/).

## Verifiche e autorizzazioni ancora necessarie

La suite locale usa interi Worker, AuthGate, due SQLite indipendenti, OAuth firmato sintetico e simulate Management GET/DELETE: include perdita della callback, replay/seconda scheda, denial, logout, quota, chiavi diverse, uscita incerta e risposta terminale. I test non accedono a un tenant Kinde reale né a D1 Production e non sostituiscono la CI exact-SHA.

**Prima del collaudo distruttivo reale:** verificare inventario live, autorizzazione specifica per l'identità di prova, ledger/schema correnti delle due D1, trigger webhook 0021 e firma JWKS, stato del runner/flag/pin e binding, custodia delle chiavi già confermata e ricevute provider. Non ripetere provisioning, unseal o verifica SEC-1C per routine. Restano prova di consegna del webhook, criterio per evento mai ricevuto, lifecycle reale, retention tecnica e procedura di pausa/ripresa; la valutazione legale è separata. **Non eseguire una DELETE reale con il solo GO al codice.** Il frontend pubblico seleziona fitness dal cutover autorizzato del 12/12; le abilitazioni private e il rilascio non attestano un ciclo utente completo.
