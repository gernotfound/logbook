# Cloudflare/Kinde — guida operativa

**Decisione PO 06/12/2026 — rollback storico D1 ritirato.** Applicare [AGENTS.md](../../AGENTS.md) e [CF-08](cloudflare-d1-recovery.md): non riprendere replay post-bookmark, barriera di rollback o scalabilità del census storico. Restano vertical slice guest→account, sicurezza runtime/erasure, Recovery indipendente e pin, accesso pilota limitato e recuperabilità essenziale. I checkpoint datati non sono un backlog.

[La #1063](https://github.com/gernotfound/logbook/issues/1063) raccoglie lavori attivi, blocchi, criteri di accettazione e decisioni del product owner. [AGENTS.md](../../AGENTS.md) e i contratti specialistici governano il processo e gli invarianti.

## CF-09 — stato corrente e riferimenti per la migrazione

**Vercel eliminato:** il PO ha rimosso il progetto `logbook`; readback del precedente ID `404 Project not found` (08/12/2026). È vietato ricrearlo o riattivare endpoint, cron o deploy. Le vecchie Function non sono più nei sorgenti ([PR #1726](https://github.com/gernotfound/logbook/pull/1726)); `vercel.json` e M7 sono soltanto guardrail anti-reintroduzione. La verifica del fornitore non dimostra revoca di credenziali Google, rimozione di callback/allowlist esterne o cancellazione di log/copie residue: sono controlli separati e autorizzati.

**Frontend pubblico:** guest locale + Kinde identity-only, nessun accesso account fitness e nessun fallback Firebase. La build esclude i moduli provider legacy e azzera le configurazioni ereditate; il catalogo usa l'adapter Static Assets nei percorsi aggiornati. Firebase Auth/Firestore/App Check, Rules e test isolati rimasti non diventano servizi pubblici. I ritiri CF-09 sono documentati nelle [PR #1724](https://github.com/gernotfound/logbook/pull/1724), [#1725](https://github.com/gernotfound/logbook/pull/1725), [#1726](https://github.com/gernotfound/logbook/pull/1726), [#1727](https://github.com/gernotfound/logbook/pull/1727), [#1729](https://github.com/gernotfound/logbook/pull/1729) e [#1732](https://github.com/gernotfound/logbook/pull/1732), senza duplicarne i checkpoint.

**Ultimo taglio Git integrato:** la [PR #1734](https://github.com/gernotfound/logbook/pull/1734) ha ritirato `server/accountDeletion/httpAuth.ts` e l'accessor App Check Admin senza chiamanti. La suite HTTP M7 conserva invece prove Kinde di autenticazione recente, CSRF, sessione e ricevute; la sua rimozione non autorizza cancellazione o GO.

**Contratti da preservare:** sessione e reautenticazione Kinde con CSRF/state/nonce/PKCE, consenso distinto guest/account, chiavi separate, journal cifrato durevole, ACK autentici, diritti, receipt e cancellazione finale con Recovery indipendente. I Worker candidati per consenso, deletion ed erasure e il loro scheduler non autorizzano GO Production; operazioni IAM/credenziali, provider o dati richiedono mandato specifico. Stato e criteri nella [#1063](https://github.com/gernotfound/logbook/issues/1063). Le evidenze dei tagli intermedi rimangono nella cronologia Git e nelle PR, **non** sono un backlog da riaprire.

## CF-06 — equivalenza delle operazioni account e validazione del redirect di cancellazione (candidato 07/12/2026)

Il confronto fra il vecchio ingresso Firebase/Vercel e il candidato Kinde/Workers/D1 conferma che **la pulizia dei moduli account Firebase non può essere conclusa per semplice assenza dalla UI pubblica**. La sessione Kinde identity-only usa logout della **sola sessione applicativa corrente**, non equivale alla vecchia revoca globale Firebase; consenso, diritti, cancellazione e recupero dei dati cifrati hanno un ciclo D1/Recovery distinto. Le suite Firebase e Firestore/Rules ancora attive restano oracle di invarianti, non funzioni autorizzate nel nuovo backend. Non introdurre bridge per utenti pre-lancio, dual-write, fallback Vercel o finte prove di successo.

**Correzione nella PR #1724:** `requestKindeCandidateAccountDeletion` richiede ora la URL di reauth nel formato esatto prodotto dal Worker Kinde con `state`, `nonce` e PKCE canonici, undici query parametri senza duplicati o extra, `prompt=login`, `max_age=0`, issuer e callback dedicati. I test rifiutano URL incomplete, alterate, opache o estranee. [Milestone Verification #47802033714](https://github.com/gernotfound/logbook/actions/runs/47802033714) **SUCCESS sul codice prima delle note** (21 success + 2 skipped); il successivo commit `632ccd9c` ha superato il [gate exact-SHA #47802763512](https://github.com/gernotfound/logbook/actions/runs/47802763512). Qualsiasi ulteriore commit, compresa la presente correzione documentale, richiede una nuova validazione. Il Worker conserva e verifica state/browser hash, sessione e prova temporale firmata; la validazione browser non dimostra l'effettiva riautenticazione. `GET deletion/status` usa una capacità browser separata e può restituire `recorded`, `processing` o `complete` soltanto con prove trusted, senza effettuare purge locale.

**Bloccanti indipendenti:** il Worker scheduler CF-06, il gate Recovery e la rimozione Kinde-last richiedono attivazione, inventario live, autorizzazioni e collaudo; il solo codice non autorizza una cancellazione Production. La dismissione delle API Vercel, delle Rules/CI Firestore, dell'SDK Firebase o delle credenziali IAM richiede prove di equivalenza complete e GO separato. Il fitness pubblico resta NO-GO.

## CF-03 — revalidazione sorgente guest dopo l'ultimo controllo Kinde (candidato)

Preflight, staging, mittente receipt-first e readback D1 rileggono le prove locali dopo l'ultimo controllo di rete. Il marker di revoca guest viene ricontrollato nel CAS di staging e subito prima di un nuovo invio: una revoca tardiva non autorizza il batch, ma una ricevuta D1 già esistente può ancora provare l'ACK originale senza ritrasmissione. Il readback distingue guest divergente e account cambiato. La finalizzazione ricontrolla il consenso guest nella transazione che registra il marker durevole; anche il recupero del marker storico verifica nuovamente escrow e stato account dopo il digest guest, senza invalidare le successive modifiche business lecite. Regressioni sintetiche sulla revoca/ciphertext durante l'ultima risposta Kinde, prefisso/completo, staging, receipt-only, revoca nella transazione di finalizzazione ed escrow perso durante la verifica di un marker già salvato. Il digest condiviso confronta i byte IndexedDB anche dopo l'attesa WebCrypto; il primo commit business+journal verifica il consenso guest nella transazione e il retry già staged riconvalida le prove dopo la rete. Nessun purge, cutover, nuovo writer o GO; una revoca simultanea a un HTTP già inviato rimane distinta dalla protezione pre-invio.

## CF-08 — protezione delle richieste in corso (candidato)

Il lavoro di semplificazione Recovery riusa il fence e la generazione della D1 indipendente; le richieste sync, chiavi e diritti mantengono la stessa prova durante le operazioni asincrone. Il nuovo controllo pre-scrittura riduce la finestra di race, senza costituire una barriera atomica cross-D1. Vedere [Recovery CF-08](cloudflare-d1-recovery.md#cf-08--continuità-della-generazione-durante-una-richiesta-candidato) e #1063. La fixture locale della prova a freddo invalida sessioni e tentativi OAuth transitori prima della riapertura sintetica, senza modificare le prove di erasure. Non è uno strumento operativo. Non attesta ripristino operativo, chiusura C3 o GO fitness.

## CF-04 — controllo finale readiness e diagnostica journal (candidato)

Il gate locale rilegge l'envelope cifrato dopo l'ultimo accesso trusted Kinde e verifica snapshot invariato e lease ancora valido prima della callback. La diagnostica read-only della replica offline confronta il journal dopo l'ultimo accesso, anche quando era vuoto. Tre regressioni su edit concorrente durante la risposta di consenso: journal originario vuoto o non vuoto, nessuna ricevuta inventata, nessuna sovrascrittura della modifica concorrente. Realm e submit consumano lo snapshot attestato; il guard del commit ordinario verifica la stessa incarnazione, lease, consenso e assenza di barriere dentro IndexedDB, preservando il merge di edit compatibili sul medesimo writer. Tre regressioni ulteriori su fence integrità, checkpoint scaduto e modifica indipendente concorrente. Le osservazioni non sono lock cross-tab né permessi per un futuro writer; rimangono i gate CAS e receipt.

## CF-04 — ripresa del journal cifrato in più batch (06/12/2026)

La [PR #1706](https://github.com/gernotfound/logbook/pull/1706) introduce nel percorso candidato Kinde la ripresa, entro un budget limitato, di più batch D1 consecutivi da un journal cifrato **già durevole**. Ogni batch mantiene la ricevuta server e l'ACK IndexedDB atomico; nuovi edit concorrenti, errori, cambio sessione/consenso/replica o mancato progresso lasciano le modifiche in attesa, senza cancellazioni. Regressione sintetica su nove mesi di nutrizione in due batch, oltre alla prova preesistente per edit concorrenti.

Quando il bootstrap osserva un journal già vuoto e nessun intento D1 sigillato, la rilettura cifrata locale eseguita **dopo l'ultimo accesso trusted** basta per restituire `idle` e `journalDrained`: non richiede un ulteriore controllo Kinde che potrebbe fallire per quota o rete. Le prove precedenti su owner, consenso, replica e lease e il successivo gate di readiness restano obbligatori; un'intenzione sigillata o un journal non vuoto seguono ancora il percorso ricevuta/ACK.

**Il merge e il deployment non sono deducibili da questa guida:** verificarli sulla PR, sulla CI di `main` e nel provider Cloudflare. Anche dopo l'integrazione, la release pubblica rimane identity-only con le route fitness chiuse finché non interviene un GO specifico. La correzione non dimostra collaudo sanitario D1 Production, multi-dispositivo fisico o Safari reale e non conclude SYNC-3/C2, Recovery, C0–C5 o il GO. [Tracker #1063](https://github.com/gernotfound/logbook/issues/1063).

**Decisione operativa SEC-1 (05/12/2026, conferma successiva del PO):** la copia esterna della KEK è stata **verificata personalmente dal custode** secondo la sua dichiarazione; il proprietario chiede esplicitamente **di non effettuare un'altra attestazione SEC-1C**. Il risultato è **accettato come dichiarazione del custode**, non come test crittografico live osservato dagli agenti. Evitare nuove richieste di token, accesso alla chiave o cerimonie Wrangler. Fonte canonica e condizioni eccezionali di riapertura: [registro SEC-1A–D](cloudflare-d1-recovery.md#primo-campione-e-custodia). Gli altri gate C3/Recovery e il GO fitness restano separati.


## Evidenza storica REST-1/2 — 06/12/2026 (requisito ritirato)

Le PR [#1700](https://github.com/gernotfound/logbook/pull/1700) e [#1702](https://github.com/gernotfound/logbook/pull/1702) hanno verificato i limiti delle diagnostiche storiche e il controllo dei writer; [#1703](https://github.com/gernotfound/logbook/pull/1703) ha corretto il preflight CF-07 (gate [#47591106703](https://github.com/gernotfound/logbook/actions/runs/47591106703)). Il rollback D1, il confronto storico e la ricostruzione delle scritture sono ritirati; le prove originali restano nelle PR, non nel backlog. Il gate writer rimane valido per le mutazioni ordinarie. Nessun GO sanitario; stati C0–C6 e lavori attivi nella #1063, SEC-1C non ripetere.

## Checkpoint di integrazione — 05/12/2026 (storico, non GO)

La [PR #1700](https://github.com/gernotfound/logbook/pull/1700) è integrata con
squash su [`main 319e5f45`](https://github.com/gernotfound/logbook/commit/319e5f45ec4fa6f5ffee22bba4eea5c2bfc257db),
versione **2.936.0**, con controllo offline REST-1/REST-2 e inventario dei
writer. [CI candidata #47538121489](https://github.com/gernotfound/logbook/actions/runs/47538121489)
**SUCCESS 20/20** applicabili; [Main Release Gate #47540453173](https://github.com/gernotfound/logbook/actions/runs/47540453173)
**SUCCESS** sullo SHA integrato. CodeQL, catena di deployment e readback
runtime restano verifiche **distinte** dal Main Release Gate: gli esiti
operativi aggiornati sono registrati nella [issue #1063](https://github.com/gernotfound/logbook/issues/1063).
Le D1 applicativa e Recovery avevano al precedente readback **23/5 migrazioni**,
Recovery sigillata/generazione 1; nessuna nuova chiave, modifica dati o
attivazione fitness deriva dal merge. Il proxy pubblico continua a imporre
hard-404 per tutte le route D1. **Nessun GO sanitario**.

**Audit dei risultati già integrati:** recupero registrazione guest [#1668](https://github.com/gernotfound/logbook/pull/1668),
ripresa degli import [#1674](https://github.com/gernotfound/logbook/pull/1674),
completamento cifrato [#1675](https://github.com/gernotfound/logbook/pull/1675),
journal dopo trasferimento [#1677](https://github.com/gernotfound/logbook/pull/1677),
guard AuthGate [#1684](https://github.com/gernotfound/logbook/pull/1684),
floor esterno del pin Recovery [#1697](https://github.com/gernotfound/logbook/pull/1697)
e controlli REST-4 sugli archivi [#1698](https://github.com/gernotfound/logbook/pull/1698)
sono **codice integrato, non collaudo sanitario reale**.
Non ricreare branch né ripetere queste prove senza nuovi fatti invalidanti.
Le lacune attive dopo la decisione PO sono **REST-1/2/4** (continuità essenziale e protezioni fail-closed, non rollback storico), **C4** (ammissione trusted del
solo owner autorizzato), **C1/C2** (prove Kinde e dati cifrati) e **C5**
(continuità essenziale, rollback del solo codice compatibile, quote e dispositivi); nessuna di queste lacune autorizza unseal,
Time Travel, export D1, accesso fitness o una nuova verifica SEC-1C della KEK.
Per gli stati correnti C0–C6 consultare la [issue #1063](https://github.com/gernotfound/logbook/issues/1063).
Questo è un checkpoint datato: riconfermare GitHub e Cloudflare prima di agire.

## C0/C4 — prova di non esposizione fitness a ogni rilascio (integrata, solo anonima)

La [PR #1701](https://github.com/gernotfound/logbook/pull/1701) è
integrata in `main` (versione 2.937.0); la CI Static Assets usa
`scripts/verify-cloudflare-closed-fitness-routes.mjs` dopo il deploy
del frontend. Sul dominio `https://thelogbook.me` esegue soltanto
**GET e HEAD anonimi** per tutte le route dell'allowlist
`PUBLIC_D1_ROUTES` e pretende `404`, `no-store`, assenza di redirect
e cookie. Non invia credenziali, richieste POST o dati sanitari, e non
modifica alcuna D1, binding, flag o route. La suite Node comprende
test di regressione su successo e fallimenti (200/302/405, caching,
cookie e risposta provider non valida). 

**Significato della prova:** attesta esclusivamente il comportamento
GET/HEAD senza sessione sul bordo raggiunto dalla CI, non tutte le
richieste POST/autenticate, edge location o il corretto funzionamento
sanitario. I test su `auth-proxy.mjs` continuano a presidiare i rifiuti
POST e gli header client; la verifica C4 completa richiede comunque
ammissione trusted dello specifico owner, Recovery aperta e pin
indipendente prima di un futuro GO C6. Il controllo è già integrato e il fitness resta chiuso; **non è un meccanismo
di attivazione** e la CI verde non equivale a GO pubblico.

## Preflight Recovery e chiusura dell’ingresso fitness — 05/12/2026

Il **checkpoint storico precedente** [rilascio della baseline 2.925.0](https://github.com/gernotfound/logbook/commit/0105074e93ead02361c5b4d5a8851f62e2f1255f) ha superato [CI main](https://github.com/gernotfound/logbook/actions/runs/47461304108), [API/AuthGate](https://github.com/gernotfound/logbook/actions/runs/47461608422), [Kinde](https://github.com/gernotfound/logbook/actions/runs/47461711807) e [Static Assets/smoke](https://github.com/gernotfound/logbook/actions/runs/47461833308). Il readback Cloudflare ha rilevato i quattro Worker al 100%, senza preview, `workers.dev`, cron o flag pilota, con i binding privati attesi. Le 18 route D1 previste dal proxy hanno risposto 404 a GET anonime sul dominio pubblico.

Il [preflight CF-08](cloudflare-d1-recovery.md#fase-b--inventario-production-sigillata-senza-abilitazione-01122026) verifica ora il DDL completo degli oggetti applicativi di entrambe le D1 contro le migrazioni riprodotte in SQLite, oltre a ledger, bookmark e stato Recovery. Sulla lettura Production del 05/12 il confronto ha confermato **130/21 oggetti** e **23/5 migrazioni**, Recovery `sealed/generation=1`, zero ADK avvolte ed emissioni. La configurazione OIDC pubblica Kinde espone gli endpoint dell'issuer atteso e PKCE S256. Il [registro SEC-1A–D](cloudflare-d1-recovery.md#primo-campione-e-custodia) impedisce duplicazioni: **A PASS su dati sintetici** ([CI #46490007490](https://github.com/gernotfound/logbook/actions/runs/46490007490)); **B copia esterna disponibile, confermata dal PO**; **C corrispondenza KEK verificata personalmente e dichiarata dal PO, senza una prova live osservata dagli agenti**; **D ripristino documentale Production NON COLLAUDATO** (nessun campione storico). **Non ripetere A/B/C per routine**. C3 resta parziale per altri gate indipendenti (pin, Recovery/backup/anti-resurrection); D si affronta solo quando esiste un campione reale autorizzato. **Fitness pubblico NO-GO.**

**SEC-1C — procedura privata opzionale archiviata, NON da eseguire per routine:** la [documentazione tecnica](cloudflare-d1-recovery.md#primo-campione-e-custodia) conserva il bundle alternativo `worker.sec1c.mjs`, il chiamante locale e il verificatore offline per eventuali nuovi fatti che invalidino la custodia; **non sono passaggi residui obbligatori** dopo la dichiarazione del PO. Il Worker API ordinario non espone l'entrypoint SEC-1C e non esistono binding temporanei configurati nel readback Cloudflare. Non proporre nuovamente creazione token o prova crittografica sulla sola base di una vecchia nota **NON ATTESTATA**: essa indicava soltanto la mancanza di evidenza tecnica osservata nella chat. Il GO passato per provare SEC-1C è superato dalla decisione più recente di non ripetere la verifica. Nessun GO fitness discende da questa decisione.

**CF-08 — pin Recovery distinto dalla custodia KEK:** il readback D1
Production del **05/12/2026** ha confermato il registro Recovery ancora
`sealed/generation=1`; nessuna apertura, scrittura o modifica alla KEK.
Il gate di rilascio futuro per fase `armed` deve ricevere un
`LOGBOOK_RECOVERY_MINIMUM_GENERATION` **separato** dalla generazione
firmata e dal suo valore atteso, ricavato da un registro monotono custodito
indipendentemente. Il [runbook di rollout](cf03-recovery-identity-rollout.md)
documenta limiti, origine e verifica. Senza quel minimo o con una firma
obsoleta la preparazione si arresta **prima dell'accesso ai provider**;
la fase attuale `inert` non richiede pin né nuove credenziali.
Il confronto della copia KEK già dichiarato dal PO **non va ripetuto**.
L'assenza di prove di recuperabilità essenziale, pin operativo e anti-resurrection
non autorizza il fitness pubblico.

## Infrastruttura Cloudflare — readback del 04/12/2026 (checkpoint, non GO)

**Baseline GitHub osservata:** `main 4e5e165b`, versione `2.924.0`. La [CI su main](https://github.com/gernotfound/logbook/actions/runs/47419096876) e i workflow [API/AuthGate](https://github.com/gernotfound/logbook/actions/runs/47419625306), [Kinde](https://github.com/gernotfound/logbook/actions/runs/47419707601) e [Static Assets/smoke](https://github.com/gernotfound/logbook/actions/runs/47419817695) risultano `success` **per questo SHA**, non per i commit successivi. Cloudflare ha restituito un deployment al **100%** per ciascuno dei quattro Worker TheLogBook; CI, versione Worker e smoke non attestano un login completo, il fitness o un restore.

| Confine | Provider letto, 04/12/2026 | Limite della prova |
| --- | --- | --- |
| Ingresso pubblico | Custom Domain `thelogbook.me` associato a `thelogbook-frontend`; Worker Static Assets con binding `KINDE_HTTP` e `D1_API`, nessuna Workers Route di zona. | `src/main.tsx` monta guest e Kinde identity-only; `cloudflare/auth-proxy.mjs` accetta solo l'ingresso Kinde e respinge le route fitness con `404` **per contratto di codice**. Il binding D1 non è un permesso fitness e non sostituisce un nuovo smoke HTTP. |
| Worker privati | `thelogbook-api-isolated`, `thelogbook-cf03-auth-gate-isolated` e `thelogbook-cf03-kinde-http-isolated`: `DB` applicativa e `RECOVERY_DB` indipendente su tutti e tre; `AUTH_GATE` dall'API e da Kinde. `workers.dev`, preview e cron disabilitati. | La KEK `CLOUD_ACCOUNT_KEK_V1` è presente sull'API solo come binding `secret_text`; non sono stati letti valore, identità, dati salute o prova di recuperabilità. Il job CF-06 è manifesto/codice candidato, non un quinto Worker TheLogBook schedulato. |
| D1 Production | D1 applicativa: **23 migrazioni**, ultima `0023_guest_registration_recovery.sql`; verificata anche la presenza della tabella `kinde_guest_registration_bindings` e dei suoi **quattro trigger** tramite lettura DDL, coerenti con il file SQL della 0023. D1 Recovery separata: **5 migrazioni**, `sealed/generation=1`. Entrambe dichiarano `jurisdiction=eu` e rispondono all'endpoint GET bookmark Time Travel. | `0023` è già applicata. Il workflow `cloudflare-d1-production-migrations.yml` è manuale e pinnato a `0023`: non rieseguirlo per routine, non scrive Recovery. La presenza del bookmark non dimostra restore sicuro né recuperabilità di KEK, dati o marker; nessuna prova di backup/restore, operatività fitness o residenza end-to-end degli altri servizi. |
| Zona e dominio | Zona Cloudflare `active`, piano **Free Website**, `Always Use HTTPS=on`, SSL `full`, TLS minimo 1.2, HSTS `max-age=2592000` senza subdomain/preload. DNSSEC `pending`; NS Cloudflare e record DNS mail IONOS presenti. | `pending` attesta la firma Cloudflare, **non** la catena validata né il DS al parent `.me` nella lettura odierna. Stato del registrar, Domain Guard e costi non verificati qui; la quota economica **Workers Free** e i consumi non si deducono dal piano della zona. Nessuna pubblicazione DS o modifica DNS autorizzata. |

**Per agire:** riconfermare HEAD, workflow, binding/secret per nome e tipo, ledger/schema delle due D1, Recovery/pin, route, quote, DNSSEC al parent e permessi presso le rispettive fonti. Le procedure di [Recovery](cloudflare-d1-recovery.md), [capacità Free](cf00-free-capacity.md) e [DNSSEC/HSTS](cloudflare-workers-migration.md#host-1--dnssec-cloudflare-firmato-in-attesa-del-ds-ionos-02122026) rimangono soggette ai propri gate e ai GO distinti del proprietario. **Nessun deploy, reset, restore, cron, apertura fitness o variazione DNS deriva da questo readback.**

## Semplificazioni integrate nel codice candidato — 04/12/2026

Le PR [T4 #1683](https://github.com/gernotfound/logbook/pull/1683) (recupero repliche, `main` 2.921.0), [T2 #1682](https://github.com/gernotfound/logbook/pull/1682) (guest→account, 2.922.0) e [T1 #1684](https://github.com/gernotfound/logbook/pull/1684) (AuthGate/pilota, 2.923.0) sono integrate tramite squash dopo CI exact-SHA. La [T3 #1685](https://github.com/gernotfound/logbook/pull/1685), integrata su `main` 2.924.0, ha ritirato solo le superfici Firebase legacy irraggiungibili e lo script amministrativo Firestore `seed-catalog.mjs`; non ha dismesso provider né migrato account. Nel codice T1 il primo controllo pilota sync è combinato con l'autorizzazione privata, mantenendo ricontrolli pre-CAS e pre-risposta; quote e consumi reali restano da misurare.

Questa cronologia riguarda **codice e verifiche GitHub**, non attivazione fitness. Il bootstrap pubblico resta guest + Kinde identity-only, e le route fitness nel proxy pubblico restano 404. La distribuzione richiede i workflow e readback Cloudflare relativi allo SHA corrente; restano C0–C5, protezioni Recovery/KEK, prove browser/dispositivi reali e GO C6 del proprietario.


**Checkpoint di rilascio del 04/12/2026 — versione 2.919.0, non HEAD corrente né autorizzazione al fitness:** [PR #1680](https://github.com/gernotfound/logbook/pull/1680) integrata in `main` 2.918.0; la [PR correttiva #1681](https://github.com/gernotfound/logbook/pull/1681) ha prodotto [`main c357bc9b`](https://github.com/gernotfound/logbook/commit/c357bc9bba562d3473f844416c3f37baec450869), versione **2.919.0**. Sullo stesso SHA sono **SUCCESS** [CI/Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/47390193481), [API/AuthGate](https://github.com/gernotfound/logbook/actions/runs/47390722396), [Kinde privato](https://github.com/gernotfound/logbook/actions/runs/47390940064) e [Static Assets con smoke su `thelogbook.me`](https://github.com/gernotfound/logbook/actions/runs/47391130523). Readback Cloudflare del 04/12: quattro Worker attivi al 100%, D1 applicativa con **0023_guest_registration_recovery.sql** applicata, Recovery **sealed/generation=1**; nessun flag pilota configurato. La correzione ha ripristinato il normale rilascio automatico, **non** aperto l'accesso sanitario: fitness e trasferimento guest rimangono NO-GO fino a prove C0–C5 e GO distinto C6. La versione attuale di `main` si legge su GitHub e in `package.json`; le PR e i relativi workflow provano soltanto i rispettivi SHA. Per ogni rilascio successivo occorrono nuove verifiche di CI, deploy e runtime sul provider, indipendenti da questo checkpoint.

**Rilascio API/AuthGate del 04/12/2026 — ordine installazione:** il workflow automatico della versione 2.918.0 ([run #47389002288](https://github.com/gernotfound/logbook/actions/runs/47389002288)) si è fermato **prima** del deploy, perché invocava `cf02-api-isolation.node.mjs` prima di `npm ci`; il nuovo ingresso pubblico testato importa indirettamente `jose`. La correzione di processo in `.github/workflows/cloudflare-api-isolated.yml` e `cloudflare-kinde-private.yml` mantiene l'audit dei lifecycle script **prima** dell'installazione e sposta il test del runtime **dopo** `npm ci`, con regressione dedicata. Questo preserva i gate e non modifica dati D1, Recovery, KEK o il fitness pubblico. La prova del deployment successivo è registrata separatamente nel checkpoint datato sopra.

**Distinzione integrazione/attivazione:** le funzioni private di ammissione pilota e i controlli Recovery possono essere presenti in un branch, integrati in `main` e distribuiti automaticamente sui Worker senza che il fitness diventi attivo. L'abilitazione richiede ancora verifica provider dei flag/pin, preflight C0–C5 e GO distinto C6. Lo stato di `main`, dei deployment e dei flag va letto dalle rispettive fonti live: questa guida non certifica nessuna di tali fasi.

**REST-4 — due archivi SQLite veramente a freddo:** prima del
[controllo offline della coppia](cloudflare-d1-recovery.md#rest-4--verifica-fisica-e-dello-schema-della-coppia-sqlite-a-freddo)
i file devono essere checkpointed e con i writer chiusi. Un lettore
read-only può incorporare modifiche ancora presenti in un WAL: il controllo
ora rifiuta i sidecar `-wal`, `-shm`, `-journal` per **entrambi** i
database, prima e dopo l'ispezione. È una salvaguardia locale,
non attesta quiescenza continua, provenienza del backup, storia
post-bookmark o ripristinabilità Production. Non riaprire SEC-1C.

**CF-08 / SEC-1 — ripristino sintetico, 05/12/2026.** La [prova a freddo](cloudflare-d1-recovery.md#sec-1--registro-custodia-e-recuperabilità-kek-senza-ripetere-prove-già-accettate) riapre due archivi cifrati in un processo separato, verifica firma e generazione, rinnova le sessioni di prova e recupera la stessa ADK, tre documenti e la ricevuta attraverso il filtro pilota. La D1 reale non contiene ancora ADK, documenti o ricevute da usare come campione. Non generare dati sanitari per sbloccare il preflight. **Il PO ha dichiarato già verificata la copia KEK e non va richiesta un'altra prova SEC-1C**; prima di C6 restano le protezioni Recovery, il pin indipendente e le altre condizioni C0–C5 della #1063. Il [campione di capacità](cf00-free-capacity.md#aggiornamento-del-05122026) riguarda il solo traffico identity-only.

**C4 — quota AuthGate nel codice candidato (04/12/2026, ingresso fitness non attivo):** la stessa quota per sessione limita il normale controllo AuthGate e ogni ricontrollo pilota: un trasferimento multi-batch puo' esaurirla anche senza abuso. Il candidato conserva il rifiuto `429` sul ricontrollo prima/dopo commit, primo consenso e rilascio ADK, senza eliminare la ricevuta duratura o trasformare il rifiuto in ACK. La risposta negata dopo un commit già persistito non deve attivare un secondo ricontrollo soltanto per ricostruire lo stesso esito. Su quota esaurita il client deve conservare journal/escrow e riprendere da ricevuta autentica dopo una nuova prova; il limite Workers Free e la sostenibilita' del percorso restano gate pre-GO, senza aumenti del rate limiter Production né abilitazione del fitness.

**C4 — attestazione pilota dall'ingresso al Worker privato (candidato, non pubblico):** `auth-proxy.mjs` usa esclusivamente il router con ammissione pilota, che per ogni futura route fitness o primo consenso esige un preflight `204` senza corpo e `no-store` dal `D1_API` privato. Quest'ultimo interroga l'AuthGate sulla sessione Kinde e sull'owner verificato tramite pin esterno e D1 Recovery indipendente aperta alla generazione prevista; la richiesta di preflight non contiene salute, e cookie/redirect/2xx impropri non concedono accesso. I diritti e la cancellazione restano indipendenti dal permesso pilota. Il router sintetico senza preflight è utilizzato solo dalle fixture interne, non dall'ingresso distribuito. Quando il gateway privato riceve una futura route fitness, la inoltra solo dopo aver applicato l'header interno di **obbligo di nuova verifica**: il Worker D1 rilegge AuthGate prima di scrivere dati, modificare repliche, confermare primo consenso o rilasciare ADK e prima di rispondere. Un browser non può imporre o falsificare tale header perché l'ingresso lo sostituisce dopo il preflight; un flag CF07 esplicito sul Worker D1 rende obbligatorio il controllo anche senza header. Revoca prima della scrittura: nessuna ricevuta. Revoca dopo una transazione D1 riuscita: nessun ACK, ma ricevuta durevole recuperabile alla successiva attestazione valida, senza doppio commit o perdita journal. Questo è verificato solo su SQL sintetico; non esiste atomicità tra D1 app e Recovery. Il router pubblico conserva un **404** obbligatorio per le route fitness, indipendentemente dal rilascio del codice candidato. Restano aperti i gate C0–C5, l'analisi della finestra fra attesto e CAS, prove runtime/quote/Recovery e il GO C6: questo è un candidato tecnico, non un'autorizzazione sanitaria. Nessun pin/configurazione Production è modificato.

**Finalizzazione durevole guest→account (candidato non pubblico, 04/12/2026):** dopo l'ACK D1 e una lettura AEAD integrale il pannello effettua **una nuova prova completa** sotto sessione Kinde e consenso account correnti. Soltanto `finalizeKindeGuestImportCandidate` può registrare un `guestKindeCompletion` nel vault cifrato dell'account con singolo commit IndexedDB, verificando l'escrow immutabile, la ricevuta, l'assenza di pending, il digest ciphertext guest e la stabilità del documento account. Dopo un crash il pannello rilegge la stessa prova con owner/sessione Kinde, escrow e fingerprint guest verificati; i dati account diventano accessibili **solo nel percorso fitness candidato**. Una verifica fallita resta bloccata. La copia guest e l'escrow sono conservati, senza cancellazione automatica; l'eliminazione dei dati guest e l'abilitazione del fitness pubblico necessitano ancora di procedure e autorizzazioni distinte. La prova locale attestava il readback D1 alla data del commit, non sostituisce le verifiche di consenso/sync attuali.

**Continuità del journal dopo la finalizzazione (candidato, non pubblico):** il marker storico `guestKindeImport` deve bloccare ogni nuovo journal/account edit fino alla prova `guestKindeCompletion`. Una volta finalizzato, le modifiche successive devono usare il normale percorso con ricevuta D1 autonoma, conservando invariati l'ACK originale dell'import e la copia guest; i vincoli sui prefissi incompleti non diventano vincoli perpetui sulle repliche future. Le regressioni comprendono sia la replica sintetica sia la sequenza guest→escrow→batch D1 cifrati→readback integrale→completion→primo journal account con receipt perduta e poi recuperata. Il bootstrap ordinario e il writer di hydration verificano l'import non finalizzato anche senza un drain richiesto; la transazione IndexedDB respinge una scansione che arriva dopo il marker. La UI non assume che un account sia pulito quando escrow e guest mancano, se nel vault locale resta il marker di un import già iniziato. La disponibilità di questi boundary nel codice e l'eventuale distribuzione Static Assets non costituiscono un'attivazione del fitness né attestano un trasferimento riuscito su browser e D1 reali: per il collaudo sanitario rimangono obbligatori i gate C0–C6 della #1063 e il GO distinto del proprietario.

## Come interpretare lo storico documentale

**Residui Firebase/Vercel e script:** Le impostazioni guest e la schermata di consenso locale sono separate dalla UI account Firebase; l'export locale ha un lettore device-only, con rifiuto delle richieste cloud guest. Il contratto condiviso di sanificazione dei documenti non è più denominato Firestore.  il [censimento tecnico e i criteri di eliminazione nell'ADR-4](../architecture/cloudflare-provider-seams.md#inventario-dei-residui-storici--gruppo-i-codice-github-05122026) distinguono codice test-only, test e script ancora usati dalla CI, workflow Production, configurazioni Firebase/App Check/Vercel escluse dal build Cloudflare e host legacy esclusi dalla CSP e procedure datate. Prima di ritirare una risorsa, consultare anche [regola servizi](../../.agents/rules/external-services.md) e il provider competente: l'assenza del percorso Firebase dal bootstrap pubblico non equivale a dismissione di Firestore o dei suoi workflow.

Le sezioni datate in [quadro Cloudflare](cloudflare-current-state.md), [registro fornitori](external-services-register.md), [runbook di migrazione](cloudflare-workers-migration.md), [setup Kinde](kinde-auth-setup.md) e [contratti API](../../cloudflare/api/README.md) descrivono **lo stato del rispettivo checkpoint**, non il presente. In particolare i vecchi valori D1 `21/5` e `22/5`, le PR allora «draft» poi integrate e le route allora non montate non sono precondizioni ancora aperte. Conservare le evidenze storiche quando servono a spiegare una decisione o un failure path; non copiarle in più registri. La fonte per il progresso è la [#1063](https://github.com/gernotfound/logbook/issues/1063); per agire sono sempre necessari il nuovo SHA di `main` e i readback dei provider competenti.

## Come riprendere un lavoro

1. Individuare nella #1063 il risultato da ottenere, la PR o il referente, la prova mancante e l'operazione che ne dipende. Leggere su GitHub l'HEAD di `main`, la PR per numero e la run per ID. Confrontare il delta con l'ultima prova citata. Una ricerca vuota richiede una verifica diretta prima di concludere che una PR o una run manchi.
2. Seguire i chiamanti e i test della funzione interessata. Per l'ingresso pubblico partire da `src/main.tsx`, `src/contexts/auth/KindeAccountSessionProvider.tsx`, `src/App.tsx` e `cloudflare/auth-proxy.mjs`. Registrare quale proprietà copre una prova, su quale SHA e in quale ambiente. Un nuovo candidato richiede la CI prescritta sul suo SHA.
3. Per un fatto live consultare il provider competente e le sole risorse interessate. Il preflight completo prima del collaudo comprende i quattro Worker, D1 applicativa e Recovery, versioni, ledger/schema, binding, segreti per nome e tipo, route, cron, IAM, quote e configurazione Kinde/email/Google. Completare i controlli non interattivi disponibili prima di chiedere un intervento al proprietario.

## Ordine vincolante per schema D1 e Worker Auth

Il ledger remoto, non la presenza di migrazioni nel repository, certifica
lo schema disponibile prima di un deploy. Per nuovi contratti verificare
sempre il preflight e il postflight D1 applicativa e Recovery separata,
i binding e il lease exact-main, senza rieseguire migrazioni già applicate.

**Schema 0023 applicato e distribuzione #1668 verificata (04/12/2026):**
[workflow SQL #47307825335](https://github.com/gernotfound/logbook/actions/runs/47307825335)
**success** sul `main 3e31bdd4` (preflight applicativa 22/Recovery 5,
postflight applicativa 23/Recovery 5). Il readback indipendente Cloudflare
conferma la tabella `kinde_guest_registration_bindings` e i relativi
quattro trigger sulla sola D1 applicativa. La D1 Recovery rimane
`sealed/generation=1`; **non rieseguire la migrazione 0023**.

[PR #1668](https://github.com/gernotfound/logbook/pull/1668)
integrata su [`main bd3669e3`](https://github.com/gernotfound/logbook/commit/bd3669e3fb5e6b058fb9a0fd72e8275c50606ebd),
v2.909.0: CI candidata e CI main (Main Release Gate e CodeQL) superate.
Deployment automatici [API/AuthGate #47308680831](https://github.com/gernotfound/logbook/actions/runs/47308680831),
[Kinde #47308827123](https://github.com/gernotfound/logbook/actions/runs/47308827123)
e [Static Assets/smoke #47308972373](https://github.com/gernotfound/logbook/actions/runs/47308972373)
tutti riusciti, con readback delle versioni Worker attive al 100%.
L'identità e la sessione possono così recuperare un'interruzione secondo
il nuovo protocollo server-bound; **non** è un collaudo browser reale
di registrazione interrotta o cookie persi, non apre il trasferimento
fitness né autorizza cancellazioni del guest.

**Checkpoint concluso 03/12/2026:** [migrazione Production `0022` #46988425724](https://github.com/gernotfound/logbook/actions/runs/46988425724)
`success`; readback D1 applicativa `22/22` con indice e colonne del
witness, Recovery `5/5 sealed/generation 1`. [PR #1655](https://github.com/gernotfound/logbook/pull/1655)
integrata in `main 1e59bbfb` (v2.897.0);
[CI main #47072131341](https://github.com/gernotfound/logbook/actions/runs/47072131341),
[API/AuthGate #47072600979](https://github.com/gernotfound/logbook/actions/runs/47072600979),
[Kinde #47072795577](https://github.com/gernotfound/logbook/actions/runs/47072795577)
e [Static Assets/smoke #47072960003](https://github.com/gernotfound/logbook/actions/runs/47072960003)
`success`. Il login **ordinario** post-schema era stato verificato
dal proprietario prima del rollout; lo smoke HTTP non costituisce un
collaudo reale del witness guest→Kinde.

**Codice integrato con PR #1660, pannello UI isolato e pubblico ancora bloccato:**
`kindeCandidateGuestTransferStart.ts` prepara la navigazione OAuth
esplicita della scheda guest con `POST` same-origin e header di intento,
verifica la risposta JSON, l'issuer HTTPS atteso e il callback dell'app,
poi ricontrolla la sorgente guest prima della navigazione. Il
recupero in `kindeCandidateGuestTransferPreflight.ts` ricostruisce
l'archivio dopo sblocco del vault guest e verifica una ricevuta
locale della scheda. Questa ricevuta può essere copiata dal browser:
non prova una scheda unica né autorizza il trasferimento;
verifica la sessione Kinde e il witness server anche prima del consenso
account e ricontrolla identità e archivio prima di restituire la sola
osservazione. Fallimenti, cambio scheda o sorgente non autorizzano
trasferimento, purge o retry automatici. La prenotazione resta per recupero/annullamento esplicito.
La UI candidata `KindeCandidateGuestTransitionGate` distingue
tentativo originale, di altra scheda e scaduto; avvio, verifica e
annullamento sono azioni esplicite. Il chiamante pubblico non passa
`candidateIssuerOrigin`, quindi `GuestKindeTransitionGate` mantiene
il blocco guest→account e non carica questo pannello.
**Step successivo solo candidato (v2.900.0):**
`kindeCandidateGuestTransferCollision.ts` rifiuta l'importazione
automatica quando l'account contiene dati business o recuperi pendenti,
senza applicare la precedenza guest del merge legacy. Il caso account
apparentemente vuoto è soltanto una constatazione in memoria, non
un consenso, un commit o una ricevuta D1. La scelta e la conservazione
di ogni eventuale conflitto richiedono ancora la transazione futura.
**Codice integrato con [PR #1665](https://github.com/gernotfound/logbook/pull/1665) (v2.903.0, main `882c948a`):** il trasferimento guest→account dispone di escrow cifrato indipendente dal guest, commit account+journal+marker atomico, preflight D1 pristine, staging durevole AEAD, sender receipt-first e ACK D1 scritto nella stessa transazione che ritira il prefisso locale. La sorgente guest e l'escrow sono conservati anche dopo la ricevuta. Questa è una capacità **candidata non montata nella UI**, non un'importazione Production osservata, né autorizza il cutover o il purge.

**Incremento CF-03 in [PR #1666](https://github.com/gernotfound/logbook/pull/1666) (v2.904.0):** aggiunge il readback D1 ADK completo dopo ACK e la prova indipendente del prefisso parziale, ricostruita dall'escrow AEAD e dal journal originale. La verifica confronta documenti business, metadati causali per writer, revisione, inventario D1, baseline e continuità del suffisso; distingue una sorgente guest modificata da una copia account già autenticata.

**Trasferimento multi-batch, disponibile solo nell'interfaccia candidata isolata, non nel pubblico:** il preflight e lo staging standard restano fail-closed con `multi-batch-required` oltre otto documenti; solo un chiamante candidato esplicito può richiedere lo staging del primo prefisso dopo il controllo completo D1 pristine. Dopo ciascun ACK hash-bound, `stageNextKindeGuestImportD1Batch` ricontrolla l'intero prefisso ADK, revisione/consenso/replica D1, escrow e journal; il sender riusa il ciphertext originario ed esegue receipt-first prima di un nuovo commit. `acknowledgeThrough` aggiorna il testimone `revision/lastSeq` monotono nella stessa transazione IndexedDB che ritira il journal, senza riorganizzare gli allenamenti quando il business è equivalente. La revoca salute guest è una barriera indipendente dal consenso account anche a ciphertext invariato.

**Orchestrazione riavviabile candidata:** `runKindeGuestImportD1Candidate` autentica Kinde e consenso *prima* dell'apertura del vault, poi riprende lo stato persistito senza duplicare journal, nonce o batchId. Le invocazioni sono limitate a 1–16 batch, possono fermarsi a un prefisso autenticato e riprendere esplicitamente dall'intento originale. Errori ambigui e ricevute perse terminano l'invocazione conservando byte e journal; solo un nuovo readback dell'intero inventario D1 può attestare il completamento account. La [Milestone Verification #47149409836](https://github.com/gernotfound/logbook/actions/runs/47149409836) è **PASS sul candidato `aef57351`**, inclusi Canonical, CodeQL e 68 test guest→Kinde. L'esito riguarda il codice su quel commit: il merge, la CI di main, il deploy e il runtime richiedono prove separate.

**Limiti attuali, dopo #1667/#1682:** l'orchestratore resta **non montato** nell'interfaccia pubblica identity-only. Il marker cifrato nell'envelope guest blocca le modifiche business al commit IndexedDB per le schede che usano il gateway aggiornato; prenotazione e fence device bloccano anche nuove bozze. Queste protezioni **non escludono atomicamente una scheda con vecchio codice PWA**, né autorizzano un cutover in presenza di copie/RAM divergenti. L'import verso account TheLogBook preesistenti è **rifiutato per decisione di prodotto**, non un merge da completare con fallback. Non esiste prova del trasferimento su D1 Production né del recupero reale multi-device/Safari/iOS. Nessun permesso di purge guest. Stato GitHub/provider e GO nella [#1063](https://github.com/gernotfound/logbook/issues/1063).

**Nuovo account TheLogBook — controllo server candidato PR #1667:** la prova di trasferimento della sessione cambia dominio hash a `new-principal-guest:v2`, impedendo di considerare valido un vecchio login guest-bound `guest-transfer:v1`; il controllo dell'intento sul Worker usa esclusivamente il nuovo dominio condiviso. Il Worker accetta un intento guest soltanto sull'avvio `/api/auth/kinde/register`; dopo verifica OIDC/email il primo callback ammette il **nuovo principal TheLogBook** con binding UID+digest dell'intento immutabile nella stessa transazione D1. Se il principal e il binding sono già stati committati ma la sessione/cookie è andata persa, **un nuovo callback OIDC verificato con lo stesso intento originale** può riprendere l'ammissione soltanto se coincidono UID, digest, stato `active` ed `auth_epoch=1`; la sessione guest-bound esistente viene eventualmente ruotata senza crearne una seconda. Un account TheLogBook preesistente **non vincolato a quel preciso intento** o una sessione revocata/scaduta rifiutano l'import/recupero, anche con `prompt=create`; il login ordinario resta distinto. Implementazione: `kinde-principal-provisioner.mjs` e `session-issuer.mjs`; regressioni: `cf03-guest-registration-recovery.node.mjs`. Sono prove di codice/fixture, non un test di Kinde Production. Questo dimostra una nuova ammissione **TheLogBook** (non necessariamente un'identità Kinde appena creata), e non prova D1 fitness pristine, consenso o completezza del trasferimento. La prima importazione richiede ancora tutti i gate indipendenti: la presenza o integrazione del codice non dimostra l'attivazione del trasferimento pubblico. Per sapere quale Worker è effettivamente distribuito verificare la versione attiva su Cloudflare, separatamente dalla CI e dallo SHA GitHub.

**Decisioni di prodotto del 03/12/2026 — candidato in sviluppo:** il passaggio dalla modalità ospite offre esclusivamente **«Crea un account»**. Il componente UI candidato avvia solo `register`, e le preparazioni cifrate guest→account rifiutano una prenotazione `login`; questo NON certifica ancora che Kinde abbia creato un'identità nuova: `prompt=create` mostra la registrazione hosted ma può terminare autenticando un utente già presente. L'attestazione server di nuova ammissione TheLogBook è distribuita con #1668, ma non collaudata su una registrazione Kinde reale: restano obbligatorie verifica di account D1 e archivio locale senza business né storia causale, consenso account distinto, e fence guest con copertura completa. L'accesso a account preesistenti fuori dal passaggio guest rimane invariato. Un risultato ambiguo blocca l'import senza perdita del guest.

**Fase di blocco IndexedDB candidata (PR #1667):** quando `guestKindeHandoff` è già nell'envelope cifrato, il gateway unico `updateArchiveRecord('guest')` rifiuta transazionalmente modifiche business e metadati da qualunque scheda che utilizzi quel gateway. Una scrittura concorrente precedente al marker invalida invece la prova dell'escrow; il ritiro esplicito del marker, dopo l'assenza dell'escrow account, riabilita le modifiche guest. La revoca del consenso guest resta indipendente. **Integrazione con le bozze nel candidato:** la prenotazione condivisa, conservata prima dell'OAuth, nega anche le nuove scritture/cancellazioni `deviceStorage` dell'ospite; il controllo stretto della sorgente e del digest rifiuta copie device-only già presenti, senza adottarle o eliminarle. Annullare la prenotazione non riapre gli editor se l'handoff cifrato non è stato prima ritirato. **Limite:** il marker `localStorage` è deny-only e non ha CAS atomico né protegge una vecchia scheda; UI/RAM e validazione del cutover restano incomplete. Non autorizza cutover/purge e non si deve mostrare come trasferimento completo.

**Ordine del recupero guest:** (1) bloccare nuovi invii e salvaguardare ciphertext e journal; (2) se esiste un escrow account, ritirarlo soltanto esplicitamente con prova del relativo owner e readback; (3) ritirare il marker cifrato guest verificando che i dati business siano invariati; (4) annullare la prenotazione condivisa, ripristinando i salvataggi sincroni. Se una fase è ambigua, preservare tutte le copie e offrire diagnostica, non forzare un clear `localStorage`. Le bozze preesistenti (timer, workout, editor, draft) devono essere consolidate o recuperate prima di aprire un nuovo import: l'app non può affermare che siano state copiate da un semplice snapshot UserData.

**Annullamento esplicito candidato (#1667, 03/12):** `cancelKindeGuestTransferSafely()` legge il marker guest autenticato e, quando già preparato, controlla prima la presenza del ciphertext escrow account. Se è **assente**, può ritirare il marker guest e la prenotazione senza inventare un consenso account non ancora raccolto; il ritiro del marker ricontrolla l'assenza dell'escrow sotto Web Lock. Se il ciphertext è **presente**, occorrono sessione e consenso account trusted per ritirarlo, prima del marker IndexedDB e della prenotazione. Errori o copie non verificabili bloccano senza scartare dati. Dopo un'interruzione è possibile riprendere dall'ultimo stadio durevole; se il business account è già stato importato localmente, l'annullamento è vietato e rimangono entrambe le copie. Il commit del business account ora riconvalida l'escrow sotto lo stesso Web Lock usato per il suo ritiro, impedendo una cancellazione concorrente prima della scrittura del testimone causale. Il dialogo **ospite candidato e non pubblico** propone solo la nuova registrazione, verifica il ritorno OAuth, raccoglie tre consensi account espliciti e indipendenti (età, Termini e salute) con il medesimo form dell'account e prepara l'escrow cifrato senza cambio owner. `prepareKindeGuestAccountEscrowCandidate` riusa il marker guest esistente dopo crash, rifiuta prenotazioni scadute/altre schede e ricontrolla il witness con Kinde prima dell'escrow. Non trasferisce business su D1 né elimina il guest; nessuna delle due UI è montata nel percorso pubblico. Separatamente, nel percorso **account fitness candidato**, `KindeCandidateGuestImportProgressGate` riconosce il ciphertext escrow, impedisce di aprire gli editor e offre una ripresa esplicita: bootstrap D1 solo se non esiste ancora `guestKindeImport`, commit locale business+journal e `runKindeGuestImportD1Candidate`. I messaggi di avanzamento distinguono batch preparati, ricevute ACK, prefissi riletti e readback **integrale**; quando la lettura conferma un prefisso D1 integro, la schermata candidata prosegue automaticamente fino a un massimo di **otto invocazioni** per clic, verificando che revisione e batch residui progrediscano. Il limite evita loop illimitati e lascia disponibile la ripresa esplicita, mentre sessioni cambiate, fonte divergente e risposte ambigue fermano immediatamente la catena. Una risposta parziale o ambigua non è completamento. Nemmeno il readback completo sblocca il fitness o elimina il guest. Una vecchia scheda e le bozze RAM non sono ancora coperte da un freeze atomico generale. Non eseguire un annullamento forzato se account, consenso o ciphertext non sono verificabili.

**CF-03 — fence finale del pivot guest (candidato):** dopo l'ultima verifica asincrona del ciphertext, la prenotazione originale, lo stato RAM e lo snapshot pulito sono riletti nello stesso tratto sincrono del cambio modalità. Una modifica tardiva blocca il passaggio prima del reset dello store, conservando entrambe le copie. Due regressioni sintetiche in `kindeCandidateGuestTransferAccountEscrow.test.ts` iniettano l'edit o la sostituzione della prenotazione durante la verifica effettiva. Anche il ritorno offline verifica nuovamente generazione, intento, revoche e cancellazioni dopo l'attesa IndexedDB; se RAM non è più vuota al termine della verifica della copia, annulla il pivot preservandola. Regressioni con digest autentico e dati sopraggiunti in memoria, e con errore di lettura storage durante la cattura della sessione subito dopo il pivot: il rollback ripristina la modalità account se lo storage consente la scrittura, altrimenti segnala esplicitamente l'errore composto. Non è una barriera atomica contro writer PWA vecchi, non monta il fitness pubblico e non autorizza cutover/purge.

**Schermate preparatorie guest e account presenti soltanto nel candidato non pubblico; cutover pubblico ancora aperto:** il dialogo guest può preparare escrow AEAD con consenso account autonomo e poi invoca già `selectKindeGuestAccountModeCandidate` per il pivot esplicito, dopo verifiche del marker, delle copie, della sessione e dello stato RAM; richiede reload senza cancellare il guest. Il pannello candidato account usa `reopenOriginalKindeGuestViewCandidate` per ripristinare offline **la stessa generazione ospite originale** quando il trasferimento va recuperato. Il gate di import account mantiene gli editor bloccati fino alla prova `guestKindeCompletion`, che segue ACK e readback D1 completi. Queste capacità sono **implementate e coperte da test sintetici**, ma non provano continuità UX su browser reali, provider Kinde/D1 Production, Safari, vecchie schede o assenza di bozze RAM non osservabili. L'overlay da solo non è un lock: il fence durevole protegge il gateway IndexedDB aggiornato, **non** versioni PWA precedenti; ambiguità su copie, owner o writer bloccano l'operazione. Mai dichiarare trasferimento concluso prima del controllo dei dati né eliminare automaticamente l'ospite. L'owner eseguirà i collaudi guidati su PC/Chrome con console dopo i gate C0–C5 e il GO C6 necessario per la prima prova sanitaria reale.

**Verifiche aggiunte nel candidato #1667 (solo branch, non pubblico):** il normale logout ospite controlla la prenotazione prima della conferma e di nuovo sotto il Web Lock prima della revoca, mentre una nuova attivazione guest non sostituisce la generazione prenotata. Anche il purge guest diretto o ripreso rifiuta prenotazioni presenti nelle fasi preflight/fence. `inspectKindeGuestOwnerSwitchPreflight` ricontrolla sessione/consenso trusted, witness OAuth, marker e copia account AEAD, digest guest, stato RAM del tab e prenotazione in un secondo passaggio; richiede una prova positiva di snapshot locale pulito, non considera lo snapshot mancante equivalente a una scheda senza modifiche; il pulsante candidato **Verifica le due copie cifrate** riferisce soltanto l'osservazione temporanea, non modifica owner, flag guest o D1. Il vecchio codice in altre schede, le modifiche RAM non osservabili e la continuità UX fra owner restano rischi da risolvere prima del cutover. Il nuovo guard `assertNoOrphanedGuestKindeHandoff` verifica anche il marker cifrato nell'archivio guest quando la prenotazione non segreta è stata rimossa: i percorsi logout/nuova sessione/purge non assumono che l'assenza del solo intento significhi archivio vuoto. Se l'owner guest non è più attivo, la presenza di ciphertext non revocato sospende l'eventuale nuova attivazione. Nessun permesso di purge deriva dall'esito.

**Incremento candidato con UI isolata, non disponibile nel pubblico (#1667, 03/12):** `inspectKindeGuestOwnerSwitchPreflight` confronta ora anche i **dati business precisi** della sorgente guest AEAD con l'escrow account AEAD e il testimone RAM pulito prima/dopo le richieste Kinde: una copia cifrata valida ma divergente non è trasferibile. `selectKindeGuestAccountModeCandidate` può selezionare la modalità account solamente dopo ulteriore attestazione del server e riprova escrow/intento/digest/assenza di account locale sotto lo stesso lock del guest. La sola operazione di cambio è `logbook_is_guest=false`, senza purge, revoca, nuova identità, scritture D1 o attribuzione di consenso. Il risultato dichiara `reloadRequired:true`; nessuna schermata pubblica lo invoca. `reopenOriginalKindeGuestViewCandidate` (ripresa dall'account, persino offline) riattiva esclusivamente la **generazione ospite originale** dopo verifica cifrata; mantiene l'intento e il marker per bloccare edit e copie device. Una ripresa fallita ripristina il flag precedente, senza eliminare dati. Il risultato indica **reload necessario** per reidratare lo stato UI. Test sintetici coprono collisione account, ciphertext divergente, modifiche RAM, cambio dopo Kinde, crash e ritorno offline, prenotazione assente e guest corrotto. **Non è ancora un trasferimento pubblico completo**: la schermata candidata ospite consente ora, solo dopo scelta esplicita, il passaggio account verificato e il reload obbligatorio; il componente candidato account mostra un recupero offline della stessa copia guest se Kinde non è disponibile, senza nuove scritture guest. La schermata D1 candidata blocca gli editor anche se restano ciphertext guest orfani senza intento. La continuità integrata fra tutti i provider e la prova D1 Production, Safari fisico e writer di vecchie schede non sono ancora dimostrate. Nessun recupero autorizza modifiche al guest ancora congelato.

**Audit del candidato #1667 (04/12/2026, solo codice non pubblico):** le tre schermate candidate invalidano verifiche e invii in corso ai cambi di scheda, focus, visibility e ripristino pagina. Il freeze IndexedDB opera soltanto per schede con codice aggiornato; una vecchia PWA ancora in memoria può scrivere e invalidare il digest originale. Il confronto del ciphertext prima/dopo l'invio è un controllo di coerenza, **non** una barriera universale contro vecchi writer. Serve una prova negativa multitab/versioni miste al boundary di salvataggio, con eventuale blocco durevole della generazione prima del cutover.

**PR #1668 integrata — registrazione Kinde interrompibile (04/12, runtime privato distribuito):** la migration D1 applicativa `0023_guest_registration_recovery.sql` aggiunge una prova persistente e immutabile `uid ↔ digest intento guest`. In un unico `D1DatabaseSession.batch` il Worker inserisce prima la prova se il principal non esiste, poi il nuovo principal con FK differita, imponendo un commit o rollback comune. Una successiva autenticazione OIDC *fresca* riprende la stessa registrazione esclusivamente se UID, digest, stato attivo ed epoch originale coincidono; account preesistenti o altri intenti restano esclusi. La vecchia 0022 rimane immutabile e il controllo del nuovo schema è pin-nato con verifica del ledger D1 22→23 e Recovery invariata. Il digest associato all'account non è eliminabile durante una revoca o una disabilitazione; viene cancellato automaticamente quando il principal raggiunge lo stato terminale `deleted`.

**Gate D1 0023 — COMPLETATO:** la migration SQL è stata applicata con
preflight 22/5 e postflight 23/5 verificati dal workflow manuale #47307825335.
Il codice Worker #1668 è integrato in `main bd3669e3` e distribuito al 100%
con la pipeline CI/Cloudflare verificata. Il retry dopo principal creato ma
prima della sessione e la rotazione dopo cookie persi sono coperti da
regressioni sintetiche; non sono stati collaudati con un'autenticazione
Kinde realmente interrotta. Una build Worker non applica SQL e il ledger
resta un contratto verificato separatamente. La UI pubblica resta
identity-only: nessuna prova fitness Production e nessun GO per i dati salute.

**Cookie/sessione persi dopo emissione:** il codice distribuito con #1668 sostituisce in modo atomico un'unica sessione guest ancora attiva solo dopo un nuovo callback OIDC Kinde e la stessa prova immutabile UID+digest registrata in D1. Il precedente cookie viene invalidato dalla rotazione di token e CSRF; nessun nuovo collegamento ad account diversi, nessuna sessione revocata/scaduta viene riaperta. La perdita dei cookie non è ancora collaudata su Cloudflare Production; fixture sintetiche testano recupero, sessione precedente invalidata, revoca e scadenza. La UI pubblica resta disabilitata.

**Gate successivo:** completare il recupero end-to-end con UI pubblica ancora disabilitata, le protezioni contro writer delle vecchie schede e i casi non osservabili, la verifica dei conflitti D1/account e un readback Cloudflare reale solo dopo C0–C5 e GO C6 per il collaudo sanitario. Nessun cleanup guest, attivazione fitness o scrittura sanitaria Production è implicito nel completamento del codice. Lo stato e la priorità operativa sono nella #1063.

## Entrare nel collaudo

Preparare e testare in A/B il candidato con il percorso sanitario pubblico chiuso, compresa l'ammissione trusted, revocabile e limitata all'owner autorizzato. Il trasferimento dei dati guest richiede scelta esplicita, consenso dell'account e conferma durevole. Guest locale, isolamento fra owner e journal restano protetti durante retry e arresto.

La #1063 definisce C0–C5 e le prove necessarie prima della prima scrittura sanitaria. Dopo il loro PASS, C6 è la decisione del PO sul solo collaudo ristretto. In C si raccolgono le prove sul percorso reale e sui dispositivi. Per la revoca usare lo scenario GO-2 del [registro di accettazione](https://github.com/gernotfound/logbook/issues/1063#issuecomment-7353479258). Apertura pubblica, cancellazioni, modifiche a Recovery/chiavi, DNS, cron, billing e dismissioni seguono i rispettivi permessi. Entrambe le D1 sono Production. Stress, reset e restore di prova si esercitano in locale/CI con fixture sintetiche.

## Dove conservare le prove

La PR conserva diff, SHA, CI e prove del singolo intervento. Una chat coordina gli aggiornamenti della #1063 quando cambia un risultato, un blocco o una decisione. Le altre chat collegano le prove dalle proprie PR. Prima di salvare, il coordinatore rilegge la versione corrente e conserva gli aggiornamenti concorrenti. Guide e contratti cambiano quando cambia la procedura o un invariante.

| Attività | Fonte |
|---|---|
| Rilascio, readback e rollback | [Verifica CI](../../.agents/rules/ci-verification.md) e [runbook Cloudflare](cloudflare-workers-migration.md) |
| Kinde e posta | [Setup Kinde](kinde-auth-setup.md) |
| Recovery e cancellazione | [Recovery D1](cloudflare-d1-recovery.md), [rollout sui Worker](cf03-recovery-identity-rollout.md) e [CF-06](../../.agents/rules/account-cf06-erasure.md) |
| Quote e capacità | [Fattibilità Free](cf00-free-capacity.md) |
| Provenienza di una prova datata | [Checkpoint Cloudflare](cloudflare-current-state.md) e [registro servizi](external-services-register.md) |
