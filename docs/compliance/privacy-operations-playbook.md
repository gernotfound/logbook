# Presidio privacy e gestione dei casi — procedura organizzativa proposta

> **Bozza operativa LEGAL-5, NON adottata.** Non attesta che la casella sia monitorata, che esista personale di backup, che siano state effettuate risposte o conservate prove. Richiede designazione del responsabile, approvazione del titolare, validazione legale e una prova non distruttiva prima di utenti esterni. Nessun dato personale reale deve entrare in repository, issue, CI, prompt o file pubblici.

## 1. Ruoli e accessi da istituire

| Funzione | Responsabilità | Stato |
|---|---|---|
| Titolare / decisioni legali | Sceglie trattamenti, approva criteri di conservazione, risposte non standard, incidenti e fornitori; ottiene revisione competente | Identità dichiarata, **processo non approvato** |
| Presidio casella privacy | Legge richieste, registra ricezione UTC, monitora scadenze, inoltra per competenza, invia risposta approvata | Titolare persona fisica, contatto Gmail già dichiarato e confermato il 15/12; accessi, frequenza e continuità effettivi da verificare |
| Sostituzione/assenze | Garantisce continuità del presidio anche in ferie, assenza o indisponibilità; non necessariamente una seconda persona, ma serve una regola realistica approvata | `[PIANO DI CONTINUITÀ]` **mancante** |
| Referente incidenti | Valuta tempestivamente possibili violazioni personali, coinvolge il titolare e segue le scadenze del [runbook](incident-breach-runbook.md) | `[RESPONSABILE / ESERCITAZIONE]` **mancante** |
| Verifica professionale | Convalida basi, tempi, modelli, diritti, eccezioni e rischio residuo prima di aprire a terzi | `[CONSULENTE / DATA / ESITO]` **mancante** |

**Decisione PO 15/12:** assistenza solo via Gmail, senza SLA per segnalazioni tecniche ordinarie; le richieste di diritti seguono le scadenze legali e gli incidenti il runbook. Proposta organizzativa da verificare: presidiare la casella e gli alert ogni giorno, anche durante assenze o giorni festivi (notifica incidenti entro 72 ore ove dovuta); non basta l'apertura sporadica. Non inventare sostituti o canali ulteriori. Le sigle storiche delle chat di sviluppo (T1–T4) non designano responsabili operativi né conferiscono accesso ai dati. Non inventare dipendenti, turni o alert. La casella pubblicata è Gmail **consumer**; la sua idoneità è nella [due diligence](vendor-dpa-due-diligence.md). Non assumere MFA attiva, accessi minimi o backup automatici senza prova.

## 2. Ciclo di una richiesta (DSR)

1. **Ricezione**: registrare istante UTC effettivo, canale, diritto richiesto e recapito minimo in uno spazio riservato con accessi limitati; conservare originale solo dove necessario, senza trascrivere messaggi sanitari in strumenti non approvati.
2. **Identificazione proporzionata**: non presumere che email = proprietario; se la richiesta riguarda un account, verificare mediante percorso autorizzato attuale. Chiedere ulteriori informazioni soltanto con ragionevoli dubbi e nella misura necessaria (art. 12(6)). Non chiedere documenti d'identità sistematicamente.
3. **Scadenza**: calcolare **un mese di calendario** dalla ricezione secondo la normativa applicabile, non un arbitrario `+30 giorni`. Solo nei casi previsti motivare una proroga fino a due ulteriori mesi e **comunicarla entro il primo mese**. Registrare data di risposta e prova di invio, non solo data del job.
4. **Istruttoria**: distinguere guest locale, identità Kinde e fitness account online-only; individuare sistemi applicabili: dispositivo (solo con collaborazione utente), Kinde, D1 app/Recovery se realmente attive, log/backup provider, casella stessa. Per accesso/rettifica/portabilità/limitazione/opposizione/cancellazione usare la [procedura diritti](data-subject-rights-procedure.md).
5. **Dipendenza tecnica**: aprire richiesta al referente tecnico incaricato dal titolare **senza trascrivere identità o contenuti reali in GitHub**; la richiesta di diritti non autorizza accessi Production, DELETE, export dati salute o callback amministrativi.
6. **Risposta**: usare un canale verificato e adeguato alla sensibilità; non allegare in chiaro backup sanitari per comodità. Distinguere `presa in carico`, `in esecuzione`, `parzialmente soddisfatta`, `completata e provata`, `rifiutata con motivo`. Informare sui diritti di reclamo; non dichiarare cancellazione sulla base di ACK assente o job pending.
7. **Chiusura**: registrare esito e motivazione per ogni trattamento effettivamente interessato, eventuali limiti su dispositivi offline/copied export, prova minima della risposta ed eventuale retention giustificata.
8. **Pulizia**: gestire inbox, allegati, bozze, cestino e fascicoli separatamente dalla cancellazione dell'account; applicare solo **criteri approvati**, non durate inventate. La mancanza di criterio giuridico è un gate aperto, non autorizza mantenimento indefinito.

