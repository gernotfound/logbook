# CF-06 — Ricevuta account Kinde, recupero e preflight

**Ledger verificato il 04/12/2026 (checkpoint, non GO):** readback Cloudflare in sola lettura: D1 applicativa **23/23** (ultima `0023_guest_registration_recovery.sql`), Recovery **5/5**. Le migrazioni `0021`, `0022` e `0023` sono già presenti; non rieseguire workflow o verificatori storici come se fossero una nuova procedura. Dal 10/12 la Recovery è passata alla fase armed per la sola identità (vedere il [runbook](cf03-recovery-identity-rollout.md)); per qualunque azione futura ricontrollarla sul provider. Non ripetere unseal o pin. Nessuna autorizzazione a cron, webhook, enrollment, DELETE Kinde o cancellazioni Production deriva dal ledger. [Fonte operativa](current-guide.md) · [checklist #1063](https://github.com/gernotfound/logbook/issues/1063).

## Checkpoint storico di preflight (01/12/2026, T1; schema 21/5 superato)

Readback aggregato Production: un principal e una sessione non revocata,
zero `kinde_erasure_targets`, richieste o intenti di cancellazione;
Recovery separata `sealed` / generazione 1 e zero deny account.
Schema: 21 migrazioni app, 5 Recovery, entrambe D1 EU.
Il product owner ha chiarito che l'identità già presente era un test:
**non impone migrazione, enrollment o un blocco all'enforcement
Recovery identity-only**. Non comporta tuttavia permesso di eliminarla
o azzerare dati Production. La cancellazione account per i futuri
utenti necessita comunque prova Kinde verificata e enrollment cifrato
sotto keyring recuperabile prima del GO CF-06.
Per binding Kinde/AuthGate e flag Recovery usare
[piano CF-03/08](cf03-recovery-identity-rollout.md), non ancora attivato al checkpoint storico qui descritto; dal 10/12 Recovery armata per l'identità.


**Lifecycle non attivato integralmente in Production.** Questo documento riguarda la cancellazione completa dell'account; revoca dei soli dati salute, esportazione e pulizia del dispositivo sono operazioni distinte. Contratto normativo: [CF-06](../../.agents/rules/account-cf06-erasure.md). Registro servizi: [inventario](external-services-register.md).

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
2. **Schema Production, controllo corrente (readback 04/12: app 23 / Recovery 5):**
   verificare nuovamente su D1 applicativa Production identità UUID, ledger
   ordinato fino alla `0023_guest_registration_recovery.sql`, trigger e schema
   CF-06 della `0021`, oltre al bookmark e alla D1 Recovery separata.
   La `0022` è stata applicata dal [workflow storico #46988425724](https://github.com/gernotfound/logbook/actions/runs/46988425724), la `0023` da [workflow SQL autorizzato](https://github.com/gernotfound/logbook/actions/runs/47307825335): **non ripeterli**.
   Gli script `verify-cf06-d1-migration.mjs` e `verify-cf03-0022-d1-migration.mjs`
   attestano soltanto i rispettivi checkpoint precedenti, **non** il ledger 23.
   Prima di una nuova operazione utilizzare solo letture e il verificatore
   corrispondente all'esatta versione e al target; un preflight non impiega il
   token `CLOUDFLARE_D1_API_TOKEN` abilitato alla scrittura. Drift, provider
   indisponibile o prova insufficiente: **STOP**, senza nuovi SQL, reset o
   riparazioni manuali. Nessun ledger apre Recovery, cron, webhook, route o
   cancellazione account.
3. **Prontezza dei Worker e dei provider:** dopo la migrazione controllare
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
   autorizzate; disabilitare eventuali trigger/permessi temporanei, sigillare
   Recovery solo secondo il protocollo monotono, verificare le due D1 e
   i Worker, conservare nella PR/issue le prove con SHA, run, readback e data
   secondo la [guida operativa](current-guide.md#dove-conservare-le-prove),
   quindi aggiornare [cancellazione account (#1063)](https://github.com/gernotfound/logbook/issues/1063).

**Checkpoint storico del 30/11/2026 (schema 21/5 superato dalla 0022 del 02/12), dopo il
[workflow #46453035339](https://github.com/gernotfound/logbook/actions/runs/46453035339):**
schema 0021 applicato e riletto (app 21/Recovery 5), Recovery `sealed`/1,
un principal preesistente invariato e nessuna cancellazione registrata.
Worker account runner non distribuito; binding/flag erasure Kinde,
credenziali Management M2M e webhook ancora non attivati. È quindi
**STOP alla fase 3**, non un invito a richiedere nuovamente login.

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
| D1 | Readback 11/12: app 23/23, Recovery 5/5, controllo inattività portato su mandato esplicito PO da `paused/1` a `enabled/2` mediante aggiornamento condizionale della sola riga singleton e rilettura indipendente (una riga modificata); Recovery `open/2` invariata, zero marker, target, intenti account e job salute al preflight. Nessun dato account o salute cancellato. |
| Piano | Cloudflare Workers/D1 Free e Kinde Free confermati nelle rispettive console. Nessuna sottoscrizione aggiuntiva. Per limiti e verifica di capacità vedere il [registro servizi](external-services-register.md). |

Il runner e Kinde HTTP risultavano privati, con una versione attiva ciascuno al 100%, `workers.dev` e preview disabilitati. Non ripetere bootstrap, generazione della chiave, installazione delle credenziali, registrazione del webhook, callback, flag enrollment/foreground, policy D1 o cron: rileggere prima lo stato dei provider. Non sono stati verificati token Management effettivi, uguaglianza dei valori installati, decrypt end-to-end, enrollment mediante callback OAuth reale, marker foreground reale, reauth, consegna reale del webhook o cancellazione end-to-end. Readback dell'11/12 alle 01:25 CET: scheduler account `lease_epoch=8`, `lease_until_ms=0`; checkpoint inattività `lease_epoch=1`, lease rilasciato, generazioni policy/Recovery entrambe 2; zero marker/target/intenti/job salute. Avanzamenti osservati, non prova del tick salute, chiamate Management, consumo CPU o completamento erasure. Nessuna DELETE di prova o apertura fitness. L'11/12 sono stati aggiunti esclusivamente i tre flag mancanti su AuthGate, API e Kinde HTTP tramite PATCH delle impostazioni con ereditarietà dei binding dalla versione attiva (anche ultima), verificando prima/dopo l'inventario completo, una sola versione distribuita al 100% e l'isolamento workers.dev/preview. Non ripetere l'attivazione. La variabile repository GitHub `LOGBOOK_PUBLIC_FITNESS_ADMISSION=enabled` è stata impostata dal PO e riletta nella console Actions l'11/12/2026. Il successivo readback Cloudflare conferma gli inventari attesi dei quattro Worker stabili al 100%, tre cron sul runner, nessun dominio privato o Workers Route nella zona canonica, Recovery `open/2` e inattività `enabled/2` invariati prima e dopo il controllo. Il riscontro via connettore è stato seguito dall'esecuzione riuscita del verificatore strict con credenziali indipendenti e pin firmato (`armed (recovery-d1-and-workers)`), sul main identity-only; la catena API/Kinde/frontend si è conclusa con successo. Il readback non prova il cutover fitness. Il ledger applicativo 23/23 e Recovery 5/5 e gli oggetti DDL corrispondenti alle migrazioni sono stati riconfermati l'11/12. Le invocazioni scheduled a coda vuota risultano riuscite; il margine CPU durante un'erasure reale, le scritture funzionali e le prove provider rimangono da attestare. Vedere [continuità essenziale](cloudflare-d1-recovery.md#continuità-essenziale-prima-del-cutover) per i gate prima di C; il rilascio candidato richiede la CI exact-SHA e il cutover coordinato. Non dichiarare fitness pubblicato o lifecycle completo dal solo readback. La registrazione webhook non sostituisce la prova di ricevuta e non autorizza la cancellazione.

**Provisioning concluso 10/12/2026:** il [workflow #48504843996](https://github.com/gernotfound/logbook/actions/runs/48504843996) ha creato il Worker `thelogbook-cf06-health-erasure-isolated`; il postflight CI è fallito, ma il readback indipendente Cloudflare ha verificato la versione distribuita al 100%, i soli due binding D1 attesi, assenza di route/domain, cron, flag e segreti, `workers.dev`/preview disattivati. Token amministrativo dedicato e secret GitHub successivamente rimossi e riletti; ambiente protetto conservato. Non ripetere il provisioning. Il controllo combinato legge il runner in fase `inert` o quando si richiede ammissione fitness v2; in fase `armed` identity-only verificare il runner dormiente separatamente prima del lifecycle. Una lettura fallita non richiede una nuova creazione. Questo checkpoint descrive il bootstrap iniziale, prima dell'installazione dei segreti sopra; non è un censimento live.

Il workflow manuale `cloudflare-erasure-bootstrap.yml` prepara una sola volta il Worker privato **assente**, sullo SHA esatto di `main` già verificato. Richiede preflight read-only integrale della baseline D1 sigillata e crea il Worker senza credenziali runtime, flag, cron, route o preview. [Cloudflare distingue Workers Admin per creare e Workers Editor per aggiornare](https://developers.cloudflare.com/workers/authorization/workers/): non ampliare il token ordinario `CLOUDFLARE_API_TOKEN`. Predisporre, con autorizzazione specifica, una credenziale account dedicata al provisioning con solo ruolo Workers Admin al product scope e scadenza breve; nessun ruolo D1 Write, DNS o billing. Inserirla **solo** come environment secret `CLOUDFLARE_WORKER_PROVISION_TOKEN` nell'environment GitHub `cloudflare-worker-provisioning` (limitato al branch protetto `main`, senza tag, approvazione operatore configurata). Non crearla come repository secret. Solo il passo deploy del workflow manuale la riceve; i readback usano i token Read già esistenti. Non eseguire il bootstrap su un Worker esistente. Dopo successo e readback, revocare la credenziale dedicata e rimuovere il secret dell'environment con il mandato specifico, lasciando invariato il token ordinario. Se il provisioning ha esito incerto, rileggere il provider prima di qualsiasi tentativo; non sostituire né cancellare un Worker esistente. L'avvio non abilita la cancellazione; le successive configurazioni e gli aggiornamenti di codice del Worker esistente seguono i gate e i permessi ordinari, senza riutilizzare privilegi di creazione. Il candidato SEC-3 integra l'aggiornamento del runner già attivo nella catena API, prima del codice dipendente, solo con admission v2 configurata, schema esatto, pin e preflight strict dei Worker esistenti. Usa il token ordinario Editor, `--keep-vars` e il manifest senza `triggers` (i cron esistenti non vengono riconciliati); il postflight verifica di nuovo binding, flag, cron e isolamento. Non ripetere bootstrap o provisioning. Un fallimento blocca la catena, non autorizza creazione o modifiche ai permessi.

La modalità runtime `production-lifecycle` collega un solo tick a ciascuno dei tre Cron Trigger: `*/2 * * * *` salute, `1-59/2 * * * *` account/provider, `17 * * * *` inattività. Una stringa non prevista non avvia lavoro; i due opt-in irreversibili, il pin e i lease preesistenti restano obbligatori. Non sommare tre pipeline nella stessa invocazione (limite Free di 50 query D1). Il ritmo è una configurazione iniziale da verificare rispetto a quote, backlog e CPU reali; nessun cron è inserito nel manifest di bootstrap. Prima dell'attivazione, approvare gestione dei cron e variabili del Worker senza duplicare writer. La verifica di rilascio v2 richiede le tre lane, enrollment e cancellazione Kinde, `CF06_FOREGROUND_ACTIVITY_ENABLED=enabled` **solo sul Worker API** (writer dei marker di attività), binding D1 esatti, i secret della chiave dedicata corrente e due readback coerenti del controllo inattività su D1 applicativa (`enabled`, generazione monotona ≥2); i soli cron e flag non bastano. Il passaggio da `paused/1` richiede permesso specifico di scrittura Production e deve avvenire nella finestra coordinata dopo Recovery, senza attivare cancellazioni di prova; non prova uguaglianza delle copie, scope Management, webhook reale o tick riusciti. La rotazione con chiave precedente resta un intervento separato. Per sospendere nuovi tick usare l'interruttore generale e verificare readback; per sospendere solo nuove decisioni di inattività usare il controllo D1 con incremento monotono della generazione, su mandato specifico. Una pausa non annulla effetti già committati o richieste provider in corso.

## Ricevuta consultabile senza sessione

Nel candidato fitness, l’avvio JSON consegna anche il digest della ricevuta. La PWA lo conserva con l’owner già verificato, prima di navigare. La verifica della ricevuta a sessione chiusa avvia la pulizia dell’archivio solo quando il Worker restituisce lo stesso digest su `complete`. Lo stato generico resta consultabile senza marker. Non conferisce il permesso di purgare un archivio. I controlli di sessione, guest e marker sono ripetuti sotto il lock di pulizia. La capacità resta nel cookie HttpOnly.

1. `POST /api/auth/kinde/deletion/start`, soltanto dopo conferma del proprietario e CSRF/sessione/rate gate, genera un token casuale di 32 byte per il **singolo tentativo**. Prima del redirect Kinde lo memorizza in due cookie `__Host-` Secure, HttpOnly, SameSite=Lax: prova OAuth di cinque minuti e ricevuta di 45 giorni. Non passa in query string, JavaScript, D1, log o risposta JSON.
   Il candidato PWA usa un POST vuoto con CSRF in header e `Accept: application/json`, riceve l’URL OAuth già vincolato dal Worker e naviga dopo aver verificato sessione, destinazione e durabilità dell’archivio. I consumatori della navigazione conservano il 303. I due cookie rimangono HttpOnly in entrambi i casi. La pagina di callback HTML offre il ritorno alla PWA e lo stato della ricevuta è richiesto esplicitamente, anche senza sessione.
2. Lo state OAuth nel D1 applicativo lega l'hash SHA-256 di quel token al session hash, UID ed epoch originari; il digest dello state è separato per generazione Recovery, senza nuove colonne. L'avvio richiede la prova privata della stessa generazione di AuthGate e il guard identità attivo. Il callback rifiuta un tentativo precedente anche dopo una riapertura con il nuovo pin; prima del token exchange e della conferma rivalida il registro. Un tentativo obsoleto scade senza generare intenti, deny o purge e richiede una nuova conferma. Il callback ri-autenticato consuma lo state monouso e inserisce **l'hash**, mai il token, nell'intento immutabile. Un secondo tentativo rinnova il token: una callback della scheda precedente non può usare la prova nuova. Anche se la risposta del callback si perde, il cookie della ricevuta era già nel browser.
3. `GET /api/auth/kinde/deletion/status` legge solo l'hash del cookie. Rifiuta esplicite origini esterne e `Sec-Fetch-Site` cross-site; può accettare i browser che omettono tali header per una lettura senza side effect, protetta da SameSite e dalla same-origin policy. Applica un rate gate **separato** da login/callback; **non richiede la sessione ormai disattivata**. Il risultato `no-store` espone soltanto `state` e un riferimento tecnico di 16 cifre esadecimali, più il timestamp per `complete`: nessun UID, email, target Kinde, dati salute o secret.

| Stato | Prova richiesta | Cosa NON prova |
|---|---|---|
| `recorded` | Intento immutabile nel D1 primario; principal ancora attivo | Non prova deny indipendente, accettazione o cancellazione |
| `processing` | Richiesta coerente, principal disabilitato e deny esatto nel registro Recovery indipendente | Non prova cancellazione sanitaria, delle chiavi o Kinde |
| `complete` | Completamento SQL immutabile, principal `deleted`, target cifrato ritirato e deny Recovery esatto | Non prova il purge di ogni browser offline né dei backup del provider |
| `404` o `503` | Credenziale non riconosciuta oppure prova indisponibile/incoerente | **Mai** interpretare come account cancellato o assente |

Il cookie dura al massimo 45 giorni per quel profilo browser: cancellazione cookie, profilo perso, nuovo dispositivo o oltre scadenza **non** consentono un recupero automatico. Le prove D1 non vanno eliminate per far apparire una ricevuta. In caso di stato non consultabile, conservare gli eventuali marker e ciphertext locali e contattare l'assistenza attraverso il processo Privacy, senza includere il token nella richiesta. La conservazione del cookie e delle prove D1 va sottoposta a verifica privacy/retention prima del GO. La PWA pubblica resta fuori dal flusso di cancellazione. Nel candidato, una risposta generica senza il digest dell’avvio mostra lo stato senza autorizzare la pulizia del dispositivo.

## DELETE Kinde incerto: non inventare l'ACK

Il job scrive `present_at_ms` e `delete_started_at_ms` **prima** della chiamata Management. Se arriva il `DELETE` attestato, conserva `delete_acknowledged_at_ms`; con un successivo GET esatto `absent`, le prove di cancellazione applicativa e Recovery e il lease corrente, il trigger può emettere `complete`.

Se la chiamata DELETE restituisce timeout, 429, corpo incompleto o perde la risposta:

- il job conserva il target cifrato, l'intento, le fence e la sessione disabilitata; nessuna ricevuta terminale;
- un GET successivo che trova ancora l'identità può consentire un nuovo tentativo sotto lease/fence, dopo backoff;
- un GET esatto `absent` con `delete_started_at_ms` già presente produce `provider-reconciliation-required`, **non** un secondo DELETE e non `complete`. L'assenza può dipendere da una cancellazione avvenuta o da un intervento esterno, senza un ACK indipendente.

**Trigger webhook introdotti nella 0021 (app 0023):** Kinde documenta webhook `user.deleted` firmati come JWT `application/jwt` con chiave pubblica del tenant su `/.well-known/jwks`. L'ingresso `POST /api/auth/kinde/deletion/event` e il suo flag privato separato `CF06_KINDE_WEBHOOK_ENABLED=enabled` sono configurati in Production dal 11/12/2026; il collaudo di consegna reale resta distinto. Non registrare o cambiare un webhook senza inventario e GO specifico. L'ingresso autentica il JWT RS256 rispetto all'issuer configurato, controlla tipo, formato, età/timestamp dell'evento e associa l'esatto subject all'UID già derivato. Solo se il DELETE risulta precedentemente avviato per quello stesso owner disabilitato registra una prova SQL **immutabile**: UID, ID evento, orario firmato, hash del JWT; mai il token, subject, email o profilo in chiaro. Duplicati identici restituiscono 200 anche dopo risposta D1 persa; eventi estranei o anteriori vengono ignorati senza creare un account.

Il trigger SQL 0021 ammette questa prova firmata al posto dell'ACK HTTP mancante, **non** al posto dei vincoli di completamento esistenti. Il job deve rileggere Kinde con GET esatto `absent`, riverificare cancellazione applicativa/ADK, deny indipendente e generazione Recovery, lease ed epoch correnti. Se il webhook manca, è invalido o non è correlabile, resta `provider-reconciliation-required`; non esiste inserimento manuale di un falso ACK. La regressione sintetica attraversa il gateway e il Worker con JWT firmato, altro owner, token alterato, evento vecchio, duplicato, scrittura D1 con risposta persa e finalizzazione senza secondo DELETE. **La prova locale non certifica il comportamento dei webhook reali** né l'ordine o la consegna dei loro eventi: servirà un account sintetico autorizzato e inventariato. [Kinde webhook e firma](https://docs.kinde.com/integrate/webhooks/add-manage-webhooks/) · [Evento, retry e idempotenza](https://docs.kinde.com/integrate/webhooks/about-webhooks/).

**Procedura operativa sicura:** mantenere le lane in pausa prima di intervenire, preservare D1/Recovery e inventariare il solo owner autorizzato senza stampare subject/cookie/credenziali. Verificare slot webhook disponibile, destinazione HTTPS esatta, firma/JWKS del tenant, contatori dei fallimenti e disponibilità delle quote. Dopo aver riverificato sul provider lo schema applicativo effettivo (readback 04/12: `0023`) e i trigger introdotti dalla `0021`, abilitare prima il flag sul Worker privato e **solo con GO separato** registrare su Kinde esclusivamente l'evento `user.deleted`; la semplice route pubblica è priva di effetto senza flag e firma valida. Non usare il vecchio Audit log Kinde Free, che non documenta la cancellazione, come ACK autonomo. Se webhook perso o scaduto, conservare lo stato non terminale e ricorrere all'assistenza con evidenza provider indipendente. [Audit Kinde](https://docs.kinde.com/manage-users/view-activity/view-audit-log/).

## Custodia, rotazione e quote

- `KINDE_MANAGEMENT_CLIENT_ID` e `KINDE_MANAGEMENT_CLIENT_SECRET`: esclusivamente secret privati per il Worker scheduled, M2M `TheLogBook Account Lifecycle` separato dall'OAuth ordinario, scope esatti `read:users delete:users`; non mettere i valori in codice, GitHub, frontend, issue o log. La richiesta token avviene solo per un owner già eleggibile dopo cleanup applicativo. L'audience Management è `issuer + /api`; i permessi effettivi vengono verificati nel JWT RS256 (`iss`, `aud` unico, `azp`, `gty`, tempi e `scope` esatto), non inferiti dal parametro inviato o dalla risposta OAuth senza `scope`. Una risposta con scope esplicito divergente è rifiutata. Il JWKS del tenant è richiesto solo nel percorso provider: [contratto Management scopes](https://docs.kinde.com/developer-tools/kinde-api/about-m2m-scopes/) e [claim M2M](https://docs.kinde.com/machine-to-machine-applications/about-m2m/token-structure-and-claims-for-m2m-applications/).
- `KINDE_ERASURE_KEY_B64` e `KINDE_ERASURE_KEY_ID`: chiave corrente AES-256-GCM dedicata al solo riferimento cifrato del subject, separata dalla KEK sanitaria. Conservare la **stessa** chiave in custodia indipendente con prova di ripristino: un nuovo valore non decifra i target già memorizzati. Per una rotazione, mantenere il vecchio materiale **sia nel Worker Kinde HTTP sia nel Worker scheduled** come `KINDE_ERASURE_PREVIOUS_KEY_B64` e `KINDE_ERASURE_PREVIOUS_KEY_ID`: il login di un owner già registrato deve verificare il vecchio target, mentre i nuovi enrollment usano solo la chiave corrente. Il runtime accetta esclusivamente ID corrente o precedente e rifiuta combinazioni parziali, identiche o malformate. Non ritirare la chiave precedente finché **ogni** target di quel `key_id` è stato concluso e verificato, o mentre sono pendenti incidenti/restore. Non esiste re-encryption in-place dei target immutabili; per una seconda rotazione serve prima drenare la prima generazione.
- Un tick scheduled processa al massimo un owner; il percorso provider esegue al massimo un token exchange, un read JWKS bounded per la chiave e un GET e un DELETE Management e usa lease e backoff SQL per UID fino a un'ora. Il GET ricevuta fa una query primaria indicizzata e una prova Recovery quando necessario. Il test di scenario ha contato al massimo 45 query D1 nell'invocazione provider; **non** certifica righe fatturate, consumi reali, CPU o concorrenza provider.
- Cloudflare documenta **50 query D1 per invocazione Free** e blocco delle query al superamento dei limiti giornalieri di righe lette/scritte; Kinde restituisce 429 per frequenza/concorrenza e documenta `RateLimit-Reset`. Il job non deve ritentare in modo serrato una risposta incerta o riattivare account: preservare stato e riprendere solo con nuovo lease e prove. Prima del GO misurare piani, righe, budget per giorno, alert e preflight. Fonti: [D1 limits](https://developers.cloudflare.com/d1/platform/limits/), [Cloudflare quota enforcement](https://developers.cloudflare.com/changelog/product-group/developer-platform/8/), [Kinde rate limits](https://docs.kinde.com/developer-tools/kinde-api/api-rate-limits/).

## Verifiche e autorizzazioni ancora necessarie

La suite locale usa interi Worker, AuthGate, due SQLite indipendenti, OAuth firmato sintetico e simulate Management GET/DELETE: include perdita della callback, replay/seconda scheda, denial, logout, quota, chiavi diverse, uscita incerta e risposta terminale. I test non accedono a un tenant Kinde reale né a D1 Production e non sostituiscono la CI exact-SHA.

Prima di abilitare la cancellazione Production: inventario live e consenso specifico per l'identità di prova, conferma del ledger D1 applicativa/Recovery **effettivo** (readback 04/12: **23/5**) e dei trigger webhook introdotti nella `0021`, verifica slot/registrazione webhook e JWKS, attivazione controllata di Recovery/flag/secret con permessi minimi, prova della chiave in custodia, criterio per webhook mai ricevuto, regole privacy/DPA/retention, smoke E2E e rollback/procedura di supporto. **Non eseguire una DELETE reale con il solo GO al codice.** Il frontend pubblico resta identity-only, e una route raggiungibile ma chiusa dal flag non equivale a una funzionalità utente disponibile.
