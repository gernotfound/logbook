# Procedura per i diritti degli interessati — TheLogBook

> Procedura **interna** per il servizio destinato a utenti esterni. Revisione documentale 1 dicembre 2026. Non attesta procedure organizzative attive, collaudi Production o validazione giuridica.

## Perimetro e canale

- **Contatto privacy dichiarato:** thelogbook.privacy@gmail.com. Il PO ne ha confermato il funzionamento il 5/11/2026; non è verificato il monitoraggio regolare, il presidio sostitutivo né il ciclo di cancellazione delle email. La casella è **Gmail consumer**, non un servizio con DPA Google Workspace attestato.
- **Confine pubblico:** il cutover fitness v2 è registrato in #1063; account online-only e ospite locale sono il contratto corrente. Funzioni, consenso trusted D1, export rights-only e cancellazione Kinde-last richiedono prove integrate prima del GO legale. Non rappresentare le capacità di codice, CI o test locali come esiti Production.
- **Guest:** archivio locale gestito sul dispositivo; distinguere capacità effettive di esportazione e cancellazione del dispositivo dall'assistenza del titolare. Non affermare di poter leggere o cancellare da remoto un archivio guest.
- Eventuali residui remoti fuori dal target richiedono inventario e mandato separati, non una migrazione automatica; consultare il registro fornitori soltanto se pertinente alla richiesta.

## Ricezione, apertura e scadenze

1. Ricevere richieste sul canale pubblicato, anche quando formulate senza terminologia giuridica o provenienti da un indirizzo diverso da quello dell'account; non imporre il solo pulsante nell'app come canale esclusivo. Non chiedere di inviare password, token o dati sanitari non necessari via email.
2. Registrare un identificativo di caso DSR-ANNO-NNN, data/ora UTC della ricezione, diritto richiesto, identificativo minimo del richiedente, sistemi da considerare, responsabile e **scadenza di calendario**. Verificare l'identità in modo proporzionato; informazioni supplementari solo in caso di ragionevoli dubbi e nella misura necessaria (art. 12(6)). Documentare il motivo, senza raccogliere documenti d'identità sistematicamente.
3. Rispondere senza ingiustificato ritardo e di norma **entro un mese dalla ricezione** (art. 12(3)). Solo quando necessario per complessità/numero di richieste, proroga fino a **due mesi ulteriori**, comunicando all'interessato entro il primo mese proroga e motivazione. Il mancato seguito richiede le comunicazioni previste dall'art. 12(4), senza silenzio o chiusura automatica.
4. Trattare gratuitamente di regola; eventuale contributo o rifiuto per richieste manifestamente infondate/eccessive richiede valutazione e motivazione conformi all'art. 12(5). Per una richiesta impossibile da identificare applicare art. 11/12 con motivazione ed eventuale assistenza, non cancellazione indiscriminata.
5. Conservare nel case file soltanto informazioni essenziali, esito, eccezioni, prova di invio della risposta e scadenza. La **durata di conservazione dei case file e delle email resta da determinare e validare**, non scegliere automaticamente 30 giorni o tempo indefinito.

## Istruzioni operative per diritto e dataset

