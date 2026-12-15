# Conservazione e cancellazione dei dati — TheLogBook

**Perimetro:** conservazione nel prodotto definitivo con Kinde, Cloudflare Workers e D1, ospite locale e account online. Distinguere durata di accesso, necessità di trattamento, cancellazione fisica e copie tecniche; le scadenze implementate non costituiscono da sole una giustificazione giuridica. Nessuna modifica alle logiche o alle configurazioni è autorizzata dalla presente matrice.

**Fonti e contratti:** [registro fornitori](vendor-transfer-register.md), [consenso salute](health-consent-release-gate.md), [CF-06](../../.agents/rules/account-cf06-erasure.md), [guida operativa Cloudflare](../operations/current-guide.md), [screening DPIA](dpia-screening-template.md), [piano operativo unico #1063](https://github.com/gernotfound/logbook/issues/1063). Readback provider in sola lettura il 30 novembre 2026.

## Inattività degli account

**Decisione del product owner:** cancellazione dell'account cloud dopo **12 mesi senza attività autenticata rilevata online**, senza email preventiva. Conferma PO 14/12/2026: il termine iniziale è la creazione verificata del principal applicativo se non è mai stato registrato un utilizzo; altrimenti l'ultimo marker autentico. Nessuna attività fittizia. È una scelta del servizio, non una durata prescritta dal GDPR. Dal 14/12 il fitness account richiede connessione, mentre guest resta offline; copie e journal precedenti possono persistere senza rinnovo dell'attività.

**Configurazione attestata, copertura e ciclo reale non attestati integralmente.** Il controllo inattività è `enabled`/2 (readback D1 14/12), cron e writer configurati secondo #1063. Prima della 0028, un principal attivo senza marker osservato nel readback confermava la lacuna del selettore precedente. La nuova implementazione è integrata e lo schema applicato; verificare separatamente il rilascio e il ciclo reale (#1063). Non inferire da questo un guasto del reporter. Prima di pubblicare testi aggiornati, coordinare revisione competente, versione delle informative e prove runtime; nessuna variazione di cron, Auth, consenso o cancellazioni implicita.

**Contratto 0028:** il controllo nasce `paused` (0013) e lo scheduler richiede `enabled`. La 0028, applicata il 14/12 con DDL/ledger 28/6 attestati, permette al selettore integrato di leggere direttamente `verified_at_ms` solo se il marker manca e ripete la prova nel trigger SQL. Il calcolo mantiene l'anniversario UTC con margine conservativo di 10 minuti, non 365 giorni fissi. Non cambia alcun dato o cron; migrazione, release e collaudo restano distinti e richiedono i gate/permessi previsti. Non dichiarare attiva la nuova copertura prima di prova provider.

Restano da dimostrare: attività foreground autentica senza falso aggiornamento da sync in background, scadenza di calendario UTC, race con login e altri dispositivi, erasure sotto lease con verifica primaria, Recovery anti-resurrection e identità Kinde rimossa per ultima. La configurazione del cron e la CI non attestano la cancellazione effettiva. Collaudare scadenze e casi limite su fixture sintetiche, non anticipando scadenze o alterando marker Production.

## Matrice delle categorie di dati

| Categoria | Finalità | Conservazione e cancellazione | Prova o residuo |
|---|---|---|---|
| **Ospite locale**: fitness, bozze, journal, vault e preferenze | Uso personale/offline senza account | Fino a eliminazione nell'app o rimozione dell'archivio browser; non è un archivio cloud guest. La revoca tenta il purge locale; se fallisce la generazione rimane bloccata e serve il completamento esplicito dalla UI. | [SettingsView](../../src/components/SettingsView.tsx), [schermata sospesa](../../src/components/UI/GuestHealthConsentSuspended.tsx), [E2E guest](../../e2e/health/health-consent-suspended.spec.ts); non confondere marker revocato e byte eliminati |
| **Identità Kinde**: UID, email, credenziali, sessioni, accesso Google facoltativo | Registrazione, autenticazione e protezione account | Per durata dell'account, salvo cancellazione richiesta o inattività secondo la policy dei 12 mesi (origine da creazione verificata: schema 0028 applicato, stato del rilascio e prove in #1063); le copie del fornitore seguono periodi propri | Tenant Europa–Irlanda e piano Free verificati; supporto 15/12 dichiara rimozione live all'eliminazione, DPA Free/SCC da acquisire e firmare; durata backup non quantificata |
| **Fitness cloud cifrato**: allenamento, nutrizione, misure e profilo | Funzioni fitness, sincronizzazione, recovery | Fino a revoca salute, cancellazione account o inattività; erasure cloud solo dopo prova trusted | Due D1 Production distinte in giurisdizione UE, fitness pubblico v2 distribuito; accettazione funzionale parziale |
| **Fitness locale dell'account ed esportazioni** | Recupero salvataggi interrotti, bozze locali e portabilità (account online-only) | Purge owner-scoped secondo prova del protocollo; JSON/CSV esportati in chiaro e device permanentemente offline non cancellabili a distanza | Vietato promettere cancellazione universale delle copie fuori controllo |
| **Consenso, revoca, deny e marker Recovery** | Accountability, sicurezza e prevenzione di resurrection/replay | Dati minimi separati dall'archivio fitness; soltanto finché necessari alle finalità documentate e agli obblighi applicabili | La durata dei marker e delle copie tecniche va giustificata prima del GO |
| **Job/ricevute di erasure** | Retry, prova di completamento, crash recovery | Periodi tecnici dipendenti dal protocollo Kinde/D1 e da un completamento verificato | Non riutilizzare soglie di conservazione non previste dal contratto corrente; esiti ambigui non sono ACK |
| **Cookie di recupero cancellazione Kinde (candidato)** | Consultare lo stato quando la sessione è già disabilitata | Capacità casuale HttpOnly/Secure di 45 giorni nel browser; in D1 soltanto hash SHA-256 vincolato all'intento immutabile | Durata, perdita del profilo e ritenzione del registro da valutare prima dell'attivazione; nessun PIN/identificativo account aggiuntivo nella UX ordinaria |
| **Attività online autenticata** | Determinare la scadenza a 12 mesi | Marker minimizzato per owner, eliminato con l'account dopo prova; niente fingerprinting o falsa attività offline/background | Writer/cron configurati, controllo enabled/2; origine da creazione verificata in 0028; stato del rilascio in #1063, ciclo reale da attestare |
| **Log e metadati Cloudflare/Kinde** | Sicurezza, disponibilità, autenticazione | Limiti/cicli propri del provider, separati dai dati applicativi. Accessibilità di un log non equivale alla sua cancellazione | Quattro Worker: `logpush=false`, `observability=null`; Kinde Free: retention audit log 1 giorno dichiarata dal supporto 15/12; non estendere a log di consegna email o ogni altro dataset |
| **D1 Time Travel e altre copie** | Retention nativa provider, rischio residuo per cancellazione; rollback storico TheLogBook non supportato | Fonti Cloudflare: 7 giorni Workers Free o 30 giorni Workers Paid nei database compatibili. Non sono i termini di ogni backup, log o marker | Piano Workers non verificato per autorizzazione insufficiente del connettore; D1 app e Recovery necessitano di prova distinta |
| **Kinde backup/PITR** | Continuità e recupero identità | Backup cifrati UE almeno giornalieri/PITR; eliminazione delle copie alla scadenza non quantificata. Dopo restore devono essere ripetute le cancellazioni successive al backup | Supporto 15/12: verificare contratto, criterio massimo di scadenza, processo e responsabilità post-restore; nessun restore autorizzato |
| **Google Sign-In** | Login opzionale | Google tratta dati di identità secondo i propri termini; Kinde riceve il profilo essenziale consentito | Dashboard Kinde: Google attivo, email e profilo base; nessuno scope Gmail/Drive/contatti visualizzato |
| **Statistiche native Cloudflare/Kinde** | Consultazione di aggregati di traffico e account | Nessun nuovo archivio di statistiche applicative o export individuale; retention dei dataset sottostanti secondo condizioni effettive dei provider, da verificare | PO 15/12: nessun beacon Web Analytics/RUM o cookie statistico; readback RUM 14/12 storico, verificare asset/runtime e provider |
| **Email al contatto Privacy (Gmail consumer)** | Risposta a richieste ed esercizio diritti | Tempo necessario a istruire la richiesta e documentarne l'esito, salvo obblighi legali e tutela concreta di diritti; eliminare il superfluo | Google non offre DPA da responsabile per Gmail consumer; verificare idoneità, accessi e procedura di pulizia |

## Controlli di ciclo di vita, trigger e scadenze — ancora da approvare

| Classe di dato / copia | Evento tecnico | Verifica necessaria prima della dichiarazione di cancellazione | Decisione giuridica residua |
|---|---|---|---|
| Contenuti fitness cifrati D1 | Revoca trusted, account deletion o inattività | Prova terminale owner+epoch, assenza payload/chiave quando richiesta, Recovery separata; un ACK perso non è successo | Conservazione e trattamento degli eventuali marker dopo revoca, inclusa condizione art. 9 |
| Identità Kinde e sessioni | Account deletion **distinta**, Kinde-last | Conferma da identity provider, negazione accessi, log/copie separati | Obblighi e tempi delle copie Kinde, esercizio diritti sul provider |
| Marker deny, consenso e ricevute | Finalizzazione o scadenza specifica del protocollo | Controllo anti-resurrection dopo restore e deduplicazione; non purgare una prova necessaria a bloccare replay | Minimizzazione, base art. 6 e condizione art. 9 ove possibile, termine motivato |
| Backup/Time Travel D1 e fornitori | Finestra di retention del provider | D1 7 giorni Free / 30 Paid dove applicabile **non** prova tempi di cancellazione delle altre copie, né cancellazione immediata dal backup | Periodi e deroghe del fornitore, trasparenza e obblighi contrattuali |
| Cookie e log di sicurezza | Scadenza token/log o revoca sessione | Verificare scopo, accessi, TTL, backup e contenuto IP/URL; non confondere cookie browser con log server | Base, durata, informativa e diritti |
| Case file e messaggi Gmail privacy | Esito/chiusura del caso ed eventuale contenzioso | Pulizia separata di fascicolo, inbox, allegati, bozze/cestino, copie terzi nei limiti del servizio | **Nessun termine approvato**; evitare durata indefinita o cancellazione immediata che impedisca prova legittima |

**Calcolo della scelta «12 mesi» da completare e validare:** evento iniziale misurabile (es. creazione account **se legalmente approvata**), ultimo uso autenticato **osservato online** incluse consultazioni, corretto calendario UTC su cambio anno/mese e 29 febbraio, contemporaneità con login/multidevice e clock non affidabile, fallimenti provider e protezione anti-false-delete. Non introdurre una «proroga tacita» o preavvisi email contrari alla decisione del PO senza una nuova decisione di prodotto. La scelta senza email e il rischio offline **non** eliminano il dovere di trasparenza, proporzionalità o protezione contro errori.

**Prima di operare in Production:** motivazione legale dei 12 mesi, responsabilità e informativa validate; prova tecnica CF-06/08/09 e GO specifico a cron, account e dati. La presenza di una colonna «evento» non abilita automaticamente job o cancellazioni.

La cessazione del servizio è distinta dall'inattività individuale: tentare preavviso e recupero dei dati ove possibile, rispettando i diritti e gli obblighi residui.

## Durate tecniche accertate e lacune di conservazione

Riscontro documentale sullo SHA `98515df3ced1d015d8b00323af956b7c96a0f0a3`, 15/12/2026: [inventario D1](../operations/cloudflare-d1-data-inventory.json), [session issuer](../../cloudflare/auth/session-issuer.mjs), [OAuth](../../cloudflare/auth/kinde-oauth-flow.mjs), [finalizzazione sanitaria](../../cloudflare/api/migrations/0010_atomic_health_erasure_finalization.sql), [erasure account](../../cloudflare/api/migrations/0012_kinde_erasure_decisions.sql). Non è un readback Production. Il referente tecnico verifica nuovamente sul prodotto finale; non trasferire al testo pubblico dettagli transitori del protocollo.

| Dato | Durata di validità/criterio tecnico | Cancellazione e valutazione ancora necessarie |
|---|---|---|
| Sessione e CSRF | Cookie 7 giorni dall'emissione; limite assoluto server 30 giorni; expiry idle attualmente fissa a 7 giorni | Scadenza/revoca nega l'uso, non elimina necessariamente l'hash server. L'inventario rileva pulizia owner-scoped in erasure account, non pulizia periodica degli scaduti. Motivare l'eventuale retention antifrode separatamente e definire una rimozione verificabile. |
| Tentativi OAuth | Login/register 10 minuti; reautenticazione cancellazione 5 minuti | Consumo monouso; pulizia opportunistica limitata a 16 scaduti all'avvio di un altro tentativo. Se non arrivano richieste, non è dimostrata una scadenza fisica massima. Necessità cessata dopo consumo/scadenza salvo eccezione documentata. |
| Ricevuta di cancellazione account | Cookie browser 45 giorni | Il digest nell'intento server non eredita automaticamente il termine del cookie; intento e completamento sono protetti da vincoli di immutabilità. Separare necessità di consultazione, deduplicazione e anti-resurrection. |
| Consenso e prova sanitaria | Prova distinta per generazione; job e finalizzazione, marker di emissione chiave | La finalizzazione immutabile sopravvive alla retention del job; non applicare i 30 giorni delle fixture legacy. Separare prova minima ex art. 7(1) dalla conservazione di dati che rivelano salute. |
| Identità terminale, erasure account e registro Recovery | Identità terminale, prova di completamento, deny/cutoff indipendente e digest | Lo schema/inventario documentano prove immutabili e un deny permanente tecnico; non è dimostrata una base giuridica per conservazione illimitata. Determinare se restano personali/particolari, periodo di rischio di ripristino, copie sopravvissute, minimi identificativi e condizioni per un eventuale ritiro sicuro. Non purgare né indebolire i fence prima di una soluzione tecnica autorizzata. |
| Backup/log dei fornitori | Time Travel D1 7 giorni Free ove applicabile; retention audit Kinde 1 giorno dichiarata dal supporto | Non equivalgono a cancellazione di tutte le copie. Attendere chiarimenti per ciascuna categoria; non inventare scadenze. |

## Criteri proposti per la conservazione organizzativa

La limitazione della conservazione (art. 5(1)(e) GDPR) si applica anche a messaggi, prove e registri amministrativi. La presente proposta richiede approvazione del titolare e revisione competente prima dell'adozione.

- Richiesta privacy aperta: conservare solo informazioni necessarie per identificazione proporzionata, istruttoria e risposta. Eliminare duplicati, contenuti e allegati eccedenti non appena non più necessari; non eliminare la prova essenziale della richiesta o della risposta.
- Richiesta chiusa: distinguere messaggi e allegati dalla prova minima dell'esito (data, categoria del diritto, decisione, motivazione, prova di risposta). Proporre riesame periodico, almeno annuale, della necessità delle prove; il riesame non è una durata di conservazione. Il termine o criterio massimo deve essere giustificato in relazione a obblighi, eventuale contenzioso e dati trattati, non al mero spazio disponibile.
- Contenzioso, indagine o obbligo specifico: sospendere soltanto la rimozione delle evidenze necessarie, documentando norma/finalità, ambito, responsabile e riesame; cessata la necessità, rimuovere le copie eccedenti. Non conservare automaticamente tutti gli archivi per un'ipotetica futura controversia.
- Registro violazioni (art. 33(5)): conservare circostanze, conseguenze e misure essenziali, anche per violazioni non notificate; durata da motivare, senza riprodurre i dati sanitari coinvolti.

Per ogni categoria ancora senza termine giustificato, il titolare approva base/condizione art. 9 se pertinente, evento iniziale e finale, criterio verificabile, accessi e prova di cancellazione. Le prove tecniche da chiedere al referente applicativo riguardano scadenze e cleanup, non un'autorizzazione a modificare il codice nell'incarico legale. Vedere [basi giuridiche](legal-basis-assessment.md) e [presidio privacy](privacy-operations-playbook.md).

## Basi giuridiche e criteri di proporzionalità

- **Account e servizio richiesto:** art. 6(1)(b) quando il trattamento è effettivamente necessario all'esecuzione del servizio.
- **Dati che rivelano salute:** condizione aggiuntiva dell'art. 9(2)(a), consenso esplicito separato e revocabile; non è sostituito da cifratura o semplice accettazione dei termini.
- **Sicurezza e prevenzione abusi:** art. 6(1)(f), previo bilanciamento e minimizzazione dei dati tecnici necessari.
- **Obblighi, richieste privacy, prove di erasure:** art. 6(1)(c) quando applicabile; difesa di diritti e dati residui richiedono una finalità e un termine effettivamente motivati.
- **Statistiche native:** verificare la configurazione, i trattamenti sottostanti, la base/necessità e la retention dei provider. Nessun beacon o nuovo tracciamento autorizzato. L'assenza di cookie statistici non elimina gli obblighi relativi ai dati tecnici personali.

Per scegliere le basi delle singole finalità usare [istruttoria Art. 6/9 e LIA](legal-basis-assessment.md). Per le risposte degli interessati e la durata dei fascicoli usare [playbook organizzativo](privacy-operations-playbook.md). Nessuna retention è qui equiparata a un termine di legge senza prova dell'obbligo.

**Diritti e conservazione dei fascicoli:** per richieste privacy ricevute via Gmail consumer occorre stabilire un responsabile del presidio, frequenza di controllo, criterio di identificazione, retention delle email/allegati/case file e verifiche di cancellazione. Non sostituire una durata inventata alla valutazione degli obblighi. Vedere [procedura diritti](data-subject-rights-procedure.md) e [matrice Art. 30](processing-record-template.md).

## Verifiche legali e operative residue dopo il cutover

1. Risposta Kinde 15/12 esaminata: acquisire DPA/SCC e firma, chiarire durata massima/criterio backup e log di consegna email, cancellazione definitiva e ripetizione delle cancellazioni dopo restore. Il termine dichiarato di 30 giorni lavorativi riguarda la fine dei servizi Kinde, non la cancellazione del singolo utente. [Due diligence](vendor-dpa-due-diligence.md).
2. Accertare applicabilità del contratto Cloudflare al tenant, piano Workers, log edge e politiche di backup/restore; D1 UE non copre automaticamente l'intera infrastruttura.
3. Verificare via CF-03/CF-06 la revoca salute, cancellazione account/inattività, multi-device/offline, ACK, recovery, KEK e assenza di resurrezione dopo restore. Non duplicare i test in questa scheda.
4. Definire la procedura organizzativa della casella Privacy (accessi, minimizzazione e cancellazione), valutarne l'idoneità e compilare la valutazione DPIA.
5. Redigere l'informativa sul prodotto definitivo e ottenere verifica professionale delle basi, durate e trasferimenti; verificare la corrispondenza con il servizio effettivo prima della pubblicazione, non adattare i testi alle fasi di sviluppo.

**Non considerare la CI, il binding D1 o la semplice esistenza del provider prove di un ciclo di cancellazione Production completato.**
