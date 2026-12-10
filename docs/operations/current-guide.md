# Cloudflare/Kinde — guida operativa

**Decisione PO 06/12/2026 — rollback storico D1 ritirato.** Applicare [AGENTS.md](../../AGENTS.md) e [CF-08](cloudflare-d1-recovery.md): non riprendere replay post-bookmark, barriera di rollback o scalabilità del census storico. Restano vertical slice guest→account, sicurezza runtime/erasure, Recovery indipendente e pin, ammissione account v2 e recuperabilità essenziale. I checkpoint datati non sono un backlog.

[La #1063](https://github.com/gernotfound/logbook/issues/1063) raccoglie lavori attivi, blocchi, criteri di accettazione e decisioni del product owner. [AGENTS.md](../../AGENTS.md) e i contratti specialistici governano il processo e gli invarianti.

**Beta pubblica (decisione PO 09/12/2026):** GO di prodotto accordato, distinto dalla readiness effettiva. Per Recovery riprendere dal [pin già preparato e dai gate residui](cf03-recovery-identity-rollout.md), senza ripetere la custodia KEK o la cerimonia Ed25519. Nessuna apertura delle route sanitarie o modifica critica finché non soddisfa i rispettivi gate; l'eccezione fresh start termina all'effettiva apertura agli utenti reali. Il GO non amplia i permessi specifici per dati, segreti, IAM, Recovery o operazioni irreversibili.

**Priorità PO 10/12/2026:** rendere funzionale la beta pubblica: completare in ordine il percorso account Kinde → consenso → archivio cifrato → sync → diritti/lifecycle e i gate indispensabili per usarlo. Non anteporre hardening aggiuntivo, automazione Audit Logs, ottimizzazioni o un nuovo progetto di backup al percorso funzionale. Nessuna nuova sottoscrizione (R2 escluso); nessun rollback storico. Le protezioni essenziali, i consensi, la continuità minima, l'isolamento owner e i gate di rilascio restano obbligatori. Il nuovo confine di ammissione account usa una prova privata v2 distinta dal pilota owner-only; il gateway pubblico resta chiuso finché il cutover coordinato non è verificato.

**Cutover fitness CF-07:** `config/public-fitness-cutover.json` è la scelta temporanea versionata comune al bootstrap React, al gateway edge e allo smoke di rilascio. `identity` conserva la PWA pubblica attuale; `fitness` monta il percorso account e guest→account con issuer Kinde fissato e inoltra solo le API già inventariate al confine v2. Il rilascio frontend `fitness` richiede l'attestazione live di ammissione v2 e Recovery armed; nessun URL, impostazione browser o vecchio flag pilota sceglie la modalità. Lo smoke verifica GET/HEAD anonimi su tutta l'allowlist (404 in identity, 405 in fitness), non dimostra l'autorizzazione POST. La build di apertura `fitness` ha avuto un candidato CI verificato; validare il nuovo SHA dopo la configurazione dei prerequisiti, mantenendo `identity` fino al cutover. Il Worker CF-06 è già stato provisionato in forma privata inattiva (10/12/2026); non ripetere il bootstrap né ricreare la credenziale amministrativa. [Stato e verifica](cf06-deletion-receipt-and-reconciliation.md#provisioning-minimo-del-runner). L'apertura reale resta subordinata ai gate della #1063 e alle autorizzazioni specifiche. Il controllo v2 richiede anche enrollment/reauth/webhook Kinde, scrittura dell'attività foreground sull'API privata e il Worker scheduled privato con tre lane esatte. I collaudi sintetici hosted attraversano il gateway v2 con D1 separate e pin sintetico, non il trasporto privato senza ammissione.

## CF-09 — replica Firestore confinata alle fixture

La facciata DB legacy, la lettura Firestore di root e shard, il writer del journal, il registro repliche, l’accesso alla chiave Firebase e l’orchestrazione legacy della cancellazione sono sotto `tests/fixtures/firebaseReplica/` e sono esercitati dalle suite storiche. Il build e i test di grafo vietano gli import delle fixture dal client. Il journal guest e le primitive condivise restano in `src`. Il percorso di replica candidato continua a usare Workers/D1. Le verifiche Firestore Rules e il workflow di riconciliazione restano nel loro ciclo corrente.

## CF-09 — purge locale account senza import Firebase (integrato, PR #1737)

Le facciate `DB.purgeAllLocalUserData` e `DB.purgeCompletedAccountLocalData` ora importano i moduli locali dedicati, non `_dbBase` che carica Firebase. I controlli originali contro cancellazioni con dati ancora da sincronizzare, revoca pendente e identità concorrenti sono riutilizzati anche dal logout legacy tramite i medesimi helper. Le prove su IndexedDB/chiavi, Web Lock, errori, owner e ripresa restano obbligatorie. **Nessun purge è eseguito automaticamente al semplice ritorno di una ricevuta**: per la finalizzazione server il chiamante deve prima dimostrare `complete` da D1/Recovery. Quest'ultimo collegamento sanitario e lo scheduler CF-06 restano fuori dal GO, non sono attivi.

## CF-09 — stato corrente e riferimenti per la migrazione

**Vercel eliminato:** il PO ha rimosso il progetto `logbook`; readback del precedente ID `404 Project not found` (08/12/2026). È vietato ricrearlo o riattivare endpoint, cron o deploy. Le vecchie Function non sono più nei sorgenti ([PR #1726](https://github.com/gernotfound/logbook/pull/1726)); Il nuovo controllo M7 respinge ogni configurazione o Function legacy: `vercel.json` e i preparatori del vecchio build sono rimossi, non necessari al target. La verifica del fornitore non dimostra revoca di credenziali Google, rimozione di callback/allowlist esterne o cancellazione di log/copie residue: sono controlli separati e autorizzati.

**Frontend pubblico:** guest locale + Kinde identity-only, nessun accesso account fitness e nessun fallback Firebase. La build esclude i moduli provider legacy e azzera le configurazioni ereditate; il catalogo usa l'adapter Static Assets nei percorsi aggiornati. Firebase Auth/Firestore/App Check, Rules e test isolati rimasti non diventano servizi pubblici. I ritiri CF-09 sono documentati nelle [PR #1724](https://github.com/gernotfound/logbook/pull/1724), [#1725](https://github.com/gernotfound/logbook/pull/1725), [#1726](https://github.com/gernotfound/logbook/pull/1726), [#1727](https://github.com/gernotfound/logbook/pull/1727), [#1729](https://github.com/gernotfound/logbook/pull/1729) e [#1732](https://github.com/gernotfound/logbook/pull/1732), senza duplicarne i checkpoint.

**Ritiro dell'HTTP Firebase già integrato:** la [PR #1734](https://github.com/gernotfound/logbook/pull/1734) ha ritirato `server/accountDeletion/httpAuth.ts` e l'accessor App Check Admin senza chiamanti. La suite HTTP M7 conserva invece prove Kinde di autenticazione recente, CSRF, sessione e ricevute; la sua rimozione non autorizza cancellazione o GO.

**Altri tagli CF-09 già integrati:** la [PR #1733](https://github.com/gernotfound/logbook/pull/1733) ha eliminato lo scaffold del deployment dismesso; la [#1737](https://github.com/gernotfound/logbook/pull/1737) ha isolato il purge locale da Firebase e la [#1738](https://github.com/gernotfound/logbook/pull/1738) ha aggiunto regressioni sul divieto di rete guest. Questi merge non sono GO fitness né dismissioni Firebase.

**Contratti da preservare:** sessione e reautenticazione Kinde con CSRF/state/nonce/PKCE, consenso distinto guest/account, chiavi separate, journal cifrato durevole, ACK autentici, diritti, receipt e cancellazione finale con Recovery indipendente. I Worker candidati per consenso, deletion ed erasure e il loro scheduler non autorizzano GO Production; operazioni IAM/credenziali, provider o dati richiedono mandato specifico. Stato e criteri nella [#1063](https://github.com/gernotfound/logbook/issues/1063). Le evidenze dei tagli intermedi rimangono nella cronologia Git e nelle PR, **non** sono un backlog da riaprire.

## CF-06 — equivalenza delle operazioni account e validazione del redirect di cancellazione (candidato 07/12/2026)

Il confronto fra il vecchio ingresso Firebase/Vercel e il candidato Kinde/Workers/D1 conferma che **la pulizia dei moduli account Firebase non può essere conclusa per semplice assenza dalla UI pubblica**. La sessione Kinde identity-only usa logout della **sola sessione applicativa corrente**, non equivale alla vecchia revoca globale Firebase; consenso, diritti, cancellazione e recupero dei dati cifrati hanno un ciclo D1/Recovery distinto. Le suite Firebase e Firestore/Rules ancora attive restano oracle di invarianti, non funzioni autorizzate nel nuovo backend. Non introdurre bridge per utenti pre-lancio, dual-write, fallback Vercel o finte prove di successo.

**Correzione nella PR #1724:** `requestKindeCandidateAccountDeletion` richiede ora la URL di reauth nel formato esatto prodotto dal Worker Kinde con `state`, `nonce` e PKCE canonici, undici query parametri senza duplicati o extra, `prompt=login`, `max_age=0`, issuer e callback dedicati. I test rifiutano URL incomplete, alterate, opache o estranee. [Milestone Verification #47802033714](https://github.com/gernotfound/logbook/actions/runs/47802033714) **SUCCESS sul codice prima delle note** (21 success + 2 skipped); il successivo commit `632ccd9c` ha superato il [gate exact-SHA #47802763512](https://github.com/gernotfound/logbook/actions/runs/47802763512). Qualsiasi ulteriore commit, compresa la presente correzione documentale, richiede una nuova validazione. Il Worker conserva e verifica state/browser hash, sessione e prova temporale firmata; la validazione browser non dimostra l'effettiva riautenticazione. `GET deletion/status` usa una capacità browser separata e può restituire `recorded`, `processing` o `complete` soltanto con prove trusted, senza effettuare purge locale.

**Bloccanti indipendenti:** il Worker scheduler CF-06, il gate Recovery e la rimozione Kinde-last richiedono attivazione, inventario live, autorizzazioni e collaudo; il solo codice non autorizza una cancellazione Production. La dismissione delle API Vercel, delle Rules/CI Firestore, dell'SDK Firebase o delle credenziali IAM richiede prove di equivalenza complete e GO separato. Il fitness pubblico resta NO-GO.

## CF-03 — revalidazione sorgente guest dopo l'ultimo controllo Kinde (candidato)

**Invariante aggiuntiva nel candidato:** la riapertura account dell'escrow
distingue una differenza stabile di ciphertext ben formato da un errore
di lettura, un archivio assente/malformato, consenso ospite revocato o
modifica concorrente. Gli errori falliscono chiusi e non sono una nuova
opzione di trasferimento. La verifica di formato non apre l'AEAD senza
chiave guest e non prova il recupero su D1; nessuna copia viene alterata.

Preflight, staging, mittente receipt-first e readback D1 rileggono le prove locali dopo l'ultimo controllo di rete. Il marker di revoca guest viene ricontrollato nel CAS di staging e subito prima di un nuovo invio: una revoca tardiva non autorizza il batch, ma una ricevuta D1 già esistente può ancora provare l'ACK originale senza ritrasmissione. Il readback distingue guest divergente e account cambiato. La finalizzazione ricontrolla il consenso guest nella transazione che registra il marker durevole; anche il recupero del marker storico verifica nuovamente escrow e stato account dopo il digest guest, senza invalidare le successive modifiche business lecite. Regressioni sintetiche sulla revoca/ciphertext durante l'ultima risposta Kinde, prefisso/completo, staging, receipt-only, revoca nella transazione di finalizzazione ed escrow perso durante la verifica di un marker già salvato. Il digest condiviso confronta i byte IndexedDB anche dopo l'attesa WebCrypto; il primo commit business+journal verifica il consenso guest nella transazione e il retry già staged riconvalida le prove dopo la rete. Nessun purge, cutover, nuovo writer o GO; una revoca simultanea a un HTTP già inviato rimane distinta dalla protezione pre-invio.

Il candidato fitness può montare il dialogo di trasferimento nella PWA completa quando il provider React è configurato esplicitamente con un issuer Kinde per quel flusso. Il bootstrap pubblico lascia tale configurazione assente e continua a mostrare il blocco ospite. La prova browser riusa il bootstrap locale della PWA e usa il Worker e database sintetici separati per verificare consenso account distinto, copie cifrate, conferma esplicita dell’invio e rilettura su un secondo profilo.

## CF-08 — protezione delle richieste in corso (candidato)

Il lavoro di semplificazione Recovery riusa il fence e la generazione della D1 indipendente; le richieste sync, chiavi e diritti mantengono la stessa prova durante le operazioni asincrone. Il nuovo controllo pre-scrittura riduce la finestra di race, senza costituire una barriera atomica cross-D1. Vedere [Recovery CF-08](cloudflare-d1-recovery.md#cf-08--continuità-della-generazione-durante-una-richiesta-candidato) e #1063. La fixture locale della prova a freddo invalida sessioni e tentativi OAuth transitori prima della riapertura sintetica, senza modificare le prove di erasure. Non è uno strumento operativo. Non attesta ripristino operativo, chiusura C3 o GO fitness.

## CF-04 — controllo finale readiness e diagnostica journal (candidato)

Il gate locale rilegge l'envelope cifrato dopo l'ultimo accesso trusted Kinde e verifica snapshot invariato e lease ancora valido prima della callback. La diagnostica read-only della replica offline confronta il journal dopo l'ultimo accesso, anche quando era vuoto. Tre regressioni su edit concorrente durante la risposta di consenso: journal originario vuoto o non vuoto, nessuna ricevuta inventata, nessuna sovrascrittura della modifica concorrente. Realm e submit consumano lo snapshot attestato; il guard del commit ordinario verifica la stessa incarnazione, lease, consenso e assenza di barriere dentro IndexedDB, preservando il merge di edit compatibili sul medesimo writer. Tre regressioni ulteriori su fence integrità, checkpoint scaduto e modifica indipendente concorrente. Le osservazioni non sono lock cross-tab né permessi per un futuro writer; rimangono i gate CAS e receipt.

## CF-05 — Backup e ripristino dalle impostazioni del candidato

Le impostazioni account restano montate durante un’operazione che sospende l’archivio fitness. Il pannello può così offrire il download dopo la preparazione esplicita e mostrare l’esito del ripristino dopo la verifica della ricevuta. Gli editor e l’export CSV del realm sospeso sono rimossi. I pannelli restano vincolati alla sessione e all’owner del candidato. La regressione browser usa un download effettivo, due profili indipendenti e ricevute D1 su fixture sintetiche. Il bootstrap pubblico rimane identity-only.

## CF-04 — ripresa del journal cifrato in più batch (06/12/2026)

La [PR #1706](https://github.com/gernotfound/logbook/pull/1706) introduce nel percorso candidato Kinde la ripresa, entro un budget limitato, di più batch D1 consecutivi da un journal cifrato **già durevole**. Ogni batch mantiene la ricevuta server e l'ACK IndexedDB atomico; nuovi edit concorrenti, errori, cambio sessione/consenso/replica o mancato progresso lasciano le modifiche in attesa, senza cancellazioni. Regressione sintetica su nove mesi di nutrizione in due batch, oltre alla prova preesistente per edit concorrenti.

Quando il bootstrap osserva un journal già vuoto e nessun intento D1 sigillato, la rilettura cifrata locale eseguita **dopo l'ultimo accesso trusted** basta per restituire `idle` e `journalDrained`: non richiede un ulteriore controllo Kinde che potrebbe fallire per quota o rete. Le prove precedenti su owner, consenso, replica e lease e il successivo gate di readiness restano obbligatori; un'intenzione sigillata o un journal non vuoto seguono ancora il percorso ricevuta/ACK.

**Il merge e il deployment non sono deducibili da questa guida:** verificarli sulla PR, sulla CI di `main` e nel provider Cloudflare. Anche dopo l'integrazione, la release pubblica rimane identity-only con le route fitness chiuse finché non interviene un GO specifico. La correzione non dimostra collaudo sanitario D1 Production, multi-dispositivo fisico o Safari reale e non conclude SYNC-3/C2, Recovery, C0–C5 o il GO. [Tracker #1063](https://github.com/gernotfound/logbook/issues/1063).

**Decisione operativa SEC-1 (05/12/2026, conferma successiva del PO):** la copia esterna della KEK è stata **verificata personalmente dal custode** secondo la sua dichiarazione; il proprietario chiede esplicitamente **di non effettuare un'altra attestazione SEC-1C**. Il risultato è **accettato come dichiarazione del custode**, non come test crittografico live osservato dagli agenti. Evitare nuove richieste di token, accesso alla chiave o cerimonie Wrangler. Fonte canonica e condizioni eccezionali di riapertura: [registro SEC-1A–D](cloudflare-d1-recovery.md#primo-campione-e-custodia). Gli altri gate C3/Recovery e il GO fitness restano separati.


## Checkpoint storici REST — non operativi

Il rollback storico D1 e il replay post-bookmark sono stati esplicitamente ritirati dal PO. Le prove e i limiti riscontrati nelle [PR #1700](https://github.com/gernotfound/logbook/pull/1700), [#1702](https://github.com/gernotfound/logbook/pull/1702) e [#1703](https://github.com/gernotfound/logbook/pull/1703) restano consultabili nella cronologia Git; non costituiscono un backlog. Conservare il gate writer per le mutazioni ordinarie. Per i requisiti attivi e il GO usare [#1063](https://github.com/gernotfound/logbook/issues/1063), senza riaprire automaticamente la verifica SEC-1C.

## C0/C4 — prova di non esposizione fitness a ogni rilascio (integrata, solo anonima)

La [PR #1701](https://github.com/gernotfound/logbook/pull/1701) è
integrata in `main` (versione 2.937.0); la CI Static Assets usa
`scripts/verify-cloudflare-fitness-ingress.mjs` dopo il deploy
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

**Solo evidenza storica:** al 04/12 il frontend e tre Worker privati risultavano separati, con binding D1 applicativa/Recovery distinti e ingressi fitness ancora chiusi; il ledger D1 era 23/5. La topologia e le limitazioni dell'attestazione sono conservate nel [storico Cloudflare nel Git](https://github.com/gernotfound/logbook/blob/40f941bdd57e1f6e20dd66363317f1a1000dd1c5/docs/operations/cloudflare-current-state.md). Prima di qualsiasi intervento verificare nuovamente Worker, DNS, binding, schema/ledger, Recovery e permessi sul provider: nessun checkpoint storico autorizza migrazioni, pubblicazioni o GO.

## Semplificazioni integrate nel codice candidato — 04/12/2026

I precedenti merge T1–T4 e CF-09 sono attestati dalle rispettive PR GitHub, non sono nuove attività da rieseguire. Queste note conservano soltanto i vincoli che hanno ancora conseguenze operative:

- **Ammissione pilota C4:** il gateway pubblico lascia chiuse le route fitness. Per una futura abilitazione autorizzata occorrono un preflight privato `204` vuoto e `no-store`, AuthGate owner/sessione verified, Recovery indipendente aperta con generazione pinnata e nuovi controlli prima di commit, rilascio ADK e risposta. La sola disponibilità dei Worker non prova l'abilitazione.
- **Quote e ACK:** una risposta `429`, anche dopo un commit remoto, non è un ACK né autorizza il retry cieco. Conservare journal ed escrow e riconciliare tramite ricevuta originale e guard di sessione/consenso. Nessun aumento autonomo delle quote Production.
- **Importazione guest candidata:** il completamento `guestKindeCompletion` si registra solo dopo tutti gli ACK D1, readback integrale AEAD, controllo owner/sessione e confronto escrow con sorgente guest ancora autentica. L'intento `guestKindeImport` blocca nuove modifiche fino al completamento; non eliminare copia guest o escrow per inferire successo. Ripresa e primo nuovo journal account devono essere verificati separatamente. Il pubblico resta identity-only.
- **Ripristino sintetico:** le prove a freddo della coppia SQLite richiedono writer chiusi, checkpoint completato e assenza di sidecar `-wal`, `-shm`, `-journal`; non costituiscono restore D1 Production. La corrispondenza della copia KEK è stata dichiarata già verificata dal custode: **non richiedere nuovamente SEC-1C per routine**. Recovery, pin indipendente e anti-resurrection sono gate distinti.

Per i contratti esatti e i failure path leggere [Auth guest Kinde](../../.agents/rules/account-kinde-candidate.md), [Storage cloud](../../.agents/rules/storage-cloudflare-candidate.md), [Crash consistency](../../.agents/rules/crash-consistency.md), [Recovery](cloudflare-d1-recovery.md), [ammissione pilotata](../../cloudflare/api/README.md) e [issue #1063](https://github.com/gernotfound/logbook/issues/1063). Le date e gli SHA dei vecchi merge non certificano la configurazione live.

## Come interpretare lo storico documentale

**Residui Firebase/Vercel e script:** Le impostazioni guest e la schermata di consenso locale sono separate dalla UI account Firebase; l'export locale ha un lettore device-only, con rifiuto delle richieste cloud guest. Il contratto condiviso di sanificazione dei documenti non è più denominato Firestore.  il [censimento tecnico e i criteri di eliminazione nell'ADR-4](../architecture/cloudflare-provider-seams.md#inventario-dei-residui-storici--gruppo-i-codice-github-05122026) distinguono codice test-only, test e script ancora usati dalla CI, workflow Production, configurazioni Firebase/App Check/Vercel escluse dal build Cloudflare e host legacy esclusi dalla CSP e procedure datate. Prima di ritirare una risorsa, consultare anche [regola servizi](../../.agents/rules/external-services.md) e il provider competente: l'assenza del percorso Firebase dal bootstrap pubblico non equivale a dismissione di Firestore o dei suoi workflow.

I precedenti registri Cloudflare e il runbook di migrazione sono stati rimossi dall'albero corrente perché composti principalmente da checkpoint storici; restano consultabili nella [cronologia del registro](https://github.com/gernotfound/logbook/blob/40f941bdd57e1f6e20dd66363317f1a1000dd1c5/docs/operations/cloudflare-current-state.md) e nel [vecchio runbook](https://github.com/gernotfound/logbook/blob/40f941bdd57e1f6e20dd66363317f1a1000dd1c5/docs/operations/cloudflare-workers-migration.md). La [guida Kinde](kinde-auth-setup.md), il [registro servizi](external-services-register.md) e i [contratti API](../../cloudflare/api/README.md) contengono solo i riferimenti stabili. I valori D1 e le PR datate non sono precondizioni correnti: per agire verificare sempre il nuovo SHA di `main` e i provider competenti; attività e GO nella [#1063](https://github.com/gernotfound/logbook/issues/1063).

## DNS, HSTS e recupero del frontend (non sono rollback D1)

Questi sono **vincoli operativi stabili**, non uno stato live né un'autorizzazione a cambiare Production. Una lettura del provider è necessaria prima di ogni intervento. Per DNS, HSTS, deploy/rollback del Worker e disponibilità del sito serve un **GO specifico**, con perimetro, versione target e piano di verifica. Il [rollback storico D1 è ritirato](cloudflare-d1-recovery.md): non confonderlo con il ripristino controllato di una versione del frontend.

- **DNSSEC:** verificare la delega dei nameserver Cloudflare, la firma e il `DNSKEY` della zona, il `DS` pubblicato dal registro `.me` tramite il registrar IONOS e la risoluzione da resolver validanti. La firma Cloudflare da sola non certifica la catena al parent; un `DS` incoerente può causare `SERVFAIL`. Con nameserver esterni, la modifica dei DS va coordinata col registrar, senza cambiare NS, MX, DKIM/DMARC, TXT di verifica o acquistare servizi non autorizzati. Se un DS è errato, correggerlo/rimuoverlo al parent e attendere la cache prima di disattivare la firma della zona. Nessuna pubblicazione DS automatica.
- **HSTS:** prima di modificarlo, verificare certificato, HTTPS e redirect HTTP→HTTPS con path/query da rete esterna. Il browser può conservare la vecchia policy fino alla sua scadenza; spegnere HTTPS, togliere il proxy Cloudflare o modificare DNS non rimuove HSTS memorizzato. L'eventuale disattivazione richiede `Strict-Transport-Security: max-age=0` servito **via HTTPS funzionante**, GO e verifica sui client. Non introdurre `includeSubDomains` o preload per inerzia.
- **Versione frontend:** un rollback Cloudflare di `thelogbook-frontend` riporta **gateway, binding e asset statici della versione selezionata**, non soltanto l'HTML. Prima del GO riconciliare il deployment attivo con SHA e build GitHub, version ID/percentuale, route, Custom Domain, `workers.dev`/preview e compatibilità di Kinde/API private. Verificare che i vecchi chunk hash richiesti dalle schede già aperte siano ancora disponibili (*version skew*); quando non lo sono, valutare un roll-forward compatibile invece di ripristinare un bundle incompatibile. Nessun rollback dei Worker privati, dei database, delle chiavi o del DNS come effetto collaterale.
- **Esecuzione e prova:** rileggere il deployment immediatamente prima di qualsiasi scrittura per evitare race con altri deploy. Dopo un intervento autorizzato verificare la versione effettivamente servita e uno smoke **byte-esatto sul build di quella versione** (HTML, JS/CSS, Service Worker, manifest, icone, MIME, headers, route e shortcut); distinguere test automatizzati da Safari/PWA fisici e dalla convergenza di tutti i PoP. Non svuotare IndexedDB/journal o forzare update delle schede per nascondere guasti; errore incerto = stop, preservazione dati e nuovo piano con GO. Conservare le prove nella PR/issue, non in un nuovo report Markdown.

Riferimenti tecnici: [Cloudflare DNSSEC](https://developers.cloudflare.com/dns/dnssec/), [HSTS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/http-strict-transport-security/), [Worker rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) e [version skew](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/). Le osservazioni del 2026 restano nella cronologia Git, non vanno eseguite come script operativi.

## Come riprendere un lavoro

1. Individuare nella #1063 il risultato da ottenere, la PR o il referente, la prova mancante e l'operazione che ne dipende. Leggere su GitHub l'HEAD di `main`, la PR per numero e la run per ID. Confrontare il delta con l'ultima prova citata. Una ricerca vuota richiede una verifica diretta prima di concludere che una PR o una run manchi.
2. Seguire i chiamanti e i test della funzione interessata. Per l'ingresso pubblico partire da `src/main.tsx`, `src/contexts/auth/KindeAccountSessionProvider.tsx`, `src/App.tsx` e `cloudflare/auth-proxy.mjs`. Registrare quale proprietà copre una prova, su quale SHA e in quale ambiente. Un nuovo candidato richiede la CI prescritta sul suo SHA.
3. Per un fatto live consultare il provider competente e le sole risorse interessate. Il preflight completo prima del collaudo comprende frontend, API/AuthGate, Kinde HTTP e CF-06, D1 applicativa e Recovery, versioni, ledger/schema, binding, segreti per nome e tipo, route, cron, IAM, quote e configurazione Kinde/email/Google. Completare i controlli non interattivi disponibili prima di chiedere un intervento al proprietario.

## Ordine vincolante per schema D1 e Worker Auth

1. **Preflight prima di ogni scrittura:** verificare `main` e CI exact-SHA, manifest SQL ed effettivo ledger di entrambe le D1 *Production* separatamente, schema/trigger reali, stato `sealed`/generazione Recovery, pin indipendente, Worker privati, binding e flag. La presenza di SQL nel repository non prova la migrazione sul provider. La `0023_guest_registration_recovery.sql` era applicata sulla sola D1 applicativa al checkpoint del 04/12/2026 (ledger 23/5); **non rieseguirla** senza un preflight provider che ne dimostri l'assenza e autorizzazione specifica. La Recovery non riceve mai la migrazione applicativa.
2. **Migrazione e rilascio sono atti separati:** nuove migrazioni Production richiedono GO puntuale, pin/manifest aggiornati e postflight SQL prima di distribuire codice che le richieda. Il rilascio automatico autorizzato segue [CI/Release Gate](../../.agents/rules/ci-verification.md) con attestazioni API/AuthGate → Kinde privato → frontend e readback; nessun esito di un workflow precedente permette di saltare il preflight live o disattivare la barriera fitness.
3. **Guest → nuovo account:** il flusso di registrazione `/api/auth/kinde/register` deve legare unicamente il nuovo principal TheLogBook all'intento guest originale tramite prova server D1 immutabile e OIDC verificato. `prompt=create` da solo non prova la novità dell'account. Non importare dati in un principal preesistente, non convertire un login ordinario in trasferimento, non attribuire all'account il consenso guest. Recovery dopo perdita del callback/cookie richiede **lo stesso** UID/digest/intento e nuova prova trusted; rifiutare sessione revocata, owner diverso, stato o epoch divergenti.
4. **Dati locali e multi-batch:** prima dell'OAuth salvare l'intento durevole, proteggere dati guest, escrow AEAD, journal, bozze e timer; tutte le schede con codice aggiornato devono rispettare il fence IndexedDB. I vecchi Service Worker/schede e le modifiche RAM non osservabili sono rischi distinti, **non** coperti da un marker di `localStorage`. Ogni batch D1 cifrato richiede ricevuta autentica, ACK IndexedDB atomico, rilettura di owner/consenso/replica e confronto causale del prefisso, poi readback completo prima del marker `guestKindeCompletion`. Timeout, 429, scrittura ambigua, revoca o cambi owner mantengono le copie e bloccano la finalizzazione. Il primo journal dopo importazione è autonomo; nessun purge guest automatico.
5. **GO distinto:** l'interfaccia candidata e il backend privato non attivano automaticamente il fitness. Occorrono C0–C5, pin e Recovery indipendente, sicurezza e budget, test reali multi-scheda/multi-device e Safari/iOS, quindi **C6 deciso dal product owner**. Nessuna cancellazione account, rotazione di chiavi, schedulazione o scrittura dati salute Production è permessa da questo paragrafo.

Per le verifiche di dettaglio usare [account guest](../../.agents/rules/account-kinde-candidate.md), [erasure](../../.agents/rules/account-cf06-erasure.md), [consenso salute](../../.agents/rules/health-consent.md), [replica](../../.agents/rules/storage-cloudflare-candidate.md), [Recovery](cloudflare-d1-recovery.md) e [#1063](https://github.com/gernotfound/logbook/issues/1063). Le vecchie PR e run CI rimangono in Git, ma non costituiscono una sequenza operativa attuale.

## Entrare nel collaudo

Preparare e testare in A/B il candidato con il percorso sanitario pubblico chiuso, compresa l'ammissione trusted, revocabile e limitata all'owner autorizzato. Il trasferimento dei dati guest richiede scelta esplicita, consenso dell'account e conferma durevole. Guest locale, isolamento fra owner e journal restano protetti durante retry e arresto.

La #1063 definisce C0–C5 e le prove necessarie prima della prima scrittura sanitaria. Dopo il loro PASS, C6 è la decisione del PO sul solo collaudo ristretto. In C si raccolgono le prove sul percorso reale e sui dispositivi. Per la revoca usare lo scenario GO-2 del [registro di accettazione](https://github.com/gernotfound/logbook/issues/1063#issuecomment-7353479258). Apertura pubblica, cancellazioni, modifiche a Recovery/chiavi, DNS, cron, billing e dismissioni seguono i rispettivi permessi. Entrambe le D1 sono Production. Stress, reset e restore di prova si esercitano in locale/CI con fixture sintetiche.

## Dove conservare le prove

La PR conserva diff, SHA, CI e prove del singolo intervento. Una chat coordina gli aggiornamenti della #1063 quando cambia un risultato, un blocco o una decisione. Le altre chat collegano le prove dalle proprie PR. Prima di salvare, il coordinatore rilegge la versione corrente e conserva gli aggiornamenti concorrenti. Guide e contratti cambiano quando cambia la procedura o un invariante.

| Attività | Fonte |
|---|---|
| Rilascio, DNS/HSTS e recupero frontend | [Verifica CI](../../.agents/rules/ci-verification.md), [procedura hosting](#dns-hsts-e-recupero-del-frontend-non-sono-rollback-d1) e [servizi esterni](../../.agents/rules/external-services.md) |
| Kinde e posta | [Setup Kinde](kinde-auth-setup.md) |
| Recovery e cancellazione | [Recovery D1](cloudflare-d1-recovery.md), [rollout sui Worker](cf03-recovery-identity-rollout.md) e [CF-06](../../.agents/rules/account-cf06-erasure.md) |
| Quote e capacità | [Gate Free B1–B5 e decisione GO (#1063)](https://github.com/gernotfound/logbook/issues/1063) e readback provider |
| Provenienza di una prova datata | [cronologia Git del registro Cloudflare](https://github.com/gernotfound/logbook/blob/40f941bdd57e1f6e20dd66363317f1a1000dd1c5/docs/operations/cloudflare-current-state.md) e [registro servizi](external-services-register.md) |
