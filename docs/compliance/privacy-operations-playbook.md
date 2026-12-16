# Presidio privacy e gestione dei casi — procedura organizzativa proposta

> **Bozza operativa LEGAL-5, NON adottata.** Non attesta che la casella sia monitorata, che esista personale di backup, che siano state effettuate risposte o conservate prove. Richiede conferma operativa dei ruoli, approvazione del titolare, validazione legale e una prova non distruttiva prima di utenti esterni. Nessun dato personale reale deve entrare in repository, issue, CI, prompt o file pubblici.

## 1. Ruoli e accessi da istituire

| Funzione | Responsabilità | Stato |
|---|---|---|
| Titolare / decisioni legali | Sceglie trattamenti, approva criteri di conservazione, risposte non standard, incidenti e fornitori; ottiene revisione competente | Identità dichiarata, **processo non approvato** |
| Presidio casella privacy | Legge richieste, registra ricezione UTC, monitora scadenze, inoltra per competenza, invia risposta approvata | Titolare persona fisica; contatto Gmail confermato il 15/12; il 16/12 il PO conferma il controllo personale quotidiano anche in ferie. Accessi e continuità effettivi da verificare |
| Sostituzione/assenze | Garantisce continuità del presidio anche in ferie, assenza o indisponibilità; non necessariamente una seconda persona, ma serve una regola realistica approvata | Controllo personale anche in ferie deciso; procedura per indisponibilità o perdita di accesso **da definire e provare** |
| Referente incidenti | Valuta tempestivamente possibili violazioni personali, coinvolge il titolare e segue le scadenze del [runbook](incident-breach-runbook.md) | `[RESPONSABILE / ESERCITAZIONE]` **mancante** |
| Verifica professionale | Convalida basi, tempi, modelli, diritti, eccezioni e rischio residuo prima di aprire a terzi | `[CONSULENTE / DATA / ESITO]` **mancante** |

