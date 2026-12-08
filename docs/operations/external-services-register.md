# Registro dei servizi esterni — inventario e readback storici TheLogBook

**Decisione PO 06/12/2026 — perimetro corrente:** rollback storico D1 completo/selettivo ritirato, inclusi replay post-bookmark e barriera specifica. Le prove e indicazioni datate relative al ripristino rimangono storiche, non lavori da riprendere. Restano protezioni indipendenti, custodia KEK, continuità essenziale e gate fitness. Fonte: [CF-08](cloudflare-d1-recovery.md) e [#1063](https://github.com/gernotfound/logbook/issues/1063).

**Stato Vercel aggiornato al 08/12/2026:** il PO ha eliminato il progetto `logbook` (`gnfcreator`). Il readback tramite Vercel sull'ID precedentemente verificato `prj_5X9gQKN1vBmSKNuB7to2OwYCaNGV` restituisce **404 `not_found` / `Project not found`**. La precedente lettura dello stesso giorno, che mostrava il progetto esistente e deployment Production `READY` storici con tentativi Git `BLOCKED`, è **anteriore alla cancellazione**. Non trattare tali deployment come recuperabili né come rollback. Il readback 404 non dimostra retention/cancellazione di log/copie, revoca dei service account Firebase esterni o pulizia di callback OAuth/allowlist di terzi.

**Repository (PR #1726 integrata):** nessuna Function `api/*.ts` o cron Vercel rimane su `main`; `vercel.json` e l'output fittizio sono rimossi, mentre la CI verifica l'assenza di configurazioni, Function e cron legacy. Nessun provider Vercel è attivo. Firebase Auth/Firestore/App Check, Rules e CI legacy, Kinde/Workers/D1 e KEK Cloudflare richiedono inventari e gate distinti. Nessuna dismissione Firebase o apertura fitness è implicita.

**CF-09 su `main` (PR #1727, 08/12/2026):** ritirato il lettore Firestore del solo catalogo globale in favore dell'adapter statico first-party già verificato per digest/timeout. La sezione storica che cita `firestoreCatalogAdapter.ts` rimane prova datata, non uno stato attuale del codice. Non prova pubblicazione degli asset Static Assets né ritiro di Firestore per root, consensi o Rules.

> **Registro di evidenze e decisioni dei fornitori, non inventario live.** I checkpoint rimangono datati; il rilascio/ledger più recente verificato è nella [guida corrente](current-guide.md) e il lavoro residuo nella [#1063](https://github.com/gernotfound/logbook/issues/1063). Una configurazione precedente al fresh start o alla `0023` non va riutilizzata per operare. La provenienza è mantenuta nelle PR/run e nel [registro Cloudflare](cloudflare-current-state.md); non duplicare ogni aggiornamento in tutti e tre i documenti.


## CF-05 / CF-08 — custodia della chiave, 05/12/2026

Il proprietario ha confermato che la copia riservata della KEK è accessibile anche in assenza di Cloudflare e ha **successivamente dichiarato di averne verificato personalmente, più volte, la correttezza rispetto alla KEK Production**. **Decisione PO: non ripetere SEC-1C per routine, non creare un altro token o richiedere la chiave.** La dichiarazione viene accettata operativamente come attestazione del custode, senza sostituire una prova live indipendente non osservata dagli agenti. Il readback Cloudflare conferma il binding `secret_text`, non il valore; non sono stati acquisiti chiave o impronte. La D1 applicativa non conteneva ADK, documenti fitness o ricevute e Recovery era sigillata alla generazione 1 nel checkpoint pertinente: questi **altri gate** non risultano risolti dalla verifica della KEK. [Registro canonico, limiti e condizioni di riapertura](cloudflare-d1-recovery.md#primo-campione-e-custodia).

**Checkpoint storico CF-09 (03/12/2026):** rilascio documentale [#1657](https://github.com/gernotfound/logbook/pull/1657), frontend Static Assets con smoke e ledger allora **22/5**. Dettagli verificabili nel [checkpoint CF-09 conservato](cloudflare-current-state.md#cf-09--contesto-allineato-e-static-assets-28950-readback-03122026). Superato dal rilascio/ledger descritti nella guida corrente; nessun GO fitness era derivato dal rilascio.

## CF-03 — schema D1 applicativa Production dopo la 0022 (readback 03/12/2026)

**Readback storico 03/12/2026, superato dalla `0023`:** le D1 mostravano **22/5** dopo la [PR schema #1656](https://github.com/gernotfound/logbook/pull/1656) e il [workflow #46988425724](https://github.com/gernotfound/logbook/actions/runs/46988425724). Il callback witness della [#1655](https://github.com/gernotfound/logbook/pull/1655) non era ancora integrato **in quel checkpoint**. Le prove dettagliate e i limiti sono nel [quadro storico CF-03](cloudflare-current-state.md#cf-03--schema-d1-production-0022-e-callback-guest-oauth-checkpoint-precedente-al-merge-1657-03122026); oggi non eseguire nuovamente la `0022`. I successivi capitoli conservano osservazioni alla rispettiva data, anche se usano «attuale» o «corrente».

---

## HOST-1 — DNSSEC Cloudflare pending, attivazione Production (02/12/2026)

**Readback provider dopo GO mirato del proprietario:** un solo PATCH sulla zona Cloudflare `thelogbook.me` del 02/12/2026 alle **11:02:50 UTC** per abilitare la firma DNSSEC. La risposta Cloudflare e GET successivi confermano **`status=pending`**, `Key Tag=2371`, `Algorithm=13`, `Digest Type=2` e DS SHA-256 corrispondente; Key Tag/digest ricalcolati indipendentemente dalla DNSKEY pubblica. Zona `active`, piano **Free**, NS `melany.ns.cloudflare.com` / `santino.ns.cloudflare.com`, 11 record DNS incluso routing IONOS, HTTPS/HSTS invariati. [Checkpoint dettagliato](cloudflare-current-state.md#host-1--dnssec-firma-cloudflare-abilitata-ds-al-parent-ancora-da-pubblicare-02122026).

**Parent/registrar distinto:** [DNS.Tools](https://dns.tools/dnssec/thelogbook.me) ha osservato **nessun DS** presso il parent `.me` alle 09:38 UTC (NSEC3 opt-out); una successiva interrogazione di Google Public DNS ha confermato DS parent assente e record DNSKEY/RRSIG pubblici validi sui RRset campionati (A, MX, CNAME DKIM), oltre al CDS coerente con Cloudflare. La catena DNSSEC non è ancora completa e va ricontrollata al GO IONOS. IONOS non ha ricevuto da questo intervento alcuna richiesta di creazione DS. La sua risposta successiva conferma presa in carico richieste tramite assistenza telefonica/email 24/7 e escalation al reparto competente, **entro 48 ore in condizioni ordinarie**, senza garanzia di ripristino o canale DNSSEC speciale. **Domain Guard e costi ancora non verificati**; richiesta mirata inviata a IONOS il 02/12/2026 alle 12:17 locali e verificata in Gmail Inviati, risposta ancora assente al checkpoint. Nessuna disattivazione Domain Guard, cambio NS/DNS, acquisto, modifica dati app o merge derivante da questo GO.

**Prossimi gate:** leggere di nuovo parent/child e DS generato (possibile CDS/CDNSKEY), chiarire contratto/costi e recovery; richiedere **autorizzazione separata** per l'invio a IONOS del DS/DNSKEY e sua pubblicazione; controllare validazione DNSSEC, sito/HTTPS/login/posta dopo l'intervento. Non disabilitare Cloudflare DNSSEC mentre un DS parent eventualmente pubblicato è ancora in cache. Il precedente checkpoint qui sotto è storico e descrive la configurazione prima del PATCH. [Procedura](cloudflare-workers-migration.md#host-1--dnssec-cloudflare-firmato-in-attesa-del-ds-ionos-02122026).

---

## HOST-1 — riscontro IONOS DNSSEC con nameserver esterni (02/12/2026)

**Supporto IONOS, comunicazione riferita dal product owner il 02/12/2026:** compatibilità `.me` e procedura manuale di record DS con nameserver esterni confermate come percorso disponibile. La richiesta richiederà `Key Tag`, algoritmo DS, digest type e digest, oltre a `Flags`, `Protocol`, algoritmo e chiave pubblica DNSKEY generati da Cloudflare. IONOS non certifica DS già presenti al registro e non garantisce tempi per inserimento/rimozione; indica possibili ore di propagazione. Domain Guard, solo se attivo, va valutato con permesso specifico prima di un'eventuale disattivazione; non è autorizzato alcun upgrade DNS Pro, acquisto o cambio NS. La risposta non prova che l'inserimento DS sia stato richiesto o eseguito.

**Cloudflare GET indipendente il 02/12/2026, prima dell'attivazione DNSSEC:** `thelogbook.me` zona `active`, `DNSSEC=disabled`, `Always Use HTTPS=on`, HSTS `enabled=true` `max_age=2592000` senza subdomains/preload, certificati advanced/universal `active`. Nessun cambio al dominio, alla posta o ai provider. Rimangono da attestare DS al registro `.me`, stato Domain Guard e tempi di recovery concordati; futura attivazione richiede GO separati. [Quadro attuale](cloudflare-current-state.md#host-1--riscontro-ionos-dnssec-con-nameserver-esterni-02122026) · [guida IONOS](https://www.ionos.it/aiuto/domini/utilizzare-un-proprio-name-server/dnssec-con-name-server-esterni/).

---
## HOST-1 — HSTS abilitato su Cloudflare (01/12/2026)

**Modifica Production specificamente autorizzata e postflight esterno verificato:** il proprietario ha richiesto «facciamolo» sull'attivazione graduale di HSTS. Cloudflare `security_header` è stato modificato con PATCH dopo il preflight HTTPS/certificati e letto nuovamente tramite GET: `strict_transport_security.enabled=true`, `max_age=2592000` (30 giorni), `include_subdomains=false`, `preload=false`, `nosniff=false`. Alle **17:17:39 UTC del 01/12/2026** un [controllo HTTP esterno](https://api.hackertarget.com/httpheaders/?q=http%3A%2F%2Fthelogbook.me%2F%3Ftab%3Dtraining) ha osservato `http://thelogbook.me/?tab=training` → **301** verso `https://thelogbook.me/?tab=training` e **200 OK** HTTPS finale con `Strict-Transport-Security: max-age=2592000`; né `includeSubDomains` né `preload` presenti nell'header. **Provider e consegna dell'header sono verificati**; non sono stati verificati con questo controllo Safari/iPhone reale, comportamento futuro o certificato con catena analizzata. **DNSSEC risultava disabilitato al checkpoint HSTS del 01/12; il 02/12 è passato a `pending` dopo il GO mirato, come documentato sopra**; DNS/NS, MX, certificati, billing, Worker, D1 e sessioni non sono stati modificati. [Stato](cloudflare-current-state.md#host-1--hsts-production-attivato-il-01122026) · [runbook e recovery](cloudflare-workers-migration.md#host-1--hsts-attivato-checklist-di-verifica-e-recupero-01122026) · [stato operativo HOST-1](cloudflare-current-state.md). Il checkpoint sottostante («senza scritture») è precedente a questa attivazione.

## HOST-1 · Dominio, DNSSEC e HSTS — verifica 01/12/2026 (senza scritture)

**Stato intervento (01/12/2026):** il proprietario comunica l'invio della richiesta preliminare a IONOS sul DS per nameserver esterni; non è verificato il recapito o la risposta. Nessuna autorizzazione a pubblicare DS, abilitare DNSSEC/HSTS, cambiare DNS o acquistare servizi. Cloudflare readback invariato (DNSSEC e HSTS off, HTTPS on, certificati active, 11 record); CI [`main` v2.865.0](https://github.com/gernotfound/logbook/actions/runs/46697283200) con smoke HTTPS `success`, non sonda di redirect/certificato HTTP esterna. Sonda di rete locale non eseguita per DNS dell'ambiente non risolvente. Stato **IN ATTESA IONOS per DNSSEC / PRE-FLIGHT HSTS PARZIALE**; riferimento [HOST-1](cloudflare-current-state.md#host-1--dnssec--hsts--dns--preflight-operativo-01122026).



**IONOS (Browser, pagina autenticata):** dominio sotto contratto IONOS, ma DNS IONOS inattivo perché la delega usa nameserver Cloudflare; gli A/AAAA «Default Site» mostrati nel pannello IONOS **non sono autorevoli** per l'attuale dominio. Per DNSSEC con nameserver esterni la [guida IONOS](https://www.ionos.it/aiuto/domini/utilizzare-un-proprio-name-server/dnssec-con-name-server-esterni/) prevede il coinvolgimento dell'Assistenza Clienti per registrare il DS generato da Cloudflare. Nessuna opzione DNSSEC disponibile in quel pannello, nessun upgrade DNS Pro/Domain Guard necessario, nessuna modifica DNS/NS/DS effettuata. Resta VERIFY-LIVE il DS reale nel parent `.me` e la capacità operativa IONOS di inserire/rimuovere DS.

**Cloudflare zone `thelogbook.me`:** `active`; nameserver `melany.ns.cloudflare.com` e `santino.ns.cloudflare.com`; Workers Custom Domain verso `thelogbook-frontend`. `Always Use HTTPS=on`, TLS minimo 1.2/TLS 1.3 attivi, SSL `full`, certificate pack advanced e universal `active`; `HSTS=disabled` e `DNSSEC=disabled`. 11 record DNS presenti, inclusi apex proxied e record DNS-only per posta/verifica; nessun `www`. Readback del solo provider Cloudflare, **non** verifica del DS padre `.me`, del registrar o della consegna posta. Precedenti nameserver `ui-dns.*` non provano il registrar attuale (`original_registrar=null`). HTTP/certificato da rete esterna non verificati a causa del limite DNS dell'ambiente: non dedurne outage. **Stato: VERIFY-LIVE / PARZIALE; zero cambi DNS, registrar, HSTS e certificati.** [Preflight e residui](cloudflare-current-state.md#host-1--dnssec--hsts--dns--preflight-operativo-01122026), [runbook e recovery](cloudflare-workers-migration.md#host-1--preflight-dnssec-hsts-e-dns-nessuna-modifica-eseguita), [stato operativo HOST-1](cloudflare-current-state.md). Le operazioni future richiedono GO specifico indipendente per DNSSEC/DS, HSTS ed eventuale `www`.

## CF-00 · Inventario quote Free (readback 01/12/2026, solo lettura)

[Runbook e modello Free](cf00-free-capacity.md): Cloudflare lista **cinque Worker** complessivi (quattro TheLogBook, uno Piantee), due D1 TheLogBook Production EU indipendenti più una D1 Piantee sul medesimo account; replica D1 disabilitata. Dimensioni file API del readback: app **376.832 byte**, Recovery **61.440 byte**. Zero cron sui cinque Worker. Binding AUTH_RATE_LIMITER **20/60 s** e API_RATE_LIMITER **60/60 s**; servizio D1_API su frontend. Cloudflare usage_model=standard **non dimostra** il piano Free effettivo; **zona `thelogbook.me` Free Website** da GET 01/12 e **Workers subscriptions GET 403** per scope mancante. La quota Observability Free pubblicata dal 01/12 è 0,5 GB di ingestione/giorno e 7 giorni di retention condivisa (attivazione/inventario dataset non dimostrati); **Kinde Free/Email Sender default/Europe–Ireland** risultano nel readback **storico 30/11** del [registro compliance](../compliance/vendor-transfer-register.md), non riletti in questa campagna. Kinde dichiara invii Auth tramite AWS **Australia** quando usa il proprio sender: DPA e trasferimento non chiusi. Il piano Kinde Free include **1 webhook**; la route candidata firmata `user.deleted` CF-06 non risulta abilitata in Production e gli slot webhook del tenant non sono stati censiti. La disponibilità degli scope Management `read:users delete:users` resta da verificare nel tenant: la voce di listino sugli scope delle API personalizzate non dimostra l'inaccessibilità degli scope Management. Tentativo Analytics SQL GET aggregato del 01/12 rifiutato **HTTP 403** nonostante lo scope nominale: nessuna nuova misurazione di quote/CPU/D1 reali. Nessun segreto, record utente o dato sanitario letto; nessuna modifica provider. Quote pubblicate valide **a condizione** che si applichi Workers Free; distinguere limiti account condivisi, limite per D1 e traffico Kinde.


## CF-02 · T1 — readback attuale e confini operativi (30/11/2026)

Check GitHub `main` `4c45c50c253a0ce7e59fb592aac1a0547f356895`
(v2.841.0), [CF-05 #1592 integrata](https://github.com/gernotfound/logbook/pull/1592),
[CI candidata success](https://github.com/gernotfound/logbook/actions/runs/46490007490),
[Main Release Gate/CodeQL success](https://github.com/gernotfound/logbook/actions/runs/46490993739)
e [Static Assets/smoke success](https://github.com/gernotfound/logbook/actions/runs/46491605922).
Worker privati [API/AuthGate](https://github.com/gernotfound/logbook/actions/runs/46491605767)
e [Kinde](https://github.com/gernotfound/logbook/actions/runs/46491605851):
deploy saltato con readback strict riuscito. Readback Cloudflare diretto:
quattro Worker TheLogBook, solo Custom Domain `thelogbook.me`, zona
attiva, nessuna Workers Route, nessun cron, `workers.dev`/preview
disabilitati; frontend solo `APP_ORIGIN`, `ASSETS`, `D1_API`,
`KINDE_HTTP`, senza secret. API con `DB` applicativa e `RECOVERY_DB`
separata e `CLOUD_ACCOUNT_KEK_V1` presente solo come binding
`secret_text`. Due D1 Production `eu` indipendenti, read replication
disabilitata, bookmark disponibili. **Nuovo readback SQL metadata-only:** ledger applicativo 21 e Recovery 5
con ID continui e nomi coincidenti coi file migration GitHub dell'esatto
`main`, 124/21 oggetti SQL (app: 28 tabelle, 8 indici, 87 trigger e
1 vista; Recovery: 4 tabelle, 1 indice, 16 trigger), e controllo
Recovery `sealed/generation=1` osservato nella D1 indipendente.
Binding SQL verificati per target: i `DB` dei Worker privati puntano
all'applicativa; `RECOVERY_DB` dell'API punta al registro separato.
**Limite:** non eseguito il confronto DDL testuale contro tutta la
catena SQL pinnata: completarlo con il verificatore canonico
`scripts/verify-cf02-production-schema.mjs` prima di migrazioni/GO.
Nessun dato personale letto o D1 mutata.
Custodia e recuperabilità indipendente della stessa KEK Production
non dimostrate; IAM minimo, WAF, quote/antiabuso e fitness non attestati.
Monitor schedulato `picomatch` [#46503679910](https://github.com/gernotfound/logbook/actions/runs/46503679910)
fallito su `GitHub API HTTP 403`, separato dalla CI canonica.
**INFRA-1–5 PARZIALI / fitness NO-GO.** Operazioni di questo audit:
solo letture GitHub/Cloudflare, nessuna scrittura provider.

## CF-07 · Inventario antiabuso e osservabilità, sola lettura (30/11/2026)

Il [readback CF-07](cf07-edge-security-audit-20261130.md) ha osservato
`thelogbook.me` come solo Custom Domain del frontend, zero Workers Routes,
quattro Worker con `workers.dev` e URL preview disabilitati, binding privati
fra frontend, Kinde, AuthGate e API D1. `AUTH_RATE_LIMITER` Kinde è
configurato 20 richieste/60 s e `API_RATE_LIMITER` AuthGate 60/60 s:
sono limiti Worker approssimati per colo, non un WAF prima dei costi.
Gli entrypoint WAF custom/managed/rate-limit interrogati hanno restituito
404, perciò **l'enforcement WAF non è attestato**, neppure dai test verdi.
Il conteggio Turnstile letto è zero widget. Nessuna regola, secret, zona,
Worker, database o quota è stata modificata nell'audit.

Una query Cloudflare Analytics SQL `GET` sul solo intervallo parziale
30/11 UTC ha restituito stime campionate per invocazioni/CPU dei Worker
e righe D1 delle due Production: non sono dati di fatturazione, non
provano assenza di abusi né certificano capacità per nuovi utenti. La
[PR CF-07 #1593](https://github.com/gernotfound/logbook/pull/1593)
rafforza budget e timeout HTTP nel codice, senza attivare Turnstile,
Web Analytics, WAF o il fitness. Soglie antiabuso pre-Worker,
eventuali cambi provider e relativi rollback richiedono autorizzazione
separata e baseline dei falsi positivi NAT/IPv6. Stato: **VERIFY-LIVE**
per WAF/quote/enforcement e **NO-GO fitness**.

## CF-02 · Ritiro del secret frontend obsoleto (30/11/2026)

Con GO specifico del PO, cancellato soltanto `D1_TEST_OWNER_SHA256` dal Worker
`thelogbook-frontend`. Preflight sul main
`d771c40d5643d4e1e015b7dbd681ca0b994590b9`: il codice già rifiuta incondizionatamente
le route D1 fitness e non legge il secret; i test esistenti impediscono
la riattivazione via vecchi flag. La cancellazione Cloudflare ha creato
il deployment `3b134dbc-6df7-4d6e-9888-0b38cf037daa`, versione
`194d401a-b688-47bb-b23a-d6f86f23741e` al 100% (16:34:46 UTC).
Readback: lista secret frontend vuota; `APP_ORIGIN`, `ASSETS`, `D1_API`,
`KINDE_HTTP` invariati per nome/tipo/target; workers.dev e preview disabilitati,
versioni dei tre Worker privati invariate. Nessuna scrittura D1, modifica
OAuth, nuova route o cambio di altro secret. Lo smoke HTTP indipendente
successivo non è stato eseguito per indisponibilità DNS/accesso al dominio
nell'ambiente di verifica: lo smoke del deployment precedente non certifica
la nuova versione. INFRA-2 e GO fitness restano aperti.
[CF-02 #1056, INFRA-10](https://github.com/gernotfound/logbook/issues/1056).

## CF-06 · Migrazione Production 0021 eseguita e riletta (30/11/2026)

Le PR [#1582](https://github.com/gernotfound/logbook/pull/1582) e
[#1583](https://github.com/gernotfound/logbook/pull/1583) sono integrate in
`main` `e781e264d71ab16f115998b0219add67c9d3ec9a`, v2.830.0.
Il [dispatch #46453035339](https://github.com/gernotfound/logbook/actions/runs/46453035339)
del workflow main-only
[`cloudflare-d1-production-migrations.yml`](../../.github/workflows/cloudflare-d1-production-migrations.yml)
ha verificato SQL/hash, ledger 20→21, target D1 e Recovery EU specifici,
bookmark PITR e gate `Main Release Gate`/CodeQL, usando la credenziale D1
GitHub già esistente `CLOUDFLARE_D1_API_TOKEN`, separata dal deploy Workers.
Il workflow è terminato `success` e il readback indipendente Cloudflare
conferma app ledger 21, ultima `0021_kinde_provider_event_proof.sql`, tabella
`STRICT`, tre trigger anti-modifica/insert non autorizzato e fence di
completamento aggiornato; Recovery ledger 5, `sealed`/1, 0 denials.
L'app conserva 1 principal, con 0 richieste, intenti, progressi, completamenti,
target o eventi provider erasure. Non si è aperta Recovery, né è stato
attivato un cron o cancellato un account. L'esito conferma l'accesso del
token per **questa operazione**, non i suoi permessi minimi o la rotazione.
Non è stato richiesto al proprietario un nuovo login Kinde: il
[preflight ordinato](cf06-deletion-receipt-and-reconciliation.md)
richiede prima prove tecniche e isolamento dell'owner di prova.

## CF-06 · Checkpoint precedente allo schema 0021 · 30/11/2026

La [PR #1579](https://github.com/gernotfound/logbook/pull/1579) ha integrato in
`main` lo SHA `6355745a3c3ab7fea870e4c410bd841f514566c6`, versione
`2.827.0`. La [CI candidata](https://github.com/gernotfound/logbook/actions/runs/46424225489)
ha superato Canonical Verification e CodeQL sullo SHA di PR; il
[Main Release Gate e CodeQL](https://github.com/gernotfound/logbook/actions/runs/46424928491)
sono riusciti sullo SHA di `main`. Sono riusciti anche i workflow
[frontend/smoke](https://github.com/gernotfound/logbook/actions/runs/46425465906),
[Kinde privato](https://github.com/gernotfound/logbook/actions/runs/46425465956),
[API/AuthGate privati](https://github.com/gernotfound/logbook/actions/runs/46425466126)
e [Firestore](https://github.com/gernotfound/logbook/actions/runs/46425466060).

**Readback Cloudflare successivo al rilascio, sola lettura:** deploy dei Worker
frontend (13:10:10 UTC), API (13:10:36 UTC) e Kinde (13:09:41 UTC)
del 30/11, ciascuno al 100% del traffico. Il Worker Kinde **non** ha
`CF06_KINDE_WEBHOOK_ENABLED` né `RECOVERY_DB`; non è stato attivato alcun
ingresso di cancellazione. Query SQL di sola lettura sul provider: D1
applicativa 20 migrazioni, quindi la nuova **0021 non applicata**;
Recovery resta `sealed`, generazione 1 (ledger Recovery 5).
La home pubblica ha risposto HTTP 200. Nessun database di collaudo,
secret, account o dato Production è stato creato, eliminato o modificato
manualmente per questo incremento.

**Correzione candidata, non prova Kinde live:** il nuovo ingresso limitato
`user.deleted` valida JWT firmato contro JWKS del tenant e conserva solo
prova immutabile UID/event ID/ora/digest. Un evento valido può sostituire
l'ACK HTTP Management perduto solo insieme a GET esatto di assenza,
cleanup applicativo, deny Recovery e lease/epoch correnti. I test usano
JWT e Management **sintetici**, non una DELETE su Kinde Production.
Per attivare il protocollo servono GO distinto, inventario webhook/owner,
migrazione 0021 con preflight/readback approvati, Recovery/chiavi M2M in
custodia, quote/retention e collaudo distruttivo autorizzato su account
fittizio identificato. Il fitness pubblico resta **NO-GO**. Dettagli nel
[runbook](cf06-deletion-receipt-and-reconciliation.md) e [#1060](https://github.com/gernotfound/logbook/issues/1060).

**Readback Cloudflare 30/11/2026 (sola lettura):** restano solo le due D1
TheLogBook **Production** app e Recovery EU. Sul Worker frontend il binding
`D1_API` (`service`) è presente; al readback iniziale era presente anche
il residuo `D1_TEST_OWNER_SHA256` (`secret_text`), successivamente rimosso
come attestato nel checkpoint CF-02 in apertura. Il binding non prova API
fitness aperte. Nessun nuovo database o Worker di prova è richiesto.
Il programma corrente è [#1053](https://github.com/gernotfound/logbook/issues/1053);
i checkpoint seguenti conservano le prove alla loro data, senza prevalere
sullo stato live da riverificare prima di operazioni.

**Manutenzione D1 (codice, 30/11):** i workflow manuali che nominavano le
D1 di collaudo dismesse e il bootstrap Production una tantum sono ritirati;
le migration e i test locali restano nel repository. Il solo percorso nuovo
per `0021` è candidato e richiede verifiche/autorizzazioni prima di qualsiasi
scrittura. Ogni successivo schema richiede revisione dei pin e dei gate
nel percorso stabile di manutenzione, senza workflow temporanei paralleli.
Nessun cambio Cloudflare
o cancellazione del residuo `D1_TEST_OWNER_SHA256` è incluso qui (INFRA-2 #1056).

## CF-06 · Readback dopo il rilascio del codice · 30 novembre 2026

La [PR #1576](https://github.com/gernotfound/logbook/pull/1576) è stata
integrata in `main` `235796d6d6c727de1a6510833e74653766f70c30`
(v2.824.0). La [CI del candidato](https://github.com/gernotfound/logbook/actions/runs/46417696919)
ha superato Canonical Verification, CodeQL e browser Chromium/WebKit;
[Main Release Gate e CodeQL](https://github.com/gernotfound/logbook/actions/runs/46418353298)
sono riusciti sul commit integrato. Riusciti anche i workflow
[Static Assets](https://github.com/gernotfound/logbook/actions/runs/46418752746),
[API/AuthGate privati](https://github.com/gernotfound/logbook/actions/runs/46418752800),
[Kinde HTTP privato](https://github.com/gernotfound/logbook/actions/runs/46418752886)
e [Firestore](https://github.com/gernotfound/logbook/actions/runs/46418752834).

**Readback Cloudflare successivo:** il Worker Kinde ha un nuovo deployment
del 30/11/2026 12:28:41 UTC, ma continua a non avere `RECOVERY_DB`, il flag
`CF06_MANUAL_DELETION_ENABLED`, le chiavi di enrollment CF-06 o le credenziali
Management M2M. `GET /api/auth/kinde/deletion/status` restituisce 404;
homepage e manifest PWA restituiscono 200. Le nuove ricevute di cancellazione
senza sessione, la rotazione current/previous e il blocco delle conferme Kinde
ambigue sono **codice distribuito ma funzionalità non attivata**.

**NO-GO account deletion:** nessuna cancellazione reale né cambio manuale di
D1/Recovery/secret/tenant in questo rilascio. Mancano prova provider
indipendente in caso di `DELETE` senza ACK, collaudo sintetico distruttivo
specificamente autorizzato, custodia/rotazione effettiva, quote live,
privacy/retention della ricevuta a 45 giorni e integrazione UI/device purge.
Procedure e limiti: [runbook CF-06](cf06-deletion-receipt-and-reconciliation.md),
[issue #1060](https://github.com/gernotfound/logbook/issues/1060).

## Autenticazione Production · rilascio e prove residue al 30 novembre 2026

**Kinde Production:** self-signup verificato attivo nella dashboard,
metodi email/password e Google configurati; utenti iniziali 0 dopo
pulizia autorizzata. Non equiparare queste impostazioni a una
registrazione end-to-end già collaudata dopo il fresh start. La
[PR #1564](https://github.com/gernotfound/logbook/pull/1564), integrata
in `main` (`750a528837c71019d9c693b2bb2d9155bcdf8d45`) e distribuita,
ha reso pubblici «Accedi» e «Registrati» con avvii OAuth first-party
distinti; l'accesso fitness resta chiuso. Le prove del **27/11** di
verifica email confermata dal proprietario, reset password con successivo
login, Google e logout applicativo/rientro SSO sono valide come evidenze
storiche, non come collaudo della baseline successiva al 29/11.

**Cloudflare Production:** il rilascio #1564 ha rimosso
la vecchia finestra test-only nel frontend e nega le API `/v1/*`
pubbliche; i Worker privati e le nuove D1 EU restano vincolati agli stessi
binding verificati nell'inventario sottostante. Recovery resta sigillata.
La rimozione da codice delle variabili di collaudo non certifica la
cancellazione di eventuali segreti ancora registrati nel provider:
eseguire readback/inventario e dismissione separata se autorizzata.
Nessun cambio DNS, OAuth secret, billing o database è richiesto qui.

**Stato di riferimento (sezione storica 29/11):** il [quadro Cloudflare](cloudflare-current-state.md) conserva i checkpoint di questa fase, non l'ultimo readback. Per la più recente prova documentata consultare la [guida operativa](current-guide.md); prima di qualunque azione interrogare direttamente il provider. I valori sotto appartengono al 29/11, non sono un inventario aggiornato.

## Stato fresh start Production verificato · 29 novembre 2026

**ACTIVE — Cloudflare:** dopo [PR #1559](https://github.com/gernotfound/logbook/pull/1559),
[#1561](https://github.com/gernotfound/logbook/pull/1561) e
[#1562](https://github.com/gernotfound/logbook/pull/1562), `main`
`1f37875b0f1f547eae850e26f7e1def4c9d5ce8c`, il bootstrap D1
[46290657608](https://github.com/gernotfound/logbook/actions/runs/46290657608)
e i deploy privati
[API/AuthGate](https://github.com/gernotfound/logbook/actions/runs/46292001478)
e [Kinde HTTP](https://github.com/gernotfound/logbook/actions/runs/46292001488)
sono riusciti. Il readback dei binding API/AuthGate/Kinde HTTP conferma
la nuova D1 applicativa EU
`347ead53-e44d-4507-8c8f-94d1d3bf1fd5` e, per API,
la nuova recovery EU `b06447f8-47f2-476e-9772-332af43f1c29`.
Ledger 20/20 e 5/5; zero owner/dati applicativi; recovery
**`sealed`/generazione 1**, quindi fitness **NO-GO**.

**RETIRED — test:** eliminati con GO esplicito e inventario live i due
D1 TheLogBook precedenti (`9aa51833-8adc-495f-bdfc-93b5542e8023`,
`19dad53f-0dda-4503-b161-758ac8cb7b21`) e il Worker
`thelogbook-cf06-health-erasure-test-isolated`, senza cron attivi.
Il readback Cloudflare mostra quattro Worker e tre D1 totali: le due
nuove TheLogBook e il database separato `piantee-db`, **intatto**.

**ACTIVE — Kinde Production:** tenant/app TheLogBook conservati, ma
tre account di prova eliminati definitivamente dopo conferma diretta
del proprietario. Verifica nella lista utenti e dashboard: **0 utenti**.
Verifica, reset, iscrizione/login di un nuovo account e policy runtime
devono essere ricollaudati: l'eliminazione non prova che il self-signup
sia attivo. Non sono state rimosse credenziali OAuth/secret di Kinde.

**VERIFY-LIVE / residui:** CI PR [46291400313](https://github.com/gernotfound/logbook/actions/runs/46291400313)
e main [46291696695](https://github.com/gernotfound/logbook/actions/runs/46291696695)
verdi non provano consenso/fitness, journal cifrato, offline/Safari,
sincronizzazione, cancellazione/restore e quote. Nessun GO funzionale.
I dettagli e le evidenze provider sono nel [quadro operativo](cloudflare-current-state.md)
e nell'[issue coordinamento #1053](https://github.com/gernotfound/logbook/issues/1053).

Le voci che seguono sono **storico datato**; frasi sui vecchi D1
collegati e sui tre account ancora presenti non descrivono più il live.

## D1 · Preparazione fresh start autorizzata · 29 novembre 2026

Il proprietario ha autorizzato l'azzeramento delle due D1 TheLogBook e la
cancellazione degli utenti applicativi Kinde Production. **Readback Cloudflare:**
create due nuove D1 indipendenti con `jurisdiction=eu`, replica disabilitata,
Time Travel disponibile e nessuna tabella applicativa; la coppia precedente
resta collegata ai Worker, con 20/20 + 5/5 migrazioni e un solo principal
di prova. Il nuovo paio è **non collegato e privo di migrazioni**: la creazione
non costituisce reset o rilascio. Il censimento Kinde mostra tre utenti nel
tenant `thelogbook`; nessuno è ancora stato eliminato. La base D1 del
progetto Piantee nello stesso account Cloudflare è fuori perimetro.

La schedulazione del Worker sanitario **test-only** è stata rimossa
tramite API Cloudflare dopo aver verificato zero job/finalizzazioni:
readback schedule `[]`. È un intervento provider distinto dal codice:
questo candidato aggiorna il manifesto a `crons: []` e flag disabilitato,
ma il solo file Git non prova un successivo redeploy del Worker.

Il bootstrap deve passare da workflow manuale su `main` verificato,
schema/ledger SQL bloccati e readback indipendente; il successivo cutover
richiederà il coordinamento di AuthGate, Kinde HTTP, API, Worker di erasure
e delle protezioni recovery. Nessuna apertura automatica del registro o
abilitazione fitness generale è implicita.

## CF-06 · Attivazione limitata ai dati di prova · 29 novembre 2026

**Installato e pianificato, non collaudato con un job reale.**
[PR #1543](https://github.com/gernotfound/logbook/pull/1543), `main`
`12388187a10bd737e3ac6c0711549789f9e67776` e gate di PR/main
con CodeQL verdi. Il nuovo Worker privato
`thelogbook-cf06-health-erasure-test-isolated` (deployment
`8a689355-1555-426b-bd5c-52beecd371f3`, versione
`399ad10e-ea84-4cad-b538-c0fd42aa939c` 100%) è separato dai quattro
Worker preesistenti: nessun endpoint/preview, codice confrontato col
bundle locale tramite SHA-256, due binding D1 isolati, cron UTC ogni
5 minuti, flag di sola cancellazione salute, UID owner conservato
esclusivamente come `secret_text`, pin recovery `2`, scadenza
02/12/2026 00:00 UTC. Recovery D1 letto e aperto da `sealed`/1 ad
`open`/2 dopo verifiche: 5/5 migration e zero owner/cutoff/deny;
D1 app 20/20 con un solo account verificato e zero dati salute/jobs.
L'installazione non prova un tick Cloudflare né una cancellazione dopo
revoca: il collaudo terminale rimane in #1059/#1060 e il coordinamento
in #1053. **Alla scadenza rimuovere il cron**; nessuna attivazione di
account deletion/inattività, fitness pubblico, altri owner o prodotti
a pagamento.

## CF-06 · Autorizzazione specifica al collaudo distruttivo test-only · 29 novembre 2026

Il proprietario ha dato il GO a predisporre e, **dopo preflight di
sicurezza**, attivare la cancellazione sanitaria soltanto per il proprio
account di prova. Non autorizza job Kinde Management, cancellazione di
account inattivi, dati altrui o un rilascio fitness generale. Il Worker
di prova è un nuovo script privato separato, con binding alle due D1 già
attive, intervallo di 5 minuti, pin esterno e scadenza temporanea;
`CF06_TEST_OWNER_UID` resta un `secret_text`, mai nel manifest o nelle
issue. La scelta dei Cron Triggers riusa Workers e D1 esistenti, senza
nuovi prodotti a pagamento. La sola presenza della configurazione in Git
non prova deploy, schedule, segreto, modalità open del registro o job
effettivamente eseguiti. Readback e residui sono nel [quadro operativo](cloudflare-current-state.md)
e nella [CF-06 #1060](https://github.com/gernotfound/logbook/issues/1060).

## CF-04 · Checkpoint deploy con smoke non conforme · 29 novembre 2026

PR [#1541](https://github.com/gernotfound/logbook/pull/1541) integrata
allo SHA `9e31382ab3e40a7e6be2825908e058d47eec9487`: gate CI,
Main Release Gate e CodeQL verdi. Deploy frontend Cloudflare
`6ade86ca-06b0-4611-8aee-7ab6f9c937cc`, versione
`a86145c7-e53b-457a-b44f-666cef012abe` 100%, binding privato
`D1_API`, flag test-only enabled, scadenza 02/12/2026 e secret digest
ancora presente (solo nome/tipo verificati). **Run smoke 46249262925
fallita:** GET anonimo su rotta D1 nota ha restituito 405 anziché 404;
POST anonimo di status ha restituito 404/no-store. Candidato v2.803.0
limita al bordo i metodi D1 non-POST senza consultare servizi privati.
Ripetere CI, deploy e smoke: nessuna prova di lettura D1 da browser
autenticato ancora disponibile. NO-GO fitness/cancellazione salute.

## CF-04 · Finestra di test D1 con identità limitata · 29 novembre 2026

Readback provider: D1 isolata con **1 principal attivo e verificato,
1 sessione**, zero soggetti fitness, documenti e chiavi cloud. Ledger
applicativa 20/20 e recovery 5/5. Il frontend ha ricevuto il solo digest
SHA-256 dell'UID test in un **secret binding Cloudflare**
`D1_TEST_OWNER_SHA256` (`secret_text`), senza valori nel repository.
Deployment di preparazione `ad402d62-674d-4a3c-aef5-22383d78346d`,
versione `0a1c8c91-07a5-410a-b731-688904543179` 100%; al readback
`D1_GATEWAY_ENABLED=disabled`. Il candidato v2.802.0 abilita solamente
una finestra **a scadenza 02/12/2026 00:00 UTC**, con controllo Kinde live
e ulteriore autorizzazione del Worker API privato; dopo CI/merge/deploy
serviranno readback e probe HTTPS D1 dal browser autorizzato. Il fitness
pubblico rimane escluso; il cron di erasure non è presente nei quattro
Worker live (zero schedule). Non cancellare dati reali o dichiarare un
GO salute sulla base di questo test.

## CF-04 · Binding D1 pubblico predisposto, gateway chiuso · 29 novembre 2026

[PR #1539](https://github.com/gernotfound/logbook/pull/1539),
`main` `9c84357202ef1b37ab02b495a76171fc122db4fa`,
[gate main](https://github.com/gernotfound/logbook/actions/runs/46246233839) e
[deploy Static Assets](https://github.com/gernotfound/logbook/actions/runs/46246451738)
`success`. Cloudflare letto dopo il deploy: frontend deployment
`661db420-6919-4378-8bd0-d1a229feb5e6`, versione
`678cf42f-cbeb-4e1f-a754-f8c441e52501` 100%, binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, `D1_API` →
`thelogbook-api-isolated`, `D1_GATEWAY_ENABLED=disabled`.
POST reale a `/v1/consent/status` → `404` e `no-store`; D1 live
`auth_principals=0`. GO del proprietario circoscritto a account/dati test.
Prima di abilitare l'API servono il filtro di identità test a scadenza,
una sessione Kinde provata e collaudo dei diritti; nessun GO fitness o
prova multi-device. CF-06 erasure senza cron abilitato: revoca solo
`pending`, non cancellazione completata.

## CF-04 · Readback storico dopo revoca sintetica · 28 novembre 2026

[PR #1536](https://github.com/gernotfound/logbook/pull/1536) integrata su
[`main` `f0826021156592b338cfbd06e412c8746c51c122`](https://github.com/gernotfound/logbook/commit/f0826021156592b338cfbd06e412c8746c51c122),
v2.797.0; tree `9ef562eba6110f53d60d3a6d2ae3f8736095a027`
identico al candidato PR `090dd85d9e73e8d7955aa712fb1b953a41e7ee04`.
[CI PR esatta](https://github.com/gernotfound/logbook/actions/runs/46185403925),
[gate main/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46185810612)
e [Static Assets/smoke HTTPS](https://github.com/gernotfound/logbook/actions/runs/46186115103)
**success**. Readback diretto Cloudflare: frontend deployment
`2d2d6a5b-9085-41b5-a7b2-46b5fd2a3817`, Worker version
`c35cc5cc-126e-41e7-9e08-81ae23e9d4dd` **100%**, con soli binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, **nessun `D1_API`**. Workflow
[Kinde HTTP privato](https://github.com/gernotfound/logbook/actions/runs/46186115110),
[D1/API privati](https://github.com/gernotfound/logbook/actions/runs/46186115134)
e [Firestore](https://github.com/gernotfound/logbook/actions/runs/46186115119)
success; passi di deploy effettivo **skipped** per diff test-only.
La regressione su due contesti browser sintetici verifica che la revoca
trusted non rilasci ACK e non ripubblichi il journal sanitario cifrato
pendente offline, ma erasure resta solo **pending**, non completata.
Nessun nuovo servizio/binding pubblico, migrazione, dato salute Production
o GO. Il perimetro e i residui sono in [#1058](https://github.com/gernotfound/logbook/issues/1058)
e [#1063](https://github.com/gernotfound/logbook/issues/1063).

## CF-04 · Frontend identity-only verificato · 28 novembre 2026

**Readback verificato dopo [PR #1528](https://github.com/gernotfound/logbook/pull/1528):**
[`main` `e95523747c178317c35d6b021962083ee43e99cf`](https://github.com/gernotfound/logbook/commit/e95523747c178317c35d6b021962083ee43e99cf),
v2.789.0, tree `b7c5d62fa62ee38286cdac9ec279caf21166574b`
identico al candidato PR `6c3957e672d3236aaeab6ce96fbb21d0153c0eb9`.
[PR Canonical/CodeQL/otto E2E](https://github.com/gernotfound/logbook/actions/runs/46167030558),
[Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46167381577),
[Static Assets/smoke HTTPS](https://github.com/gernotfound/logbook/actions/runs/46167609598)
`success`. Cloudflare frontend: deployment
`6960dd5e-19c5-4fc5-b994-31122ed6b17f`, versione
`182fc51e-3918-41cc-8587-6e26f2dcf1cc` 100%, binding `APP_ORIGIN`,
`ASSETS`, `KINDE_HTTP`, **nessun `D1_API`**. Anche i workflow delle
[API D1 private](https://github.com/gernotfound/logbook/actions/runs/46167609646)
e del [Kinde HTTP privato](https://github.com/gernotfound/logbook/actions/runs/46167609602)
sono `success`; provider: `thelogbook-api-isolated` deployment
`f678246c-3445-41b3-9628-5b822890574b`, Auth Gate
`9f3394ae-ae8b-4b62-ba42-283b8dfaabeb`, Kinde HTTP
`306f02a0-d5b7-4d3d-afbd-25d8e6d0f556`. Nessun nuovo binding
pubblico o attivazione del fitness; le prove di commit/ACK su dispositivi
reali e backup/restore rimangono assenti. Il candidato di recupero
offline su nuova replica è ora integrato ma **SYNC-7D/E, SYNC-1–6 e GO
fitness sono ancora PARZIALI**. Per i dettagli consultare [#1058](https://github.com/gernotfound/logbook/issues/1058).

**Checkpoint precedente:**

**Readback più recente verificato dopo [PR #1527](https://github.com/gernotfound/logbook/pull/1527):**
`main` [`96e5aadf575455b7c5a51496c84122a59d809f86`](https://github.com/gernotfound/logbook/commit/96e5aadf575455b7c5a51496c84122a59d809f86),
v2.788.0, tree `a82b10690f731a58847b3fce521b9ff8a140a301`;
[gate PR Canonical/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46162371797),
[Main Release Gate](https://github.com/gernotfound/logbook/actions/runs/46162710328)
e [Static Assets/smoke HTTPS](https://github.com/gernotfound/logbook/actions/runs/46162961391)
`success`. Provider Cloudflare: `thelogbook-frontend` deployment
`bf30f253-d62d-45ca-80b5-e7867cd9d3a7`, versione
`ba350514-50f3-4070-9797-f27406029c02` al 100%, `APP_ORIGIN`, `ASSETS`,
`KINDE_HTTP`, **nessun `D1_API`**. Deploy privati API/Kinde `skipped`.
La bozza di recupero #1527 è locale, cifrata e non modifica provider.
Il successivo rilascio v2.789.0 introduce il recupero causale sul nuovo actor solo
nel percorso fitness Kinde isolato e la preparazione AEAD per il normale
commit D1, senza nuovo binding, DNS, costo o scritture remote in questa
fase di sviluppo; CI, merge e deploy successivi sono attestati nel
checkpoint iniziale. **SYNC-7D/7E e fitness Production NO-GO.**

**Checkpoint storico precedente:**

**Ultimo readback verificato dopo [PR #1526](https://github.com/gernotfound/logbook/pull/1526):**
`main` [`42493c06e3b010e80c9b01587001a69bb302cfe1`](https://github.com/gernotfound/logbook/commit/42493c06e3b010e80c9b01587001a69bb302cfe1),
v2.787.0, con [gate post-merge](https://github.com/gernotfound/logbook/actions/runs/46159084717)
e [smoke HTTPS byte-esatto](https://github.com/gernotfound/logbook/actions/runs/46159367808)
`success`. Readback Cloudflare: deployment
`0cb9ef87-9a4a-4fee-9791-2c2149a1a7e2`, Worker version
`f2277c7e-79a2-4eee-b11b-cf461b5231b4` al 100% con i soli binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP` (senza `D1_API`). La PR #1526 ha
aggiunto una copertura **solo in memoria** dei percorsi business offline.
Il candidato v2.788.0 sigilla localmente la proposta con copie AEAD già
autenticate e guardie CAS; non cambia alcun servizio, binding, dominio,
quota o database provider e non invia dati sanitari a D1. La sua CI e il
deploy devono essere registrati soltanto dopo verifica reale. Recupero
SYNC-7D/7E e GO fitness **ancora aperti**.

**Checkpoint storico precedente:**

**Readback precedente dopo [PR #1525](https://github.com/gernotfound/logbook/pull/1525):**
`main` [`632daa6f15cd711bb1a89f314e236b0e1e1d5edc`](https://github.com/gernotfound/logbook/commit/632daa6f15cd711bb1a89f314e236b0e1e1d5edc),
v2.786.0, con [gate post-merge](https://github.com/gernotfound/logbook/actions/runs/46156245246)
e [smoke HTTPS](https://github.com/gernotfound/logbook/actions/runs/46156516703)
verdi. Cloudflare: deployment `2ca0bc45-a1f1-453b-9f4e-fe4232616579`,
versione `e816beae-e403-4077-8b1f-10a48e00fe91` al 100%; soli binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, nessun `D1_API`. Il nuovo candidato
v2.787.0 verifica in memoria la copertura di percorsi offline indipendenti
e conflittuali senza alcuna scrittura provider, modifica di membership,
segreti, quote, IAM, DNS o servizi esterni. **Il journal reale non viene
ancora trasferito e il fitness rimane NO-GO.** Le prove della PR, merge e
deploy del candidato sono da registrare solo dopo la verifica effettiva.

**Checkpoint storico precedente:**

**Checkpoint più recente verificato prima del candidato v2.786.0:** [PR #1524](https://github.com/gernotfound/logbook/pull/1524),
`main` [`e6969fd14f821217b9b267f592198c6994850668`](https://github.com/gernotfound/logbook/commit/e6969fd14f821217b9b267f592198c6994850668),
v2.785.0. [CI PR](https://github.com/gernotfound/logbook/actions/runs/46149706849),
[Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46150166450)
e [deploy Static Assets/smoke HTTPS byte-esatto](https://github.com/gernotfound/logbook/actions/runs/46150380685)
`success`. Readback di sola lettura Cloudflare: deployment frontend
`5a785eb9-b219-4a79-9054-83b1238c22a5`, versione
`59670f61-7637-4364-a8bc-78bfbba7d510` al 100%; binding `APP_ORIGIN`,
`ASSETS`, `KINDE_HTTP`, nessun `D1_API`. L'incremento v2.786.0 prepara
una proiezione in memoria delle scelte già cifrate, vincolata al controllo
causale e alle versioni cloud nuovamente autenticate; non crea membership,
write, ACK o un nuovo journal. Nessun nuovo servizio, credenziale, IAM,
DNS, billing o scrittura D1. Prove
di merge/deploy del nuovo candidato da registrare separatamente.

**Checkpoint precedente:**

Dopo [PR #1521](https://github.com/gernotfound/logbook/pull/1521), `main`
`ad59c77dbb255d27d5633ccfb2b336dbf4fe9e52`, v2.782.0:
[Main Release Gate e CodeQL](https://github.com/gernotfound/logbook/actions/runs/46139946182)
e [smoke HTTPS byte-esatto](https://github.com/gernotfound/logbook/actions/runs/46140117595)
`success`. Readback provider di sola lettura: `thelogbook-frontend`
deployment `35a4cc14-634f-4f76-bd8c-4837f2b33b44`, versione
`3ac81715-3445-44f5-9af2-24e3fae93f1b` al 100%; binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, **nessun `D1_API`**. Non risultano
attivate le API fitness sul frontend. Il passaggio candidato v2.783.0
progetta una copia delle evidenze cloud/device su richiesta esplicita;
non autorizza scritture provider, non è recovery SYNC-7D/7E e non
modifica l'inventario servizi. Nessuna nuova scrittura sui provider in
questo incremento di sola UI/letture.

## CF-04 · Frontend e confine di sincronizzazione · 28 novembre 2026

Readback diretto e **di sola lettura** del provider dopo il rilascio
[#1520](https://github.com/gernotfound/logbook/pull/1520) su `main`
`d211565e38e0422250e871ef4e0aa107f464de7e`, v2.781.0:
Worker `thelogbook-frontend` con deployment
`d52d0d16-6df7-450a-88a8-e0582ee1551c` del 28/11/2026
11:13:25 UTC e versione `7d81918d-4010-4060-88a7-a3af5c5ae130` al
100%. Bindings osservati: `APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`; nessun
`D1_API`. [Gate post-merge](https://github.com/gernotfound/logbook/actions/runs/46138502113)
e [deploy/smoke HTTPS byte-exact](https://github.com/gernotfound/logbook/actions/runs/46138759283)
`success` sullo SHA. Questo non prova login fitness, trasferimento journal
offline SYNC-7D, conservazione delle versioni in conflitto SYNC-7E,
collaudo multi-device/Safari o accesso pubblico a D1: **NO-GO fitness**.
Nessuna scrittura provider manuale, modifica binding o lettura dati salute.

## CF-08 · Inventario D1 del 28 novembre 2026

Readback di sola lettura su entrambe le D1 identificate nel manifesto isolato.
I ledger ordinati corrispondono alle migrazioni applicative da 0001 a 0020 e
alle migrazioni recovery da 0001 a 0005. Entrambe riportano giurisdizione
`eu`, read replication `disabled` e hanno restituito un bookmark Time Travel.
Il registro indipendente riporta `sealed`, generazione 1. Il readback riguarda
metadati e ledger. Restano da collaudare ripristino selettivo, disponibilità
della KEK dopo perdita dell'ambiente e tempi di recupero nella [#1062](https://github.com/gernotfound/logbook/issues/1062).
La finestra pubblicata per Workers Free è di sette giorni ([Cloudflare D1](https://developers.cloudflare.com/d1/reference/time-travel/)).

## CF-04 · Recupero receipt-only di batch ritirato · 27 novembre 2026

[PR #1506](https://github.com/gernotfound/logbook/pull/1506), v2.768.0,
squash su [`main` `f9c96aa`](https://github.com/gernotfound/logbook/commit/f9c96aa583755a0bdf0ae6deecdd978a3880f1df),
tree `744f822e0143c3e302e23029d1dfb0b29b920d58` identico al
candidato. [CI PR Canonical/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46059625882),
[gate main/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46060060472)
e [Static Assets/smoke HTTPS](https://github.com/gernotfound/logbook/actions/runs/46060337195)
riusciti. Readback diretto Cloudflare: `thelogbook-frontend` deployment
`f40ea73a-ddb0-4c8d-b52b-9110a0e83887`, versione
`5059d98c-d3d9-4a65-9844-9eb042dd13f0` al 100%, soli binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, **nessun `D1_API`**.
[API D1 privata](https://github.com/gernotfound/logbook/actions/runs/46060337172)
e [Kinde privato](https://github.com/gernotfound/logbook/actions/runs/46060337177):
job `success`, passi deploy `skipped`;
[Firestore](https://github.com/gernotfound/logbook/actions/runs/46060337114):
Rules/indici non distribuiti. Il solo codice candidato ora può completare
un ACK locale di un batch già staged con receipt hash-bound, senza nuovo
commit o nuovo writer; receipt assente significa `unconfirmed`, senza
cancellare dati cifrati. Test SQLite/D1 e IndexedDB isolati, non runtime
fitness o D1 live. Trasferimento degli edit offline mai inviati (SYNC-7D),
conflitti (SYNC-7E), Safari e multi-device reali non verificati: **NO-GO**.
Nessuna mutazione manuale provider, DNS, billing o dismissione.

## CF-04 · Sequenza confermata e riuso D1 · 27 novembre 2026

[PR #1504](https://github.com/gernotfound/logbook/pull/1504), v2.766.0,
squash su [`main` `af5f309c`](https://github.com/gernotfound/logbook/commit/af5f309c92a3610c87c066d3d91d6b355d208d4a),
tree `37f842f815062b328e45cf7dd29cc2f32efbdce0` uguale al
candidato. [CI PR Canonical/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46055626658),
[gate main/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46056072866)
e [Static Assets/smoke HTTPS](https://github.com/gernotfound/logbook/actions/runs/46056391188)
riusciti. Readback Cloudflare: `thelogbook-frontend` deployment
`45848b27-1b9d-4a19-a88f-f9558d499c00`, versione
`e27cfa4c-01bf-49f3-81cf-994aea033bca` al 100%, binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, nessun `D1_API`.
[API D1 privata](https://github.com/gernotfound/logbook/actions/runs/46056391048)
e [Kinde privato](https://github.com/gernotfound/logbook/actions/runs/46056391051):
job riusciti, deploy saltati.
[Firestore](https://github.com/gernotfound/logbook/actions/runs/46056391288):
nessun deploy Rules/indici. Aggiunto test di regressione del riuso slot
dopo un commit con `lastSeq=2`, conservazione ricevuta, fence della vecchia
incarnazione e prosecuzione a sequenza 3; **nessuna modifica ai writer live**.
Non sono stati testati recupero automatico del journal, conflitti reali,
sync multi-device D1, consenso o privacy Production. SYNC-7D/7E aperti,
fitness Cloudflare **NO-GO**. Nessuna scrittura manuale ai provider.

## CF-04 · Riuso slot D1 e readback Static Assets · 27 novembre 2026

[PR #1502](https://github.com/gernotfound/logbook/pull/1502), v2.764.0:
squash su [`main` `a2d286cb`](https://github.com/gernotfound/logbook/commit/a2d286cba166eb84f11cdfdaffc2e3b46ff73719),
tree `27fc22ac3d60ee890234ea6fe6e3e7ed11c3ffa4` identico al
candidato `702c2458`.
[CI PR Canonical/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46049735604),
[gate main/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46050191579)
e [deploy Static Assets con smoke](https://github.com/gernotfound/logbook/actions/runs/46050586676)
riusciti. Readback provider del frontend: deployment
`9a1ac721-39b0-4ca8-8b9b-856ebe33c6cd`, versione
`eca2613b-a6dc-4a8e-a40e-323df8390922` al 100%, soli binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, nessun `D1_API`.
[API D1 privata](https://github.com/gernotfound/logbook/actions/runs/46050586834)
e [Kinde privato](https://github.com/gernotfound/logbook/actions/runs/46050586777):
job riusciti ma passi deploy saltati.
[Firestore](https://github.com/gernotfound/logbook/actions/runs/46050586985):
nessun deploy Rules/indici. Correzione di sola diagnosi per possibili ACK
persi dopo riuso di slot D1; non sono stati verificati recovery effettivo,
sync multi-device reale, privacy e consenso Production. Nessuna nuova
attivazione o scrittura manuale su provider. SYNC-7D/7E ancora aperti in
[#1058](https://github.com/gernotfound/logbook/issues/1058); fitness
Cloudflare **NO-GO**.

## CF-04 · Chiave esistente per ispezione causale · 27 novembre 2026

Il più recente `main` verificato prima del candidato è
[PR #1493](https://github.com/gernotfound/logbook/pull/1493),
[`a8b89fbb`](https://github.com/gernotfound/logbook/commit/a8b89fbbf0d0e36e2ea8409139a92ae5da5f2310),
v2.756.0. CI PR, CodeQL, gate post-merge e smoke Static Assets HTTPS
risultavano verdi; readback Cloudflare frontend: deployment
`bebbb8d1-fa65-44e3-8953-992efd4be47c`, versione
`a5506beb-3cb8-4ca7-b4df-3c253955f2cb` al 100%, binding `APP_ORIGIN`,
`ASSETS`, `KINDE_HTTP` e **nessun `D1_API`**. Il candidato successivo
introduce soltanto codice e test per il rilascio di una ADK **già emessa**
al preflight read-only di una replica ritirata; non imposta binding,
credenziali, migration, nuova emissione di chiavi, deploy manuale o
accesso fitness pubblico. CI, distribuzione privata e prova runtime di
questo candidato sono evidenze separate ancora da verificare. SYNC-7D/7E
rimangono aperti in [#1058](https://github.com/gernotfound/logbook/issues/1058).

## CF-04 · Diagnostica journal e readback frontend · 27 novembre 2026

**Readback successivo:** [PR #1490](https://github.com/gernotfound/logbook/pull/1490),
v2.753.0, squash su [`main` `f93dcb05`](https://github.com/gernotfound/logbook/commit/f93dcb05b010a00330c55eef2406332997de9cde).
[CI PR](https://github.com/gernotfound/logbook/actions/runs/46016484053),
[Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46017164909)
e [Static Assets/smoke](https://github.com/gernotfound/logbook/actions/runs/46017555939)
`success`. Readback diretto `thelogbook-frontend`: deployment
`332257d6-bff9-422e-b1d2-66fa83ef821b` delle 14:38:27 UTC, versione
`be7767e1-4745-452e-8561-a71c42c2b81b` al 100%, con i soli binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`; **`D1_API` assente**. Nessun nuovo
deploy API/Kinde privato o Firestore Rules/indici. Aggiunto un preflight
puramente locale del confronto causale, testato su IndexedDB e ciphertext
AEAD reali; non è montato né autorizza recupero, claim o ACK. Il successivo
boundary candidato con sessione Kinde/vault/scan non acquisisce la ADK e
resta anch'esso senza montaggio pubblico, rilascio API o prova multi-device.

**Checkpoint precedente:**

[PR #1489](https://github.com/gernotfound/logbook/pull/1489), versione
2.752.0, squash su [`main` `929b5145`](https://github.com/gernotfound/logbook/commit/929b5145c09d90f4a34b4446a9e2e68b6bdeb055).
[CI PR exact-SHA](https://github.com/gernotfound/logbook/actions/runs/46011831581),
[Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46012414991)
e [Static Assets + smoke HTTPS](https://github.com/gernotfound/logbook/actions/runs/46012820226)
`success`. Readback Cloudflare successivo: frontend `thelogbook-frontend`
deployment `d6fda4be-ccca-45ec-b38a-9b571ad96376` del 27/11/2026
14:07:09 UTC, versione `a673718a-ba53-4f3c-9960-8bf6b50876b3` al 100%.
Binding `APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, nessun `D1_API`. API/Kinde privati
senza nuovo deploy, Firestore riconciliato senza deploy Rules/indici.
La diagnostica legge solo il journal owner-vault e il registro D1 stabile,
senza ADK, claim o ACK; non certifica recovery, fitness pubblico, PWA/Safari
o collaudo multi-device. [CF-04 #1058](https://github.com/gernotfound/logbook/issues/1058)
conserva le prove post-merge e i residui di SYNC-7D/7E.

## CF-03 · Pubblicazione diagnostica e inventario D1 · 27 novembre 2026

[PR #1485](https://github.com/gernotfound/logbook/pull/1485) integrata in
`main` `6cd970fd`, con [CI PR](https://github.com/gernotfound/logbook/actions/runs/45993468165),
[gate main](https://github.com/gernotfound/logbook/actions/runs/45994010524)
e [frontend Static Assets](https://github.com/gernotfound/logbook/actions/runs/45994351305)
`success`. Il readback Cloudflare dello stesso giorno conferma il nuovo
deployment frontend al 100%, senza binding `D1_API`; D1 applicativa e
recovery EU hanno rispettivamente ledger `0020` e `0005`. Il browser ha
mostrato il nuovo copy diagnostico dopo l'aggiornamento PWA in attesa,
con sessione Kinde verificata. Per identificativi e limiti della prova
consultare il [quadro operativo](cloudflare-current-state.md) e
[CF-03 #1057](https://github.com/gernotfound/logbook/issues/1057).
Non è un GO fitness né un collaudo di sync, revoca o restore.

## CF-04 · Controllo del proprietario della replica · 27 novembre 2026

Al preflight della [PR #1482](https://github.com/gernotfound/logbook/pull/1482),
`main` era [`2847e98a`](https://github.com/gernotfound/logbook/commit/2847e98a510768ec444d6862a1e79c5d12375dc5).
Cloudflare riportava il deployment frontend `31b13763-2256-4b9b-b958-d417f7b16b37`,
versione `ad25526e-00c8-4b87-bcd1-90293c0c09a6` al 100%, con i soli binding
`APP_ORIGIN`, `ASSETS` e `KINDE_HTTP`. Il cambiamento riguarda il client
candidato. Il collaudo fitness autenticato da due dispositivi resta aperto.
Le prove post-merge e il readback del nuovo deploy sono tracciati in
[CF-04 #1058](https://github.com/gernotfound/logbook/issues/1058).

## UI guest separata e rilascio Static Assets · 27 novembre 2026

[PR #1474](https://github.com/gernotfound/logbook/pull/1474) su
[`main` `8c9523c1`](https://github.com/gernotfound/logbook/commit/8c9523c16aa7b26222d51ac239acad510c799044),
v2.737.0; tree `7c091036` identico al candidato `bdd1c8cb`.
[CI PR Canonical/CodeQL/Chromium/WebKit](https://github.com/gernotfound/logbook/actions/runs/45914455597),
[gate e CodeQL post-merge](https://github.com/gernotfound/logbook/actions/runs/45914870701)
e [frontend Static Assets con smoke HTTPS](https://github.com/gernotfound/logbook/actions/runs/45915114100)
`success`. Readback diretto Cloudflare: `thelogbook-frontend` deployment
`f02262b3-a5a0-4c99-a0dc-d9788158510b` e versione
`874282aa-145e-477e-a012-6bc1e9d6aa5c` al **100%**; binding
`APP_ORIGIN` (`plain_text`), `ASSETS` (`assets`), `KINDE_HTTP` (`service`),
**nessun `D1_API`**. [API/Auth Gate](https://github.com/gernotfound/logbook/actions/runs/45915114216)
e [Kinde](https://github.com/gernotfound/logbook/actions/runs/45915114144)
`success`, ma deploy privati saltati. [Firestore](https://github.com/gernotfound/logbook/actions/runs/45915114182)
`success` con riconciliazione e nessun deploy Rules/indici.

`AccountCard` isola la UI guest dal modulo Firebase e lascia invariati i
controlli account legacy, caricati solo in stato autenticato non guest.
I due gate App legacy (email e consenso sospeso) sono lazy con fallback
bloccante; il build PWA precache i chunk. Test import guest/App con
moduli Firebase proibiti, test session routing e regressioni di UI
superati; chiusura statica del bundle locale: 41 moduli senza chunk
Firebase. La prima run CI ha rilevato un test UI sincrono dopo il nuovo
lazy-loading, corretto e rivalidato nel candidato finale. Un thread
automatico di review su `providerData.map(...).includes('google.com')`
è stato verificato come falso positivo perché confronta elementi di
un array di ID provider, non sottostringhe di URL; risolto con evidenza.
Restano da provare rete/browser/PWA reali, consenso, Auth/ADK, diritti,
sync/recovery e GO account fitness. Nessuna scrittura manuale su D1,
IAM, DNS, OAuth/posta Production, segreti, dati reali o dismissioni.

## Confine Impostazioni legacy e Static Assets · 27 novembre 2026

[PR #1472](https://github.com/gernotfound/logbook/pull/1472) integrata in
[`main` `91e518cf`](https://github.com/gernotfound/logbook/commit/91e518cfc01479617d2945bfcc820368c35225b7),
v2.735.0, tree identico alla PR `f86f09bd` (`33be0e40`).
[CI PR Canonical/CodeQL/Chromium/Safari](https://github.com/gernotfound/logbook/actions/runs/45910003654),
[Main Release Gate e CodeQL](https://github.com/gernotfound/logbook/actions/runs/45910368351),
[Cloudflare Static Assets e smoke HTTP byte-esatto](https://github.com/gernotfound/logbook/actions/runs/45910632841):
tutti `success` sullo SHA pertinente. Readback provider frontend:
deployment `b8771c81-85fc-4e5f-ba9e-4393ed295bfe`, versione
`36add0dc-c71e-43c7-9f19-b88a2ffe2edf` al **100%**, binding
`APP_ORIGIN` (`plain_text`), `ASSETS` (`assets`), `KINDE_HTTP` (`service`),
**nessun `D1_API`**, nessun cron frontend. I workflow
[API privata](https://github.com/gernotfound/logbook/actions/runs/45910632869),
[Kinde](https://github.com/gernotfound/logbook/actions/runs/45910632845)
e [Firestore](https://github.com/gernotfound/logbook/actions/runs/45910632556)
sono `success` ma senza deploy dei Worker privati o Rules/indici.

Il percorso guest degli hook Impostazioni non inizializza i moduli legacy
Firebase/reauth/erasure; l'account legacy li importa solo all'azione con
session fence prima e dopo il caricamento asincrono. Regressioni guest
e cambio epoch durante import superate localmente e nella CI. Restano
import statici Firebase in altre UI, incluso `AccountCard` e lo stato di
consenso sospeso: il bundle completo e l'assenza di rete non sono certificati.
Non sono stati modificati Worker privati, DB, IAM, OAuth/posta Production,
segreti, dati reali o DNS. Nessun GO fitness o cutover.

## Backup device disaccoppiato e rilascio frontend · 26 novembre 2026

La [PR #1470](https://github.com/gernotfound/logbook/pull/1470) ha integrato
il nuovo confine backup locale/Firestore su [`main` `2f83df6b`](https://github.com/gernotfound/logbook/commit/2f83df6b69e62fda361c8a4c2353acc5e1ab1f92),
v2.733.0: tree identico al candidato `97c34be4`, da base `913731ec`.
[CI PR con Canonical, CodeQL ed E2E Chromium/Safari](https://github.com/gernotfound/logbook/actions/runs/45903802688),
[Main Release Gate e CodeQL](https://github.com/gernotfound/logbook/actions/runs/45904225106)
e [Static Assets con smoke HTTP byte-esatto](https://github.com/gernotfound/logbook/actions/runs/45904526451)
sono **success** sui rispettivi SHA.

Readback diretto Cloudflare dopo il deploy: `thelogbook-frontend` deployment
`56ee8f04-8744-4a81-8893-68884061fb38`, versione
`2305567f-207c-4aff-a524-e803270c152c` al **100%**. Solo binding
`APP_ORIGIN` (`plain_text`), `ASSETS` (`assets`) e `KINDE_HTTP` (`service`):
**nessun `D1_API`**. Quattro Worker con zero schedule; D1 applicativa e
registro recovery isolati entrambi con `jurisdiction=eu` verificata, senza
inferire la localizzazione degli altri trattamenti. I workflow
[API/Auth Gate](https://github.com/gernotfound/logbook/actions/runs/45904526487),
[Kinde HTTP](https://github.com/gernotfound/logbook/actions/runs/45904526507) e
[Firestore](https://github.com/gernotfound/logbook/actions/runs/45904526515)
sono `success`, ma **hanno saltato i deploy** di Worker privati e Rules/indici.
Nessuna operazione manuale su segreti, D1, identità, dati reali o DNS.

Il backup `includeCloud=false` usa soltanto archivio device, inventario stabile
dei witness e session fence, senza importare Firebase. L'export account legacy
carica on-demand il reader Firestore, con controllo dell'epoch anche attraverso
il caricamento asincrono. Restano import Firebase in Impostazioni/sospensione e
non è stata dimostrata l'assenza di SDK/rete nell'intera UX guest. Il frontend
rimane **identity-only/guest locale**, non è un GO per fitness Kinde/D1,
consenso trusted, ADK, sync, diritti, erasure o migrazione di dati.

## Readback Cloudflare e rilascio Static Assets · 26 novembre 2026

La [PR #1468](https://github.com/gernotfound/logbook/pull/1468), v2.731.0,
è integrata in `main` allo SHA [`926ccbd3`](https://github.com/gernotfound/logbook/commit/926ccbd3c9ae8d42d1595bee5e445cdf48fa3032),
con tree identico al candidato `c82b4159`. [CI PR, Canonical e CodeQL](https://github.com/gernotfound/logbook/actions/runs/45896360753),
[Main Release Gate e CodeQL](https://github.com/gernotfound/logbook/actions/runs/45896852214)
e [Static Assets con smoke byte-esatto](https://github.com/gernotfound/logbook/actions/runs/45897147455)
sono riusciti sui rispettivi SHA esatti. Il provider Cloudflare mostra il deployment
frontend `7bd7662f-36ba-4c89-a973-53d4d5b16f62` del 26/11/2026,
versione `8ded8ec7-4031-466c-ad91-ebd6ea974a96` al 100% (il precedente era
`ed5461b6-6ac1-444e-88ad-eefa37a7bb68`). I binding frontend riletti sono
soltanto `APP_ORIGIN`, `ASSETS` e `KINDE_HTTP`: **`D1_API` assente**.
Tutti e quattro i Worker hanno zero schedule. I workflow [API/Auth Gate](https://github.com/gernotfound/logbook/actions/runs/45897147442)
e [Kinde HTTP privato](https://github.com/gernotfound/logbook/actions/runs/45897147515)
sono riusciti, ma hanno **saltato i deploy**; la [riconciliazione Firestore](https://github.com/gernotfound/logbook/actions/runs/45897147577)
è riuscita senza ridistribuire Rules o indici. Nessuna scrittura manuale al provider,
lettura di segreti, migrazione D1 o operazione su dati reali.

Il diff separa la policy del consenso salute/guest dalle importazioni Firebase
statiche, senza attivare il fitness Kinde/D1. Rimangono import Firebase negli
ingressi Impostazioni/sospensione e mancano prove live Auth, ADK, consenso,
revoca/erasure, recupero e Safari/iOS fisico: **fitness Cloudflare NO-GO**.
Il registro distingue il deployment Static Assets dal funzionamento account.

## Readback Cloudflare · 25 novembre 2026

Verifica diretta in sola lettura: quattro Worker `thelogbook-frontend` (ASSETS, KINDE_HTTP; nessun D1_API), `thelogbook-api-isolated` (AUTH_GATE, DB, RECOVERY_DB, secret KEK presente), `thelogbook-cf03-auth-gate-isolated` (DB, limiter) e `thelogbook-cf03-kinde-http-isolated` (DB, AUTH_GATE, limiter e secret Kinde presenti). Tutti senza cron; nessun Worker CF-06 osservato. D1 applicativa `jurisdiction=eu` ledger 0011; recovery `jurisdiction=eu` ledger 0004. Codice candidato fino a 0016/0005: nessuna applicazione implicita. Flag attività assente dai binding osservati; nessun nuovo tracking. Nessuna lettura di segreti, dati personali o modifica provider manuale. Snapshot non certifica funzionalità, localizzazione Workers, GO o custodia indipendente; vedere [quadro corrente](cloudflare-current-state.md). Le sezioni datate sotto restano storico.

## Readback Cloudflare — 24/11/2026

Zona attiva, Custom Domain `thelogbook.me` → `thelogbook-frontend`, Always Use HTTPS on, DNSSEC disabled. Frontend solo APP_ORIGIN/ASSETS/KINDE_HTTP, senza D1_API. API privata con DB, RECOVERY_DB, AUTH_GATE e CLOUD_ACCOUNT_KEK_V1 secret_text. Quattro Worker, zero schedule; entrambe le D1 isolate EU con read replication disabled. Ledger applicativo 0011, recovery 0004; migrazioni candidate 0012/0013 e 0005 non applicate. Nessuna lettura di valori segreti o dati account. Custodia KEK indipendente, Management Kinde, riautenticazione effettiva, quote e privacy restano da attestare. [Quadro operativo e prove exact-SHA](cloudflare-current-state.md). Le riletture precedenti sono storiche.

## Cloudflare CF-05 — KEK privata provisionata (readback 19/11/2026)

**Worker API privato `thelogbook-api-isolated`, ACTIVE-ISOLATED:** il secret binding `CLOUD_ACCOUNT_KEK_V1` è presente con tipo Cloudflare `secret_text` ed è confermato anche dall'endpoint di elenco dei secret; nessun valore è stato richiesto o esposto. Binding del Worker letti direttamente: `API_ORIGIN`, `AUTH_GATE`, `CLOUD_ACCOUNT_KEK_V1`, `CONSENT_PRIVACY_VERSION`, `CONSENT_TERMS_VERSION`, `DB` e `RECOVERY_DB`. Il frontend `thelogbook-frontend` mostra soltanto `APP_ORIGIN`, `ASSETS`, `KINDE_HTTP` e **non** `D1_API`. Nessun cambiamento al provider effettuato durante questa ricognizione.

**Custodia al checkpoint del 19/11:** il product owner aveva attestato di aver generato una chiave casuale e salvato una copia riservata fuori dal Worker; il luogo e il contenuto non sono noti a questo registro. **A quella data** non erano verificate identità della copia e del secret, test di restore o integrazione end-to-end. **Nota successiva 05/12:** il custode dichiara di aver personalmente verificato la corrispondenza KEK e non vuole ripeterla; vedere il [registro canonico](cloudflare-d1-recovery.md#primo-campione-e-custodia). La prova live indipendente non è stata osservata dagli agenti e resta distinto il restore dati. **Stato a quel checkpoint: PROVISIONED / RESTORE-NON-VERIFICATO. Stato fitness cloud: NO-GO.** Conservare il secret esistente senza sostituzione o rotazione arbitraria; eventuale prova di recupero usa soltanto materiale sintetico in un ambiente isolato, nel rispetto del vincolo di non esporre il valore. Vedere [runbook Cloudflare](cloudflare-workers-migration.md) e [CF-05 #1059](https://github.com/gernotfound/logbook/issues/1059).


## CF-03 · durata access token Kinde vs callback monouso (17/11/2026, v2.501.0 candidata)

**Evidenza browser dopo v2.500.0:** `503 phase=access-token-lifetime`, che nasce da `exp-iat>86400` nella prova access JWT firmata e non da token scaduto. La durata esatta e l'impostazione live *Tokens* nel tenant Kinde non sono state lette: non concludere una TTL specifica. Kinde documenta access JWT predefinito 24h, configurabile, e sconsiglia un valore maggiore. [Fonte ufficiale](https://docs.kinde.com/build/tokens/configure-tokens/).

La patch proposta evita di applicare la policy **API credential** al token ottenuto e scartato durante il code exchange fidato una tantum. Mantiene RS256, audience/issuer/client, nonce, emailVerified, `exp` reale, ID token max1h, D1 session e revoca. **La policy API JWT max15min resta invariata.** Nessun cambiamento provider, Secret, quote, DNS o ambiente; il D1 sanitario rimane privato. Prima del rilascio completo, rileggere il token TTL sul tenant e verificare una durata conforme al rischio dei *veri* token API, senza modificare ora l'identità utente. Collaudo login reale e rimozione diagnostiche restano gate separati.


## CF-03 · readback Kinde e diagnostica access JWT (17/11/2026, candidato v2.500.0)

**Provider Cloudflare prima della modifica:** `thelogbook-cf03-kinde-http-isolated` distribuito al 100% con versione `d90cb9a8-c645-4349-8633-058b897551ca` e binding `APP_ORIGIN`, `DB`, `AUTH_GATE`, `AUTH_RATE_LIMITER`, più cinque Secret OAuth presenti come tipo `secret_text` (nessun valore letto). Il frontend espone esclusivamente `KINDE_HTTP` e static assets, mai `D1_API`. La callback reale dell'owner sulla v2.499.0 mostra `503 phase=access-token`, **non** una sessione confermata. Non sono autorizzati cambi di token, API audience, IAM, DNS, email o billing.

**Incompatibilità del codice dimostrata:** il verifier locale non distingueva le diverse cause del rifiuto JWT, e confrontava `gty` solo come stringa quando Kinde documenta anche array per i token M2M; la patch candidata rende il rifiuto esplicito senza modificare issuer/audience/JWKS o i cinque Secret. La successiva verifica provider deve essere fatta sul nuovo deployment, separatamente dalla CI e dal collaudo hosted. Il codice legacy Firebase/AuthContext/App Check/Firestore/Vercel rimane un perimetro di migrazione **distinto** dalla callback Kinde. Non riattivare hosting o backend sospesi e non sbloccare API sanitaria fino al GO.


## CF-08 — candidato binding runtime privato sul Worker sync (17/11/2026, PR #1191)

**GitHub, non ancora prova di deploy provider:** il candidato v2.497.0 collega soltanto `thelogbook-api-isolated` alla D1 indipendente CF-08 via binding `RECOVERY_DB`, lasciando il binding `DB` originale, AuthGate, Kinde e frontend invariati. Ogni `/v1/sync/*` richiede evidenza aggiornata da entrambe le D1 primarie, con verifica prima delle operazioni e delle risposte positive, comprese ricevute e replay. Il provider deve essere verificato *dopo* il merge: il controllo locale dei manifest e i test con SQLite sintetico non provano che Wrangler abbia distribuito il binding.

**Readback precedente al lavoro:** la seconda D1 EU `thelogbook-cf08-fence-eu-isolated-20261116` ha migrazioni 0001+0002, `mode=sealed`, generation 1 e 0 proprietari. Nessun soggetto reale può superare il gate. La protezione resta **PARZIALE / NO-GO** fino all'integrazione di registrazione/consenso, deny durevole prima della revoca, ADK/rights/erasure e collaudo. Nessun cambio Kinde, login pubblico, DNS, billing o dati applicativi in questo incremento.

## CF-08 — D1 di isolamento recupero creata, non attiva (16/11/2026)

**Cloudflare, letto direttamente sul provider:** oltre alla D1 applicativa di test `thelogbook-cf02-eu-isolated-20261113`, esiste la D1 `thelogbook-cf08-fence-eu-isolated-20261116` (`jurisdiction=eu`, read replication disabilitata), creata senza upgrade o billing. È un registro futuro di floor per negare il ripristino di consensi revocati dopo Time Travel della prima D1. **Stato ACTIVE-ISOLATED per la sola risorsa, NON ATTIVO per il runtime applicativo:** schema 0001 e ledger migrazioni applicati via Cloudflare REST e riletti; tabelle e cinque trigger presenti; controllo globale `sealed`, generazione 1, zero owner. La correzione additiva 0002 contro bypass `INSERT OR REPLACE` è presente come candidato software, **non ancora applicata** a questo provider: non abilitare il binding o l'accesso finché i due trigger aggiuntivi non saranno verificati. I due test negativi provider sono stati rifiutati, senza modifiche di stato. Nessun binding ai Worker né route pubblica o record utente. Questa prova non equivale a Wrangler migration/rollback, IAM separato o restore D1 collaudato. Il codice e la migrazione sono nel percorso `cloudflare/recovery/`; la copertura del sistema reale e il restore sicuro rimangono NO-GO. Non usare la D1 come copia del database principale né estendere retroattivamente la prova GDPR all'esecuzione Workers.



## CF-03 — gateway Kinde OAuth-only distribuito; login completo ancora NO-GO (16/11/2026)

**GitHub (fonte del codice):** `main` v2.484.0, SHA `dd93ad16fa47f795f1690a31cec4e20c146f29e6`, integra con squash la [PR #1175](https://github.com/gernotfound/logbook/pull/1175) con ingressi esclusivi `/api/auth/kinde/start`, `/api/auth/kinde/callback`, `/api/auth/session` e `/api/auth/logout`. [CI candidata exact-SHA](https://github.com/gernotfound/logbook/actions/runs/43873755312), [Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/43879661972), [Firestore](https://github.com/gernotfound/logbook/actions/runs/43880098527), [Worker isolati](https://github.com/gernotfound/logbook/actions/runs/43879661927) e [deploy Static Assets + smoke HTTPS](https://github.com/gernotfound/logbook/actions/runs/43880148635) tutti SUCCESS sullo SHA pertinente. I test automatizzati non certificano il login reale Kinde.

**Cloudflare (readback diretto dopo deployment):** il frontend `thelogbook-frontend` espone soltanto `ASSETS`, `APP_ORIGIN` e il service binding `KINDE_HTTP` verso `thelogbook-cf03-kinde-http-isolated`, senza alcun binding pubblico all'API dati salute. Versione frontend `2b19b304-f82f-44e4-b751-5edd1831b661` al 100% (16/11/2026 13:54:51 UTC). Il Worker Kinde resta privato, con `DB` D1 sintetica, `AUTH_GATE` e limiter, senza URL workers.dev/preview o Custom Domain propri; sono presenti tutti e **cinque** i Secret OAuth di tipo `secret_text`: `KINDE_ISSUER`, `KINDE_CLIENT_ID`, `KINDE_CLIENT_SECRET`, `KINDE_API_AUDIENCE` e `KINDE_ID_TOKEN_AUDIENCE`. Versione Kinde `c2eb32a4-cbc7-478c-9ba9-5f556a17621f` 100% (16/11/2026 13:36:43 UTC). Nessun valore Secret è stato letto o trascritto.

**Kinde (lettura in sola lettura della scheda Details nel browser collegato):** application Back-end web `TheLogBook`; `Allowed callback URLs` contiene esattamente `https://thelogbook.me/api/auth/kinde/callback`, `Application homepage URI` è `https://thelogbook.me/`; `Application login URI` e `Allowed logout redirect URLs` sono vuoti. Il logout implementato revoca la sessione D1 dell'app, **non** la sessione SSO Kinde. La schermata owner ha mostrato l'API `TheLogBook API` con audience `https://thelogbook.me/api` autorizzata per l'app e workflow password minimo 15 code point `Live`; mancano test di iscrizione/reset, claim reali `aud`/`iss`/`azp`, email verificata, Google e prova operativa di callback.

**Perimetro:** OAuth-only pubblico per collaudo controllato; `AuthContext` React ancora Firebase, nessuna API sanitaria o sincronizzazione D1 esposta, nessun consenso/ADK/erasure sbloccato. **CF-03 rimane PARZIALE / NO-GO funzionale**. Non confondere il deploy e gli smoke fail-closed con la prova di autenticazione o il GO dell'applicazione.

---

## Worker Kinde HTTP PRIVATO — distribuito e attestato 16/11/2026

**GitHub:** `main` v2.479.0 `44c294bf69261c31e37c2cdb3f78432941ae6aba`, [PR #1173](https://github.com/gernotfound/logbook/pull/1173); CI candidata [#43830350700](https://github.com/gernotfound/logbook/actions/runs/43830350700) SUCCESS, Main Release Gate/CodeQL [#43830734390](https://github.com/gernotfound/logbook/actions/runs/43830734390) SUCCESS, [workflow privato #43830734570](https://github.com/gernotfound/logbook/actions/runs/43830734570) SUCCESS. SHA esatti non intercambiabili.

**Cloudflare (readback STORICO della prima pubblicazione, non stato attuale dei secret):** Worker `thelogbook-cf03-kinde-http-isolated` **ACTIVE-ISOLATED** (deploy 16/11/2026 08:25:57 UTC; version ID `593d695d-b9f3-44b3-bf4b-422074ff1e01`, 100%). Esattamente quattro binding: `DB` alla D1 sintetica EU `9aa51833-8adc-495f-bdfc-93b5542e8023`, `AUTH_GATE` a `thelogbook-cf03-auth-gate-isolated`, `AUTH_RATE_LIMITER` namespace `31004`, `APP_ORIGIN=https://thelogbook.me`. `workers.dev` e preview disabilitati; **zero Worker Routes o Custom Domains** assegnati nella zona `thelogbook.me`; **nessun Kinde secret**. Nessun dato D1 scritto né modifica a OAuth, DNS, IAM, posta, billing, frontend, API o Auth Gate.

**Stato:** Worker privato **COMPLETATO**, ma Kinde provider/hosted login **VERIFY-LIVE / NO-GO**, `AuthContext` ancora Firebase, niente ingresso pubblico Auth/D1; mancano policy password >=15 anche nel reset, callback/Google/email, segreti server-side, consenso/ADK e client/Sync/diritti con test reali. Il deploy Worker non costituisce GO applicativo.

**Classificazione: CRITICAL.** Questo registro contiene **soltanto servizi necessari, ancora presenti nel codice oppure da validare prima del GO**. La storia delle configurazioni superate rimane nella cronologia Git e nelle PR. GitHub prova SHA e verifiche; i provider provano le rispettive risorse e il runtime. Un riscontro datato non autorizza cambi Production.


## Ricognizione provider — 16/11/2026 (baseline v2.474.0)

**Fonte GitHub:** `main` `519f80c077b8ca40e8f3630ea4f110ffb342e012`, v2.474.0; PR #1168 solo documentazione/versione. Workflow `Milestone Verification` [#43771473060](https://github.com/gernotfound/logbook/actions/runs/43771473060), Firestore [#43771679958](https://github.com/gernotfound/logbook/actions/runs/43771679958), Static Assets [#43771707785](https://github.com/gernotfound/logbook/actions/runs/43771707785) con conclusione `success` sullo stesso SHA. La CI non prova i flussi Auth/Sync/erasure.

**Fonte Cloudflare:** Worker `thelogbook-frontend` con unico binding `ASSETS`; Worker privati `thelogbook-api-isolated` (`DB`, `AUTH_GATE`) e `thelogbook-cf03-auth-gate-isolated` (`DB`, rate limiter). `workers.dev` e preview disabilitati sui tre script; D1 sintetica `thelogbook-cf02-eu-isolated-20261113` ancora `jurisdiction=eu`. Lo script `thelogbook-cf03-kinde-http-isolated` **non figura nell'elenco dei Worker attivi**. Nessun readback di schema/ledger, dati sanitari, secret o configurazione Kinde in questa sessione, e nessuna mutazione Cloudflare.

**Stato servizi:** frontend `ACTIVE` soltanto per Static Assets; API e Auth Gate `ACTIVE-ISOLATED`, non equivalenti a endpoint applicativi pubblici; HTTP Kinde `CANDIDATE` non distribuito; Kinde `VERIFY-LIVE`; percorso Firebase nel browser `LEGACY-ACTIVE`; GO Auth/D1 e rilascio completo `NO-GO`. Non inferire localizzazione dell'intero trattamento da `jurisdiction=eu`.

## Checkpoint storico dei servizi — v2.473.0, 15/11/2026

**GitHub main:** `2702a5898004451028201d872112e58a5a800ab0` (v2.473.0). La baseline v2.464.0 descritta sotto è storica. Le [PR #1166](https://github.com/gernotfound/logbook/pull/1166) e [#1167](https://github.com/gernotfound/logbook/pull/1167) hanno introdotto soltanto chiamanti **candidati** browser per sessione Kinde → consenso → ADK → journal D1 e prima accettazione sanitaria D1. Non sono montati su `AuthContext`, né sono state attivate route o credenziali provider. CI PR [#43769436716](https://github.com/gernotfound/logbook/actions/runs/43769436716) e [#43770249310](https://github.com/gernotfound/logbook/actions/runs/43770249310) SUCCESS.

**Gate v2.473.0:** [Main/CodeQL #43770520566](https://github.com/gernotfound/logbook/actions/runs/43770520566), [Firestore #43770738175](https://github.com/gernotfound/logbook/actions/runs/43770738175) e [Static Assets + smoke HTTPS #43770785236](https://github.com/gernotfound/logbook/actions/runs/43770785236) SUCCESS sullo SHA esatto. Rilettura provider Cloudflare: `thelogbook-frontend` **ACTIVE** e solo binding `ASSETS`; `thelogbook-api-isolated` e `thelogbook-cf03-auth-gate-isolated` **ACTIVE ma privati**; `thelogbook-cf03-kinde-http-isolated` **NON distribuito**; database `thelogbook-cf02-eu-isolated-20261113` con giurisdizione `eu`. La presenza del database non prova l'intera residenza dei dati o GDPR.

**Mappa stati:** Kinde **VERIFY-LIVE**, nessun login/Google/password/reset live validato e workflow ≥15 non sincronizzato né collaudato; Firebase Auth/Firestore/App Check **LEGACY ma ancora chiamati dal browser**; Vercel backend **sospeso secondo evidenze precedenti**, con codice residuale e nessuna riattivazione autorizzata. Nessuna KEK o segreto Cloudflare attivo verificato in questo passaggio; nessun cambiamento al tenant Kinde, OAuth Google, DNS, servizi di posta o billing. API sanitaria pubblica e cutover restano **NO-GO**. Il [runbook](cloudflare-workers-migration.md) documenta i blocchi verificabili prima del GO.

## Checkpoint storico — 15/11/2026 (baseline v2.464.0)

**Baseline verificata prima di questo aggiornamento documentale:** `547915c1d98c9566d0951ccc04aeb2b7a32e69f6`, **v2.464.0**. L'HEAD effettivo e il suo SHA si leggono su GitHub. Sono integrati gli incrementi CRITICAL [#1153](https://github.com/gernotfound/logbook/pull/1153), [#1154](https://github.com/gernotfound/logbook/pull/1154), [#1152](https://github.com/gernotfound/logbook/pull/1152), [#1141](https://github.com/gernotfound/logbook/pull/1141), [#1155](https://github.com/gernotfound/logbook/pull/1155) e [#1143](https://github.com/gernotfound/logbook/pull/1143). Anche [#1157](https://github.com/gernotfound/logbook/pull/1157) e [#1158](https://github.com/gernotfound/logbook/pull/1158) sono integrate; Vite #1144 è chiusa senza merge perché assorbita. I loro controlli non dimostrano il GO applicativo.

**Verifiche separate sullo SHA v2.464.0:** [Main Release Gate / CodeQL 43757321851](https://github.com/gernotfound/logbook/actions/runs/43757321851), [D1/API/Auth Gate privati e compilazione Wrangler dry-run Kinde 43757321827](https://github.com/gernotfound/logbook/actions/runs/43757321827), [Firestore 43757550476](https://github.com/gernotfound/logbook/actions/runs/43757550476) e [Cloudflare Static Assets/smoke 43757573970](https://github.com/gernotfound/logbook/actions/runs/43757573970) **SUCCESS**. La compilazione di un candidato non costituisce deployment né test OAuth.

**Readback diretto Cloudflare (15/11/2026):** `thelogbook-frontend` presenta soltanto il binding `ASSETS`, al 100% e con `workers.dev`/preview disabilitati. `thelogbook-api-isolated` e `thelogbook-cf03-auth-gate-isolated` sono privati, hanno D1 EU isolata con read replication disabilitata, service binding Auth Gate e limiter dedicato. Il Worker `thelogbook-cf03-kinde-http-isolated` **non risulta distribuito** (HTTP 404 nel readback); nessuna KEK è presente nei binding osservati. OAuth Kinde, email/password/Google reali e il frontend Kinde non sono funzionanti; l'AuthContext pubblico usa ancora Firebase.

**Stati:** frontend Cloudflare Static Assets **ACTIVE**; due Worker D1/AuthGate **ACTIVE privati**; codice del Worker Kinde HTTP **CANDIDATO non distribuito**. Firebase Auth/Firestore/App Check e il proxy `/__/auth/` rimangono **LEGACY attualmente chiamati dal browser**; la scelta architetturale non li rende dismessi. Kinde è **VERIFY-LIVE**: redirect del tenant, policy password minima 15 caratteri, verifica/reset email, Google, quota e client secret server-side vanno riletti nell'applicazione Back-end web senza esporre credenziali. È vietato interpretare la D1 EU come garanzia sulla localizzazione degli altri servizi. Nessuna variazione DNS/OAuth Production, secret, billing o cancellazione dati in questo checkpoint.

**Preflight v2.464.0:** `cloudflare/auth/wrangler.kinde.isolated.jsonc` è solo una configurazione senza credenziali e senza route pubbliche. Il workflow ne ha verificato isolamento, test negativi e compilazione `--dry-run`, ma non ha creato un terzo Worker Kinde. La sequenza necessaria prima del GO è nel [runbook](cloudflare-workers-migration.md) e nella [guida Kinde](kinde-auth-setup.md).

**Gate password Kinde da verificare prima del GO:** Kinde per default richiede 8 caratteri, TheLogBook 15; servono workflow `user:new_password_provided` e collaudi di registrazione/reset sul provider. [Guida Kinde](kinde-auth-setup.md) · [docs ufficiali](https://docs.kinde.com/authenticate/authentication-methods/password-authentication/). Nessuna modifica al tenant né alla password policy effettuata.

## D1 EU isolata — schema remoto 10/10 verificato (15/11/2026)

**Readback ripetuto il 15/11, dopo gli incrementi di manutenzione:**
UUID invariato, `jurisdiction=eu`, primaria EEUR, read replication
disabilitata e ledger `0001`–`0010`. Conteggi: zero principal, sessioni,
ADK e job erasure; un documento e una receipt sintetici conservati.
Le sole SELECT hanno scritto zero righe. Non ripetere il provisioning
del token o le migrazioni sulla base dei checkpoint storici sotto.

**COMPLETATO limitatamente allo schema D1 isolato.** Il
[workflow manuale #43702489692](https://github.com/gernotfound/logbook/actions/runs/43702489692) è terminato
**SUCCESS** sullo SHA `5ca7afaca94e4431e298595eecdd2a023546fd21`
di `main` (v2.446.0). Wrangler ha applicato `0009` e
`0010`. La lettura diretta successiva di Cloudflare conferma
il ledger **`0001`–`0010`**, `jurisdiction=eu`, repliche
disabilitate, Time Travel bookmark disponibile, view
`sync_writable_cloud_key`, tabella
`health_erasure_finalizations`, relativi trigger e colonne
erasure. Zero account/sessioni/ADK/job erasure reali;
**un documento e una ricevuta sintetici preservati**.
Nessun dato Firebase trasferito.

Il token GitHub `CLOUDFLARE_D1_API_TOKEN` ha funzionato
nel workflow: disponibilità e permessi sufficienti verificati
per questa esecuzione, **non** policy IAM esatta, scadenza
o eventuale revoca. Non sono stati eseguiti restore, prove
end-to-end Auth/Sync/consenso/cifratura/erasure, né verifiche
prestazionali o di quote. **NO-GO full-stack**; Worker API
e Auth Gate non sono resi pubblici dalla migration.

## Checkpoint storico credenziali prima dell'esecuzione — 15/11/2026

**Stato dichiarato dal proprietario (non attestato mediante lettura IAM):**
creato un API token Cloudflare distinto da quello Worker e salvato nel repository
GitHub Actions con il nome **`CLOUDFLARE_D1_API_TOKEN`**. Nessun valore del
secret è stato ricevuto né salvato nel codice. Scope D1 Edit, durata, account
autorizzato, accessibilità del secret al workflow e valore della variabile
`CLOUDFLARE_ACCOUNT_ID` devono ancora essere convalidati al gate manuale.

**Stato D1 verificato separatamente:** provider EU isolato
`thelogbook-cf02-eu-isolated-20261113`, ledger ancora a
**`0008/0010`**, repliche disabilitate. Non risulta ancora un
`workflow_dispatch` per la migrazione remota; nessuna modifica SQL è stata
eseguita in questo aggiornamento. Il prossimo intervento è il dispatch
main-only della procedura Wrangler già versionata, con controllo successivo
diretto di schema e ledger. Il registro non dà GO ad Auth, Sync, consenso,
cifratura o erasure. Dettagli nel
[runbook operativo](cloudflare-workers-migration.md).

## Verifica D1 storica precedente a token e migrazione — 15/11/2026

Sul `main 53f8a5562d9952c3f70c0175ee212f88e7f92d6b` (v2.445.0)
la lettura diretta Cloudflare della D1 EU isolata, UUID fissato dal
`wrangler.isolated.jsonc`, ha restituito otto migrazioni su dieci e
nessuno degli oggetti nuovi di `0009`/`0010`. Time Travel è disponibile,
read replicas sono disattivate; nessun principal, sessione, ADK o job reale,
ma un documento e una ricevuta sintetici esistono. Non è stato eseguito
un workflow D1 manuale su GitHub.

**Stato: VERIFY-LIVE / BLOCCATO sull'esecuzione delle due migration remote.**
Le credenziali GitHub `CLOUDFLARE_D1_API_TOKEN` sono di disponibilità
non verificabile dal connettore; il workflow ha comunque bisogno del
permesso minimo **D1 Edit** su un token diverso da quello Workers e di
avvio manuale `workflow_dispatch` su `main`. Nessun SQL eseguito via
connettore Cloudflare per bypassare backup, preflight o audit del workflow.
I passaggi operativi e i criteri di accettazione sono riportati nel
[runbook Cloudflare](cloudflare-workers-migration.md). Nessun nuovo
permesso provider, costo, deploy pubblico o GO Auth/Sync è stato attivato.

## Checkpoint B-03 storico precedente alla migrazione D1 — 15/11/2026

La [PR #1135](https://github.com/gernotfound/logbook/pull/1135) è stata
squash-merged in `main ed31c42af38e065dd448308e6c7d546ae80978e6` (v2.444.0). CI PR [#43662166211](https://github.com/gernotfound/logbook/actions/runs/43662166211), [Main Release Gate/CodeQL #43696757160](https://github.com/gernotfound/logbook/actions/runs/43696757160), [Worker API e Auth Gate privati #43696757245](https://github.com/gernotfound/logbook/actions/runs/43696757245), [Firestore #43696941939](https://github.com/gernotfound/logbook/actions/runs/43696941939) e [Cloudflare Static Assets/smoke #43696964223](https://github.com/gernotfound/logbook/actions/runs/43696964223) tutti **SUCCESS** sull'esatto SHA. Firestore non ha effettuato scritture: Rules e indici erano già convergenti.

La D1 sintetica EU resta al ledger remoto `0001`–`0008` (otto su dieci),
verificato direttamente dopo il merge: non sono presenti identità, sessioni,
chiavi cloud o job reali. Il workflow di migrazione D1 isolata è disponibile
soltanto per dispatch manuale dopo preflight/CI, ma non eseguito; richiede
`CLOUDFLARE_D1_API_TOKEN` separato in GitHub Secrets. Non è stato autorizzato
il GO funzionale dei Worker, della sincronizzazione o di OAuth/posta Production.

## Verifica provider Cloudflare storica pre-migrazione — 15/11/2026

Readback diretto del provider: la D1 isolata ha giurisdizione `eu`,
repliche disabilitate e Time Travel bookmark disponibile, ma il ledger
attesta solo `0001`–`0008` su dieci migration SQL in `main`.
Sono presenti soltanto fixture sintetiche (un record documento e una
ricevuta); non risultano principal Kinde, sessioni, ADK cloud o job
erasure. API e Auth Gate Workers sono privati, entrambi legati a questa
D1, senza workers.dev né preview, e non sono pubblicati agli utenti.
Il frontend su `thelogbook.me` rimane un percorso distinto.

Il workflow main-only integrato in PR #1135 attende l'attivazione manuale per l'applicazione delle
migrazioni `0009`/`0010` con Wrangler ufficiale, backup, allowlist
SQL, preflight dell'identità e post-readback del ledger. **Non è stato
ancora eseguito**. È necessario un secret GitHub separato
`CLOUDFLARE_D1_API_TOKEN` con permesso D1 write minimo, senza
ampliare il token Workers già esistente. Nessuna modifica a DNS, OAuth,
Cloudflare pubblica o dati Production; nessun GO Auth/Sync/erasure/restore.
Conservare il checkpoint storico del 14/11 come tale.

## Checkpoint GitHub storico precedente al merge B-03 — 15/11/2026

`main f10dd7089a4633096869faf88482250fe26b8edc` (v2.442.0): nove PR #1125–#1133 squash-merged, zero PR aperte al checkpoint; [Main Release Gate/CodeQL #43658661516](https://github.com/gernotfound/logbook/actions/runs/43658661516), [Firestore #43658877933](https://github.com/gernotfound/logbook/actions/runs/43658877933) e [Cloudflare Static Assets #43658905338](https://github.com/gernotfound/logbook/actions/runs/43658905338) sono SUCCESS sull'esatto SHA. Firestore non ha richiesto modifiche a Rules o indici; il frontend ha superato lo smoke. Le attestazioni provider D1/Workers sotto sono del **14/11**, non nuove letture: `0009/0010` integrate su GitHub **non equivalgono a migrations applicate** sulla D1 remota.

## Target Cloudflare / Kinde

| Servizio | Stato osservato / perimetro | Gate prima del GO |
|---|---|---|
| **Kinde Identity** | Business `thelogbook.kinde.com`, regione `Europe - Ireland` selezionata nell'onboarding; applicazione `TheLogBook` Back-end web creata, Email Password e Google ON, Email Code OFF (ulteriore screenshot diretto `TheLogBook → Authentication` del 14/11/2026); Phone Code e Username Code/Password OFF. Si tratta di stati UI, non di una prova di login reale o del salvataggio letto da API. Il proprietario conferma cancellazione della app predefinita, rotazione secret Kinde, Google social connection associata a una sola applicazione, `Email address trust = Verify, then trust`, inserimento delle credenziali Google OAuth dedicate nel pannello Kinde; nessun secret memorizzato nel repository. Google Cloud: progetto dedicato `thelogbook-oauth`, client web `TheLogBook - Kinde` creato secondo conferma. **Google Search Console (14/11):** proprietà Dominio `thelogbook.me` verificata tramite TXT DNS aggiunto dopo autorizzazione una tantum Google↔Cloudflare; conservarlo. **Google Auth Platform → Branding (14/11):** screenshot successivo conferma **«Il tuo branding è stato verificato e viene mostrato agli utenti»**, con logo ufficiale PWA, homepage `https://thelogbook.me/about` e Privacy `https://thelogbook.me/privacy` visibili. Evidenza da screenshot, nessun read-back API o login testato. Il proprietario **ha inoltre confermato di aver salvato `Application homepage URI` Kinde = `https://thelogbook.me/`** (nessun read-back indipendente). `Application login URI` e le liste callback/logout Kinde risultavano vuote nella schermata precedente, senza successivi aggiornamenti dichiarati. **Google OAuth pubblicato 14/11:** screenshot Google Auth Platform `thelogbook-oauth` conferma `In produzione`, audience `Esterno` e `Torna al test` dopo la conferma del proprietario. Le pagine `/about` e `/privacy` sono state distribuite e verificate da Cloudflare run #43616173486. Il **Branding risulta approvato secondo le schermate successive**, ma questo **non prova un login reale via Kinde**. [Guida Kinde](kinde-auth-setup.md), [pagine pubbliche e logo #1013](https://github.com/gernotfound/logbook/issues/1013). | Verificare URL pubblici reali, Privacy accurata e aggiornata che descriva l'uso dei dati Google e link dalla homepage; nessun placeholder fittizio per superare Google. Proprietario richiede pubblicazione OAuth diretta dopo i prerequisiti; non è GO della PWA. Read-back callback/credenziali e scope Google senza mostrare secret, policy password ≥15 anche nel reset, OIDC/PKCE, sessioni, email, token, revoca, erasure, antiabuso, MFA, privacy/DPA/retention, quote Free e Safari iOS ancora da collaudare. Nessun dato salute in Kinde. |
| **Cloudflare Workers Static Assets** | Provider riletto 15/11: `thelogbook-frontend` su `thelogbook.me`, solo binding ASSETS, `workers.dev`/preview e preview del Custom Domain disabilitati. Release e smoke exact-SHA sono tracciati nelle PR #1146/#1148/#1149. Lo smoke byte-exact verifica anche l'assenza di script iniettati; le impostazioni Web Analytics sono una prova provider separata, non rilette in questo checkpoint. | Browser/guest, aggiornamento PWA e Safari fisico, rollback; lo statico non prova Auth/D1. |
| **Cloudflare Web Analytics / RUM** | Il 14/11 il provider aveva automatic setup attivo e iniettava script nel documento, contrariamente al requisito no telemetry. Corretto senza eliminazioni: **`auto_install=false`, ruleset `enabled=false`, zona `rum=manual`** (valore restituito dopo disattivazione auto-install); nessun snippet nel build. Resta esistente la risorsa Analytics storica. | Monitorare configurazione provider e risposta byte-exact su `thelogbook.me`; non riattivare tracking né cancellare dati storici senza autorizzazione separata. |
| **Cloudflare Workers API** | Provider riletto 15/11: `thelogbook-api-isolated` e `thelogbook-cf03-auth-gate-isolated` privati, stessa D1 EU, `AUTH_GATE` e limiter; `workers.dev`/preview disabilitati e nessun binding secret KEK. I contratti Auth/consenso/erasure nel codice main non sono stati eseguiti contro Kinde reale. | Worker HTTP Kinde e frontend ancora da collegare, test Kinde/CSRF/session rights-only, ADK, quote/abuso e recovery prima di API pubbliche. |
| **Cloudflare D1** | Sandbox `thelogbook-cf02-eu-isolated-20261113` EU, repliche off: **`0001`–`0010` applicate e verificate**, [workflow #43702489692](https://github.com/gernotfound/logbook/actions/runs/43702489692) SUCCESS + readback Cloudflare indipendente su ledger, view, tabella, trigger e colonne; fixture sintetiche conservate, zero account/chiavi/job reali. Nessun cron erasure attivo. | Test restore, quote/CPU, custodia KEK, Auth/consenso/sync/erasure end-to-end e anti-resurrection. D1 EU non localizza Workers, OAuth o log. |
| **Cloudflare DNS / IONOS** | Zona attiva; il web apicale è instradato al Worker tramite DNS proxied originless; MX, DKIM, DMARC e altri record email IONOS rimasti invariati alla verifica provider del 14/11/2026. | Certificato assegnato e route attiva non sostituiscono smoke HTTPS e test browser sulla versione rilasciata; OAuth/posta Production e backend rimangono esclusi da questa autorizzazione. |

## Dipendenze del codice legacy da sostituire

| Servizio | Stato verificato / limite | Prossima azione tecnica |
|---|---|---|
| **Firebase Authentication / Firestore / App Check** | Import e chiamanti frontend/Rules sono ancora nel repository; l'Hosting Firebase storico è disabilitato secondo attestazione del proprietario. L'assenza di account/dati da migrare non dimostra equivalenza del nuovo runtime. | Portare login, autorizzazione, consenso, sync, cifratura, logout, diritti ed erasure e rimuovere codice/config/test obsoleti **solo dopo prove equivalenti**; non riattivare Hosting. |
| **Vercel Functions/Cron + Firebase Admin (storico)** | Il progetto Vercel `logbook` è stato eliminato l'08/12/2026 (conferma PO + 404 sul suo ID). La precedente sospensione e i deployment storici sono solo checkpoint; `vercel.json` e il preparatore del vecchio build sono rimossi; il controllo M7 impedisce di reintrodurli. Le Function/cron erano già state ritirate in PR #1726. Il codice Firebase Admin rimane per le suite e i contratti legacy, senza un backend Vercel disponibile. | Verificare separatamente dipendenze e IAM/credenziali Firebase ancora pertinenti, callback e allowlist esterne, retention/log presso i fornitori. Non ricreare Vercel o riattivare il backend per compatibilità; migrare i contratti ancora necessari su Workers/D1 e preservare i gate. |

## Sistemi tecnici e privacy

- **GitHub:** repository, PR, `Canonical Verification`, CodeQL, gate post-merge e review. CI verde non certifica provider o runtime.
- **Google OAuth — pagine pubbliche verificate:** su `main 23987f2dde6059e1d5357b79ba137f9effb1924a` sono state integrate le pagine `https://thelogbook.me/about` (homepage informativa) e `https://thelogbook.me/privacy` (informativa pubblica iniziale), con CSS locale e senza avvio Auth o storage. Cloudflare Workers Static Assets workflow [#43616173486](https://github.com/gernotfound/logbook/actions/runs/43616173486) **SUCCESS** e smoke HTTPS HTTP 200/MIME/byte-exact dei documenti; il login `/` resta invariato. Google OAuth `thelogbook-oauth` è pubblicato (Audience Esterno / In produzione) e il **Branding è verificato e visibile** secondo screenshot successivi del proprietario; né queste schermate né il deploy provano il flusso account completo. Le pagine pubbliche vanno riconciliate con i testi legali in-app e con i trattamenti Kinde/Cloudflare effettivi prima di GO Auth/GDPR; issue [#1013](https://github.com/gernotfound/logbook/issues/1013), [CF-03 #1057](https://github.com/gernotfound/logbook/issues/1057).
- **Ricerca e indicizzazione:** proprietà Dominio `thelogbook.me` **verificata su Search Console il 14/11/2026** (screenshot Google; TXT DNS aggiunto tramite integrazione Cloudflare, da conservare). URL canonico, `robots.txt`, `sitemap.xml` e indicizzazione dopo cutover vanno verificati separatamente; Search Console non è il backend fitness.
- **Analytics ed error monitoring:** nessun SDK esterno né auto-iniezione Cloudflare RUM sul client; il provider Web Analytics è attualmente inattivo per questo dominio (riletto 14/11). I dati storici di Analytics non sono stati censiti/eliminati. Log tecnici provider da valutare per minimizzazione e retention.
- **Fornitori email dismessi:** nessuna dipendenza operativa nel target. Gli account sono stati dichiarati chiusi dal proprietario e i record DNS dedicati sono stati eliminati e verificati su Cloudflare; l'eventuale retention delle vecchie console non è stata controllata indipendentemente. Nessuna riattivazione o attività di collaudo del vecchio percorso.

## Verifiche e confini

**Decisione 14/11/2026:** `thelogbook.me` è autorizzato come unico dominio di sviluppo pubblico del frontend, con `workers.dev` e preview disabilitati. Questa eccezione esplicita riguarda solo il web/DNS, **non** il GO funzionale. Il rilascio completo richiede conferme distinte per **Auth/email/Google, consenso sanitario, owner isolation, cifratura e chiavi, sync/ACK e offline, import/export, cancellazione e inattività, quote/rate, privacy, backup, PWA iOS, CI e rollback**. Niente spese, upgrade, dati Production, OAuth/posta Production o eliminazioni irreversibili senza autorizzazione appropriata.

**Fonti:** [runbook Cloudflare](cloudflare-workers-migration.md), [AGENTS](../../AGENTS.md), [servizi esterni](../../.agents/rules/external-services.md), [CI](../../.agents/rules/ci-verification.md), [epic #1053](https://github.com/gernotfound/logbook/issues/1053), [CF-03 #1057](https://github.com/gernotfound/logbook/issues/1057), [CF-09 #1063](https://github.com/gernotfound/logbook/issues/1063), [stato operativo hosting](cloudflare-current-state.md).

### CF-02 — checkpoint D1 e API private, 14/11/2026

Cloudflare readback su D1 sandbox conferma `eu`, primaria `EEUR`,
repliche lettura disabilitate e tutte le otto migrazioni applicate.
Nessun principal, sessione o OAuth attempt reale; vecchie fixture cifrate
preservate. Time Travel bookmark acquisito, restore non eseguito,
`PRAGMA integrity_check` non autorizzato nell'API REST. Al checkpoint iniziale, prima del deploy privato della PR #1117, il
provider registrava soltanto `thelogbook-frontend` (binding `ASSETS`).
La successiva verifica provider del 14/11 ha confermato anche i due
Worker API/Auth Gate privati, senza alcuna route pubblica. Non dichiarare
completato login, sessioni, consenso o sincronizzazione.

### CF-02 — verifica provider Workers API e permessi minimi (14/11/2026)

[#1117](https://github.com/gernotfound/logbook/pull/1117) merged,
`main f3fc9b138e62bfc1fc6beb22ce6f2c7ba5d4e2f0`; post-merge
CI e CodeQL main passati. Run di deploy privato
[#43638837192](https://github.com/gernotfound/logbook/actions/runs/43638837192):
due upload Worker riusciti, nessun target pubblico, ma step finale D1
REST **401** dal token GitHub Workers (run complessivamente rossa).
Provider readback Cloudflare separato conferma tre Worker totali:
frontend con solo ASSETS; i due servizi privati con binding alla D1
EU corretta, gate privato, limiter e URL di preview disabilitati.
Nessuna operazione su DNS/dati live/KEK o attivazione OAuth.
Correzione CI: verificare con lo stesso token meno privilegiato solo
le settings dei Worker; ledger D1 e `eu` restano attestazioni
Cloudflare indipendenti. Ciò non prova l'esecuzione delle API.

## Ritiro incrementale dei collegamenti di rete Firebase (18/11/2026)

Il frontend Cloudflare smette di inoltrare /__/auth/* a Firebase Hosting:
il proxy pubblico mantiene solo le quattro route Auth/session Kinde, senza
D1 fitness esposta e senza fallback esterno. Questo **non dismette il
progetto Firebase o i suoi dati/provider**; tali operazioni sono irreversibili
e richiedono inventario live e autorizzazione separata. AuthProvider,
Firestore, App Check e backend Vercel legacy restano nel codice; la loro
sostituzione è ancora parte delle issue CF-03/04/05/06/09. I workflow
Firestore non vanno disabilitati finché i dati e le responsabilità live non
sono stati verificati. Non utilizzare questo incremento come prova del GO
funzionale o della revoca delle autorizzazioni del provider.

## CF-08 recovery schema — verifiche provider 19/11/2026 (VERIFY-LIVE)

Il registro D1 EU di recupero ha il ledger da `0001` a `0004`. Le ultime
due migrazioni sono state applicate con la Query API D1 e verificate sul
provider. Stato `sealed`, generazione 1, zero owner, zero cutoff, repliche
di lettura disabilitate e bookmark Time Travel presente prima della
scrittura. Il D1 applicativo EU rimane a `0010`. L'API privata mantiene il
binding `RECOVERY_DB`. `CLOUD_ACCOUNT_KEK_V1` manca nell'API e `D1_API`
manca nel frontend. Il [runbook](cloudflare-workers-migration.md) riporta
le prove e il perimetro dell'operazione.

## CF-03 — confine runtime catalogo (18/11/2026, codice v2.517.0 candidato)

Lettura catalogo per guest/offline disaccoppiata da Firestore:
`catalogService.ts` usa seed, memoria e IndexedDB e non importa SDK
Firebase. Il refresh remoto legacy è confinato in
`firestoreCatalogAdapter.ts`, ancora raggiunto dal loader
Firestore account; questo **non dismette Firebase**, non modifica
alcun provider, dato live, catalogo pubblicato o permesso Google.
Il ritiro effettivo del provider resta VERIFY-LIVE dopo sostituzione
dei writer, AuthProvider e collaudo Kinde/D1.
