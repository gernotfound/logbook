# Conservazione e cancellazione dei dati — TheLogBook

**Perimetro:** trattamento previsto per la PWA completa con Kinde, Cloudflare Workers e D1, a fronte del fresh start senza migrazione dei dati legacy. Questa matrice distingue decisioni di prodotto, configurazioni osservate e gate funzionali non ancora approvati. I vecchi dettagli Firebase/Vercel restano nella cronologia Git e non definiscono la futura conservazione.

**Fonti e contratti:** [registro fornitori](vendor-transfer-register.md), [consenso salute](health-consent-release-gate.md), [CF-06](../../.agents/rules/account-cf06-erasure.md), [stato Cloudflare](../operations/cloudflare-current-state.md), [screening DPIA](dpia-screening-template.md), issue [autenticazione Kinde (#1063)](https://github.com/gernotfound/logbook/issues/1063) e [cancellazione account (#1063)](https://github.com/gernotfound/logbook/issues/1063). Readback provider in sola lettura il 30 novembre 2026.

## Inattività degli account

**Decisione del product owner:** l'account cloud viene cancellato dopo **12 mesi senza attività autenticata rilevata online**, senza email preventiva. È una scelta del servizio, non una durata prescritta dal GDPR. L'utilizzo esclusivamente offline non rinnova il termine: il proprietario ha accettato questo rischio, che va spiegato all'utente.

**Il testo pubblico oggi descrive la cancellazione dopo 12 mesi come già operante, mentre non vi è evidenza di attivazione del processo Kinde/D1.** Prima di pubblicare un aggiornamento legale o di aprire ad altri utenti, coordinare con T1 e con il revisore la formulazione, la versione delle informative e la prova runtime, senza cambiare il contratto Auth/consenso unilateralmente. Non abilitare cron su questa base documentale.

Il candidato tecnico deve ancora dimostrare in Production: attività foreground autentica senza falso aggiornamento da sync in background, scadenza di calendario UTC, race con login e altri dispositivi, erasure sotto lease con verifica primaria, Recovery anti-resurrection e identità Kinde rimossa per ultima. La presenza del codice e della CI non attesta l'attivazione del cron né la cancellazione effettiva.

## Matrice delle categorie di dati

| Categoria | Finalità | Conservazione e cancellazione | Prova o residuo |
|---|---|---|---|
| **Ospite locale**: fitness, bozze, journal, vault e preferenze | Uso personale/offline senza account | Fino a eliminazione nell'app o rimozione dell'archivio browser; non è un archivio cloud guest | Verificare recovery e purge protetto nella baseline definitiva |
| **Identità Kinde**: UID, email, credenziali, sessioni, accesso Google facoltativo | Registrazione, autenticazione e protezione account | Per durata dell'account, salvo cancellazione richiesta o inattività 12 mesi; le copie del fornitore seguono periodi propri | Tenant Europa–Irlanda e piano Free verificati; DPA, erasure di copie e tempi backup non ancora acquisiti |
| **Fitness cloud cifrato**: allenamento, nutrizione, misure e profilo | Funzioni fitness, sincronizzazione, recovery | Fino a revoca salute, cancellazione account o inattività; erasure cloud solo dopo prova trusted | Due D1 Production distinte in giurisdizione UE, API fitness pubbliche ancora NO-GO |
| **Fitness locale dell'account ed esportazioni** | Offline e portabilità | Purge owner-scoped secondo prova del protocollo; JSON/CSV esportati in chiaro e device permanentemente offline non cancellabili a distanza | Vietato promettere cancellazione universale delle copie fuori controllo |
| **Consenso, revoca, deny e marker Recovery** | Accountability, sicurezza e prevenzione di resurrection/replay | Dati minimi separati dall'archivio fitness; soltanto finché necessari alle finalità documentate e agli obblighi applicabili | La durata dei marker e delle copie tecniche va giustificata prima del GO |
| **Job/ricevute di erasure** | Retry, prova di completamento, crash recovery | Periodi tecnici dipendenti dal protocollo Kinde/D1 e da un completamento verificato | Non riutilizzare automaticamente le vecchie soglie Firestore; esiti ambigui non sono ACK |
| **Cookie di recupero cancellazione Kinde (candidato)** | Consultare lo stato quando la sessione è già disabilitata | Capacità casuale HttpOnly/Secure di 45 giorni nel browser; in D1 soltanto hash SHA-256 vincolato all'intento immutabile | Durata, perdita del profilo e ritenzione del registro da valutare prima dell'attivazione; nessun PIN/identificativo account aggiuntivo nella UX ordinaria |
| **Attività online autenticata** | Determinare la scadenza a 12 mesi | Marker minimizzato per owner, eliminato con l'account dopo prova; niente fingerprinting o falsa attività offline/background | Feature e cron non attestati attivi sul pubblico |
| **Log e metadati Cloudflare/Kinde** | Sicurezza, disponibilità, autenticazione | Limiti/cicli propri del provider, separati dai dati applicativi. Accessibilità di un log non equivale alla sua cancellazione | Quattro Worker: `logpush=false`, `observability=null`; Kinde Free: log di audit consultabili 1 giorno, non prova di retention completa |
| **D1 Time Travel e altre copie** | Ripristino operativo | Fonti Cloudflare: 7 giorni Workers Free o 30 giorni Workers Paid nei database compatibili. Non sono i termini di ogni backup, log o marker | Piano Workers non verificato per autorizzazione insufficiente del connettore; D1 app e Recovery necessitano di prova distinta |
| **Kinde backup/PITR** | Continuità e recupero identità | Backup almeno giornalieri/PITR secondo Kinde; durata residua dopo cancellazione non fornita nelle fonti esaminate | Chiedere conferma contrattuale/documentale al fornitore |
| **Google Sign-In** | Login opzionale | Google tratta dati di identità secondo i propri termini; Kinde riceve il profilo essenziale consentito | Dashboard Kinde: Google attivo, email e profilo base; nessuno scope Gmail/Drive/contatti visualizzato |
| **Cloudflare Web Analytics** | Statistiche aggregate di traffico e prestazioni | Solo per configurazione e finalità approvate, senza trasmissione di contenuti salute o identità | Autorizzato come feature finale; `rum=manual`, `auto_install=false`, ruleset disabilitato al readback |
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

**Calcolo della scelta «12 mesi» da validare prima dell'attivazione:** evento iniziale misurabile (es. creazione account **se legalmente approvata**), ultimo uso autenticato **osservato online** incluse consultazioni, corretto calendario UTC su cambio anno/mese e 29 febbraio, contemporaneità con login/multidevice e clock non affidabile, fallimenti provider e protezione anti-false-delete. Non introdurre una «proroga tacita» o preavvisi email contrari alla decisione del PO senza una nuova decisione di prodotto. La scelta senza email e il rischio offline **non** eliminano il dovere di trasparenza, proporzionalità o protezione contro errori.

**Prima di operare in Production:** motivazione legale dei 12 mesi, responsabilità e informativa validate; prova tecnica CF-06/08/09 e GO specifico a cron, account e dati. La presenza di una colonna «evento» non abilita automaticamente job o cancellazioni.

## Basi giuridiche e criteri di proporzionalità

- **Account e servizio richiesto:** art. 6(1)(b) quando il trattamento è effettivamente necessario all'esecuzione del servizio.
- **Dati che rivelano salute:** condizione aggiuntiva dell'art. 9(2)(a), consenso esplicito separato e revocabile; non è sostituito da cifratura o semplice accettazione dei termini.
- **Sicurezza e prevenzione abusi:** art. 6(1)(f), previo bilanciamento e minimizzazione dei dati tecnici necessari.
- **Obblighi, richieste privacy, prove di erasure:** art. 6(1)(c) quando applicabile; difesa di diritti e dati residui richiedono una finalità e un termine effettivamente motivati.
- **Analytics aggregate:** esaminare la configurazione effettiva e l'applicabilità delle norme ePrivacy prima di abilitare il beacon. L'assenza di cookie non è una conclusione automatica su ogni obbligo.

Per scegliere le basi delle singole finalità usare [istruttoria Art. 6/9 e LIA](legal-basis-assessment.md). Per le risposte degli interessati e la durata dei fascicoli usare [playbook organizzativo](privacy-operations-playbook.md). Nessuna retention è qui equiparata a un termine di legge senza prova dell'obbligo.

**Diritti e conservazione dei fascicoli:** per richieste privacy ricevute via Gmail consumer occorre stabilire un responsabile del presidio, frequenza di controllo, criterio di identificazione, retention delle email/allegati/case file e verifiche di cancellazione. Non sostituire una durata inventata alla valutazione degli obblighi. Vedere [procedura diritti](data-subject-rights-procedure.md) e [matrice Art. 30](processing-record-template.md).

## Gate prima di utenti esterni

1. Acquisire **DPA Kinde**, trasferimenti/subprocessori effettivi e durata delle copie post-eliminazione. Il tenant usa `Kinde default` e Kinde elenca AWS email in Australia.
2. Accertare applicabilità del contratto Cloudflare al tenant, piano Workers, log edge e politiche di backup/restore; D1 UE non copre automaticamente l'intera infrastruttura.
3. Verificare via CF-03/CF-06 la revoca salute, cancellazione account/inattività, multi-device/offline, ACK, recovery, KEK e assenza di resurrezione dopo restore. Non duplicare i test in questa scheda.
4. Definire la procedura organizzativa della casella Privacy (accessi, minimizzazione e cancellazione), valutarne l'idoneità e compilare la valutazione DPIA.
5. Allineare l'informativa definitiva al runtime effettivamente distribuito, poi ottenere verifica professionale delle basi, durate e trasferimenti prima del GO.

**Non considerare la CI, il binding D1 o la semplice esistenza del provider prove di un ciclo di cancellazione Production completato.**