**Decisione PO 15/12:** assistenza solo via Gmail, senza SLA per segnalazioni tecniche ordinarie; le richieste di diritti seguono le scadenze legali e gli incidenti il runbook. **Decisione PO 16/12:** controllo personale della casella ogni giorno, anche in ferie; non attesta che il controllo sia già svolto. Presidio degli alert, continuità e recupero in caso di indisponibilità da verificare (notifica incidenti entro 72 ore ove dovuta). Il PO intende automatizzare quanto possibile la gestione dei diritti, come specificato nella [procedura diritti](data-subject-rights-procedure.md#perimetro-e-canale); le scelte e la verifica dell'implementazione sono fuori dal mandato redazionale. Non inventare sostituti o canali ulteriori. Le sigle storiche delle chat di sviluppo (T1–T4) non designano responsabili operativi né conferiscono accesso ai dati. Non inventare dipendenti, turni o alert. La casella pubblicata è Gmail **consumer**; la sua idoneità è nella [due diligence](vendor-dpa-due-diligence.md). Il PO dichiara MFA attiva, funzioni intelligenti disattivate e nessun inoltro automatico; sono dichiarazioni, non readback indipendenti. Accessi, recupero, continuità e idoneità della casella restano da verificare.

## 2. Ciclo di una richiesta (DSR)

1. **Ricezione**: registrare istante UTC effettivo, canale, diritto richiesto e recapito minimo in uno spazio riservato con accessi limitati; conservare originale solo dove necessario, senza trascrivere messaggi sanitari in strumenti non approvati.
2. **Identificazione proporzionata**: non presumere che email = proprietario; se la richiesta riguarda un account, verificare mediante percorso autorizzato attuale. Chiedere ulteriori informazioni soltanto con ragionevoli dubbi e nella misura necessaria (art. 12(6)). Non chiedere documenti d'identità sistematicamente.
3. **Scadenza**: calcolare **un mese di calendario** dalla ricezione secondo il [computo e le eccezioni documentati nella procedura diritti](data-subject-rights-procedure.md#ricezione-apertura-e-scadenze), non un arbitrario `+30 giorni`. Solo nei casi previsti motivare una proroga fino a due ulteriori mesi e **comunicarla entro il primo mese**. Registrare data di risposta e prova di invio, non solo data del job.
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
| Richieste concorrenti o stesso account in cancellazione | Dare priorità all'accesso ai dati in scadenza, verificare il [percorso concorrente con erasure](data-subject-rights-procedure.md#richiesta-di-accesso-contemporanea-a-scadenza-o-cancellazione); mantenere separati i diritti, niente re-identificazione tramite cookie/UID non validato | Timeline essenziale ed esito per diritto; misura autorizzata se necessaria |
| Email sensibile inoltrata per errore / casella compromessa | Trattare come **potenziale incidente**; contenere e passare al [runbook art. 33/34](incident-breach-runbook.md) senza attendere la fine del DSR | Ora della conoscenza, classificazione, decisione e prove minimizzate |
| Presidio assente / accesso casella perso | Attivare il piano sostitutivo **solo se approvato**; il termine GDPR non è sospeso automaticamente dalla mancata lettura interna | Data effettiva di ricezione e comunicazioni |

Per una cessazione programmata tentare preavviso ed esportazione; rispettare i diritti anche in caso di interruzione improvvisa. Nessuna cancellazione o dismissione è autorizzata da questa procedura.

## 4. Procedura minima per il titolare persona fisica (proposta)

Non presupporre dipendenti, turni o acquisti. Il controllo quotidiano personale è stato confermato; mantenere le scadenze anche in assenza. Predisporre la gestione dei casi eccezionali che il percorso autonomo non soddisfa. La registrazione delle evidenze può essere automatizzata: non prescrivere una nota, un foglio di calcolo o un registro manuale parallelo quando l'automazione soddisfa i requisiti. Il supporto effettivo, la sicurezza e la continuità restano da accertare; nessun nuovo servizio è autorizzato.

- Primo contatto: chiedere il tipo di richiesta e il minimo indispensabile. Se sono già arrivati allegati sanitari non necessari, evitare inoltri o ulteriori copie, valutarne rimozione e necessità di un canale adeguato. Non richiedere password, token o archivio completo per identificazione.
- Calcolo dei termini: scadenza a un mese di calendario, tenendo conto delle regole di computo applicabili, proroga motivata nei soli casi consentiti. Se non si dà seguito, comunicare entro il primo mese ragioni, reclamo e ricorso giurisdizionale. La prima copia di accesso è gratuita; eventuali copie ulteriori e richieste manifestamente infondate/eccessive seguono le distinte condizioni degli artt. 15(3) e 12(5), con onere della prova sul titolare.
- Per rettifica, cancellazione o limitazione, valutare comunicazione ai destinatari (art. 19) salvo impossibilità o sforzo sproporzionato, documentandone il motivo e informando l'interessato dei destinatari se lo chiede.
- Chiusura e conservazione: prova minima secondo i [criteri proposti per corrispondenza e fascicoli](retention-schedule.md#proposta-operativa-per-la-sola-corrispondenza-e-le-prove-organizzative); evitare copie di dati particolari e accesso a servizi non autorizzati. Usare uno spazio privato accessibile solo al titolare, protetto e con recupero sicuro; verificare se sincronizza o salva copie presso un altro fornitore prima di usarlo. Non inserire dati sanitari nelle note, in ChatGPT o in GitHub; non è necessario introdurre un sistema di ticketing.

**Esercitazione minima:** seguire le [tracce di risposta](data-subject-rights-procedure.md#risposte-essenziali-proposte) e usare casi sintetici di accesso da email diversa o senza login, risposta parziale, revoca con cancellazione non confermata, accesso prossimo all'erasure per inattività, richiesta ricevuta durante assenza/fine mese, richiesta manifestamente eccessiva e incidente con allegato errato. Verificare scadenze, identificazione, risposta, minimizzazione e passaggio al runbook senza inviare dati reali o modificare Production. La simulazione documentale verifica la coerenza delle decisioni; l'esercitazione del presidio richiede invece chi gestirà davvero la casella, accessi e canali verificati.

## 5. Controllo del trattamento e approvazione

**Prima dell'uso su richieste reali**, il titolare deve: verificare spazio sicuro e accessi per le evidenze (anche automatizzate), modalità di apertura/chiusura/risposta per i casi eccezionali e continuità in caso di indisponibilità, MFA e recupero account, monitoraggio, retention case file/inbox/allegati e procedura di cancellazione, canale di risposta idoneo alla sensibilità, idoneità della casella Gmail consumer e una esercitazione sintetica senza dati reali. La scelta del supporto o della logica di automazione non è una decisione redazionale.

| Evidence gate | Prova attesa | Stato |
|---|---|---|
| Presidio e continuità | Responsabile, accesso, frequenza, ferie/assenze, scadenze e supervisione | Controllo personale quotidiano, ferie incluse, deciso dal PO; **attuazione e continuità non verificate** |
| Ruoli / sicurezza della casella | MFA, accessi, recupero, gestione allegati e inoltri | **Non verificato** |
| Gestione DSR | Esercitazione sintetica: percorso autonomo e casi eccezionali (ricezione → calendario → risposta), evidenze minime e nessun trasferimento inadeguato di dati sensibili | **Automazione e presidio non collaudati** |
| Eventi privacy | Esercitazione tabletop, classificazione/notifica e trigger entro 72h ove applicabile | **Presidio non collaudato** |
| Retention casella/case file | Finalità, base, termine approvato e percorso di pulizia verificabile | **Criteri proposti; adozione e validazione mancanti** |
| Revisione legale | Ruoli, bozze, diritti, eccezioni, limiti provider, esito motivato e data | **Assente** |

**Decisione finale:** `[NO-GO / GO ORGANIZZATIVO]`, `[DATA]`, `[TITOLARE]`, `[REVISORE]`, `[PROVE]`. Al 16/12/2026 **NO-GO** per questo perimetro organizzativo, indipendentemente da CI. L'approvazione documentata di questa procedura **non** autorizza test sanitari Production né merge/deploy.

Fonti: [GDPR artt. 12–22, 24, 30, 32–34](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32016R0679); [Commissione europea gestione richieste](https://commission.europa.eu/law/law-topic/data-protection/information-business-and-organisations/dealing-requests-individuals_en); [Garante data breach](https://www.garanteprivacy.it/data-breach).
