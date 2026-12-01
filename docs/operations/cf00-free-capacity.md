# CF-00 — fattibilità e capacità dei piani gratuiti

**Rilevazione fonti e provider:** 1 dicembre 2026. **Baseline di codice:** main fdf8dcf833c4ffd4ed6e633240b483800c3aeab7 (v2.849.0). **Perimetro:** quota documentata + readback provider in sola lettura + modello sintetico. **Non** è un benchmark del percorso fitness e **non** costituisce GO. L'unica checklist normativa B1–B5 resta nella [issue #1054](https://github.com/gernotfound/logbook/issues/1054).

## Limiti Free verificati su documentazione ufficiale

| Risorsa | Piano Free | Condizione rilevante |
| --- | --- | --- |
| Workers HTTP dinamico | 100.000 richieste/giorno per account, reset 00:00 UTC | CPU massima 10 ms **per invocazione**, memoria 128 MB, 50 subrequests/invocazione. Superamento quota giornaliera: errore Cloudflare **1027** (la modalità route fail-open può bypassare il Worker e non è accettabile per API protette); superamento CPU/memoria: **1102**. |
| Workers cron | 5 Cron Trigger/account, CPU ordinaria 10 ms | Un job di erasure complesso non è automaticamente eseguibile in un unico cron Free. |
| Static Assets | Invocazioni asset dirette gratuite e illimitate, 20.000 file/versione Free, 25 MiB/file | I percorsi run_worker_first attivano il Worker: a quota esaurita possono rispondere 429 senza fallback statico. |
| D1 Free | 5.000.000 righe lette/giorno e 100.000 scritte/giorno, reset 00:00 UTC | Quota **per account** su tutte le D1. Superato il limite, le query falliscono fino al reset; indici/scan/trigger influiscono sulle righe effettive. |
| D1 spazio | 500 MB **per singolo database**, 5 GB/account, massimo 10 database/account | Per la D1 applicativa TheLogBook il primo vincolo è 500 MB, indipendentemente dallo spazio inutilizzato su altri DB. |
| D1 SQL | 50 query di binding per richiesta Free, 100 parametri, 2 MB per campo/riga, 50 MB di risultato, 30 s query | Un batch conta come una chiamata per il limite di invocazione, ma tutte le istruzioni consumano righe. D1 è single-threaded e può rispondere overloaded. |
| D1 Time Travel | 7 giorni Free, 10 restore in 10 minuti per DB | Non è un backup con KEK indipendente; non autorizza alcun restore Production. |
| Kinde Free | 10.500 MAU inclusi, email/password e Google; 2.000 token M2M inclusi | I token M2M riguardano chiamate server/Management, non il numero di login; 1 giorno di audit log e 1 ora di runtime log sul Free. |
| Kinde email/Management | Workflow email standard inclusi; Management soggetta a rate-limit e concurrency, HTTP 429 con RateLimit-Reset | **Non verificati** invii email realmente inclusi, throughput OTP/reset, deliverability, mittente, scanner link, privacy e limiti del tenant Production. |