| Richiesta | Azione e controllo obbligatorio |
|---|---|
| **Informazione/accesso (art. 15)** | Identificare tutte le categorie pertinenti della [matrice](processing-record-template.md): identità Kinde, sessioni, eventuale ciphertext e dati locali accessibili, prove di consenso, log, email/case file. L'export JSON/CSV, se disponibile, non sostituisce automaticamente tutte le informazioni dell'art. 15. Non divulgare altri owner, segreti o dati di terzi. |
| **Rettifica (art. 16)** | Distinguere dato modificabile dall'interessato, attributi Kinde e dati non direttamente modificabili. Verificare esito e propagazione; non sovrascrivere ricevute/epoch di sicurezza. |
| **Cancellazione (art. 17)** | Distinguere: revoca salute (account preservato), eliminazione account (identità Kinde per ultima) e inattività (decisione 12 mesi, esecuzione reale da attestare). Non comunicare “completato” prima della prova trusted dell'erasure applicabile; verificare marker minimi, copie provider e dispositivi offline. |
| **Limitazione (art. 18)** | Nessun interruttore generico di restriction verificato: gestione individuale con valutazione competente; non improvvisare flag o cancellazioni. Registrare esigenza e misura sicura approvata, eventualmente assegnare l'implementazione a un referente tecnico individuato dal titolare. |
| **Portabilità (art. 20)** | Verificare condizioni di applicabilità, dati effettivamente coperti, formato, identità/owner e completezza. Esportazioni locali/copy JSON/CSV possono non includere account, metadati e backup; non dichiararle complete senza confronto col dataset. |
| **Opposizione (art. 21)** | Individuare i singoli trattamenti su art. 6(1)(e)/(f), compresi eventuali log di sicurezza; documentare valutazione e decisione, senza presumere che tutto il servizio sia fondato sul legittimo interesse. |
| **Revoca del consenso sanitario (art. 7(3))** | Bloccare tempestivamente il fitness sul dispositivo; backup JSON facoltativo **prima** della conferma. Se account online, richiedere conferma trusted di revoca ed erasure; se offline, registrare pending e non promettere l'esecuzione cloud finché non riconciliata. Nuovo consenso solo su archivio vuoto dopo prova trusted completa. Non cancellare l'identità come effetto implicito. |
| **Reclamo o richieste ulteriori** | Informare della possibilità di ricorso al Garante; verificare obblighi e competenze applicabili, instradando gli incidenti al [runbook](incident-breach-runbook.md). |

## Percorso multi-sistema e verifica della revoca

1. Classificare contesto **guest locale**, **identità Kinde**, **account fitness online Kinde/D1**, o **residui di servizi ritirati solo se pertinenti**. Registrare quale stato è stato *osservato* e quale è soltanto atteso. Verificare l'account attraverso sessione e prova proporzionata anche quando l'email è cambiata o non è più verificabile; non bloccare automaticamente i diritti.
2. Prima di ogni azione identificare perimetro e proprietario: dispositivo/IndexedDB, identità e sessioni Kinde, Workers e D1 app/Recovery, eventuali copie/backup/log dei fornitori, casella Gmail e case file. Verificare le capacità e gli accessi disponibili, senza recuperare segreti o dati di altri account.
3. Per la **revoca salute**, distinguere evento locale pending, conferma trusted, job richiesto/in corso/failed/complete e pulizia locale owner-scoped. Solo lo stato server finale con prove di epoch/chiave/marker applicabili può attestare erasure cloud. La riaccettazione dopo revoca non recupera il journal cancellato e non è consentita sul vecchio archivio. I file esportati e dispositivi perennemente offline non sono rimovibili a distanza.
4. Per la **cancellazione account**, seguire il contratto candidato [CF-06](../../.agents/rules/account-cf06-erasure.md): deny/anti-resurrection, prova di eliminazione dell'app e Recovery e soltanto alla fine l'identità Kinde. Ricevuta di avvio, timeout, lost ACK o cookie recovery **non** equivalgono a completion.
5. Per l'**inattività**, la soglia decisa è 12 mesi di calendario UTC dall'ultima attività autenticata osservata online, consultazioni comprese, senza email preventiva. È una **decisione prodotto da validare**, non prova che cron o cancellazione siano attivi. Non utilizzare la sola assenza di sync per dichiarare inattività.
6. Acquisire le prove minime di esito per ogni sistema realmente interessato; annotare limiti, backup, ragioni di eventuale conservazione o impossibilità. Non esportare dati salute via email non protetta come comodità operativa.
7. Inviare la risposta con attività compiute, esclusioni motivate, eventuale limitazione/proroga e possibilità di reclamo; chiudere solo dopo la prova della risposta e dell'esito. In caso di impedimento tecnico, mantenere il caso aperto e assegnare il requisito al referente tecnico incaricato senza dichiarare successo.

## Modalità di risposta e limiti del canale

Il PO ha confermato Gmail come unico recapito il 15/12. Non fissare SLA tecnico ordinario; mantenere i termini GDPR anche durante guasti e chiusura del servizio. Una richiesta di assistenza che sostanzialmente esercita un diritto va classificata come tale anche se non cita il GDPR. Non chiedere di inviare backup, foto, misure o documenti sanitari in chiaro; guidare all'export self-service quando sufficiente, verificando invece le ulteriori informazioni o copie dovute dall'art. 15. Se il canale sicuro per una risposta completa manca, registrare e risolvere la dipendenza: non è motivo per ignorare la richiesta. L'identificazione proporzionata non autorizza accesso a dati di altri owner.

