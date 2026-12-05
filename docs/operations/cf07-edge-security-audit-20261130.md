# CF-07 — Audit di sicurezza perimetrale, 30 novembre 2026

**Stato:** audit storico in sola lettura sulla baseline del 30/11, non inventario live e non mandato per modifiche edge. La #1061 indicata sotto è il riferimento di filone **alla data dell'audit**; la fonte corrente per lavori, priorità e GO è la [#1063](https://github.com/gernotfound/logbook/issues/1063), da confrontare sempre con il provider e il codice attuali.

**Ambito:** readback GitHub/Cloudflare di TheLogBook, non GO funzionale e non configurazione applicata. Base iniziale `main` `e1225137fa16501a57e3fb8a71babe9272c12a85`, riallineata a `c24cd1d2c663960ef4cfdc68c2843712603942f5` (#1588, #1594, #1591 e #1596: gate di deploy privati, regressioni replay OAuth e documentazione CF-03). Owner operativo: [#1061](https://github.com/gernotfound/logbook/issues/1061); sostenibilità [#1054](https://github.com/gernotfound/logbook/issues/1054). Ogni stato provider va ricontrollato prima del rilascio. Nessuna modifica DNS, WAF, rate limit, IAM, D1, OAuth o deploy è stata applicata durante questo audit.

## DEF-1 — Superficie effettivamente inventariata

| Confine | Readback provider | Limite della prova |
| --- | --- | --- |
| `thelogbook.me` | Zona Free attiva; unico Custom Domain associato a `thelogbook-frontend`; nessuna Workers Route di zona | Non attesta da solo comportamento HTTP del codice pubblicato |
| Frontend | `workers.dev` e preview/version URLs disabilitati; binding `KINDE_HTTP` e `D1_API` presenti; nessun cron | Il codice `cloudflare/auth-proxy.mjs` restituisce 404 per ogni route fitness, ma un binding non dimostra un bypass assente nel runtime |
| Worker privati | `thelogbook-api-isolated`, `thelogbook-cf03-auth-gate-isolated` e `thelogbook-cf03-kinde-http-isolated` elencati, tutti con `workers.dev` e preview disabilitati, senza cron | La sicurezza richiede controlli indipendenti anche dietro service bindings; lo stato dei deploy non è il risultato dei test |
| Job | `cloudflare/jobs/wrangler.isolated.jsonc` esiste; il Worker job CF-06 non compare fra gli script elencati | Non presumere un job attivo o un erasure completato dal solo codice |
| Sicurezza zona | `security_level=medium`; lista di ruleset gestiti Cloudflare presente | Nessuna prova da questa lista che ogni regola sia attiva sul traffico: gli entrypoint consultati hanno risposto 404 |
| WAF personalizzato / rate limit zona | Nessun entrypoint `http_request_firewall_custom` o `http_ratelimit` ottenuto (404) | Il readback non prova un enforcement WAF/rate personalizzato; gli endpoint API legacy hanno risposto 410 e non sono la fonte corrente |
| Turnstile | Zero widget nell'account; nessuna Siteverify applicativa rilevata | Non previsto come prerequisito del login; eventuale introduzione richiede analisi di valore/UX e verifica server-side |

L'incidente storico [#1036](https://github.com/gernotfound/logbook/issues/1036) riguarda **Firebase Hosting l'11/11**, non Cloudflare. I due export parziali riportano 10.639 richieste da uno stesso IP con user agent HeadlessChrome e circa 119,5 MB di `responseSize`; il dashboard mostrava 8,63 GB su un intervallo diverso. Non sono prove di 10.639 login, bypass delle API, challenge Cloudflare o compromissione D1. Senza il totale dei log non è possibile attribuire tutto il traffico né identificare un utente autentico dal conteggio delle challenge.

## DEF-2 — Contratto HTTP e finding dimostrato

- `cloudflare/auth-proxy.mjs` espone soltanto una lista chiusa Kinde; le route `/v1/*` fitness vengono rifiutate prima del service binding. Nessun flag di test apre le route.
- `cloudflare/first-party-api-candidate.mjs` verifica host/origin, metodo, query, `Content-Length` preliminare e forwarding di header ammessi; Kinde possiede cookie/redirect, la replica D1 non può impostarli. Il Worker privato replica effettua limite byte reale, idle di 2 s, totale di 15 s e controlli sessione/consenso/owner independentemente dal gateway.
- Il lettore del webhook `cloudflare/auth/kinde-deletion-webhook.mjs` prima di questa correzione limitava a 32 KiB ma attendeva senza termine `reader.read()` e **attendeva anche la Promise di cancellazione**. Un body fermo o un `cancel()` che non si risolve rendeva la richiesta pendente. Il webhook è dietro `CF06_KINDE_WEBHOOK_ENABLED`; non inferire che sia già attivo in Production. La correzione usa 2 s di idle, 15 s totali e cancel best-effort; input malformato → 400, timeout/guasto di stream → 503 retryable per Kinde, nessun accesso D1 prima di un JWT valido. Non amplia le route né i diritti.
- Le regressioni CF-07 esercitano frontend → Kinde Worker reale con stream bloccato, trickle, oversized e UTF-8 invalido, senza dati o traffico Production; le regressioni CF-06 preesistenti continuano a verificare firma, owner e prova di erasure.
- **Secondo difetto in codice candidato CF-06:** i lettori delle risposte Kinde Management (DELETE/GET e token M2M) limitavano i byte, ma potevano attendere indefinitamente lo stream o `cancel()` anche dopo una risposta HTTP iniziale. Il nuovo lettore comune collega il limite di lettura al `AbortSignal` della richiesta outbound (5 s), pone un tetto alle parti ricevute, controlla byte/UTF-8/JSON e non attende la cancellazione. Timeout, risposta incompleta o malformata rimangono `unconfirmed`/token non disponibile; non producono prova di cancellazione né receipt. Le regressioni usano solo stream sintetici e cancellazione che non termina. Il job resta non attivato nel provider secondo il readback precedente.
- **Terzo difetto trasversale (DEF-2/4):** uno stream sintetico che emette senza fine blocchi vuoti soddisfa i limiti in byte, mentre la catena di microtask può impedire ai timer di timeout di essere eseguiti. I lettori di body D1, webhook Kinde e risposta OAuth Kinde hanno ora un budget finito anche sul **numero di chunk**. L'API D1 consente più chunk al crescere del limite byte della route (minimo 256), poi risponde 413 senza scrivere receipt o ACK; il webhook rifiuta con 400 prima della verifica JWT/D1; la risposta OAuth fallisce in modalità chiusa. Il test usa stream locali con `cancel()` volutamente non risolto e controlla anche un JSON legittimo frammentato in 128 parti. Queste prove non dimostrano buffering, chunking o timeout della rete Cloudflare/Kinde Production.

## DEF-3 · Limite del gateway per il controllo sessione

Il frontend pubblico applica un budget separato a `POST /api/auth/session`
prima di invocare il Worker Kinde. Il limite iniziale è 180 richieste ogni
60 secondi per IPv4 o prefisso IPv6 /64, per location Cloudflare. Le richieste
prive di attribuzione affidabile condividono un budget separato. Il valore
iniziale lascia margine ai browser dietro NAT. La serie aggregata del 01/12
non consente di stimare i picchi di una singola rete.

Il gateway rifiuta con 429 al superamento del budget e con 503 quando il
binding non è disponibile. Nessun IP o digest del budget sessione attraversa
il service binding. AuthGate conserva il proprio limite per sessione.
OAuth, logout, webhook e il blocco pubblico delle API fitness restano
fuori da questo contatore. Il workflow verifica anche il normale 401 senza
cookie con una singola richiesta, senza creare sessioni.

Il [limite nativo Workers](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
è approssimativo per location. Dopo il rilascio, leggere la configurazione
della versione attiva e osservare i 429 aggregati su questa route prima di
valutare una correzione di soglia. Mancano ancora prove di quota complessiva
e falsi positivi in condizioni d'uso reali.

## DEF-3 — Rate limiting: livelli e residui (checkpoint pre-intervento)

Readback Production: il Worker Kinde ha `AUTH_RATE_LIMITER` **20/60 s** e AuthGate ha `API_RATE_LIMITER` **60/60 s**. Il gateway invia un digest del client edge per fase OAuth; IPv6 usa /64; il Worker privato applica un bucket separato per richieste senza attribuzione trusted. AuthGate limita per hash del token di sessione, prima della query D1; cookie casuali distinti producono tuttavia chiavi distinte. Questi limiti sono **approssimati per colo** secondo [Cloudflare Rate Limiting bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/), non un tetto globale rigido né un filtro prima di ogni invocazione Worker. Un flood di token casuali, richieste statiche o invii Kinde hosted può quindi consumare risorse fuori dal perimetro di questi contatori.

L'attuale limite edge `20/60 s` non è applicato a `/api/auth/session`: imporlo invariato per IP rischierebbe falsi positivi per utenti dietro NAT condivisi, poiché il client può verificare la sessione più di una volta per accesso. **Residuo esplicito:** richieste di sessione con cookie casuali distinti possono consumare invocazioni e verifiche prima di essere fermate da un limite aggregato. Una difesa per identità di rete, tarata su misure reali e separata dal limite per sessione, richiede valutazione di soglie, IPv6/NAT e della posizione pre-Worker del controllo prima di approvare una modifica provider. Questa PR non applica una soglia arbitraria e non cambia le route pubbliche.

Senza readback Kinde non sono dimostrati i limiti effettivi di registrazione, email verification, password reset e resend hosted. Non impostare Turnstile come dipendenza obbligatoria senza una decisione motivata e la verifica `Siteverify` server-side (token, hostname, action, TTL e single-use).

## DEF-4 — Modello preliminare Free, NON benchmark

Fonti ufficiali: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) (100.000 richieste Worker/giorno per account Free, 10 ms di CPU per invocation), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) (5.000.000 righe lette/giorno, 100.000 scritte/giorno, 5 GB complessivi Free), [Workers rate limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) (limiti approssimati per colo). D1 Free rifiuta le query al superamento delle quote, non offre capacità extra automatica.

