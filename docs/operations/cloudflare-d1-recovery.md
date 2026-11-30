# CF-08 — Recupero D1: scelta del metodo e prove richieste

**Stato: guida operativa di sicurezza, non procedura autorizzata di restore.**
Perimetro: backend Workers/D1 candidato, registro di revoca indipendente e
chiavi cloud. Fonte degli invarianti: `AGENTS.md`,
`.agents/rules/backup-and-portability.md`,
`.agents/rules/secure-storage.md` e [issue #1062](https://github.com/gernotfound/logbook/issues/1062).
Un esito `consistent-for-diagnostics-only` **non** è un via libera.

**Programma Production (30/11/2026):** la D1 applicativa e la D1 Recovery
indipendente sono entrambe Production, non ambienti di prova. Le esercitazioni
di perdita, restore, crash e owner concorrenti avvengono in SQLite/Worker
locali o CI con dati sintetici. Su Cloudflare sono consentiti soltanto
inventari e verifiche non distruttive; nessuna nuova D1 test/staging.
Un restore reale, anche per collaudo, richiede inventario, sicurezza
dimostrata e **GO specifico**, non derivabile da questa guida o da #1053.

## Decisione tecnica sul tipo di recupero

| Caso | Capacità attuale | Condizione di sicurezza |
| --- | --- | --- |
| Rollback D1 completo con Time Travel | Cloudflare sovrascrive **in place** tutto il database e interrompe le query in corso; non è un restore selettivo | **NO-GO su dati condivisi** senza quiescenza verificata, inventario delle scritture successive, ripristino/riproduzione comprovata e autorizzazione specifica |
| Ripristino del solo owner A lasciando B intatto | Non è una funzione di Time Travel; non esiste una pipeline infrastrutturale approvata nel repository | Servirebbe una fonte indipendente, autenticata e coerente per A, con ciphertext/metadata/chiave e prova delle generazioni; verificare B byte-per-byte e lo stato del registro prima/dopo |
| Import di backup volontario sul dispositivo | Percorso di portabilità applicativo distinto dal recovery D1 | Parser/versioni, ownership, consenso attuale e commit/journal di quell'import; non ripristina identità, sessioni, consenso o la KEK |
| Perdita del binding KEK | La D1 conserva soltanto ADK *wrappate*; il nome del secret non ne prova il valore | Soltanto copia indipendente verificata della **stessa** KEK può recuperare le ADK ancora valide; secret assente/diverso: bloccare, non rigenerare |

Il test `diagnostic census cannot prove that a whole-D1 rollback preserved another owner session`
usa lo schema SQL reale e una sessione emessa dal boundary trusted: dopo uno
snapshot, la sessione dell'owner B è presente nella D1 attuale ma manca nello
snapshot precedente. Entrambi gli stati possono superare il censimento dei
*floor* di consenso: quel censimento non confronta sessioni, revisioni sync,
documenti cifrati o ogni altra mutazione di business. Il test è **solo SQLite
locale**, non prova un restore Cloudflare né la conservazione degli ACK.

## P0 — Confini di sicurezza ancora da dimostrare (audit 30/11/2026)

1. **Identity-only e cancellazione account.** Il provisioning del principal, l'emissione della sessione e `/api/auth/session` nel Worker Kinde usano la D1 applicativa senza verificare il deny account della Recovery. Se si ripristina una versione precedente alla decisione di cancellazione, mentre l'identity provider accetta ancora il login, può tornare una sessione identity-only. I guard salute sono separati e non rendono sicuro il login. Prima di abilitare cancellazioni/restore, la prova indipendente deve presidiare anche questi boundary trusted, preservando il login identity-only legittimo nella baseline attuale (Recovery sigillata, CF-06 non attiva).
2. **Prove di non-commit dopo Time Travel.** `POST /v1/sync/commit/status`, `replica/status`, `replica/cancel` e i relativi client si basano sull'avanzamento irreversibile di `sync_state.revision`. Il rollback della stessa revisione, senza un fence affidabile della cronologia precedente, può invalidare una risposta `not-committed` già considerata definitiva: richieste originali e replay tardivi non possono essere riammessi. La [PR #1439](https://github.com/gernotfound/logbook/pull/1439) assegna esplicitamente questo rischio a CF-08.
3. **Identità e business non censiti.** `inspectRestoredD1Census()` osserva `sync_subjects`, `kinde_account_erasure_intents` e i registri indipendenti, **non** tutti i principal senza consenso, sessioni, documenti cifrati, ricevute, revisioni, membership e key record. Un nuovo principal identity-only senza consenso/intento può scomparire insieme alle sessioni post-bookmark senza differenza nei floor. Anche un censimento ripetuto coerente non certifica la completezza storica.

Questi sono **rischi di un futuro restore**, non incidenti Production osservati. Nessuna delle tre lacune è risolta dalla sola presenza del registro `sealed`, di un bookmark o di una CI verde. L'inventario schema corrente è `docs/operations/cloudflare-d1-data-inventory.json`: la migrazione applicativa 0021 CF-06 è candidata, mentre il ledger applicativo Production letto il 30/11 riportava ancora 20 migrazioni. Riverificare ogni delta prima di agire.

## Regole di blocco prima di qualsiasi prova provider

1. **GO e isolamento:** identificare account, database ID e binding reali
   delle due D1 Production; simulare gli scenari distruttivi solo in locale/CI
   senza nuovo provider D1 remoto. Nessuna creazione/cancellazione D1,
   scrittura, Time Travel restore, apertura del registro o modifica IAM/KEK
   derivano da questa guida. Un intervento Production effettivo richiede GO
   distinto e tutte le condizioni di sicurezza elencate di seguito.
2. **Fonti indipendenti:** attestare identità della D1 applicativa e del
   registro anti-resurrection *fuori* dal database da ripristinare. L'assenza
   o la storia incompleta di un deny/intent/cutoff impedisce il GO. Il
   registro `sealed` non equivale da solo a un blocco durevole di ogni writer.
3. **Quiescenza e causalità:** impedire nuovi commit/lease e verificare che
   siano cessate richieste in volo, job, ACK ambigui e scritture su entrambi
   i database. Una barriera solo applicativa o due scansioni non costituiscono
   uno snapshot atomico cross-D1.
4. **Confini del recupero:** nessun ripristino di credenziali, sessioni,
   consensi revocati, ADK eliminate o dati precedenti ai cutoff terminali.
   Non ricreare owner, receipt o chiavi per riempire assenze. Una revoca o
   cancellazione deve restare efficace anche dopo un rollback.
5. **Integrità e rollback:** mantenere un punto di ritorno indipendente e
   verificare l'intero inventario delle tabelle/trigger/versioni.
   Errore, quota esaurita, checksum/AEAD non verificabile, drift, owner B
   modificato o perdita di testimone comportano stop senza riapertura.
6. **Riabilitazione:** non basta `inspectRestoredD1Census()` positivo.
   Occorre prova esterna di completezza storica, isolamento IAM,
   riconciliazione di tutte le decisioni pendenti, sessioni/consensi attuali,
   chiavi recuperabili e dati degli altri owner invariati. Il protocollo
   di recovery che garantisca tali prove non è ancora implementato.

## Matrice di esercitazione locale/CI (REST-2 e REST-4)

Questa è una **checklist di prove da eseguire**, non esiti già ottenuti.
Ogni caso registra SHA GitHub, schema applicato alla fixture, owner A/B,
versioni delle chiavi, durata, errore e stato finale. Bookmark e righe D1
fatturate si registrano **solo se misurate sul provider pertinente**;
una fixture SQLite non le determina. Dati e segreti soltanto sintetici.

| Scenario | Oracle necessario |
| --- | --- |
| Owner A cancellato o con consenso revocato dopo il bookmark | Nessun recupero dell'accesso o dei ciphertext vietati; il floor indipendente resta monotono |
| Owner B scrive dopo il bookmark | Nessuna perdita silenziosa di documenti, sessioni, receipt o revisioni di B; un semplice census verde non basta |
| Principal B identity-only creato dopo il bookmark, senza consenso salute | La perdita di identità/sessione deve essere rilevata anche se manca da `sync_subjects` e non esiste un intento account |
| Account A con deny Recovery dopo la copia applicativa, Kinde ancora autenticabile | Un nuovo callback/login e lo stato di sessione non devono riattivare l'account; fitness resta negato |
| Prova `not-committed`, cancel/claim/retire, rollback della revisione e vecchio body in-flight | Nessuna riapertura di un CAS originale dopo il restore; nessuna ricevuta sintetica o rimozione impropria del journal |
| Identity-only con intento Kinde/deny non allineati | Rifiuto se intento pendente o decisione non presente nella fonte indipendente; nessun `complete` fittizio |
| Scritture concorrenti, lost ACK e crash in ogni fase | Stop/ripresa idempotente con prova durevole, senza commit parziali o duplicate acknowledgment |
| Sessione scaduta o owner/epoch cambiato | Nessun grant fitness, recupero chiave o replay basato su sessioni storiche |
| KEK assente, diversa, originale; ADK mancante o AEAD alterata | Assente/diversa/corruzione: fail-closed senza reissue. Originale: stessa ADK solo con gate correnti; nessun plaintext nei log |
| Censimento 512/513/1.000 owner e quota D1 rifiutata | Risultato limitato o bloccato con copertura verificata; mai report completo per scansione tronca |

## Capacità Free e obiettivi di recupero (REST-1 e REST-3)

**Fonti Cloudflare consultate il 28/11/2026:**
[Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/),
[limiti](https://developers.cloudflare.com/d1/platform/limits/),
[prezzi](https://developers.cloudflare.com/d1/platform/pricing/).
La disponibilità di Time Travel è automatica, con finestra **7 giorni Free**,
senza costo aggiuntivo del restore; non è un backup indipendente a lungo
termine. Cloudflare documenta **10 restore ogni 10 minuti per D1**.
I limiti Free pubblicati includono **10 database/account**, **500 MB per
database**, **5 GB complessivi**, **50 query D1 per invocazione Worker**,
**5 milioni di righe lette/giorno** e **100.000 righe scritte/giorno**.
Al raggiungimento dei limiti giornalieri, le query falliscono fino al reset;
non sono consentiti ACK o esiti di recupero presunti.

- La finestra di 7 giorni è il massimo **orizzonte di ritorno**, non un RPO
  garantito. RPO effettivo = modifiche definitivamente perse rispetto al
  checkpoint ripristinato; RTO = durata osservata fino al ripristino di
  integrità e accesso autorizzato. Entrambi restano da misurare e poi da
  concordare come obiettivi di prodotto; non usare numeri inventati.
- `MAX_OWNERS=512` in `restore-census.mjs` è un limite **diagnostico**.
  La suite verifica 512 ammessi e 513 bloccati; non è un limite di iscrizione.
  Il benchmark di 1.000 utenti richiesto da [CF-00 #1054](https://github.com/gernotfound/logbook/issues/1054)
  eccede la copertura attuale. La paginazione futura richiede una prova di
  completezza, snapshot/retry coerenti e budget righe; aumentare soltanto la
  costante sarebbe insicuro. Non anticipare il benchmark B4 completo prima
  del percorso fitness integrato previsto nella #1054.
- Nessun R2, Workers Paid, servizio di backup, retention extra o rotazione
  della KEK è approvato da questo documento. Se il requisito RPO/RTO non
  risultasse soddisfacibile senza nuove risorse, presentare opzioni al PO.
- `jurisdiction=eu` della D1 non prova la regione di elaborazione Workers,
  Kinde, email, log, copie o la conformità GDPR; per retention e valutazioni
  legali fare riferimento al [dossier compliance](../compliance/README.md).

**Condizione di uscita CF-08:** simulazione ripetibile su SQLite/Worker
locali/CI con prove complete su A/B, Auth identity-only, revoca/cancellazione,
chiavi, replay dopo rollback, crash e quote; ogni metodo di restore deve
preservare tutti gli owner/record rilevanti e dimostrare una fonte autenticata
per le modifiche successive al bookmark. Se tale fonte manca, il metodo resta
**non supportato**: un census diagnostico non autorizza l'accesso. Richiesti
readback **non distruttivi** delle due D1 Production e verifiche di custodia
della stessa KEK con procedure autorizzate. RPO/RTO reali restano da misurare
prima di promettere un recupero operativo. Un vero restore Production richiede
un'autorizzazione distinta da CI/documentazione e non è prerequisito per iniziare
lo sviluppo della normale PWA.