## Scheda minima per un caso di esercizio dei diritti (bozza organizzativa)

Compilare **solo in un archivio privato autorizzato**, con accesso limitato: **non** inserire casi reali, UID, email, copie di documenti, token o dati sanitari in GitHub, issue, PR, log CI o fixture. Lo schema è pronto per essere valutato, ma non stabilisce un sistema di ticketing né una durata di conservazione.

| Campo minimo | Istruzione e vincolo |
|---|---|
| ID e date | `DSR-ANNO-NNN`; data/ora UTC di **ricezione**, data della risposta, scadenza del mese di calendario e, se approvata/motivata, estensione comunicata entro il primo mese. Non usare un contatore fisso di 30 giorni. |
| Richiesta e canale | Diritto/i richiesti, eventuale chiarimento, canale di risposta appropriato e recapito minimo necessario, senza trascrivere l'intera email quando evitabile. |
| Identificazione e ambito | Stato `da verificare/verificato/dubbio motivato/non identificabile`, metodo e motivazione essenziali, categoria `guest`, `identity-only`, `Kinde/D1 candidato` oppure `legacy separato`. Non acquisire documenti di identità sistematicamente. |
| Owner interno e fasi | Responsabile operativo, eventuale sostituto, stato `ricevuto/istruttoria/in attesa tecnica/in attesa chiarimenti/risposto/chiuso` e riferimento privato alle prove. La richiesta non è chiusa perché un job è stato solo avviato. |
| Sistemi esaminati | Perimetro effettivo per dispositivo, Kinde, Worker/D1 app e Recovery, provider e Gmail/case file. Per ogni sistema: `non applicabile/non accessibile/da verificare/esito verificato` e motivo; mai dichiarare «nessun dato» basandosi sul solo silenzio API. |
| Azione ed esito | Decisione motivata per ogni diritto; attestazione dell'azione realmente conclusa, eventuali limiti (offline, esportazioni, backup, dati di terzi), motivo di conservazione residua e prova minima di risposta. |
| Escalation e sicurezza | Blocco esterno o rischio incidente, data di escalation al [runbook](incident-breach-runbook.md), dipendenza tecnico-legale/CF interessata e misura temporanea autorizzata. Vietati reset e cancellazioni indiscriminate. |
| Chiusura e retention | Responsabile e data dell'esito; **scadenza di cancellazione del fascicolo da definire e validare** insieme a inbox, allegati e risposte. Eventuale sospensione motivata della cancellazione richiede verifica legale. |

Se un'operazione sul server è `pending`, `failed`, non raggiungibile o richiede accesso Production non autorizzato, registrare il blocco e comunicare in modo accurato lo stato effettivo; **non** qualificare l'azione come conclusa. L'adozione del template richiede approvazione organizzativa, accessi protetti, presidio della casella e verifica del canale di risposta.

## Presidio da predisporre e approvare prima degli utenti esterni

- [ ] Responsabile e sostituto della casella con frequenza di controllo che rispetti le scadenze; accessi minimi, MFA, canale di escalation e registro ricezioni senza informazioni sanitarie superflue.
- [ ] Modello di identificazione proporzionato, comunicazione di risposta/proroga/rifiuto e modalità di trasmissione sicura; template da validare.
- [ ] Retention del case file, inbox/allegati e risposte, criteri di eliminazione, eventuale legal hold motivato e verifica dei diritti anche presso i fornitori.
- [ ] Collaudi integrati autorizzati del candidato su revoca, account deletion, rights-only, offline, reinstallazione/dispositivo alternativo e backup, con evidenze separate da test e CI; fonte tecnica #1063.
- [ ] Validazione professionale della matrice, degli obblighi e delle eccezioni; registrare revisore, data e versione applicabile.

**Fonti:** [GDPR artt. 11–22](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32016R0679); [EDPB, Linee guida 01/2022 sul diritto d'accesso](https://www.edpb.europa.eu/documents/guideline/guidelines-012022-on-data-subject-rights-right-of-access_it). Questa procedura non costituisce parere legale.
