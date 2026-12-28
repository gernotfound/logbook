# CF-06 — Worker di cancellazione sanitaria e account

> CF-06 #1404/#1405: moduli account deletion e inattività integrati; il percorso `production-lifecycle` è configurato sul Worker privato dal 11/12/2026. Schema applicativo, recovery, Worker e scheduler sono gate distinti; per il checkpoint di rilascio documentato consultare la [guida corrente](../../docs/operations/current-guide.md), con readback aggiornato del ledger sul provider prima di operare. Il runner account deve provare cleanup owner-scoped (incluso marker attività), floor indipendente e Kinde-last con ACK/readback esatti. Vedere la [guida CF-06](../../docs/operations/cf06-deletion-receipt-and-reconciliation.md) e il [contratto account](../../.agents/rules/account-cf06-erasure.md).

**Stato:** runner Production privato, cinque flag e tre cron configurati e riletti l'11/12/2026; l'avanzamento dei checkpoint account e inattività non prova cancellazione completa. Il manifesto `wrangler.isolated.jsonc` resta inerte: la configurazione operativa e il relativo mandato sono esterni. Consultare il runbook CF-06 per readback, policy, limiti delle prove e sospensione; non ripetere il provisioning.

La conferma manuale in `kinde-manual-erasure-confirmation.mjs`
compone il callback Kinde monouso con intento e deny nelle due D1, vincolata
a un pin Recovery trusted. La invoca il callback di cancellazione del Worker
Kinde, avviato dalle impostazioni account della PWA; `accepted` significa richiesta recintata, non
cancellazione terminata. Un intento durevole dopo un ACK incerto si riprende
dal runner, senza ritentare il callback OAuth consumato.

- `wrangler.isolated.jsonc` è un **nome tecnico storico**: seleziona oggi la
  D1 applicativa Production e la D1 Recovery Production indipendente, non
  database di test. Ogni deploy richiede un controllo live e un GO specifico.
- Niente route, `fetch`, `workers.dev`, URL di preview, secret aggiuntivi
  o `triggers.crons`. Non inserire automaticamente uno schedule.
- L'ingresso `scheduled` è inoltre **in pausa per default**, anche qualora
  venisse aggiunto per errore un trigger. Esegue la riconciliazione e il passo
  D1 solo quando `CF06_ERASURE_RUN_ENABLED` vale esattamente `enabled`;
  il manifesto candidato non espone questa variabile. Valori mancanti,
  diversi o malformati non leggono neppure i binding D1. Il risultato
  `paused` non è una prova di cancellazione o di avanzamento dei job.
  Rimuovere l'abilitazione ferma le **nuove invocazioni**, non interrompe
  un tick già avviato; i job e i lease restano persistiti per il recupero.
  Questo è un arresto del **processore**, distinto dal controllo candidato
  dell'inattività introdotto in 0013 (paused per default, generazione).
  La selezione dry-run limita la pagina indicizzata a 16 marker prima
  del join e del filtro sul principal; non accoda e avanza anche
  quando nessuna riga è eleggibile. Il candidato dry-run 0016 mantiene
  cursor/lease in D1, resetta su cambio policy o recovery, non espone UID
  e non esegue enqueue. Non riusare il suo checkpoint per cancellazioni.
  `recordKindeInactivityErasureIntent` collega atomicamente l'enqueue al controllo, al marker attività, all'epoch e al target; non accoda con sessione corrente e blocca il principal senza inventare una riautenticazione. Il candidato `scanKindeInactivityEnqueueStep` legge una pagina bounded e prova al massimo una decisione per invocazione; non avanza oltre candidati non processati, ricontrolla policy e pin recovery e non restituisce cursore dopo un esito ambiguo. Il cursore separato porta entrambe le generazioni. Lo scheduler candidato `runKindeInactivityEnqueueTick` usa il checkpoint 0017 distinto da 0016, verifica il lease nella decisione SQL e richiede readback esatto del cursore. Un lease scaduto non autorizza una nuova decisione. L'ingresso scheduled candidato resta disattivato dal manifesto, senza cleanup o Management. La futura
  abilitazione richiede revisione e autorizzazione specifica, senza
  modificare implicitamente il manifesto isolato. I test sintetici che
  chiamano `runOneHealthErasureStep` non eludono questo gate di runtime.