Fonti ufficiali controllate il 01/12/2026: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) (ultimo aggiornamento 25/11/2026), [Workers pricing — service bindings](https://developers.cloudflare.com/workers/platform/pricing/), [Static Assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) (ultimo aggiornamento 30/10/2026), [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) (20/11/2026), [D1 Free enforcement](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/), [Kinde pricing](https://www.kinde.com/pricing/), [Kinde Management API rate limits](https://docs.kinde.com/developer-tools/kinde-api/api-rate-limits/) e [Kinde auth email](https://docs.kinde.com/authenticate/about-auth/user-communication/).

Sul modello di pricing Workers **Standard**, le chiamate ai Worker interni tramite service binding non producono automaticamente una seconda tariffa per richiesta: usare come base gli **ingressi HTTP dinamici**, non moltiplicare per tre soltanto perché esistono frontend, API e AuthGate. Le subrequest e il consumo CPU dei diversi Worker restano vincoli indipendenti. La quota effettiva del piano Free e il metering aggregato vanno confermati sul provider; la proprietà usage_model=standard non prova il contratto di billing.

## Infrastruttura osservata in lettura, 01/12/2026

Il connettore Cloudflare ha restituito cinque Worker nello stesso account: **quattro TheLogBook** (frontend, API privata, AuthGate privato, Kinde HTTP privato) e **uno Piantee**. La D1 applicativa TheLogBook è **thelogbook-prod-app-eu-fresh-20261129**, jurisdiction eu, replica disabilitata, file_size API **376.832 byte**, 29 tabelle. La D1 Recovery separata è **thelogbook-prod-recovery-eu-fresh-20261129**, jurisdiction eu, replica disabilitata, file_size API **61.440 byte**, 5 tabelle. Una terza D1, **piantee-db**, condivide l'account. Il file_size è una fotografia metadata, non una quantità di dati salute né una previsione pluriennale.

I binding letti confermano D1_API e KINDE_HTTP sul frontend; DB applicativa su API/AuthGate/Kinde, RECOVERY_DB solo sull'API. Il binding CLOUD_ACCOUNT_KEK_V1 è presente come secret_text **senza leggere il valore**. I cinque Worker non hanno cron attivi al readback. Il rate limiter di Kinde è 20/60 s; quello AuthGate è 60/60 s. Questi sono limiter approssimati per colo, **non** protezioni WAF a monte di ogni costo Worker. Il provider ha restituito usage_model=standard, ma non un campo che dimostri l'effettivo piano economico Free. Il tenant Kinde **non è stato riletto in questa campagna**. Il [registro di conformità](../compliance/vendor-transfer-register.md) contiene un **readback Kinde del 30/11/2026** che descrive **piano Free**, regione **Europe–Ireland** e **Email Sender Kinde default**; questi fatti sono checkpoint datati, non una conferma live al 01/12. Kinde indica `no-reply@kinde.com` per gli invii Auth in default, e nella [lista ufficiale dei subprocessor](https://docs.kinde.com/trust-center/privacy-and-compliance/sub-processors/) elenca AWS **Australia** per la posta: la regione Irlanda del tenant **non equivale** a trattamento esclusivamente UE per le email. Il DPA Kinde non risulta acquisito nel registro e va gestito prima del GO, senza cambiare servizi. Fonti Kinde: [comunicazioni Auth](https://docs.kinde.com/authenticate/about-auth/user-communication/), [data residency](https://docs.kinde.com/get-started/learn-about-kinde/supported-data-regions/).

La risposta quota **1027** e l'eventuale configurazione di **fail-open** devono essere verificati separatamente: il fallimento di un Worker non deve far passare richieste a un percorso backend non protetto. L'HTTP **429** di `run_worker_first` è distinto da `1027` e non ha semantica di ACK. Nessuna impostazione route/billing/limiter è stata alterata.

Tentativo limitato di lettura analitica aggregata CF-00 (01/12): `GET /accounts/{account_id}/analytics_engine/sql`, sole D1 app/Recovery TheLogBook, finestrella di 24 ore, `COUNT(*)`, `SUM(rowsRead)`, `SUM(rowsWritten)` e `AVG(queryDurationMs)`, **rifiutato HTTP 403** dal provider anche con permesso nominale `account-analytics.read`. Nessun dato restituito; **non** attribuire zero righe o zero CPU. Non sono stati tentati altri endpoint per aggirare il rifiuto. Rimane possibile profilare localmente; il recupero dei contatori richiede correzione di autorizzazione/account dal provider, non query ripetute.

I campioni Analytics SQL storici [CF-07](cf07-edge-security-audit-20261130.md) (30/11 UTC) sono campionati e riguardano il frontend ancora **identity-only**, non il flusso fitness. Non usarli per estrapolare consumi D1, CPU o disponibilità di 100–1.000 account.

## Simulazione parametrica, non misura

**Comando riproducibile:** node scripts/cf00-capacity-model.mjs. Gli input rappresentano **100% utenti attivi ogni giorno** (DAU; gli stessi utenti contano come MAU ai fini della soglia Kinde); non sono statistiche degli utenti reali. Lo script non effettua richieste esterne, non apre D1, non usa dati personali e non prova CPU/latenza.

| Profilo sintetico | Richieste HTTP dinamiche per DAU/giorno | Righe D1 lette per DAU/giorno | Righe D1 scritte per DAU/giorno | Volume app ipotetico per utente |
| --- | ---: | ---: | ---: | ---: |
| Leggero | 12 | 120 | 18 | 128 KiB |
| Ordinario | 30 | 600 | 55 | 256 KiB |
| Intenso | 70 | 3.500 | 125 | 512 KiB |

Per la tabella seguente si assume **un anno** di archivio sintetico. La crescita aggiuntiva annuale ipotizzata è di **48 KiB** per utente leggero, **128 KiB** per utente ordinario e **256 KiB** per utente intenso; è un parametro illustrativo, non misurato e non associato a dati reali. Lo spazio ipotetico è maggiorato di un coefficiente **1,35** per SQLite/indici, senza presupporre la dimensione effettiva dei ciphertext. La riserva prudenziale di **20%** sulle quote giornaliere è un'ipotesi, non un rilievo del consumo di Piantee: budget di pianificazione 80.000 ingressi Worker, 4 milioni righe lette, 80.000 scritte. Il limite duro del provider resta invariato. Si suppone 40% delle richieste fra 20:00–22:00 ora locale e burst **10 volte** la media di tale finestra. I req/s di picco non implicano un throughput garantito di D1.

| DAU | Profilo | Richieste/giorno | D1 lette/giorno | D1 scritte/giorno | DB app MB, ipotesi | Burst 10x req/s | Esito puramente aritmetico |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | --- |
| 100 | Leggero | 1.200 | 12.000 | 1.800 | 17,7 | 0,67 | Nel budget |
| 100 | Ordinario | 3.000 | 60.000 | 5.500 | 35,4 | 1,67 | Nel budget |
| 100 | Intenso | 7.000 | 350.000 | 12.500 | 70,8 | 3,89 | Nel budget |
| 500 | Leggero | 6.000 | 60.000 | 9.000 | 88,5 | 3,33 | Nel budget |
| 500 | Ordinario | 15.000 | 300.000 | 27.500 | 176,9 | 8,33 | Nel budget |
| 500 | Intenso | 35.000 | 1.750.000 | 62.500 | 353,9 | 19,44 | Nel budget; rimangono 17.500 scritture sulla riserva |
| 1.000 | Leggero | 12.000 | 120.000 | 18.000 | 176,9 | 6,67 | Nel budget |
| 1.000 | Ordinario | 30.000 | 600.000 | 55.000 | 353,9 | 16,67 | Nel budget; DB al 71% del limite Free |
| 1.000 | Intenso | 70.000 | 3.500.000 | **125.000** | **707,8** | 38,89 | **SUPERAMENTO**: D1 scritture (+25.000) e spazio DB (+207,8 MB) |

**Sensibilità pluriennale locale (solo formula, nessuna query D1):** `calculateCapacity(utenti, 'typical', { years: N })` aggiunge 128 KiB per utente per ogni anno oltre il primo; lo script ammette 1–30 anni. Per 500 DAU ordinari: **176,9 MB** a 1 anno, **353,9 MB** a 3 anni, **530,8 MB** a 5 anni (**oltre 500 MB per singola D1**). Per 1.000 DAU ordinari: **353,9 MB** a 1 anno, **530,8 MB** a 2 anni, **707,8 MB** a 3 anni e **1.061,7 MB** a 5 anni. Sono stime illustrative dello spazio di un archivio cumulato; il modello mantiene costanti le righe D1 giornaliere per costruzione e **non simula** la maggiore scansione o il costo dei checkpoint/recovery con la crescita storica. Non dimensionare la retention Production con tali coefficienti senza misurare ciphertext, indici, receipts e politiche di compattazione.

Nel profilo ordinario, i 100/500/1.000 DAU richiederebbero rispettivamente 5,5%/27,5%/55% della quota D1 write senza buffer (6,9%/34,4%/68,8% del budget interno 80.000). La dimensione media e la vita utile dei dati non sono misurate: archivi pluriennali reali possono essere molto più grandi. I limiti applicativi di diagnosi restore 512 owner e di export 64 MiB sono **distinti** dal budget D1 e vanno provati contro dataset pluriennali reali-sintetici.

**Sensibilità mensile Kinde, calcolo riproducibile:** `estimateMonthlyAccountFlows(users, options)` non contatta il tenant. I valori iniziali sono 100% nuove iscrizioni, 10% reset una volta, 1% richieste di cancellazione, **zero login passwordless ricorrenti** (il prodotto prevede email/password e Google) e un solo tentativo M2M *per cancellazione eleggibile*. La routine Kinde nel codice [`cloudflare/jobs/kinde-account-erasure-provider-step.mjs`](../../cloudflare/jobs/kinde-account-erasure-provider-step.mjs) richiede il token `client_credentials` solo **dopo** il preflight di cancellazione applicativa e il lease owner; `kinde-erasure-provider-runtime.mjs` emette un token per chiamata al provider step, senza riutilizzo garantito. È codice candidato non una prova di invio/consumo Production.

| MAU teorici | Email Auth (iscrizioni + reset) | Cancellazioni/mese (1%) | M2M token ipotetici (1 tentativo) | M2M con 5 tentativi |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 110 | 1 | 1 | 5 |
| 500 | 550 | 5 | 5 | 25 |
| 1.000 | 1.100 | 10 | 10 | 50 |

La soglia ufficiale di **2.000 M2M token inclusi** non è quindi di per sé il vincolo dominante nei casi qui ipotizzati; **non** significa che il percorso di cancellazione sia attivo né che i token non vengano consumati per retry/riprese impreviste. Il test parametrico include un caso che supera la quota, evitando falsi margini. La quota quantitativa delle email Auth di Kinde **non è stata individuata in fonti pubbliche sufficienti**: per 1.100 messaggi teorici non si può concludere sostenibilità o gratuità operativa degli invii. Servono test autorizzati su recapito, throttling OTP, link scanner, reset, Gmail/Proton, sender MIME e controllo Kinde della quota. Non è prevista posta applicativa aggiuntiva.

## Pressione sul percorso SQL reale, senza carichi Production

Il modello precedente dimensiona ingressi e righe ipotetiche; non sostituisce le query D1 del codice. Il percorso `readDocumentPage()` in [`cloudflare/api/d1-document-store.mjs`](../../cloudflare/api/d1-document-store.mjs) legge **massimo otto documenti per pagina** con due statement SQL (controllo+pagina), un owner e una revisione per volta; `readReplicaControl()` legge il registro separatamente. La routine `readPublicCheckpointClock()` in [`replica-maintenance.mjs`](../../cloudflare/api/replica-maintenance.mjs) percorre con `json_each` tutti i documenti dell'owner per aggregare il clock: il costo effettivo dipende dal numero di shard e dalla dimensione dei campi JSON, **non** è una lettura O(1). I commit reali scrivono una receipt, fino a otto documenti e aggiornano replica/revisione; indici e trigger possono aumentare le righe D1 fatturate. Queste sono **proprietà del codice** e non misure dei consumi.

La regressione CF-00 ora compila con `EXPLAIN QUERY PLAN` lo **SQL effettivo catturato dal codice di produzione** contro tutte le migrazioni canoniche dell'app D1 tramite `applyCurrentD1Schema()`, in memoria e senza record utente. Verifica gli accessi indexed per `sync_documents`, `sync_replicas`, `sync_receipts`, `sync_replica_mutations` e la scansione JSON del checkpoint. È una prova di forma del piano su SQLite locale, **non** del piano ottimizzato dal provider con dati Production né di `rows_read`/CPU. Il test si aggiorna automaticamente quando il codice SQL o le migrazioni cambiano; nessun mock riproduce il risultato di una query D1 riuscita.

**Sensibilità per scansione completa** (script `estimateFullScanSensitivity()`): un documento root più due shard mensili pieni per anno, `1 + 24 × anni`; scenario ipotetico in cui il **20%** dei 1.000 owner esegue **una** scansione completa al giorno, su 1 o 5 dispositivi attivi ciascuno. I valori sono aggiuntivi solo se **non** già contati nel profilo giornaliero generale, e rappresentano **statement SQL, non righe D1 fatturate**.

| Anni | Documenti/owner | Pagine/scan | Richieste di pagina/giorno (1 device) | Statement SQL di pagina/giorno | Richieste di pagina (5 device) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 25 | 4 | 800 | 1.600 | 4.000 |
| 5 | 121 | 16 | 3.200 | 6.400 | 16.000 |

È dunque possibile che i 30 ingressi/day per DAU previsti dal profilo ordinario siano insufficienti con scansioni o ripristini ricorrenti. Il numero di device incide sulla frequenza di lettura, ma **non** moltiplica automaticamente il numero di shard condivisi su un singolo owner. Un account può avere mesi mancanti; 25/121 sono scenari di archivio denso. La pagina è un'unità HTTP di sync candidata, non 8 letture D1 per richiesta; le tabelle storico, receipt e mutation richiedono un profilo separato. Per decidere il GO serviranno le misure effettive `meta.rows_read`/`rows_written`, incluse query dei trigger, su una vertical slice già resa disponibile da T1 e autorizzata.

## Esaurimento quote e GO

**Contratto da verificare sul flusso vero:** Cloudflare **1027** (quota giornaliera Workers), **429** (percorso `run_worker_first`/limitatori), **1102** (CPU/memoria), D1 quota/esaurimento spazio/overloaded e Kinde 429 non devono mai produrre ACK fittizi, avanzare un watermark non confermato, cancellare journal locale, rimuovere ciphertext, trasformare un errore in esito positivo di erasure o aggirare consenso/owner. Conservare dato locale cifrato, distinguere errore netto da risposta ambigua, verificare la ricevuta durevole esatta prima di ripetere una mutazione dubbia. Retry differiti, limitati e con jitter; evitare tempeste al reset 00:00 UTC. In caso di cancellazione account, richiedere conferma server della cancellazione Kinde; la revoca del consenso non deve essere annullata da retry.

**Questi contratti non sono stati provati sul percorso fitness Production** e le suite sintetiche CF-00 esistenti non bastano. Il responsabile applicativo T1 possiede eventuali correzioni di sync, consenso, cifratura e cancellazione. Servono prima del GO una vertical slice autorizzata, misure limitate per percorso (CPU per invocazione, rows_read/rows_written per query D1, carico cold/warm, backup/export, secondo dispositivo, consenso/revoca, erasure e restore), osservabilità aggregata dei costi condivisi e regressioni di quota/timeout/lost-ACK/offline. Nessuno stress su Production né database remoto di prova. **Stato B5: decisione finale non assunta; fitness pubblico NO-GO, Free plausibile solo come ipotesi per profili leggeri/ordinari.**