La [scheda minima DSR](data-subject-rights-procedure.md#scheda-minima-per-un-caso-di-esercizio-dei-diritti-bozza-organizzativa) è un modello, non una raccolta condivisibile in GitHub.

## 3. Eccezioni e recovery

| Scenario | Comportamento organizzativo sicuro | Prova |
|---|---|---|
| Il messaggio arriva da email diversa, o non è accessibile l'account | Verifica proporzionata; nessun dato di un altro proprietario; risposta nei termini, eventuale chiarimento | Motivo della verifica e richiesta minima, senza segreti |
| Richiesta durante disservizio Kinde/Cloudflare | Registrare dipendenza, alternativa verificabile e limitazioni; non promettere azione completata | Stato osservato e comunicazioni entro scadenza |
| Job di revoca o erasure è `pending/failed`, ACK perso | Nessun retry distruttivo per deduzione, nessuna ricevuta inventata; rinvio al protocollo tecnico e aggiornamento accurato all'interessato | Prova trusted da sistema corretto o blocco ancora aperto |
| Dispositivo sempre offline / copie esportate | Spiegare ciò che il gestore **non** può raggiungere o eliminare a distanza e ciò che è sotto controllo dell'interessato | Ambito richiesto e limiti motivati |
| Richieste concorrenti o stesso account in cancellazione | Mantenere separati flussi e responsabilità; niente re-identificazione tramite cookie/UID non validato | Timeline essenziale ed esito per diritto |
| Email sensibile inoltrata per errore / casella compromessa | Trattare come **potenziale incidente**; contenere e passare al [runbook art. 33/34](incident-breach-runbook.md) senza attendere la fine del DSR | Ora della conoscenza, classificazione, decisione e prove minimizzate |
| Presidio assente / accesso casella perso | Attivare il piano sostitutivo **solo se approvato**; il termine GDPR non è sospeso automaticamente dalla mancata lettura interna | Data effettiva di ricezione e comunicazioni |

## Cessazione del servizio

Decisione PO 15/12: tentare il preavviso quando possibile, offrire esportazione dei dati e ammettere interruzioni improvvise. Non confondere chiusura del servizio con cancellazione individuale per inattività (nessuna email preventiva).

1. Per cessazione pianificata definire data, periodo ragionevole di recupero, modalità disponibili e comunicazione agli utenti attraverso i canali leciti; niente invii automatici nuovi o uso marketing degli indirizzi.
2. Verificare che gli interessati possano esportare i propri archivi e continuare a esercitare i diritti; predisporre modalità di contatto durante/dopo la chiusura nei limiti applicabili. Non promettere il recupero di copie locali non raggiungibili.
3. Per cessazione improvvisa documentare evento, misure di continuità ragionevoli, possibilità residua di comunicazione/esportazione e, se vi è perdita di dati personali, valutare gli obblighi data breach.
4. Approvare e verificare separatamente erasure dei dati e chiavi applicative, Recovery/anti-resurrection, identità Kinde per ultima, copie/log dei fornitori e conservazione minima giustificata. Nessuna dismissione, cancellazione o alterazione Production è autorizzata da questa procedura.
5. Conservare soltanto la prova minima dell'adempimento, con criterio/durata documentati, e non promettere l'eliminazione immediata di ogni copia provider.

## Esercitazione sintetica prima del GO

Eseguire senza dati reali: (1) richiesta di accesso da un recapito diverso, verifica proporzionata senza invio di documenti per default; (2) revoca durante disconnessione, distinguendo blocco locale e conferma server; (3) contestazione della scadenza account con marker mancante; (4) email contenente accidentalmente dati sensibili, niente inoltro o allegato in chiaro; (5) sospetta violazione presso provider ricevuta in giorno non lavorativo, calcolo delle 72 ore da conoscenza e decisione motivata. Registrare per ogni simulazione data, partecipante, tempi, esito ed eventuale correzione, senza caricare fascicoli o messaggi in GitHub. Non inviare notifiche reali al Garante per una simulazione.

### Esercizi documentali eseguiti con dati interamente sintetici (15/12/2026)

- **DSR:** richiesta di accesso ricevuta il 15/12/2026; prima scadenza 15/01/2027 (un mese di calendario, non 30 giorni); ove ricorrano le condizioni e la proroga sia comunicata entro tale termine, scadenza estesa 15/03/2027. Email diversa da quella dell'account: chiedere soltanto prova proporzionata, non allegati sanitari; identificare i dati richiesti e i limiti dell'export. Una risposta incompleta non chiude il caso. Esito: percorso/scadenze verificati su scenario, non test della casella o del runtime.
- **Incidente:** conoscenza ragionevole di una divulgazione di informazioni salute il 15/12/2026 alle 17:00 UTC. Se rischio per gli interessati, notifica senza ritardo e ove possibile entro il 18/12/2026 alle 17:00 UTC; se rischio elevato informare anche gli interessati senza ritardo, salvo eccezioni documentate. Non attendere la root cause definitiva, registrare le informazioni disponibili e integrare. Una perdita di disponibilità o un errore di salvataggio va qualificato caso per caso; la cifratura non esclude ogni rischio. Esito: scenario istruttorio, nessuna notifica reale, nessuna esercitazione operativa con provider.
- **Chiusura o revoca durante guasto:** blocco locale non prova cancellazione server. Informare correttamente, mantenere il case file e ottenere prova terminale app/Recovery prima di dichiarare erasure; non inviare la persona a una copia non raggiungibile. Esito: invariante organizzativa confermata, prova runtime ancora richiesta.

## 4. Controllo del trattamento e approvazione

**Prima dell'uso su richieste reali**, il titolare deve: scegliere spazio sicuro per fascicoli e accessi, designare chi apre/chiude/risponde e come coprire assenze, verificare MFA e recupero account, approvare calendario di monitoraggio, stabilire retention case file/inbox/allegati e procedura di cancellazione, scegliere canale di risposta idoneo alla sensibilità, ottenere parere su Gmail consumer e effettuare una esercitazione sintetica senza dati reali.

| Evidence gate | Prova attesa | Stato |
|---|---|---|
| Presidio e continuità | Responsabile, accesso, frequenza, ferie/assenze, scadenze e supervisione | **Non verificato** |
| Ruoli / sicurezza della casella | MFA, accessi, recupero, gestione allegati e inoltri | **Non verificato** |
| Gestione DSR | Esercitazione sintetica ricezione → calendario → risposta, senza trasferire dati sensibili | **Non eseguita** |
| Eventi privacy | Esercitazione tabletop, classificazione/notifica e trigger entro 72h ove applicabile | **Non eseguita** |
| Retention casella/case file | Finalità, base, termine approvato e percorso di pulizia verificabile | **Da decidere e validare** |
| Revisione legale | Ruoli, bozze, diritti, eccezioni, limiti provider e firma/data | **Assente** |

**Decisione finale:** `[NO-GO / GO ORGANIZZATIVO]`, `[DATA]`, `[TITOLARE]`, `[REVISORE]`, `[PROVE]`. Al 01/12/2026 **NO-GO** per questo perimetro organizzativo, indipendentemente da CI. La firma di questa procedura **non** autorizza test sanitari Production né merge/deploy.

Fonti: [GDPR artt. 12–22, 24, 30, 32–34](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32016R0679); [Commissione europea gestione richieste](https://commission.europa.eu/law/law-topic/data-protection/information-business-and-organisations/dealing-requests-individuals_en); [Garante data breach](https://www.garanteprivacy.it/data-breach).