- `erasure-worker-entrypoint.mjs` è l'ingresso distribuito: riesporta lo
  scheduler e aggiunge il Workflow `OperatorAccountErasure`, dichiarato in
  `exports` senza binding, `fetch` o schedule. Serve al titolare per ordinare
  la cancellazione di un account dalla dashboard Cloudflare. Il Workflow
  registra ordine e intento e legge Kinde; pulizia e DELETE restano alle lane
  esistenti. Nuovi ordini solo con `CF06_OPERATOR_ERASURE_ENABLED=enabled`,
  assente dal manifesto. [Uso e attivazione](../../docs/operations/cf06-deletion-receipt-and-reconciliation.md#cancellazione-ordinata-dal-titolare).
- Con il processore esplicitamente abilitato, `CF06_ERASURE_RUN_MODE` seleziona
  un solo percorso per invocazione: `health` (anche se omesso),
  `account-application`, `alternating-application`, `inactivity-dry-run`
  oppure `inactivity-enqueue`. Quest'ultima modalità può congelare un account:
  richiede anche `CF06_INACTIVITY_ENQUEUE_ENABLED=enabled` esatto, oltre al
  flag generale e al pin recovery. Il manifesto non contiene questa variabile,
  la modalità o un cron. Altri valori mantengono la pausa prima di leggere D1.
  **Tutti i percorsi scheduled** (health, account, alternating, dry-run ed enqueue)
  richiedono lo stesso `CF06_RECOVERY_GENERATION`, stringa decimale canonica
  positiva e sicura, autorizzata da configurazione trusted esterna al D1
  ripristinabile. Nessun percorso adotta automaticamente la generazione
  corrente del registro dopo seal/restore/reopen. Pin assente o malformato:
  pausa prima di leggere i binding; pin obsoleto: errore chiuso prima di
  assegnare una lane o toccare il DB applicativo. La ripresa dopo restore
  richiede nuova verifica operativa della continuità e del pin autorizzato;
  la sola coincidenza numerica non prova la quiescenza cross-D1.
  Il manifesto non abilita variabili o cron; la configurazione live è distinta.
  Il test sintetico CF-06 inietta un errore D1 persistente dopo ciascuna
  delle 19 operazioni della fixture di enqueue (entrambe le D1): nessun tick
  fallito restituisce conferma, la decisione già committata non si duplica e
  il lease/cursore si riconciliano dopo il recupero. Il conteggio riguarda le
  chiamate della fixture, **non** le righe fatturate o la CPU Cloudflare:
  preflight quote Free e regressioni su fixture locali/CI restano obbligatori;
  non creare un ambiente D1 remoto di collaudo.
  Cloudflare [conferma che sul piano Free la quota giornaliera D1 causa
  errori nelle query](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/),
  non una ricevuta differita.
  La modalità account invoca il checkpoint persistente 0014 per un solo
  intento durevole, senza scanner, dipendenze Management o prova terminale
  account. Nessuna modalità è configurata nel manifesto. La modalità alternata assegna un solo turno tramite incremento atomico
  0015 prima di ogni passo: dispari salute, pari account. Un ACK di
  assegnazione perso non autorizza lavoro, ma il turno seguente può
  avanzare l'altra pipeline. Non è una fence owner né un ACK erasure.
  Il backoff per owner candidato usa la migrazione 0020: dopo un esito
  non progressivo il prossimo sweep ignora l'owner fino alla scadenza SQL,
  con attesa crescente di 1–60 minuti (fino a 6 ore per
  `provider-reconciliation-required`) e stato cancellato al progresso.
  Lo scheduler può aggiornare il retry soltanto con lease corrente; un ACK
  mancante non autorizza un checkpoint. Il futuro budget/cron e il costo
  D1 effettivo restano da collaudare. La scansione account fissa anche una
  generazione recovery aperta per l'intero tick, passata ai singoli passi:
  il cambio globale interrompe il checkpoint pur se il dispatcher ha
  classificato un'eccezione come `blocked` per owner. Una rilettura dopo
  l'eventuale checkpoint nega la conferma se il registro cambia; non
  trasforma D1 separate in una transazione atomica di restore.
- Un tick sanitario prova al massimo una riconciliazione del
  cutoff e un passo con lease D1, prima della fase finale atomica. Il Worker
  deve fallire senza dichiarare una cancellazione riuscita se il registro
  indipendente non è disponibile. L'ordine dei job eleggibili usa il massimo
  fra richiesta e scadenza del lease: un job già tentato rientra in coda
  alla scadenza, anche se il passo fallisce. Le richieste già in attesa non
  vengono monopolizzate dal job più vecchio; il lease autorizzativo resta
  invariato. Non è un backoff esponenziale né una garanzia contro outage globali.
  Ogni passo svuota una sola tabella, 4 righe per volta; solo le ricevute dei
  salvataggi, piccole e una per salvataggio, vanno a gruppi di 64 (`maxRows`).
  Un errore di riconciliazione dopo la prenotazione durevole del retry non
  impedisce il passo sanitario separato, soggetto alle proprie fence. Il tick
  resta fallito se la riconciliazione non è provata; un gate indisponibile o
  una prenotazione ambigua interrompono invece il tick prima del passo.
  L'intero tick sanitario mantiene la stessa generazione recovery aperta:
  prenotazione, cutoff, lease, scritture applicative e risposta la ricontrollano.
  Un cambio globale interrompe anche la riconciliazione isolabile per owner.
  La pubblicazione terminale verifica la generazione aperta prima della
  prova applicativa, nel CAS del registro e nel readback. Un cambio durante
  la prova nega l'ACK senza annullare un floor già committato. Il restore
  richiede comunque quiescenza verificata: nessuna transazione cross-D1.
- `node scripts/check-cloudflare-erasure-candidate.mjs` verifica il contratto
  del manifesto; `tests/cloudflare/cf06-erasure-worker-config.node.mjs`
  contiene regressioni che rifiutano aperture accidentali.
- I test SQL della suite CF-06 usano dati sintetici e l'intero schema; non
  autorizzano esecuzioni sul DB condiviso o ripristini di segreti reali.

Il dispatcher candidato `runOneKindeAccountErasureStep` esegue un solo passo
owner per tick: con cursore UID legge una finestra limitata di intenti e salta
quelli conclusi o rinviati. Riconcilia l'accettazione cross-D1 e
delega ai passi esistenti. Un owner bloccato non deve fermare la scansione;
una riga terminale già presente viene saltata senza attribuire una nuova
ricevuta. `runKindeAccountErasureSweepTick` conserva il checkpoint D1
(0014) con lease ed epoch/token esatti, senza alterare le fence owner.
Un lease scaduto non avanza il cursore; una nuova scansione può ritentare
l'owner solo alla scadenza del backoff 0020. Ingresso application-only
isolato senza cron; la configurazione Production è separata. Quote, costi e completamento del lifecycle richiedono prove distinte.

**Prima di cambiare il rilascio o il cron Production:** provare il Worker con la
versione Wrangler adottata dalla CI, schema e quote Cloudflare Free effettivi,
lease e recovery cross-D1 su fixture locali/CI, kill-switch non distruttivo,
limiti CPU e fallimenti di quota, stato e idempotenza della cancellazione
account Kinde per ultima. Richiedere autorizzazione esplicita per
l'attivazione reale; nessun cambio di IAM, DB o schedule da questa PR.

## Codici invito

Il Workflow `thelogbook-codici-invito` (`OperatorInviteCodes`, nessun binding,
`fetch` o schedule) è l'unica gestione dei codici. Dalla dashboard Cloudflare:
Workflows → `thelogbook-codici-invito` → Trigger, con uno di questi parametri.

- `{"azione":"crea","quanti":3}`: da 1 a 20 codici. L'output li mostra per
  intero solo qui; in D1 restano digest e ultimi quattro caratteri.
- `{"azione":"elenco"}`: numero, ultimi caratteri e stato di ogni codice.
- `{"azione":"revoca","numero":2}`: solo finché nessun account è collegato.
  Per un codice già collegato si elimina l'account.

Il codice serve una volta, per creare l'account: poi si accede senza, anche da
altri dispositivi. Dopo l'uso non va conservato.