Per rendere esplicito il rischio, **simulazione aritmetica** con **100% di utenti attivi quotidianamente**, 10 richieste HTTP dinamiche **in ingresso** per utente/giorno, una catena *ipotetica* di tre esecuzioni Worker interne per ingresso (gateway + privato + AuthGate), 1.000 righe D1 lette e 50 scritte per utente/giorno, inclusi indici. **Correzione metodologica 04/12/2026:** le esecuzioni chiamate tramite service binding non vanno automaticamente sommate alle richieste fatturabili sul modello Workers **Standard**: secondo il [pricing ufficiale](https://developers.cloudflare.com/workers/platform/pricing/#service-bindings), un ingresso e i suoi service binding contano come una richiesta a pagamento e consumano CPU aggregata. L'esempio delle tre esecuzioni è una stima del **lavoro interno**, non del contatore richieste; attesti pilota e ricontrolli possono modificarla. Se il modello di billing effettivo è legacy o diverso, questa equivalenza non va presunta. La proprietà `usage_model=standard` non dimostra da sola l'abbonamento **Workers Free**. Nessuna cifra sotto è una misura del prodotto: sostituirla con ingressi, CPU, `rows_read` e `rows_written` osservati su una vertical slice approvata.

| Utenti attivi/die | Ingressi HTTP dinamici/die (quota Free 100k **se applicabile**) | Esecuzioni Worker interne ipotetiche (NON quota richieste) | D1 rows read/die (quota Free 5M) | D1 rows write/die (quota Free 100k) |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 1.000 (1%) | 3.000 | 100.000 (2%) | 5.000 (5%) |
| 500 | 5.000 (5%) | 15.000 | 500.000 (10%) | 25.000 (25%) |
| 1.000 | 10.000 (10%) | 30.000 | 1.000.000 (20%) | 50.000 (50%) |

Il modello **esclude** traffico ostile, app refresh, retry, password reset Kinde, job, distribuzione di account tra più dispositivi, altri progetti dell'account, storage crescente e margini di picco. Il dato CPU non è convertibile da richieste: un singolo percorso oltre 10 ms può fallire anche molto sotto la quota giornaliera. I dati D1 sono aggregati tra database Free dell'account. Nessun GO per 100/500/1.000 utenti senza misure su percorso rappresentativo, correlazione con #1054 e failure recovery senza ACK inventati. Stress solo locale/CI.

## DEF-5 — Osservabilità e risposta agli incidenti

- Readback dei quattro Worker: `logpush=false`; nessuna telemetria applicativa identificante aggiunta. **Nuovo readback Analytics SQL in sola lettura alle 17:36 UTC del 30/11:** query aggregate dal giorno UTC in corso, filtrate ai soli Worker e alle due D1 TheLogBook (nessuna colonna IP, UID, cookie, query SQL, URL OAuth o payload selezionata). Le [funzioni SQL applicano automaticamente i pesi del campionamento](https://developers.cloudflare.com/analytics/sql-api/datasets/): `COUNT`, `SUM`, `AVG` sono stime se la sorgente è campionata, non conteggi di tutti gli eventi. Non moltiplicare nuovamente per `sampleInterval`.

  | Worker | Invocazioni stimate 30/11 UTC fino alle 17:36 | CPU media / p95 campionato | 429 / 5xx osservati nella serie |
  | --- | ---: | ---: | ---: |
  | `thelogbook-frontend` | 382 | 0,43 / 1,17 ms | 0 / 0 |
  | `thelogbook-cf03-auth-gate-isolated` | 54 | 1,69 / 4,04 ms | 0 / 0 |
  | `thelogbook-cf03-kinde-http-isolated` | 58 | 1,17 / 2,29 ms | 0 / 0 |

  Il Worker `thelogbook-api-isolated` **non compare nel campione** della giornata, che non dimostra zero invocazioni. Per le due D1 Production, `events.d1Queries` riporta circa **4.073 righe lette / 18 scritte** nell'app e **579 lette / 0 scritte** nel Recovery; sono stime analytics, non fatturazione certificata, prova del comportamento dell'app fitness né misura di picco. La query aggregata è distinta da HTTP status e WAF enforcement: 404/405 non dimostrano bot, 200 non dimostra utenti autentici, nessun 429 nel campione non prova assenza di rate limiting o di abusi. Non sono state estratte serie per client/IP, distribuzioni NAT, bot score individuali o log con dati sensibili; manca la calibrazione per un cap pre-Worker su `/api/auth/session`. Cloudflare Web Analytics resta fuori dal perimetro di questo audit e non ne è autorizzata l'attivazione.
- Soglie **proposte**, da calibrare con serie di più giorni, picchi e distribuzione per route (la lettura parziale del 30/11 non basta): informativa a 50%, warning a 70%, blocco operativo di nuove campagne/prove a 85% di qualsiasi budget Free giornaliero; immediata indagine su aumento 429, 408, 5xx, `exceededCpu`, anomalie di traffico Auth e qualunque fallimento di recovery. Il 401 isolato non è prova di attacco. Preservare il journal e ridurre retry per 429/5xx/quota, senza segnare un batch come ACK.
- In log, issue pubbliche e metriche personalizzate non inserire URL con query OAuth, cookie, token, IP, UID/owner, claim, payload JWT, ciphertext, dati salute, body request, header segreti o stack contenenti dati privati. Preferire conteggi aggregati per classe HTTP e route template non identificanti. L'assenza di Logpush non elimina l'esistenza di log provider.

### Follow-up DEF-3/5 · 01/12/2026, solo lettura

L'Analytics SQL Cloudflare `events.httpRequests` (GET, zona `thelogbook.me`, `requestSource='eyeball'`, path esatto `/api/auth/session`) ha fornito **stime pesate** dal 24 al 30/11 UTC, senza leggere IP, UID, cookie, body o query OAuth. Il 29/11 fra le 12:00 e le 13:00 UTC si osservano circa **191 richieste**, di cui **14 HTTP 429**; su finestre da 10 secondi: **30 richieste alle 12:26:40**, **22 alle 12:42:40**, **16 alle 12:44:20 con 7 risposte 429**, **11 alle 12:44:30 con altre 7 risposte 429**. `securityAction='unknown'` non permette di attribuire i 429 al WAF o al limite Worker, né inferire attacchi, origine client o falsi positivi. Il campionamento e la mancata segmentazione per rete non consentono di trasformare i picchi complessivi in una soglia per IP. Nessuna modifica lato provider e nessuno stress su Production.

Nuovo readback dei ruleset della zona: quattro managed ruleset elencati, ma entrypoint `http_ratelimit` e `http_request_firewall_custom` ancora non trovati (404); la lista dei managed ruleset non misura le mitigazioni effettive. La protezione per-cookie di AuthGate resta aggirabile mediante token casuali distinti e richiede un controllo aggregato separato **prima** dei costi D1, da progettare senza fissare in anticipo un limite NAT/IPv6. Confrontare misure nuove e osservazioni legacy prima del GO.

## Azioni esterne bloccate dal mandato e piano reversibile

**Non applicare in questa PR. Nessuna regola WAF è pronta da eseguire.** Il vecchio esempio `20 richieste/10 secondi per IP` è **ritirato come proposta configurabile**: il readback aggregato del 01/12 mostra picchi `/api/auth/session` di 30 e 22 richieste ogni 10 secondi. Poiché questi sono conteggi complessivi, non per IP, **non provano** che una soglia per IP avrebbe bloccato richieste legittime, ma impediscono di considerarla tarata. Servono distribuzioni per rete gestite nel perimetro autorizzato e valutazioni NAT/IPv6, oltre a una decisione esplicita sul rischio di falsi 429.

Per una *eventuale* singola regola WAF Free, il perimetro da valutare è la lista chiusa di route `/api/auth/kinde/start`, `/api/auth/kinde/register` e `/api/auth/session`; **soglia, azione e durata sono da determinare prima di qualsiasi configurazione**. Non usare callback OAuth, webhook Kinde, erasure, asset statici o `/v1/*` già chiuse come bersagli senza un'analisi indipendente. La [matrice ufficiale WAF Rate Limiting](https://developers.cloudflare.com/waf/rate-limiting-rules/) limita Free a campi *Path* e *Verified Bot*, IP, una regola e finestre di 10 s: non usare nelle espressioni Free `http.host`, metodo, header, fingerprint o caratteristiche NAT support. L'enforcement non è globalmente esatto. Prima di scrivere sul provider verificare che la regola sia effettivamente ammessa dal piano e osservare la distribuzione del traffico per le route senza IP nei report pubblici. Se approvata: (1) salvare readback del ruleset precedente e verificare assenza conflitti con eventuali nuove regole; (2) creare la regola nello stato e nella forma approvati; (3) verificare login normale da reti distinte e campioni bounded esplicitamente autorizzati, distinguendo 429 edge da 429 Worker e verificando i falsi positivi; (4) rollback disabilitando **solo questa regola**, e ricontrollare il readback e il normale login. Non effettuare stress Production né deploy automatico della regola.

**Dipendenze da coordinare:** CF-02 inventario Worker/route e costi; CF-03 Kinde, timeout webhook, rate limit OAuth/sessione; CF-05 erasure/consenso e fallimento sicuro delle letture. CF-06 possiede l'attivazione del webhook e i suoi ACK/receipt. CF-09 #1063 possiede il GO; nessun merge/deploy e nessuna apertura fitness derivano da questo audit.
